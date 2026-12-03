"""Deterministic mock ray-tracing backend.

Always available: no Sionna, no GPU, no RNG, no wall clock inside payloads.
Outputs are physics-flavored (Friis free-space loss, image-method ground
bounce) but deliberately fake - they exist so the frontend, result explorer,
and tests work on any machine. Running the same scene/config twice yields
identical results.
"""

import math
from pathlib import Path
from typing import Optional

import numpy as np

from seam_studio.schemas.devices import Device
from seam_studio.schemas.materials import RFMaterialLibrary
from seam_studio.schemas.results import (
    BeamformingResult,
    PathInteraction,
    PathResultSet,
    RadioMapGrid,
    RadioMapResultSet,
    RayPath,
    SensingResultSet,
)
from seam_studio.schemas.scene import Prim, Scene
from seam_studio.schemas.sensing import SensingSimulateRequest
from seam_studio.schemas.simulation import BeamformingRequest, SimulationConfig
from seam_studio.services import atmosphere
from seam_studio.services import solver_inputs as si
from seam_studio.services.sensing import (
    SENSING_PATH_PREFIX,
    ResolvedSensingTarget,
    actor_velocities_t0,
    bistatic_radar_gain_db,
    echo_model,
    target_summary,
    with_rider_velocities,
    with_route_velocities,
)

from .base import (
    UNSAVED_RESULT_ID,
    RayTracingBackend,
    geometric_departure_arrival_deg,
)

SPEED_OF_LIGHT = 299_792_458.0
ENGINE = "mock-deterministic-v2"
# Consumer-level guardrail: never build a radio map bigger than this.
MAX_RADIO_MAP_CELLS = 40_000
GROUND_REFLECTION_LOSS_DB = 10.0
WALL_REFLECTION_LOSS_DB = 18.0
# TX/RX closer than this [m] are co-located: no LoS path between them.
_COLOCATED_M = 1e-6


def friis_dbm(p_tx_dbm: float, freq_hz: float, dist_m: float) -> float:
    """Friis free-space received power; FSPL = 20log10(d) + 20log10(f) - 147.55."""
    d = max(dist_m, 0.1)
    return p_tx_dbm - (20.0 * math.log10(d) + 20.0 * math.log10(freq_hz) - 147.55)


def reflection_loss_db(material, base_db: float) -> float:
    """Deterministic, physics-flavored reflection loss for a bounce.

    Depends monotonically on the material's parameters so material edits (and
    calibration grid sweeps) visibly change mock results:
    - diffuse scattering drains the specular bounce: +10*S dB;
    - constant-model materials add a normal-incidence Fresnel term,
      -10*log10(R) with R = ((sqrt(eps)-1)/(sqrt(eps)+1))^2.
    ITU frequency-dependent materials contribute only the scattering term
    (their eps/sigma live inside Sionna, not in the library entry).
    """
    loss = base_db
    if material is None:
        return loss
    loss += 10.0 * float(material.scattering_coefficient or 0.0)
    eps = material.relative_permittivity
    if material.model == "constant" and eps and eps > 1.0:
        sq = math.sqrt(eps)
        reflectance = ((sq - 1.0) / (sq + 1.0)) ** 2
        loss += -10.0 * math.log10(max(reflectance, 1e-6))
    return loss


def _dist(a: list[float], b: list[float]) -> float:
    return math.sqrt(sum((ai - bi) ** 2 for ai, bi in zip(a, b)))


def _delay_ns(dist_m: float) -> float:
    return dist_m / SPEED_OF_LIGHT * 1e9


def _absorption_db(config: SimulationConfig, dist_m: float) -> float:
    """Atmospheric gas attenuation over one path (0 when the option is off)."""
    alpha, _ = atmosphere.absorption_db_per_km(config)
    return atmosphere.path_attenuation_db(alpha, dist_m / SPEED_OF_LIGHT)


def _phase_rad(dist_m: float, freq_hz: float) -> float:
    # RayPath convention: total passband phase -2*pi*f_c*tau (tau = dist/c),
    # wrapped to (-pi, pi]. Deterministic, no RNG. The NEGATIVE sign is the
    # physical e^{-j*omega*tau} delay convention shared with the sionna
    # backends and assumed by compute_cfr's e^{-j*2*pi*f_k*tau} baseband term.
    return math.remainder(
        -2.0 * math.pi * dist_m * freq_hz / SPEED_OF_LIGHT, 2.0 * math.pi
    )


def _select_devices(
    scene: Scene, kind: str, ids: Optional[list[str]]
) -> list[Device]:
    return [
        d
        for d in scene.devices
        if d.kind == kind and (ids is None or d.id in ids)
    ]


