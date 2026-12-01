"""Stable ray-tracing backend interface (HANDOFF.md section 7).

All backends normalize into the backend-neutral result schemas in
``app.schemas.results``. Backends never persist anything - the API layer owns
result ids, storage, and provenance. Backends therefore leave ``result_id``
as a placeholder and ``created_at`` unset so their output stays deterministic
and the caller can stamp storage metadata afterwards.
"""

import abc
import math
from pathlib import Path
from typing import TYPE_CHECKING, Literal, Optional

from seam_studio.schemas.compile import CompileResult
from seam_studio.schemas.materials import RFMaterialLibrary
from seam_studio.schemas.results import (
    BeamformingResult,
    PathResultSet,
    RadioMapResultSet,
    SensingResultSet,
)
from seam_studio.schemas.scene import Scene
from seam_studio.schemas.simulation import BeamformingRequest, SimulationConfig

if TYPE_CHECKING:
    import numpy as np

    from seam_studio.schemas.sensing import SensingSimulateRequest
    from seam_studio.services.sensing import ResolvedSensingTarget

# Placeholder result_id used by backends; the API layer replaces it with the
# canonical "<backend>_<kind>_<nnn>" id when the result is stored.
UNSAVED_RESULT_ID = "unsaved"

# #33: a solve whose projection binds materials with a null library slab
# thickness names them in one note. Every Sionna solve of a run (comm,
# echo, background, beamforming) emits the same note, so run services keep
# one per run (repeats_thickness_note). The text is the contract the docs
# quote.
_THICKNESS_NOTE_HEAD = "rf: material "
_THICKNESS_NOTE_TAIL = " has no thickness; solver default 0.1 m used"


def null_thickness_note(material_ids) -> str:
    """The #33 run note for these material ids (sorted, deduplicated)."""
    return f"{_THICKNESS_NOTE_HEAD}{', '.join(sorted(set(material_ids)))}{_THICKNESS_NOTE_TAIL}"


def _thickness_note_core(warning: str) -> Optional[str]:
    """The note itself inside a warning that may carry relay prefixes
    ("comm paths: ", "background: ", "sensing: ", ...), else None."""
    if not warning.endswith(_THICKNESS_NOTE_TAIL):
        return None
    start = warning.find(_THICKNESS_NOTE_HEAD)
    return warning[start:] if start >= 0 else None


def _thickness_note_ids(warning: str) -> Optional[frozenset[str]]:
    """The material ids a #33 note names (any prefix), else None."""
    core = _thickness_note_core(warning)
    if core is None:
        return None
    body = core[len(_THICKNESS_NOTE_HEAD):len(core) - len(_THICKNESS_NOTE_TAIL)]
    return frozenset(part.strip() for part in body.split(",") if part.strip())


def repeats_thickness_note(warning: str, reported) -> bool:
    """True when ``warning`` is a #33 note (any prefix) and the notes already
    in ``reported`` (any prefix) name every one of its materials.

    The solves of one run need not name the same list: an echo or background
    solve hides the sensing targets' meshes and so leaves out a material only
    they use. A note naming a subset of what was reported is a repeat."""
    ids = _thickness_note_ids(warning)
    if ids is None:
        return False
    named: set[str] = set()
    for other in reported:
        named |= _thickness_note_ids(other) or frozenset()
    return bool(named) and ids <= named


def collapse_thickness_notes(warnings) -> list[str]:
    """One #33 note per run, naming every material any solve of the run named.

    The first note keeps its place and prefix and gets the union of the ids;
    later notes are dropped. Other warnings keep their order. Returns a new
    list."""
    kept: list[str] = []
    named: set[str] = set()
    first: Optional[int] = None
    for warning in warnings:
        ids = _thickness_note_ids(warning)
        if ids is None:
            kept.append(warning)
            continue
        named |= ids
        if first is None:
            first = len(kept)
            kept.append(warning)
    if first is None:
        return kept
    head = kept[first]
    prefix = head[:head.find(_THICKNESS_NOTE_HEAD)]
    kept[first] = prefix + null_thickness_note(named)
    return kept


