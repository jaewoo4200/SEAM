"""Track B P1 group S on the real sionna-rt solvers (sionna-rt >= 2.2).

- #32(a): RCSSolver(deterministic=True) and the background / plain
  PathSolver(deterministic=True) repeat bit for bit.
- #17: rcs_seed_policy "fixed" (explicit) equals the default run bit for bit;
  "per_frame" decorrelates the TR 38.901 random RCS of a hovering target.
- #33: the static ITU groups load with the library slab thickness, and a
  single concrete slab reflects as the ITU-R P.2040 slab formula says.
- #34: an independent reference that reads only metadata["solver_inputs"]
  and the RF projection XML reproduces the LoS / specular echo and H0
  background paths (Delta tau < 0.1 ns, Delta P < 0.1 dB).

The reference functions here import sionna.rt, numpy and json only.
"""

import json
import math
from pathlib import Path

import numpy as np
import pytest
import trimesh

from seam_studio.schemas.actors import ScenarioSimulateRequest
from seam_studio.schemas.devices import Device
from seam_studio.schemas.materials import RFMaterial, RFMaterialLibrary
from seam_studio.schemas.scene import Actor, MeshRef, Prim, RFBinding, Scene
from seam_studio.schemas.simulation import SimulationConfig
from seam_studio.services.project_store import load_default_library
from seam_studio.services.scenario import run_scenario
from seam_studio.services.sensing_track import rcs_frame_seed
from seam_studio.services.simulation_backends import sionna_backend
from seam_studio.services.simulation_backends.sionna_backend import SionnaBackend

from .conftest import requires_sionna_rcs

pytestmark = requires_sionna_rcs

FREQ = 3.5e9
SEED = 7
SAMPLES = 200_000
TX = (0.0, 0.0, 10.0)
RX = (300.0, 0.0, 10.0)
TARGET = (75.0, 25.0, 8.5)  # on the TX -> wall leg of the y = 50 wall bounce
TARGET_SIZE = 3.0
_CODES = {"reflection": 1, "scattering": 2, "transmission": 4, "diffraction": 8, "sensing": 16}


def _library(scattering: float = 0.2) -> RFMaterialLibrary:
    lib = load_default_library()
    mats = []
    for m in lib.materials:
        if m.id == "itu_concrete":
            m = m.model_copy(update={"scattering_coefficient": scattering})
        mats.append(m)
    mats += [
        RFMaterial(id="p1_ground", display_name="ground", category="ground",
                   model="constant", relative_permittivity=5.0, conductivity_s_per_m=0.01,
                   thickness_m=1.0, scattering_coefficient=0.3),
        RFMaterial(id="p1_actor", display_name="actor", category="metal",
                   model="constant", relative_permittivity=1.0, conductivity_s_per_m=1e7,
                   scattering_coefficient=0.0),
    ]
    return RFMaterialLibrary(materials=mats)


def _write_glb(project_dir: Path, boxes: dict) -> None:
    (project_dir / "visual").mkdir(parents=True, exist_ok=True)
    (project_dir / "rf").mkdir(exist_ok=True)
    tm = trimesh.Scene()
    for name, (extents, center) in boxes.items():
        box = trimesh.creation.box(extents=extents)
        box.apply_translation(center)
        tm.add_geometry(box, geom_name=name, node_name=name)
    (project_dir / "visual" / "scene.glb").write_bytes(tm.export(file_type="glb"))


def _prim(pid: str, mesh: str, material: str) -> Prim:
    return Prim(
        id=pid, name=mesh, semantic_tags=["building"], mesh_ref=MeshRef(mesh_name=mesh),
        rf=RFBinding(material_id=material, assignment_status="user_confirmed",
                     assignment_sources=["user"]),
    )