def _find_ground_prim(scene: Scene, library: RFMaterialLibrary) -> Optional[Prim]:
    """First mesh prim whose tags or RF material category mention ground/asphalt."""
    for prim in scene.prims:
        if prim.type != "mesh_primitive":
            continue
        if any("ground" in t or "asphalt" in t for t in prim.semantic_tags):
            return prim
        if prim.rf.material_id:
            mat = library.get(prim.rf.material_id)
            if mat and ("ground" in mat.category or "asphalt" in mat.category):
                return prim
    return None


def _find_wall_prim(scene: Scene) -> Optional[Prim]:
    """Prefer an RF-assigned mesh prim tagged building/wall; groups carry no
    geometry and make poor bounce anchors, so they are never picked."""
    fallback: Optional[Prim] = None
    for prim in scene.prims:
        if prim.type != "mesh_primitive":
            continue
        if not any(t in ("building", "wall") for t in prim.semantic_tags):
            continue
        if prim.rf.material_id is not None:
            return prim
        if fallback is None:
            fallback = prim
    return fallback


def _finish_path(path: RayPath, tx_power_dbm: float) -> RayPath:
    """Stamp the derived per-path fields every mock path shares."""
    path.path_gain_db = path.power_dbm - tx_power_dbm
    path.aod_deg, path.aoa_deg = geometric_departure_arrival_deg(path.vertices)
    return path


def _unit(a: list[float], b: list[float]) -> list[float]:
    """Unit vector from a to b; the zero vector when the points coincide."""
    d = [bi - ai for ai, bi in zip(a, b)]
    n = math.sqrt(sum(c * c for c in d))
    if n <= 1e-12:
        return [0.0, 0.0, 0.0]
    return [c / n for c in d]


def _dot(a: list[float], b: list[float]) -> float:
    return sum(ai * bi for ai, bi in zip(a, b))


def segment_hits_box(
    a: list[float], b: list[float], target: ResolvedSensingTarget, inflate_m: float = 0.0
) -> bool:
    """True when segment a -> b meets the target's oriented cuboid (slab
    test in the box frame, boundary inclusive)."""
    # channel_npz_export imports the backend package, which imports this.
    from seam_studio.services.channel_npz_export import local_frame_matrix

    rot = np.asarray(local_frame_matrix(target.orientation_deg), dtype=float)
    center = np.asarray(target.center, dtype=float)
    p0 = rot.T @ (np.asarray(a, dtype=float) - center)
    d = rot.T @ (np.asarray(b, dtype=float) - np.asarray(a, dtype=float))
    half = np.asarray(target.size_m, dtype=float) / 2.0 + inflate_m
    t_lo, t_hi = 0.0, 1.0
    for k in range(3):
        if abs(d[k]) < 1e-15:
            if abs(p0[k]) > half[k]:
                return False
            continue
        t1 = (-half[k] - p0[k]) / d[k]
        t2 = (half[k] - p0[k]) / d[k]
        if t1 > t2:
            t1, t2 = t2, t1
        t_lo, t_hi = max(t_lo, t1), min(t_hi, t2)
        if t_lo > t_hi:
            return False
    return True


def _scaled_library(
    library: RFMaterialLibrary,
    material_scales: dict[str, tuple[float, float]],
    warnings: list[str],
) -> RFMaterialLibrary:
    """``library`` with each named constant material's eps_r / sigma scaled
    (eps_r clipped at 1, sigma at 0)."""
    known = library.ids()
    for name in material_scales:
        if name not in known:
            warnings.append(f"radio material {name!r} not in the library; not perturbed")
    materials = []
    for mat in library.materials:
        scales = material_scales.get(mat.id)
        if scales is None or mat.model != "constant":
            materials.append(mat)
            continue
        update: dict = {}
        if mat.relative_permittivity is not None:
            update["relative_permittivity"] = max(1.0, mat.relative_permittivity * scales[0])
        if mat.conductivity_s_per_m is not None:
            update["conductivity_s_per_m"] = max(0.0, mat.conductivity_s_per_m * scales[1])
        materials.append(mat.model_copy(update=update))
    return RFMaterialLibrary(materials=materials)


_MOCK_TR38901_WARNING = (
    "mock sensing: TR 38.901 targets use one scattering point at the target "
    "center with the spec's mean monostatic RCS (sigma_M); lobes and "
    "multi-point layouts need the sionna backend"
)