def _direction_angles_deg(dx: float, dy: float, dz: float) -> Optional[list[float]]:
    """[azimuth_deg, elevation_deg] of a direction vector (Z-up), or None."""
    norm = math.sqrt(dx * dx + dy * dy + dz * dz)
    if norm <= 1e-12:
        return None
    az = math.degrees(math.atan2(dy, dx))
    el = math.degrees(math.asin(max(-1.0, min(1.0, dz / norm))))
    return [az, el]


def geometric_departure_arrival_deg(
    vertices: list[list[float]],
) -> tuple[Optional[list[float]], Optional[list[float]]]:
    """(aod, aoa) as [azimuth_deg, elevation_deg] from a path polyline.

    Departure points from the TX toward the first bounce (or the RX for LoS);
    arrival points FROM the RX back toward the last bounce - the direction the
    wave arrives from. Exact for specular ray paths, so this doubles as both
    the mock's angle model and the sionna fallback when solver angle tensors
    are unavailable.
    """
    if len(vertices) < 2:
        return None, None
    tx, first = vertices[0], vertices[1]
    last, rx = vertices[-2], vertices[-1]
    aod = _direction_angles_deg(
        first[0] - tx[0], first[1] - tx[1], first[2] - tx[2]
    )
    aoa = _direction_angles_deg(
        last[0] - rx[0], last[1] - rx[1], last[2] - rx[2]
    )
    return aod, aoa


class BackendUnavailableError(RuntimeError):
    """Raised when a named backend cannot run on this machine."""