@pytest.fixture()
def site(tmp_path: Path, monkeypatch) -> Path:
    """Constant ground slab + one ITU concrete building (y = 50 face)."""
    monkeypatch.setattr(sionna_backend, "_FULL_FLUSH_EVERY", 10**9)
    proj = tmp_path / "p1_site.seam"
    _write_glb(proj, {
        "ground": ((500.0, 300.0, 0.2), (150.0, 0.0, -0.1)),
        "building": ((20.0, 20.0, 30.0), (150.0, 60.0, 15.0)),
    })
    return proj


def _site_scene(target=TARGET, sensing=None) -> Scene:
    return Scene(
        scene_id="p1_site",
        prims=[_prim("/ground", "ground", "p1_ground"),
               _prim("/building", "building", "itu_concrete")],
        devices=[Device(id="tx_a", kind="tx", position=list(TX), power_dbm=43.0),
                 Device(id="rx_b", kind="rx", position=list(RX))],
        actors=[Actor(
            id="tgt_01", kind="custom", position=list(target),
            shape={"size_m": [TARGET_SIZE] * 3}, rf_material_id="p1_actor",
            sensing=sensing or {"model": "constant", "rcs_dbsm": 0.0},
        )],
    )


def _config(**kw) -> SimulationConfig:
    base = dict(backend="sionna", frequency_hz=FREQ, bandwidth_hz=2e7, max_depth=2,
                reflection=True, num_samples=SAMPLES, seed=SEED)
    return SimulationConfig(**{**base, **kw})


def _scenario(project: Path, scene: Scene, sensing: dict, *, num_frames: int = 2,
              library=None, config=None):
    request = ScenarioSimulateRequest(
        num_frames=num_frames, dt_s=0.5, include_paths=False,
        sensing={"enabled": True, "cpi_pulses": 4096, "samples_per_sp": 100_000, **sensing},
    )
    return run_scenario(SionnaBackend(), project, scene, library or _library(),
                        config or _config(), request)


def _echo_rows(paths):
    """Order-free exact rows of the echo paths (path ids aside)."""
    return sorted(
        json.dumps(p.model_dump(mode="json", exclude={"path_id"}), sort_keys=True)
        for p in paths
    )


# ----------------------------------------------------------- #32(a), #17


DETERMINISTIC = {
    "rcs_solver": {"deterministic": True},
    "background": {"mode": "h0_removed", "deterministic": True, "store": "h0",
                   "max_paths_per_link": None},
}


def test_deterministic_rcs_and_background_repeat_bit_identically(site: Path):
    first = _scenario(site, _site_scene(), DETERMINISTIC)
    second = _scenario(site, _site_scene(), DETERMINISTIC)
    assert not [w for w in first.warnings if "failed" in w], first.warnings
    for a, b in zip(first.frames, second.frames):
        assert a.sensing.echoes and _echo_rows(a.sensing.echoes) == _echo_rows(b.sensing.echoes)
        assert [p.power_dbm for p in sorted(a.sensing.echoes, key=lambda p: p.delay_ns)] == [
            p.power_dbm for p in sorted(b.sensing.echoes, key=lambda p: p.delay_ns)
        ]
    h0a = first.frames[0].sensing.background_h0
    h0b = second.frames[0].sensing.background_h0
    assert h0a and [p.model_dump(mode="json") for p in h0a] == [
        p.model_dump(mode="json") for p in h0b
    ]
    solvers = first.metadata["solver_inputs"]["solvers"]
    by_role = {s["role"]: s for s in solvers}
    assert by_role["echo"]["name"] == "RCSSolver" and by_role["echo"]["deterministic"] is True
    assert by_role["background_h0"]["deterministic"] is True
    assert by_role["paths"]["deterministic"] is False  # config.deterministic default
    assert first.metadata["sensing"]["options"]["rcs_solver"] == {"deterministic": True}

    # #17: with every solver deterministic an explicit "fixed" is the
    # default run, bit for bit (solve_s timings aside).
    cfg = _config(deterministic=True)
    default = _scenario(site, _site_scene(), DETERMINISTIC, config=cfg)
    fixed = _scenario(site, _site_scene(), {**DETERMINISTIC, "rcs_seed_policy": "fixed"},
                      config=cfg)
    assert _frames_without_timing(fixed) == _frames_without_timing(default)
    assert "rcs_seed_policy" not in fixed.metadata["sensing"]
    assert all(f.sensing.rcs_seed is None for f in fixed.frames)
    paths_entry = {s["role"]: s for s in default.metadata["solver_inputs"]["solvers"]}["paths"]
    assert paths_entry["deterministic"] is True