class MockBackend(RayTracingBackend):
    name = "mock"

    def is_available(self) -> bool:
        return True

    def capabilities(self) -> dict:
        return {
            **super().capabilities(),
            "beamforming": True,  # analytic array-gain stub
            "sensing": True,  # bistatic radar equation, one point per target
            "sensing_coverage": True,  # every leg counts as LOS (no occlusion)
            "deterministic": True,
        }

    # ------------------------------------------------------------- paths

    def simulate_paths(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
    ) -> PathResultSet:
        txs = _select_devices(scene, "tx", config.tx_ids)
        rxs = _select_devices(scene, "rx", config.rx_ids)
        ground_prim = _find_ground_prim(scene, library)
        wall_prim = _find_wall_prim(scene)
        wall_anchor_xy = (
            self._wall_anchor_xy(project_dir, wall_prim) if wall_prim else None
        )
        reflections_on = config.reflection and config.max_depth >= 1

        paths: list[RayPath] = []
        warnings: list[str] = []
        _, absorption_warning = atmosphere.absorption_db_per_km(config)
        if absorption_warning:
            warnings.append(absorption_warning)
        if not txs or not rxs:
            warnings.append(
                "scene has no matching tx/rx devices; no paths computed"
            )

        counter = 0

        def next_id() -> str:
            nonlocal counter
            counter += 1
            return f"path_{counter:04d}"

        for tx in txs:
            for rx in rxs:
                # A co-located (monostatic) TX/RX has no direct path; Sionna
                # drops it too, while friis_dbm's 0.1 m clamp would make it
                # a delay-0 tap that swamps every echo.
                if config.los and _dist(tx.position, rx.position) > _COLOCATED_M:
                    paths.append(
                        _finish_path(self._los_path(next_id(), tx, rx, config), tx.power_dbm)
                    )
                if reflections_on:
                    ground = self._ground_bounce_path(
                        next_id, tx, rx, config, ground_prim, library
                    )
                    if ground is not None:
                        paths.append(_finish_path(ground, tx.power_dbm))
                    if wall_prim is not None:
                        paths.append(
                            _finish_path(
                                self._wall_bounce_path(
                                    next_id(), tx, rx, config, wall_prim, wall_anchor_xy, library
                                ),
                                tx.power_dbm,
                            )
                        )

        return PathResultSet(
            result_id=UNSAVED_RESULT_ID,
            backend=self.name,
            simulation_config_id=config.id,
            paths=paths,
            warnings=warnings,
            metadata={
                "frequency_hz": config.frequency_hz,
                "num_tx": len(txs),
                "num_rx": len(rxs),
                "engine": ENGINE,
                "solver_inputs": self._solver_inputs(
                    project_dir, scene, library, config, txs, rxs,
                    si.solver_entry(
                        "MockPaths", "paths",
                        {"los": config.los, "reflection": config.reflection,
                         "max_depth": config.max_depth},
                        deterministic=True, seed=None,
                        tx_ids=[d.id for d in txs], rx_ids=[d.id for d in rxs],
                        engine=ENGINE,
                    ),
                ),
            },
        )

    def _solver_inputs(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        txs: list[Device],
        rxs: list[Device],
        solver: dict,
        targets: Optional[list[ResolvedSensingTarget]] = None,
    ) -> dict:
        """metadata["solver_inputs"] (#34): the mock solves the scene and
        library directly (the projection is recorded when one exists) and
        traces no actor geometry (no actors entry)."""
        return si.block(
            backend=self.name,
            frequency_hz=config.frequency_hz,
            projection=si.projection_block(project_dir),
            radio_materials=si.library_materials(scene, library),
            solvers=[solver],
            arrays=si.arrays_block(txs, rxs),
            devices=[si.device_entry(d) for d in [*txs, *rxs]],
            targets=[si.target_entry(t) for t in targets or []],
        )

    def _los_path(
        self, path_id: str, tx: Device, rx: Device, config: SimulationConfig
    ) -> RayPath:
        dist = _dist(tx.position, rx.position)
        return RayPath(
            path_id=path_id,
            tx_id=tx.id,
            rx_id=rx.id,
            path_type="los",
            vertices=[list(tx.position), list(rx.position)],
            power_dbm=friis_dbm(tx.power_dbm, config.frequency_hz, dist)
            - _absorption_db(config, dist),
            delay_ns=_delay_ns(dist),
            phase_rad=_phase_rad(dist, config.frequency_hz),
            interactions=[],
        )

    def _ground_bounce_path(
        self,
        next_id,
        tx: Device,
        rx: Device,
        config: SimulationConfig,
        ground_prim: Optional[Prim],
        library: Optional[RFMaterialLibrary] = None,
    ) -> Optional[RayPath]:
        # Image method across the z=0 plane: reflect tx to (x, y, -z); the
        # straight line image->rx crosses z=0 at the specular point.
        tz, rz = tx.position[2], rx.position[2]
        if tz < 0.0 or rz < 0.0 or (tz + rz) <= 1e-9:
            return None  # degenerate: at/below ground, no specular point
        t = tz / (tz + rz)
        point = [
            tx.position[0] + t * (rx.position[0] - tx.position[0]),
            tx.position[1] + t * (rx.position[1] - tx.position[1]),
            0.0,
        ]
        total = _dist(tx.position, point) + _dist(point, rx.position)
        interaction = PathInteraction(
            type="reflection",
            prim_id=ground_prim.id if ground_prim else None,
            rf_material_id=ground_prim.rf.material_id if ground_prim else None,
            point=point,
        )
        ground_mat = (
            library.get(ground_prim.rf.material_id)
            if library and ground_prim and ground_prim.rf.material_id
            else None
        )
        return RayPath(
            path_id=next_id(),
            tx_id=tx.id,
            rx_id=rx.id,
            path_type="reflection",
            vertices=[list(tx.position), point, list(rx.position)],
            power_dbm=friis_dbm(tx.power_dbm, config.frequency_hz, total)
            - reflection_loss_db(ground_mat, GROUND_REFLECTION_LOSS_DB)
            - _absorption_db(config, total),
            delay_ns=_delay_ns(total),
            phase_rad=_phase_rad(total, config.frequency_hz),
            interactions=[interaction],
        )

    def _wall_anchor_xy(
        self, project_dir: Path, prim: Prim
    ) -> Optional[list[float]]:
        """Horizontal anchor for the fake wall bounce.

        The RF compiler bakes prim.transform ON TOP of the GLB-baked world
        coordinates, so the anchor is bbox center + translation (a delta),
        matching the real backend's view of the geometry. Identity transforms
        (the universal convention) leave the bbox center untouched.
        """
        t = prim.transform.translation
        if prim.mesh_ref is not None:
            try:
                from seam_studio.services import mesh_tools

                tm_scene = mesh_tools.load_visual_scene(
                    project_dir, prim.mesh_ref.asset_uri
                )
                if tm_scene is not None:
                    mesh = mesh_tools.extract_prim_mesh(tm_scene, prim.mesh_ref)
                    if mesh is not None:
                        center = mesh.bounds.mean(axis=0)
                        return [float(center[0] + t[0]), float(center[1] + t[1])]
            except Exception:
                pass  # anchor is cosmetic; never fail a mock simulation over it
        if abs(t[0]) > 1e-9 or abs(t[1]) > 1e-9:
            return [t[0], t[1]]
        return None

    def _wall_bounce_path(
        self,
        path_id: str,
        tx: Device,
        rx: Device,
        config: SimulationConfig,
        wall_prim: Prim,
        anchor_xy: Optional[list[float]],
        library: Optional[RFMaterialLibrary] = None,
    ) -> RayPath:
        if anchor_xy is None:
            # Deterministic last resort: offset perpendicular to the tx-rx
            # segment at its midpoint so the polyline still looks like a bounce.
            dx = rx.position[0] - tx.position[0]
            dy = rx.position[1] - tx.position[1]
            norm = math.hypot(dx, dy) or 1.0
            anchor_xy = [
                (tx.position[0] + rx.position[0]) / 2.0 - dy / norm * 8.0,
                (tx.position[1] + rx.position[1]) / 2.0 + dx / norm * 8.0,
            ]
        bounce = [anchor_xy[0], anchor_xy[1], (tx.position[2] + rx.position[2]) / 2.0]
        total = _dist(tx.position, bounce) + _dist(bounce, rx.position)
        interaction = PathInteraction(
            type="reflection",
            prim_id=wall_prim.id,
            rf_material_id=wall_prim.rf.material_id,
            point=bounce,
        )
        wall_mat = (
            library.get(wall_prim.rf.material_id)
            if library and wall_prim.rf.material_id
            else None
        )
        return RayPath(
            path_id=path_id,
            tx_id=tx.id,
            rx_id=rx.id,
            path_type="reflection",
            vertices=[list(tx.position), bounce, list(rx.position)],
            power_dbm=friis_dbm(tx.power_dbm, config.frequency_hz, total)
            - reflection_loss_db(wall_mat, WALL_REFLECTION_LOSS_DB)
            - _absorption_db(config, total),
            delay_ns=_delay_ns(total),
            phase_rad=_phase_rad(total, config.frequency_hz),
            interactions=[interaction],
        )

    def simulate_background(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        targets: list[ResolvedSensingTarget],
        *,
        hypothesis: str,
        deterministic: bool = False,
        actor_states: Optional[list] = None,
        actor_velocities: Optional[dict[str, list[float]]] = None,
        material_scales: Optional[dict[str, tuple[float, float]]] = None,
        max_paths_per_link: Optional[int] = None,
    ) -> PathResultSet:
        """The plain mock paths (LoS, ground and wall bounce) of the sensing
        links, constant materials scaled by ``material_scales``. H0: every
        path (the mock traces no actor). H1: minus each path with a leg
        through a target cuboid (the absorber). Doppler of every path from
        the device velocities, (v_tx . k_dep - v_rx . k_arr) / lambda."""
        warnings: list[str] = []
        lib = (
            _scaled_library(library, material_scales, warnings)
            if material_scales
            else library
        )
        result = self.simulate_paths(project_dir, scene, lib, config)
        paths = list(result.paths)
        if hypothesis == "h1" and targets:
            paths = [
                p for p in paths
                if not any(
                    segment_hits_box(a, b, t)
                    for t in targets
                    for a, b in zip(p.vertices[:-1], p.vertices[1:])
                )
            ]
        lam = SPEED_OF_LIGHT / config.frequency_hz
        by_id = {d.id: d for d in scene.devices}
        doppler: list[float] = []
        for p in paths:
            tx, rx = by_id[p.tx_id], by_id[p.rx_id]
            v_tx = [float(c) for c in tx.velocity_m_s] if tx.velocity_m_s else [0.0] * 3
            v_rx = [float(c) for c in rx.velocity_m_s] if rx.velocity_m_s else [0.0] * 3
            k_dep = _unit(p.vertices[0], p.vertices[1])
            k_arr = _unit(p.vertices[-2], p.vertices[-1])
            f_d = (_dot(v_tx, k_dep) - _dot(v_rx, k_arr)) / lam
            p.doppler_hz = f_d
            doppler.append(f_d)
        result.paths = paths
        result.warnings = list(result.warnings) + warnings
        result.metadata["doppler_hz"] = doppler
        # Keep solver_inputs the last key, as on every other result.
        inputs = result.metadata.pop("solver_inputs", None)
        if inputs is not None:
            inputs["targets"] = [si.target_entry(t) for t in targets] if hypothesis == "h1" else []
            result.metadata["solver_inputs"] = inputs
        si.set_role(
            result.metadata, f"background_{hypothesis}",
            material_scales=(
                {k: [float(v[0]), float(v[1])] for k, v in sorted(material_scales.items())}
                if material_scales else None
            ),
        )
        return result

    # ------------------------------------------------------------ sensing

    def simulate_sensing(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        request: SensingSimulateRequest,
        targets: list[ResolvedSensingTarget],
        *,
        actor_states: Optional[list] = None,
        actor_velocities: Optional[dict[str, list[float]]] = None,
    ) -> SensingResultSet:
        """Bistatic radar equation over one scattering point at each target
        center: LoS legs only, no occlusion, with the element pattern gain of
        both devices (element_gain_db) and the per-leg polarization projection
        (polarization_loss_db), as on the coverage map; XPR targets are not
        depolarized. A cross-polarized (tx, target, rx) leg pair has no echo.

        Doppler is Sionna's per-path expression (paths.py) for a single
        scattering point, positive when the path is closing. A radar riding a
        moving actor moves at its t = 0 velocity, as on Sionna; in scenario
        frame mode (``actor_states`` set) ``scene`` already carries the frame's
        device positions and velocities."""
        if actor_states is None:
            scene = with_route_velocities(
                with_rider_velocities(scene, actor_velocities_t0(scene))
            )
        txs = _select_devices(scene, "tx", config.tx_ids)
        rxs = _select_devices(scene, "rx", config.rx_ids)
        lam = SPEED_OF_LIGHT / config.frequency_hz

        warnings: list[str] = []
        _, absorption_warning = atmosphere.absorption_db_per_km(config)
        if absorption_warning:
            warnings.append(absorption_warning)
        if any(t.model == "tr38901" for t in targets):
            warnings.append(_MOCK_TR38901_WARNING)
        if not txs or not rxs:
            warnings.append("scene has no matching tx/rx devices; no sensing paths computed")

        paths: list[RayPath] = []
        if not config.los:
            warnings.append(
                "los=False: the mock sensing model only traces unobstructed legs; "
                "no sensing paths computed"
            )
        else:
            for tx in txs:
                for t in targets:
                    for rx in rxs:
                        path = self._sensing_path(len(paths) + 1, tx, t, rx, config, lam)
                        if path is not None:
                            paths.append(path)

        summaries = [
            target_summary(
                t,
                [list(t.center)],
                sum(1 for p in paths if p.target_id == t.actor_id),
            )
            for t in targets
        ]
        return SensingResultSet(
            result_id=UNSAVED_RESULT_ID,
            backend=self.name,
            simulation_config_id=config.id,
            paths=paths,
            targets=summaries,
            warnings=warnings,
            metadata={
                "frequency_hz": config.frequency_hz,
                "num_tx": len(txs),
                "num_rx": len(rxs),
                "num_targets": len(targets),
                "engine": ENGINE,
                "sensing_model": "bistatic-radar-equation",
                # The mock is deterministic whatever is asked; the request's
                # flags are recorded as on Sionna (#32(a), #32(c)).
                "echo_model": echo_model(self.name),
                "rcs_solver": {"deterministic": bool(request.rcs_solver.deterministic)},
                "path_solver": {"deterministic": bool(config.deterministic)},
                "solver_inputs": self._solver_inputs(
                    project_dir, scene, library, config, txs, rxs,
                    si.solver_entry(
                        "MockRadarEquation", "echo", {"los": config.los},
                        deterministic=True, seed=int(config.seed),
                        tx_ids=[d.id for d in txs], rx_ids=[d.id for d in rxs],
                        engine=ENGINE,
                        requested_deterministic=bool(request.rcs_solver.deterministic),
                    ),
                    targets,
                ),
            },
        )

    @staticmethod
    def _sensing_path(
        n: int,
        tx: Device,
        target: ResolvedSensingTarget,
        rx: Device,
        config: SimulationConfig,
        lam: float,
    ) -> Optional[RayPath]:
        # sensing_coverage imports the backend registry, which imports this.
        from seam_studio.services.sensing_coverage import (
            element_gain_db,
            polarization_loss_db,
        )

        sp = [float(c) for c in target.center]
        tx_pos = [float(c) for c in tx.position]
        rx_pos = [float(c) for c in rx.position]
        # Raw leg lengths drive delay/phase; the gain clamps them like friis_dbm.
        r1, r2 = _dist(tx_pos, sp), _dist(sp, rx_pos)
        sp_arr = np.asarray([sp], dtype=float)
        g_tx = float(element_gain_db(tx, sp_arr - np.asarray(tx_pos))[0])
        g_rx = float(element_gain_db(rx, sp_arr - np.asarray(rx_pos))[0])
        l_pol = (
            0.0
            if target.model == "constant" and target.xpr_db is not None
            else float(polarization_loss_db(tx, rx, sp_arr)[0])
        )
        if l_pol == -math.inf:
            return None
        # Terms join only when nonzero, so an iso, unpitched link sums in the
        # original order (bit-identical to v0.1.13).
        power_dbm = tx.power_dbm
        for term in (g_tx, g_rx, l_pol):
            if term != 0.0:
                power_dbm = power_dbm + term
        power_dbm = (
            power_dbm
            + bistatic_radar_gain_db(lam, target.rcs_dbsm, r1, r2)
            - _absorption_db(config, r1 + r2)
        )
        k_ts = _unit(tx_pos, sp)
        k_sr = _unit(sp, rx_pos)
        v_tx = [float(c) for c in tx.velocity_m_s] if tx.velocity_m_s else [0.0] * 3
        v_rx = [float(c) for c in rx.velocity_m_s] if rx.velocity_m_s else [0.0] * 3
        v_t = list(target.velocity_m_s)
        doppler_hz = (
            _dot(v_tx, k_ts)
            - _dot(v_rx, k_sr)
            + _dot(v_t, [k_sr[i] - k_ts[i] for i in range(3)])
        ) / lam
        path = RayPath(
            path_id=f"{SENSING_PATH_PREFIX}{n:04d}",
            tx_id=tx.id,
            rx_id=rx.id,
            path_type="sensing",
            vertices=[tx_pos, sp, rx_pos],
            power_dbm=power_dbm,
            delay_ns=_delay_ns(r1 + r2),
            phase_rad=_phase_rad(r1 + r2, config.frequency_hz),
            interactions=[
                PathInteraction(
                    type="sensing", prim_id=target.actor_id, rf_material_id=None, point=sp
                )
            ],
            doppler_hz=doppler_hz,
            target_id=target.actor_id,
        )
        return _finish_path(path, tx.power_dbm)

    # --------------------------------------------------------- radio map

    def simulate_radio_map(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
    ) -> RadioMapResultSet:
        txs = _select_devices(scene, "tx", config.tx_ids)
        warnings: list[str] = []

        # Mirror the sionna backend: the grid map skips the per-path
        # absorption post-process, so say so instead of letting the heatmap
        # silently disagree with path-based results by alpha x distance.
        _alpha, _ = atmosphere.absorption_db_per_km(config)
        if _alpha > 0.0:
            warnings.append(
                "grid radio map is NOT corrected for atmospheric absorption "
                f"({_alpha:.2f} dB/km at {config.frequency_hz / 1e9:.1f} GHz): "
                "cells read up to alpha x distance dB higher than "
                "path/trajectory/channel results at the same points "
                f"(~{_alpha * 0.3:.1f} dB at 300 m); the mesh radio map is "
                "path-based and IS corrected"
            )

        # Grid extent: explicit override when the request pins a region
        # (refinement), otherwise the union bbox of device positions and prim
        # anchors padded 20 m so coverage extends beyond the built geometry.
        rm_cfg = config.radio_map
        if rm_cfg.center_xy is not None and rm_cfg.size_xy is not None:
            xmin = rm_cfg.center_xy[0] - rm_cfg.size_xy[0] / 2.0
            xmax = rm_cfg.center_xy[0] + rm_cfg.size_xy[0] / 2.0
            ymin = rm_cfg.center_xy[1] - rm_cfg.size_xy[1] / 2.0
            ymax = rm_cfg.center_xy[1] + rm_cfg.size_xy[1] / 2.0
        else:
            points = [d.position for d in scene.devices]
            points += [p.transform.translation for p in scene.prims]
            if not points:
                points = [[0.0, 0.0, 0.0]]
            pad = 20.0
            xmin = min(p[0] for p in points) - pad
            xmax = max(p[0] for p in points) + pad
            ymin = min(p[1] for p in points) - pad
            ymax = max(p[1] for p in points) + pad

        cell = config.radio_map.cell_size_m
        height = config.radio_map.height_m
        nx = max(1, math.ceil((xmax - xmin) / cell))
        ny = max(1, math.ceil((ymax - ymin) / cell))
        if nx * ny > MAX_RADIO_MAP_CELLS:
            # Coarsen instead of exploding memory on consumer machines.
            requested = cell
            while nx * ny > MAX_RADIO_MAP_CELLS:
                cell *= math.sqrt(nx * ny / MAX_RADIO_MAP_CELLS) * 1.001
                nx = max(1, math.ceil((xmax - xmin) / cell))
                ny = max(1, math.ceil((ymax - ymin) / cell))
            warnings.append(
                f"radio map capped at {MAX_RADIO_MAP_CELLS} cells: cell size "
                f"coarsened from {requested} m to {cell:.3f} m"
            )

        grid = RadioMapGrid(
            origin=[xmin, ymin, height],
            cell_size_m=cell,
            nx=nx,
            ny=ny,
            height_m=height,
        )
        metric = config.radio_map.metric

        if not txs:
            warnings.append("no transmitters in scene; radio map is empty")
            return RadioMapResultSet(
                result_id=UNSAVED_RESULT_ID,
                backend=self.name,
                simulation_config_id=config.id,
                tx_id="",
                metric=metric,
                grid=grid,
                values=[[None] * nx for _ in range(ny)],
                warnings=warnings,
                metadata={"frequency_hz": config.frequency_hz, "engine": ENGINE},
            )

        # Per-cell, per-TX received power (dBm), then reduce to the requested
        # metric. serving_tx records the strongest TX index per cell so multi
        # TX coverage maps show cell association, and sinr_db uses the true
        # S / (I + N) split.
        from .sionna_backend import noise_floor_dbm

        noise_w = 10.0 ** (noise_floor_dbm(config) / 10.0)
        multi_tx = len(txs) > 1
        values: list[list[Optional[float]]] = []
        serving: list[list[Optional[int]]] = []
        for j in range(ny):
            row: list[Optional[float]] = []
            srow: list[Optional[int]] = []
            cy = ymin + (j + 0.5) * cell
            for i in range(nx):
                cx = xmin + (i + 0.5) * cell
                # Deterministic ripple stands in for multipath fading.
                ripple = 6.0 * math.sin(0.35 * i) * math.cos(0.35 * j)
                rss = [
                    friis_dbm(
                        tx.power_dbm,
                        config.frequency_hz,
                        _dist([cx, cy, height], tx.position),
                    )
                    + ripple
                    for tx in txs
                ]
                best_idx = max(range(len(rss)), key=lambda k: rss[k])
                srow.append(best_idx if multi_tx else None)
                if metric == "sinr_db":
                    s_w = 10.0 ** (rss[best_idx] / 10.0)
                    i_w = sum(
                        10.0 ** (v / 10.0) for k, v in enumerate(rss) if k != best_idx
                    )
                    row.append(10.0 * math.log10(s_w / (i_w + noise_w)))
                elif metric == "path_gain_db":
                    row.append(rss[best_idx] - txs[best_idx].power_dbm)
                else:
                    row.append(rss[best_idx])
            values.append(row)
            serving.append(srow)

        metadata = {
            "frequency_hz": config.frequency_hz,
            "num_tx": len(txs),
            "engine": ENGINE,
        }
        if multi_tx:
            metadata["multi_tx"] = (
                "cells show the serving (strongest) transmitter; see serving_tx"
            )

        return RadioMapResultSet(
            result_id=UNSAVED_RESULT_ID,
            backend=self.name,
            simulation_config_id=config.id,
            tx_id=txs[0].id,
            metric=metric,
            grid=grid,
            values=values,
            tx_ids=[t.id for t in txs],
            serving_tx=serving if multi_tx else None,
            warnings=warnings,
            metadata=metadata,
        )

    # ------------------------------------------------------ beamforming

    def simulate_beamforming(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        request: BeamformingRequest,
    ) -> BeamformingResult:
        """Analytic array-gain stub (deterministic). Real per-antenna channel
        beamforming requires the Sionna backend; this gives the frontend/tests
        a plausible readout without a solver."""
        txs = _select_devices(scene, "tx", [request.tx_id] if request.tx_id else None)
        rxs = _select_devices(scene, "rx", [request.rx_id] if request.rx_id else None)
        n_tx = request.tx_rows * request.tx_cols
        n_rx = request.rx_rows * request.rx_cols
        result = BeamformingResult(
            backend=self.name,
            simulation_config_id=config.id,
            tx_id=txs[0].id if txs else "",
            rx_id=rxs[0].id if rxs else "",
            frequency_hz=config.frequency_hz,
            tx_array=[request.tx_rows, request.tx_cols],
            rx_array=[request.rx_rows, request.rx_cols],
            warnings=["mock beamforming is an analytic array-gain stub; "
                      "use the sionna backend for channel-based MRT/SVD"],
            metadata={"engine": ENGINE},
        )
        if not txs or not rxs:
            result.warnings.append("scene has no matching tx/rx device")
            return result
        dist = _dist(txs[0].position, rxs[0].position)
        result.single_element_dbm = friis_dbm(txs[0].power_dbm, config.frequency_hz, dist)
        # Idealized array gains: TX-MRT ~ 10log10(N_tx); both-ends adds RX gain.
        result.tx_mrt_gain_db = 10.0 * math.log10(n_tx)
        result.svd_gain_db = 10.0 * math.log10(n_tx) + 10.0 * math.log10(n_rx)
        result.num_paths = 1  # analytic LoS only
        result.mode = request.mode

        if request.mode == "codebook_sweep":
            # Analytic sweep: a sinc-like lobe centered on the geometric LoS
            # azimuth (deterministic; the sionna backend does the real thing).
            tx_d, rx_d = txs[0], rxs[0]
            az = math.degrees(
                math.atan2(rx_d.position[1] - tx_d.position[1],
                           rx_d.position[0] - tx_d.position[0])
            )
            # The lobe stays centered on the TRUE bearing — clamping it into
            # the sweep range fabricated full array gain at the sweep edge
            # whenever the link bearing fell outside the swept sector (a
            # +/-60 deg array genuinely cannot steer to 170 deg; the honest
            # answer is the sidelobe floor, not a relabeled boresight).
            angles: list[float] = []
            a = request.sweep_start_deg
            while a <= request.sweep_stop_deg + 1e-9:
                angles.append(round(a, 6))
                a += request.sweep_step_deg
            full = 10.0 * math.log10(n_tx) + 10.0 * math.log10(n_rx)

            def lobe(angle: float, n_h: int) -> float:
                # ~3 dB per beamwidth step away from boresight, scaled by
                # horizontal aperture; floor at -25 dB sidelobe level. The
                # offset is wrap-aware so bearings near +/-180 measure to the
                # truly nearest beam instead of the far end of the circle.
                off = abs((angle - az + 180.0) % 360.0 - 180.0)
                width = 102.0 / max(n_h, 1)  # deg, half-power beamwidth approx
                return max(-25.0, -3.0 * (off / max(width / 2.0, 1e-6)) ** 2)

            sweep = [
                [round(full + lobe(ta, request.tx_cols) + lobe(ra, request.rx_cols), 3)
                 for ta in angles]
                for ra in angles
            ]
            result.sweep_angles_deg = angles
            result.sweep_gain_db = sweep
            best_ra = min(angles, key=lambda x: abs((x - az + 180.0) % 360.0 - 180.0))
            best_ta = best_ra
            result.best_rx_angle_deg = best_ra
            result.best_tx_angle_deg = best_ta
            result.codebook_gain_db = full + lobe(best_ta, request.tx_cols) + lobe(
                best_ra, request.rx_cols
            )
            result.metadata["beam_pairs_scanned"] = len(angles) ** 2
        return result