class RayTracingBackend(abc.ABC):
    name: str

    @abc.abstractmethod
    def is_available(self) -> bool: ...

    def capabilities(self) -> dict:
        """Structured feature map for GET /api/backends.

        Keys are stable and additive; frontends must treat missing keys as
        False. Subclasses override to advertise what they can actually solve.
        """
        return {
            "paths": True,
            "radio_map": True,
            "mesh_radio_map": True,  # service-level (chunked probe solves)
            "cir": True,  # derived from paths via /analyze/channel
            "beamforming": False,
            "doppler": False,
            "diffraction": False,
            "sensing": False,
            "sensing_coverage": False,
            # segment_los tests legs against the static scene geometry.
            "occlusion": False,
            "gpu": False,
        }

    def compile(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
    ) -> CompileResult:
        # Import inside the method: the compiler service is built by a sibling
        # module and may not exist yet; this package must import regardless.
        try:
            from seam_studio.services.rf_compiler import compile_project
        except ImportError as exc:
            return CompileResult(
                ok=False,
                errors=[f"rf compiler unavailable: {exc}"],
                warnings=["rf_compiler service not importable; compile skipped"],
            )
        return compile_project(project_dir, scene, library)

    @abc.abstractmethod
    def simulate_paths(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
    ) -> PathResultSet: ...

    @abc.abstractmethod
    def simulate_radio_map(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
    ) -> RadioMapResultSet: ...

    def simulate_beamforming(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        request: "BeamformingRequest",
    ) -> BeamformingResult:
        """MIMO beamforming gain over one link. Default: unsupported."""
        txs = [d for d in scene.devices if d.kind == "tx"]
        rxs = [d for d in scene.devices if d.kind == "rx"]
        return BeamformingResult(
            backend=self.name,
            simulation_config_id=config.id,
            tx_id=txs[0].id if txs else "",
            rx_id=rxs[0].id if rxs else "",
            frequency_hz=config.frequency_hz,
            tx_array=[request.tx_rows, request.tx_cols],
            rx_array=[request.rx_rows, request.rx_cols],
            warnings=[f"beamforming not supported by the {self.name} backend"],
        )

    def simulate_paths_with_targets(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        targets: list["ResolvedSensingTarget"],
        *,
        actor_states: Optional[list] = None,
        actor_velocities: Optional[dict[str, list[float]]] = None,
    ) -> PathResultSet:
        """Paths solve with sensing targets in the scene (the comm half of a
        sensing result, channel-npz include_sensing). Like Sionna's PathSolver,
        each target is an absorber standing in for its actor, so no path also
        reflects off the actor's own mesh next to its RCS echoes. Default: a
        plain solve, for backends that trace no actor geometry (the mock).

        ``actor_states`` set = scenario frame mode: the caller owns every
        actor pose/velocity (absent = at rest) and has already moved the
        devices in ``scene``; None = the t = 0 snapshot."""
        from seam_studio.services.solver_inputs import set_role

        result = self.simulate_paths(project_dir, scene, library, config)
        set_role(result.metadata, "comm_with_targets")
        return result

    def simulate_background(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        targets: list["ResolvedSensingTarget"],
        *,
        hypothesis: Literal["h0", "h1"],
        deterministic: bool = False,
        actor_states: Optional[list] = None,
        actor_velocities: Optional[dict[str, list[float]]] = None,
        material_scales: Optional[dict[str, tuple[float, float]]] = None,
        max_paths_per_link: Optional[int] = None,
    ) -> PathResultSet:
        """Sensing background solve (services/sensing_background.py): "h1"
        with the targets as absorbers (``simulate_paths_with_targets``), "h0"
        with the target actors removed. ``material_scales`` maps a radio
        material to (eps_r scale, sigma scale) for this solve only.
        ``max_paths_per_link`` lets a backend drop weak paths early (metadata
        "background_dropped_paths"); the caller applies the exact cap.
        metadata "solve_failed" = True marks a solve that produced nothing
        because it failed. Default: h1 / plain solve, no material
        perturbation, no early cap."""
        if hypothesis == "h1":
            result = self.simulate_paths_with_targets(
                project_dir, scene, library, config, targets,
                actor_states=actor_states, actor_velocities=actor_velocities,
            )
        else:
            result = self.simulate_paths(project_dir, scene, library, config)
        if material_scales:
            result.warnings = list(result.warnings) + [
                f"the {self.name} backend cannot perturb radio materials; "
                "material_scales ignored"
            ]
        from seam_studio.services.solver_inputs import set_role

        set_role(result.metadata, f"background_{hypothesis}")
        return result

    def radio_material_names(
        self, project_dir: Path, scene: Scene, library: RFMaterialLibrary
    ) -> list[str]:
        """Radio materials a background solve can perturb (``material_scales``
        keys): the RF materials bound to prims and actors."""
        names = {p.rf.material_id for p in scene.prims if p.rf.material_id}
        names |= {a.rf_material_id for a in scene.actors if a.rf_material_id}
        return sorted(names)

    def simulate_sensing(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        request: "SensingSimulateRequest",
        targets: list["ResolvedSensingTarget"],
        *,
        actor_states: Optional[list] = None,
        actor_velocities: Optional[dict[str, list[float]]] = None,
    ) -> SensingResultSet:
        """Radar (RCS) solve over resolved sensing targets (frame mode as in
        ``simulate_paths_with_targets``). Default: unsupported."""
        raise BackendUnavailableError(f"sensing is not supported by the {self.name} backend")

    def segment_los(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        starts: "np.ndarray",
        ends: "np.ndarray",
    ) -> tuple[Optional["np.ndarray"], list[str]]:
        """Bool [N]: True where segment starts[i] -> ends[i] is unobstructed by
        the static scene (actor meshes ignored). None = no occlusion model:
        every segment counts as line-of-sight."""
        return None, [
            f"{self.name} backend has no geometry occlusion: every leg counts as "
            "line-of-sight (use the sionna backend for building blockage)"
        ]