def _frames_without_timing(result) -> list:
    frames = result.model_dump(mode="json")["frames"]
    for f in frames:
        meta = f["sensing"].get("background_meta") or {}
        for hyp in ("h0", "h1"):
            if meta.get(hyp):
                meta[hyp].pop("solve_s")
    return frames


def test_single_sensing_records_the_echo_model_and_repeats(site: Path):
    from seam_studio.schemas.sensing import SensingSimulateRequest
    from seam_studio.services.sensing import ECHO_MODEL_SIONNA, run_sensing, select_targets

    scene = _site_scene()
    request = SensingSimulateRequest(samples_per_sp=100_000, include_comm_paths=True,
                                     rcs_solver={"deterministic": True})
    runs = [
        run_sensing(SionnaBackend(), site, scene, _library(), _config(deterministic=True),
                    request, select_targets(scene, None))
        for _ in range(2)
    ]
    meta = runs[0].metadata
    assert meta["echo_model"] == ECHO_MODEL_SIONNA
    assert meta["rcs_solver"] == {"deterministic": True}
    assert meta["path_solver"] == {"deterministic": True}
    assert meta["sensing_request"]["rcs_solver"] == {"deterministic": True}
    assert [s["role"] for s in meta["solver_inputs"]["solvers"]] == ["echo", "comm_with_targets"]
    assert all(s["deterministic"] for s in meta["solver_inputs"]["solvers"])
    echoes = [p for p in runs[0].paths if p.target_id is not None]
    assert echoes and runs[0].paths == runs[1].paths  # path ids and order included


def test_deterministic_path_solver_repeats_bit_identically(site: Path):
    scene, library = _site_scene(), _library()
    cfg = _config(scattering=True, deterministic=True)
    runs = [SionnaBackend().simulate_paths(site, scene, library, cfg) for _ in range(3)]
    assert any(p.path_type == "scattering" for p in runs[0].paths)
    # Far more paths per link than a GPU warp: Sionna's per-link index order
    # (dr.scatter_inc) is run-dependent there, so this exercises the sort.
    assert len(runs[0].paths) > 1000
    # Canonical order (review S-03): order and path_id included.
    for other in runs[1:]:
        assert [p.model_dump(mode="json") for p in other.paths] == [
            p.model_dump(mode="json") for p in runs[0].paths
        ]
        assert other.metadata.get("doppler_hz") == runs[0].metadata.get("doppler_hz")
    entry = runs[0].metadata["solver_inputs"]["solvers"][0]
    assert entry["name"] == "PathSolver" and entry["deterministic"] is True
    assert entry["kwargs"]["diffuse_reflection"] is True and entry["kwargs"]["seed"] == SEED


def _hover_scene(sensing: dict) -> Scene:
    return Scene(
        scene_id="p1_hover",
        prims=[_prim("/ground", "ground", "p1_ground")],
        devices=[Device(id="tx_a", kind="tx", position=[0.0, 0.0, 10.0], power_dbm=43.0),
                 Device(id="rx_a", kind="rx", position=[0.5, 0.0, 10.0])],
        actors=[Actor(id="uav_01", kind="uav", position=[40.0, 30.0, 60.0], sensing=sensing)],
    )


def _direct_echo_db(frame) -> float:
    direct = [p for p in frame.sensing.echoes
              if [i.type for i in p.interactions] == ["sensing"]]
    return max(p.power_dbm for p in direct)


def test_hovering_target_rcs_decorrelates_per_frame(tmp_path: Path, monkeypatch):
    """N = 30 frames of a hovering TR 38.901 UAV with random components:
    per_frame -> lag-1 correlation of the direct-echo power |r| < 3 / sqrt(N)
    and the seeds recorded; fixed -> the same RCS every frame."""
    monkeypatch.setattr(sionna_backend, "_FULL_FLUSH_EVERY", 10**9)
    proj = tmp_path / "p1_hover.seam"
    _write_glb(proj, {"ground": ((300.0, 300.0, 0.2), (0.0, 0.0, -0.1))})
    scene = _hover_scene({"model": "tr38901", "random_components": True})
    n = 30
    common = {"rcs_solver": {"deterministic": True}, "samples_per_sp": 20_000,
              "mti_min_doppler_hz": 0.0, "threshold_db": -30.0}
    cfg = _config(max_depth=1, num_samples=20_000)
    per = _scenario(proj, scene, {**common, "rcs_seed_policy": "per_frame"},
                    num_frames=n, config=cfg)
    fixed = _scenario(proj, scene, common, num_frames=n, config=cfg)

    seeds = [f.sensing.rcs_seed for f in per.frames]
    assert seeds == [rcs_frame_seed(SEED, i) for i in range(n)]
    assert len(set(seeds)) == n and max(seeds) >= 2**31  # uint32 seeds reach the solver
    meta = per.metadata["sensing"]["rcs_seed_policy"]
    assert meta["policy"] == "per_frame" and meta["base_seed"] == SEED

    x = np.array([_direct_echo_db(f) for f in per.frames])
    r = float(np.corrcoef(x[:-1], x[1:])[0, 1])
    print(f"per_frame: lag-1 r = {r:.4f} (bound {3 / math.sqrt(n):.4f}), "
          f"echo power std {x.std():.3f} dB")
    assert abs(r) < 3.0 / math.sqrt(n)
    assert x.std() > 0.5  # the draws really vary

    y = [_direct_echo_db(f) for f in fixed.frames]
    assert len(set(y)) == 1, y  # the same draw every frame
    assert all(f.sensing.rcs_seed is None for f in fixed.frames)


# ------------------------------------------------------------------- #33


def _material(rt_scene, name: str):
    mats = rt_scene.radio_materials
    return mats.get(name) or mats.get(f"mat-{name}")


def _f(v) -> float:
    return float(np.asarray(v).reshape(-1)[0])


def test_itu_thickness_loads_from_the_xml_and_the_manifest(tmp_path: Path):
    from sionna.rt import load_scene

    proj = tmp_path / "p1_thick.seam"
    _write_glb(proj, {
        "wall": ((10.0, 0.3, 5.0), (0.0, 10.0, 2.5)),
        "window": ((2.0, 0.02, 2.0), (0.0, -10.0, 2.0)),
        "roof": ((10.0, 10.0, 0.1), (20.0, 0.0, 6.0)),
    })
    scene = Scene(
        scene_id="p1_thick",
        prims=[_prim("/wall", "wall", "itu_concrete"), _prim("/window", "window", "itu_glass"),
               _prim("/roof", "roof", "metal")],
        devices=[Device(id="tx_a", kind="tx", position=[0.0, 0.0, 2.0]),
                 Device(id="rx_a", kind="rx", position=[5.0, 0.0, 2.0])],
    )
    result = SionnaBackend().simulate_paths(
        proj, scene, load_default_library(), _config(frequency_hz=FREQ, max_depth=1)
    )
    # Null library thickness: Sionna's default, named once in the warnings.
    assert "rf: material metal has no thickness; solver default 0.1 m used" in result.warnings
    applied = result.metadata["solver_inputs"]["radio_materials"]
    assert applied["itu_concrete"]["thickness_m"] == pytest.approx(0.30, rel=1e-6)
    assert applied["itu_glass"]["thickness_m"] == pytest.approx(0.012, rel=1e-6)
    assert applied["itu_metal"]["thickness_m"] == pytest.approx(0.1, rel=1e-6)

    # An XML-only reader (no manifest overlay) loads the same thickness.
    rt_scene = load_scene(str(proj / "rf" / "generated_scene.xml"))
    assert _f(_material(rt_scene, "itu_concrete").thickness) == pytest.approx(0.30, rel=1e-6)
    assert _f(_material(rt_scene, "itu_glass").thickness) == pytest.approx(0.012, rel=1e-6)
    assert _f(_material(rt_scene, "itu_metal").thickness) == pytest.approx(0.1, rel=1e-6)

    # The still-render path loads the same XML with plain Mitsuba (review S-01).
    from seam_studio.services import scene_render

    mi = scene_render._import_mitsuba()
    assert scene_render._load_geometry(mi, proj / "rf" / "generated_scene.xml") is not None


def _p2040_slab_db(f_hz, eps_r, sigma, d_m, cos_theta):
    """|R_TE|^2, |R_TM|^2 [dB] of a single slab in vacuum, ITU-R P.2040-4
    eqs. (43a)/(44) with the simplified Fresnel coefficients (37)."""
    eps0 = 8.8541878128e-12
    lam = 299_792_458.0 / f_hz
    eta = eps_r - 1j * sigma / (2 * math.pi * f_hz * eps0)
    s2 = 1.0 - cos_theta**2
    a = np.sqrt(eta - s2)
    r_te = (cos_theta - a) / (cos_theta + a)
    r_tm = (eta * cos_theta - a) / (eta * cos_theta + a)
    e2 = np.exp(-2j * (2 * math.pi * d_m / lam) * a)
    big_te = r_te * (1 - e2) / (1 - r_te**2 * e2)
    big_tm = r_tm * (1 - e2) / (1 - r_tm**2 * e2)
    return 20 * math.log10(abs(big_te)), 20 * math.log10(abs(big_tm))


def test_concrete_slab_reflection_matches_the_p2040_slab_model(tmp_path: Path):
    """3.5 GHz, near-normal incidence (1.4 deg) on a horizontal itu_concrete
    slab: the specular path gain over free space is |R_slab(0.30 m)|^2
    within 0.1 dB (scattering coefficient 0 isolates the slab formula; V
    polarization in the x-z incidence plane is TM)."""
    proj = tmp_path / "p1_slab.seam"
    _write_glb(proj, {"slab": ((200.0, 200.0, 0.3), (0.0, 0.0, -0.15))})
    scene = Scene(
        scene_id="p1_slab",
        prims=[_prim("/slab", "slab", "itu_concrete")],
        devices=[Device(id="tx_a", kind="tx", position=[-0.5, 0.0, 20.0], power_dbm=30.0),
                 Device(id="rx_a", kind="rx", position=[0.5, 0.0, 20.0])],
    )
    result = SionnaBackend().simulate_paths(
        proj, scene, _library(scattering=0.0),
        _config(max_depth=1, deterministic=True, num_samples=200_000),
    )
    refl = [p for p in result.paths if p.path_type == "reflection"]
    assert len(refl) == 1, result.paths
    lam = 299_792_458.0 / FREQ
    length = refl[0].delay_ns * 1e-9 * 299_792_458.0
    seam_db = refl[0].path_gain_db - 20 * math.log10(lam / (4 * math.pi * length))
    mat = result.metadata["solver_inputs"]["radio_materials"]["itu_concrete"]
    cos_theta = 20.0 / math.hypot(20.0, 0.5)
    te, tm = _p2040_slab_db(FREQ, mat["eps_r"], mat["sigma"], 0.30, cos_theta)
    te_01, tm_01 = _p2040_slab_db(FREQ, mat["eps_r"], mat["sigma"], 0.10, cos_theta)
    print(f"slab |R|^2: SEAM {seam_db:.4f} dB, P.2040 TM {tm:.4f} / TE {te:.4f} dB "
          f"(0.1 m slab: {tm_01:.4f} dB), SEAM - TM {seam_db - tm:+.2e} dB")
    assert mat["eps_r"] == pytest.approx(5.24, rel=1e-6)  # ITU concrete a f^b, b = 0
    assert mat["sigma"] == pytest.approx(0.0462 * 3.5**0.7822, rel=1e-6)
    assert abs(seam_db - tm) < 0.1
    # The default 0.1 m slab is distinguishable at this tolerance.
    assert abs(tm_01 - tm) > 0.3


# ------------------------------------------------------------------- #34


def _reference_scene(xml_path: Path, inputs: dict, solver: dict):
    """A fresh sionna scene built from the XML and solver_inputs only."""
    from sionna.rt import PlanarArray, Receiver, Transmitter, load_scene

    scene = load_scene(str(xml_path))
    scene.frequency = inputs["frequency_hz"]
    for side in ("tx", "rx"):
        a = inputs["arrays"][side]
        array = PlanarArray(
            num_rows=a["num_rows"], num_cols=a["num_cols"],
            vertical_spacing=a["vertical_spacing"],
            horizontal_spacing=a["horizontal_spacing"],
            pattern=a["pattern"], polarization=a["polarization"],
        )
        setattr(scene, f"{side}_array", array)
    for d in inputs["devices"]:
        common = dict(
            name=d["id"], position=d["position"],
            orientation=[math.radians(v) for v in d["orientation"]], velocity=d["velocity"],
        )
        if d["kind"] == "tx":
            scene.add(Transmitter(power_dbm=d["power_dbm"], **common))
        else:
            scene.add(Receiver(**common))
    for name, vals in inputs["radio_materials"].items():
        mat = scene.radio_materials[name]
        mat.relative_permittivity = vals["eps_r"]
        mat.conductivity = vals["sigma"]
        mat.scattering_coefficient = vals["scattering_coefficient"]
        mat.xpd_coefficient = vals["xpd_coefficient"]
        mat.thickness = vals["thickness_m"]
    hidden = solver["hidden_actors"]
    remove = [obj for name, obj in scene.objects.items()
              if any(name in (f"shape-actor-{h}", f"actor-{h}") for h in hidden)]
    assert len(remove) == len(hidden), (hidden, list(scene.objects))
    return scene, remove


def _ref_rows(paths):
    a_re, a_im = (np.asarray(x.numpy()) for x in paths.a)
    a = (a_re + 1j * a_im)[0, 0, 0, 0, :]
    tau = np.asarray(paths.tau.numpy())[0, 0, :]
    valid = np.asarray(paths.valid.numpy())[0, 0, :]
    inter = np.asarray(paths.interactions.numpy())[:, 0, 0, :]
    verts = np.asarray(paths.vertices.numpy())[:, 0, 0, :, :]
    out = []
    for p in range(tau.shape[0]):
        if not valid[p] or tau[p] < 0 or abs(a[p]) <= 0:
            continue
        codes = [int(c) for c in inter[:, p] if int(c) != 0]
        pts = [verts[d, p] for d in range(len(codes))]
        out.append((codes, pts, float(tau[p]), 20 * math.log10(abs(a[p]))))
    return out


def _reference_background(xml_path: Path, inputs: dict, solver: dict):
    from sionna.rt import PathSolver

    scene, remove = _reference_scene(xml_path, inputs, solver)
    if remove:
        scene.edit(remove=remove)
    paths = PathSolver(deterministic=solver["deterministic"])(scene, **solver["kwargs"])
    return _ref_rows(paths)


def _reference_echo(xml_path: Path, inputs: dict, solver: dict):
    from sionna.rt.rcs import ConstantRCSSensingTarget, RCSSolver

    scene, remove = _reference_scene(xml_path, inputs, solver)
    add = []
    for t in inputs["targets"]:
        rcs = t["rcs_model"]
        assert rcs["model"] == "constant"
        length, width, height = t["size"]
        add.append(ConstantRCSSensingTarget(
            name=f"ref-{t['id']}", sigma=10 ** (rcs["rcs_dbsm"] / 10), xpr_db=rcs["xpr_db"],
            length=length, width=width, height=height, position=t["center"],
            orientation=[math.radians(v) for v in t["orientation"]], velocity=t["velocity"],
        ))
    scene.edit(add=add, remove=remove or None)
    paths = RCSSolver(deterministic=solver["deterministic"])(scene, **solver["kwargs"])
    return _ref_rows(paths)


def _seam_rows(paths):
    return [
        ([_CODES[i.type] for i in p.interactions], [np.asarray(i.point) for i in p.interactions],
         p.delay_ns * 1e-9, p.path_gain_db)
        for p in paths
    ]


def _match(seam, ref):
    """One-to-one: same interaction sequence, vertices < 1 cm apart, then
    Delta tau < 0.1 ns and Delta P < 0.1 dB; nothing left on either side."""
    left = list(range(len(ref)))
    worst = (0.0, 0.0)
    for codes, pts, tau, gain in seam:
        best, best_d = None, math.inf
        for j in left:
            if ref[j][0] != codes:
                continue
            d = max((float(np.linalg.norm(a - b)) for a, b in zip(pts, ref[j][1])), default=0.0)
            if d < best_d:
                best, best_d = j, d
        assert best is not None and best_d < 0.01, (codes, best_d)
        left.remove(best)
        d_tau, d_db = abs(tau - ref[best][2]), abs(gain - ref[best][3])
        assert d_tau < 0.1e-9 and d_db < 0.1, (codes, d_tau, d_db)
        worst = (max(worst[0], d_tau), max(worst[1], d_db))
    assert not left, [ref[j][0] for j in left]
    return worst


def test_solver_inputs_reproduce_the_echo_and_the_h0_background(site: Path):
    result = _scenario(
        site, _site_scene(),
        {**DETERMINISTIC,
         "background": {**DETERMINISTIC["background"], "diffuse_reflection": False}},
        num_frames=1,
    )
    assert not [w for w in result.warnings if "failed" in w], result.warnings
    from seam_studio.services.sensing import ECHO_MODEL_SIONNA

    assert result.metadata["sensing"]["echo_model"] == ECHO_MODEL_SIONNA
    # Only what a stored result carries: the JSON metadata and the XML.
    inputs = json.loads(json.dumps(result.metadata["solver_inputs"]))
    xml_path = site / inputs["projection"]["xml_path"]
    import hashlib

    assert inputs["projection"]["xml_sha256"] == (
        "sha256:" + hashlib.sha256(xml_path.read_bytes()).hexdigest()
    )
    # The ITU wall's library scattering (0.2) lowers every specular bounce
    # off it by 10 log10(1 - S^2); only the manifest carries it.
    assert inputs["radio_materials"]["itu_concrete"]["scattering_coefficient"] == pytest.approx(0.2)
    by_role = {s["role"]: s for s in inputs["solvers"]}
    s = result.frames[0].sensing

    seam_echo = _seam_rows([p for p in s.echoes if p.target_id is not None])
    ref_echo = _reference_echo(xml_path, inputs, by_role["echo"])
    assert len(seam_echo) == len(ref_echo) > 1
    d_tau, d_db = _match(seam_echo, ref_echo)
    print(f"echo: {len(seam_echo)} paths, max |dtau| {d_tau * 1e9:.2e} ns, max |dP| {d_db:.2e} dB")

    seam_bg = _seam_rows(s.background_h0)
    ref_bg = _reference_background(xml_path, inputs, by_role["background_h0"])
    assert any(r[0] == [] for r in seam_bg) and any(r[0] == [1] for r in seam_bg)
    d_tau, d_db = _match(seam_bg, ref_bg)
    print(f"H0: {len(seam_bg)} paths, max |dtau| {d_tau * 1e9:.2e} ns, max |dP| {d_db:.2e} dB")
