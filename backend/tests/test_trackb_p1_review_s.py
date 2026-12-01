"""Review-fix regressions for owner S (solver backends, RF compiler, run
services) of the v0.1.17 (Track B P1) review: #33 render / thickness notes,
#32(a) canonical path order, #34 engine-worker honesty.

Everything here runs on the mock backend or without a solve, except the
render test, which needs Mitsuba (skipped without it, like test_render.py).
"""

import json
import random
import xml.etree.ElementTree as ET
from pathlib import Path
from types import SimpleNamespace

import pytest
import trimesh

from seam_studio.schemas.actors import ScenarioSimulateRequest
from seam_studio.schemas.devices import Device
from seam_studio.schemas.materials import RFMaterialLibrary
from seam_studio.schemas.results import PathInteraction, RayPath
from seam_studio.schemas.scene import Actor, MeshRef, Prim, RFBinding, Scene
from seam_studio.schemas.sensing import ISACRequest, SensingSimulateRequest
from seam_studio.schemas.sensors import SensorFrame, SensorFramePose, SensorManifest
from seam_studio.schemas.simulation import PlaybackBuildRequest, SimulationConfig
from seam_studio.services import rf_compiler
from seam_studio.services.isac import plan_isac_roles, run_isac
from seam_studio.services.playback import build_playback
from seam_studio.services.project_store import load_default_library
from seam_studio.services.scenario import run_scenario
from seam_studio.services.sensing import run_sensing, select_targets
from seam_studio.services.simulation_backends import sionna_backend
from seam_studio.services.simulation_backends.base import (
    collapse_thickness_notes,
    null_thickness_note,
    repeats_thickness_note,
)
from seam_studio.services.simulation_backends.mock_backend import MockBackend
from seam_studio.services.simulation_backends.sionna_backend import (
    SionnaBackend,
    _canonical_path_order,
)

from .test_isac import _mock_scene as _isac_scene
from .test_sensing_track import MOCK_CFG, _trp_scene

NOTE_MARK = "has no thickness; solver default"


# ------------------------------------------------------------------ helpers


def _write_glb(project_dir: Path, meshes: list[str]) -> None:
    (project_dir / "visual").mkdir(parents=True, exist_ok=True)
    tm = trimesh.Scene()
    for i, name in enumerate(meshes):
        box = trimesh.creation.box(extents=(2.0, 2.0, 2.0))
        box.apply_translation((4.0 * i, 0.0, 1.0))
        tm.add_geometry(box, geom_name=name, node_name=name)
    (project_dir / "visual" / "scene.glb").write_bytes(tm.export(file_type="glb"))


def _prim(mesh: str, material: str) -> Prim:
    return Prim(
        id=f"/{mesh}", name=mesh, mesh_ref=MeshRef(mesh_name=mesh),
        rf=RFBinding(material_id=material, assignment_status="user_confirmed",
                     assignment_sources=["user"]),
    )


def _compiled(project_dir: Path, bindings: list[tuple[str, str]], *, actors=(),
              devices=(), library: RFMaterialLibrary | None = None) -> tuple[Scene, RFMaterialLibrary]:
    _write_glb(project_dir, [mesh for mesh, _ in bindings])
    scene = Scene(scene_id="review_s", prims=[_prim(m, mat) for m, mat in bindings],
                  actors=list(actors), devices=list(devices))
    lib = library or load_default_library()
    result = rf_compiler.compile_project(project_dir, scene, lib)
    assert result.ok, result.errors
    return scene, lib


class _FakeRadioMaterial:
    def __init__(self):
        self.relative_permittivity = 1.0
        self.conductivity = 0.0
        self.scattering_coefficient = 0.0
        self.xpd_coefficient = 0.0
        self.thickness = 0.1  # sionna.rt.constants.DEFAULT_THICKNESS


class _FakeRtScene:
    """The loaded radio materials of a compiled projection, named as Sionna
    names them (the bsdf ids of the XML)."""

    def __init__(self, xml_path: Path, xml_thickness: bool = True):
        root = ET.parse(xml_path).getroot()
        self.radio_materials = {}
        for b in root.findall("bsdf"):
            mat = _FakeRadioMaterial()
            t = b.find("float[@name='thickness']")
            if xml_thickness and t is not None:
                mat.thickness = float(t.get("value"))
            self.radio_materials[b.get("id")] = mat


# ------------------------------------------------- S-01 / S-02: render path


def _mitsuba_available() -> bool:
    try:
        import mitsuba  # noqa: F401
    except Exception:  # noqa: BLE001 - any failure means the render path is off
        return False
    return True


@pytest.mark.skipif(not _mitsuba_available(), reason="mitsuba not installed")
def test_freshly_compiled_itu_projection_renders_like_the_render_endpoint(tmp_path: Path):
    from seam_studio.schemas.render import RenderRequest
    from seam_studio.services import scene_render

    # Arrange: ITU slabs with a library thickness, a null-thickness ITU
    # material and a constant one, compiled by this compiler.
    proj = tmp_path / "render.seam"
    scene, lib = _compiled(proj, [("wall", "itu_concrete"), ("pane", "itu_glass"),
                                  ("roof", "metal"), ("road", "asphalt_custom")])
    request = RenderRequest(camera_position=[20.0, -20.0, 15.0], look_at=[6.0, 0.0, 1.0],
                            fov_deg=45.0, width=64, height=48, spp=4)

    # Act: the exact service call the POST /render route makes.
    png = scene_render.render_scene(proj, scene, lib, request)

    # Assert
    assert png.is_file() and png.read_bytes()[:8] == b"\x89PNG\r\n\x1a\n"


def test_static_itu_bsdfs_keep_their_thickness_in_a_form_sionna_reads(tmp_path: Path):
    """The XML still hands the slab thickness to an XML-only reader: an ITU
    bsdf (id mat-itu_*) with the itu type and the float, which Sionna's
    process_xml keeps and the render path neutralizes."""
    proj = tmp_path / "xml.seam"
    _compiled(proj, [("wall", "itu_concrete"), ("roof", "metal")])
    root = ET.parse(proj / "rf" / "generated_scene.xml").getroot()
    bsdfs = {b.get("id"): b for b in root.findall("bsdf")}

    concrete = bsdfs["mat-itu_concrete"]
    assert concrete.get("type") == "itu-radio-material"
    assert concrete.find("string[@name='type']").get("value") == "concrete"
    assert float(concrete.find("float[@name='thickness']").get("value")) == 0.3
    # Null thickness: no float, Sionna's default slab (v0.1.16 bsdf form).
    metal = bsdfs["mat-itu_metal"]
    assert metal.find("float[@name='thickness']") is None


def test_render_neutralizer_leaves_no_rf_property_in_a_compiled_projection(tmp_path: Path):
    """Without Mitsuba: after the render path's rewrite no bsdf of a freshly
    compiled projection still carries an RF-only float (Mitsuba rejects
    unreferenced properties)."""
    from seam_studio.services import scene_render

    proj = tmp_path / "neutral.seam"
    _compiled(proj, [("wall", "itu_concrete"), ("pane", "itu_glass"), ("roof", "metal")])
    raw = (proj / "rf" / "generated_scene.xml").read_text(encoding="utf-8")

    rewritten = scene_render._neutralize_radio_materials(raw)

    root = ET.fromstring(rewritten.encode("utf-8"))
    for b in root.iter("bsdf"):
        assert b.get("type") == "diffuse"
        assert [c.get("name") for c in b] == ["reflectance"], ET.tostring(b)


# --------------------------------------------- S-03: canonical paths order


def _path(rx: str, delay: float, gain: float, kinds: list[str], phase: float = 0.25) -> RayPath:
    pts = [[float(i), 1.0, 2.0] for i in range(len(kinds))]
    return RayPath(
        path_id="x", tx_id="tx", rx_id=rx, path_type="reflection" if kinds else "los",
        vertices=[[0.0, 0.0, 0.0], *pts, [9.0, 0.0, 0.0]],
        power_dbm=gain + 30.0, path_gain_db=gain, delay_ns=delay, phase_rad=phase,
        aod_deg=[0.0, 0.0], aoa_deg=[0.0, 0.0],
        interactions=[PathInteraction(type=k, prim_id="/w", point=p) for k, p in zip(kinds, pts)],
    )


def test_canonical_path_order_is_permutation_invariant_and_keeps_doppler_aligned():
    # Arrange: two links, ties on delay broken by gain and phase.
    rx_b = [_path("rx_b", 900.0, -120.0, ["reflection"]),
            _path("rx_b", 900.0, -125.0, ["reflection"]),
            _path("rx_b", 900.0, -125.0, ["reflection"], phase=-1.0),
            _path("rx_b", 300.0, -100.0, [])]
    rx_a = [_path("rx_a", 500.0, -110.0, ["reflection"]), _path("rx_a", 400.0, -115.0, [])]
    doppler = {id(p): float(i) for i, p in enumerate(rx_b + rx_a)}

    def run(order):
        return _canonical_path_order(order, [doppler[id(p)] for p in order])

    ref_paths, ref_dop = run(rx_b + rx_a)

    # Assert: block order kept, sorted inside, renumbered, Doppler permuted.
    assert [p.rx_id for p in ref_paths] == ["rx_b"] * 4 + ["rx_a"] * 2
    assert [p.path_id for p in ref_paths] == [f"path_{n:04d}" for n in range(1, 7)]
    assert [p.delay_ns for p in ref_paths] == [300.0, 900.0, 900.0, 900.0, 400.0, 500.0]
    assert [(p.path_gain_db, p.phase_rad) for p in ref_paths[1:4]] == [
        (-125.0, -1.0), (-125.0, 0.25), (-120.0, 0.25)]
    assert ref_dop == [3.0, 2.0, 1.0, 0.0, 5.0, 4.0]
    rng = random.Random(3)
    for _ in range(20):
        b, a = rx_b[:], rx_a[:]
        rng.shuffle(b)
        rng.shuffle(a)
        got, dop = run(b + a)
        assert [p.model_dump() for p in got] == [p.model_dump() for p in ref_paths]
        assert dop == ref_dop
    # The inputs are not mutated (ids stay as given).
    assert {p.path_id for p in rx_b + rx_a} == {"x"}


def test_canonical_path_order_without_doppler():
    paths = [_path("rx", 2.0, -1.0, []), _path("rx", 1.0, -1.0, [])]
    got, dop = _canonical_path_order(paths, None)
    assert [p.delay_ns for p in got] == [1.0, 2.0] and dop is None


# ------------------------------- S-04..S-08, S-18: one null-thickness note


class _NoteBackend(MockBackend):
    """The mock, plus the #33 note each Sionna solve kind emits: every
    paths, echo and beamforming solve runs SionnaBackend._apply_custom_materials
    on the compiled projection of ``project_dir``."""

    def __init__(self, project_dir: Path):
        self.project_dir = project_dir
        self.rt_scene = _FakeRtScene(project_dir / "rf" / "generated_scene.xml")

    def _note(self, result):
        SionnaBackend._apply_custom_materials(self.project_dir, self.rt_scene, result.warnings)
        return result

    def simulate_paths(self, *args, **kwargs):
        return self._note(super().simulate_paths(*args, **kwargs))

    def simulate_sensing(self, *args, **kwargs):
        return self._note(super().simulate_sensing(*args, **kwargs))

    def simulate_beamforming(self, *args, **kwargs):
        return self._note(super().simulate_beamforming(*args, **kwargs))


@pytest.fixture()
def note_project(tmp_path: Path) -> Path:
    proj = tmp_path / "note.seam"
    _compiled(proj, [("ground", "ground"), ("roof", "metal"), ("wall", "itu_concrete")])
    return proj


def _notes(warnings: list[str]) -> list[str]:
    return [w for w in warnings if NOTE_MARK in w]


def test_note_text_comes_from_the_backend_once_per_solve(note_project: Path):
    backend = _NoteBackend(note_project)
    paths = backend.simulate_paths(Path("."), _trp_scene(), load_default_library(),
                                   SimulationConfig(**MOCK_CFG))
    assert _notes(paths.warnings) == [null_thickness_note(["ground", "metal"])]


def test_single_sensing_with_comm_paths_reports_the_note_once(note_project: Path):
    scene = _trp_scene()
    result = run_sensing(_NoteBackend(note_project), Path("."), scene, load_default_library(),
                         SimulationConfig(**MOCK_CFG),
                         SensingSimulateRequest(include_comm_paths=True),
                         select_targets(scene, None))
    assert len(_notes(result.warnings)) == 1


def test_isac_reports_the_note_once(note_project: Path):
    scene = _isac_scene()
    req = ISACRequest()
    plan = plan_isac_roles(scene, req.tx_ids, req.ue_rx_ids, req.sensing_rx_ids)
    result = run_isac(_NoteBackend(note_project), Path("."), scene, load_default_library(),
                      SimulationConfig(**MOCK_CFG), req, plan, select_targets(scene, None))
    assert len(_notes(result.warnings)) == 1


@pytest.mark.parametrize("sensing", [
    {"include_comm_paths": True},
    {"include_comm_paths": True, "background": {"mode": "both"}},
    {"background": {"mode": "both"}},
    {},
])
def test_scenario_reports_the_note_once(note_project: Path, sensing: dict):
    request = ScenarioSimulateRequest(
        num_frames=3, dt_s=0.5, include_paths=False,
        sensing={"enabled": True, "cpi_pulses": 4096, **sensing},
    )
    result = run_scenario(_NoteBackend(note_project), Path("."), _trp_scene(),
                          load_default_library(), SimulationConfig(**MOCK_CFG), request)
    assert len(_notes(result.warnings)) == 1, result.warnings


def test_playback_reports_the_note_once(note_project: Path):
    scene = Scene(scene_id="pb", devices=[
        Device(id="tx_001", kind="tx", position=[0.0, 0.0, 10.0], power_dbm=30.0),
        Device(id="rx_001", kind="rx", position=[20.0, 0.0, 1.5]),
    ])
    manifest = SensorManifest(entity_id="rx_001", frames=[
        SensorFrame(index=i, time_s=0.5 * i, pose=SensorFramePose(position=[20.0 + i, 0.0, 1.5]))
        for i in range(3)
    ])
    result = build_playback(_NoteBackend(note_project), Path("."), scene, load_default_library(),
                            SimulationConfig(id="default", backend="mock"),
                            PlaybackBuildRequest(), manifest)
    assert len(_notes(result.warnings)) == 1, result.warnings


class _SplitNoteBackend(_NoteBackend):
    """As on live Sionna: the echo solve hides the sensing targets' meshes, so
    its note leaves out a material only they use ("metal" here), while every
    paths solve of the same run names it."""

    def simulate_sensing(self, *args, **kwargs):
        result = MockBackend.simulate_sensing(self, *args, **kwargs)
        result.warnings.append(null_thickness_note(["ground"]))
        return result


def test_thickness_note_naming_a_subset_of_the_reported_materials_is_a_repeat():
    # Arrange
    reported = ["other", null_thickness_note(["ground", "metal"])]
    # Act / Assert
    assert repeats_thickness_note("sensing: " + null_thickness_note(["ground"]), reported)
    assert not repeats_thickness_note(null_thickness_note(["ground", "brick"]), reported)
    assert not repeats_thickness_note(null_thickness_note(["ground"]), ["other"])
    assert not repeats_thickness_note("sensing: other", reported)


def test_collapse_keeps_one_thickness_note_naming_every_material():
    # Arrange: the echo solve's shorter note first, then the comm solve's.
    warnings = ["a", null_thickness_note(["ground"]),
                "comm paths: " + null_thickness_note(["ground", "metal"]), "b",
                "background: " + null_thickness_note(["ground"])]
    # Act
    collapsed = collapse_thickness_notes(warnings)
    # Assert: one note, in the first note's place, naming the union.
    assert collapsed == ["a", null_thickness_note(["ground", "metal"]), "b"]
    assert collapse_thickness_notes(["a", "b"]) == ["a", "b"]
    assert warnings[1] == null_thickness_note(["ground"])  # input not mutated


def test_single_sensing_names_every_material_once_when_the_solves_disagree(note_project: Path):
    scene = _trp_scene()
    result = run_sensing(_SplitNoteBackend(note_project), Path("."), scene,
                         load_default_library(), SimulationConfig(**MOCK_CFG),
                         SensingSimulateRequest(include_comm_paths=True),
                         select_targets(scene, None))
    assert _notes(result.warnings) == [null_thickness_note(["ground", "metal"])]


def test_isac_names_every_material_once_when_the_solves_disagree(note_project: Path):
    scene = _isac_scene()
    req = ISACRequest()
    plan = plan_isac_roles(scene, req.tx_ids, req.ue_rx_ids, req.sensing_rx_ids)
    result = run_isac(_SplitNoteBackend(note_project), Path("."), scene, load_default_library(),
                      SimulationConfig(**MOCK_CFG), req, plan, select_targets(scene, None))
    assert _notes(result.warnings) == [null_thickness_note(["ground", "metal"])]


@pytest.mark.parametrize("sensing", [
    {"include_comm_paths": True},
    {"include_comm_paths": True, "background": {"mode": "both"}},
    {"background": {"mode": "both"}},
])
def test_scenario_names_every_material_once_when_the_solves_disagree(
        note_project: Path, sensing: dict):
    request = ScenarioSimulateRequest(
        num_frames=3, dt_s=0.5, include_paths=False,
        sensing={"enabled": True, "cpi_pulses": 4096, **sensing},
    )
    result = run_scenario(_SplitNoteBackend(note_project), Path("."), _trp_scene(),
                          load_default_library(), SimulationConfig(**MOCK_CFG), request)
    notes = _notes(result.warnings)
    assert len(notes) == 1, result.warnings
    assert notes[0].endswith(null_thickness_note(["ground", "metal"]))


# ------------------------------------------- S-14: actors and the engine path


def test_actor_on_a_null_thickness_material_is_named(tmp_path: Path):
    proj = tmp_path / "actor.seam"
    car = Actor(id="car_01", kind="car", position=[30.0, 5.0, 0.0], rf_material_id="metal")
    _compiled(proj, [("wall", "itu_concrete")], actors=[car])
    warnings: list[str] = []

    SionnaBackend._apply_custom_materials(
        proj, _FakeRtScene(proj / "rf" / "generated_scene.xml"), warnings)

    assert _notes(warnings) == [null_thickness_note(["metal"])]


# ------------------------------------- S-15 / S-16: shared ITU built-in


def _shared_concrete_library(thin_thickness) -> RFMaterialLibrary:
    lib = load_default_library()
    concrete = lib.get("itu_concrete")
    thin = concrete.model_copy(update={"id": "concrete_slab_thin", "thickness_m": thin_thickness})
    return RFMaterialLibrary(materials=[*lib.materials, thin])


@pytest.mark.parametrize("thin_thickness", [0.08, None])
def test_shared_itu_builtin_xml_and_solver_agree_on_thickness(tmp_path: Path, thin_thickness):
    proj = tmp_path / "shared.seam"
    _compiled(proj, [("slab", "concrete_slab_thin"), ("wall", "itu_concrete")],
              library=_shared_concrete_library(thin_thickness))
    xml_path = proj / "rf" / "generated_scene.xml"
    rt_scene = _FakeRtScene(xml_path)
    xml_value = rt_scene.radio_materials["mat-itu_concrete"].thickness
    warnings: list[str] = []

    SionnaBackend._apply_custom_materials(proj, rt_scene, warnings)

    # The solver keeps the slab the XML carries (an XML-only reader agrees).
    assert rt_scene.radio_materials["mat-itu_concrete"].thickness == xml_value
    clash = [w for w in warnings if "itu_concrete" in w and "thickness" in w and "sharing" in w]
    assert len(clash) == 1, warnings
    assert "scattering/XPD" not in clash[0]
    # No surface is reported as solving on the 0.1 m default when it does not.
    if xml_value != 0.1:
        assert not _notes(warnings), warnings


def test_shared_itu_scattering_clash_keeps_its_wording(tmp_path: Path):
    lib = load_default_library()
    concrete = lib.get("itu_concrete")
    rough = concrete.model_copy(update={"id": "concrete_rough", "scattering_coefficient": 0.6})
    lib = RFMaterialLibrary(materials=[*lib.materials, rough])
    proj = tmp_path / "rough.seam"
    _compiled(proj, [("a", "concrete_rough"), ("b", "itu_concrete")], library=lib)
    warnings: list[str] = []

    SionnaBackend._apply_custom_materials(
        proj, _FakeRtScene(proj / "rf" / "generated_scene.xml"), warnings)

    sx = [w for w in warnings if "disagree on scattering/XPD" in w]
    assert len(sx) == 1 and "thickness" not in sx[0]


# ------------------------------------------------- S-10: recompile reason


def test_compiler_stamp_recompile_names_the_compiler_not_the_materials(tmp_path: Path):
    proj = tmp_path / "stamp.seam"
    scene, lib = _compiled(proj, [("wall", "itu_concrete")])
    manifest_path = proj / "rf" / "compile_manifest.json"
    manifest = json.loads(manifest_path.read_text("utf-8"))
    manifest.pop("compiler_version")
    manifest_path.write_text(json.dumps(manifest), "utf-8")
    warnings: list[str] = []

    SionnaBackend()._ensure_projection(proj, scene, lib, warnings)

    assert rf_compiler.projection_stale_reason(proj, scene, lib) is None
    assert any("older SEAM compiler" in w for w in warnings), warnings
    assert not any("material assignments changed" in w for w in warnings)


def test_material_edit_recompile_keeps_the_v0116_message(tmp_path: Path):
    proj = tmp_path / "edit.seam"
    scene, lib = _compiled(proj, [("wall", "itu_concrete")])
    edited = scene.model_copy(deep=True)
    edited.prims[0].rf.material_id = "itu_brick"
    assert rf_compiler.projection_stale_reason(proj, edited, lib) == rf_compiler.STALE_BINDINGS
    warnings: list[str] = []

    SionnaBackend()._ensure_projection(proj, edited, lib, warnings)

    assert "rf projection was stale (material assignments changed); recompiled" in warnings


# --------------------------------- S-11..S-13, S-14: engine-worker honesty


def _engine_job_stub(monkeypatch, result: dict) -> list[dict]:
    from seam_studio.services import engines

    jobs: list[dict] = []
    engine = SimpleNamespace(id="alt", available=True, detail="")
    monkeypatch.setattr(engines, "get_engine", lambda _id, refresh=False: engine)

    def run(_engine, job, timeout_s=0):
        jobs.append(job)
        return result

    monkeypatch.setattr(engines, "run_paths_job", run)
    return jobs


def test_engine_solver_inputs_record_what_the_worker_applied(tmp_path: Path, monkeypatch):
    # Arrange: a moving TX, an actor authored away from its baked pose, a
    # worker that fell back to the default PathSolver.
    proj = tmp_path / "engine.seam"
    devices = [Device(id="tx_a", kind="tx", position=[0.0, 0.0, 10.0],
                      velocity_m_s=[10.0, 0.0, 0.0]),
               Device(id="rx_a", kind="rx", position=[20.0, 0.0, 1.5])]
    car = Actor(id="car_01", kind="car", position=[0.0, 0.0, 0.0], rf_material_id="metal")
    scene, lib = _compiled(proj, [("wall", "itu_concrete"), ("ground", "ground")],
                           actors=[car], devices=devices)
    moved = scene.model_copy(update={"actors": [car.model_copy(update={"position": [30.0, 5.0, 0.0]})]})
    worker_kwargs = {"max_depth": 3, "seed": 42, "samples_per_src": 1000}
    jobs = _engine_job_stub(monkeypatch, {
        "ok": True, "engine_version": "1.2.2", "paths": [],
        "warnings": ["engine worker: this sionna-rt PathSolver has no deterministic flag; "
                     "solved with its default"],
        "deterministic": False, "solver_kwargs": worker_kwargs,
    })
    config = SimulationConfig(backend="sionna", engine="alt", deterministic=True)

    # Act
    result = SionnaBackend().simulate_paths(proj, moved, lib, config)

    # Assert
    assert jobs and jobs[0]["deterministic"] is True
    blk = result.metadata["solver_inputs"]
    entry = blk["solvers"][0]
    assert entry["deterministic"] is False
    assert entry["kwargs"] == worker_kwargs
    tx = next(d for d in blk["devices"] if d["id"] == "tx_a")
    assert tx["velocity"] == [0.0, 0.0, 0.0]
    assert blk["actors"][0]["position"] == [0.0, 0.0, 0.0]  # the baked pose
    # S-14: the engine path names the null-thickness materials too.
    assert _notes(result.warnings) == [null_thickness_note(["ground", "metal"])]


def test_engine_solver_inputs_without_the_worker_report_fall_back_to_false(
    tmp_path: Path, monkeypatch
):
    proj = tmp_path / "engine_old.seam"
    devices = [Device(id="tx_a", kind="tx", position=[0.0, 0.0, 10.0]),
               Device(id="rx_a", kind="rx", position=[20.0, 0.0, 1.5])]
    scene, lib = _compiled(proj, [("wall", "itu_concrete")], devices=devices)
    _engine_job_stub(monkeypatch, {"ok": True, "engine_version": "x", "paths": [],
                                   "warnings": []})
    result = SionnaBackend().simulate_paths(
        proj, scene, lib, SimulationConfig(backend="sionna", engine="alt", deterministic=True))
    assert result.metadata["solver_inputs"]["solvers"][0]["deterministic"] is False


def test_worker_reports_the_solver_mode_it_built():
    from seam_studio.engine_workers.sionna_rt_worker import _path_solver

    class OldRt:
        class PathSolver:
            def __init__(self):
                pass

    class NewRt:
        class PathSolver:
            def __init__(self, deterministic: bool = False):
                self.deterministic = deterministic

    warnings: list[str] = []
    _solver, applied = _path_solver(OldRt, {"deterministic": True}, warnings)
    assert applied is False and "no deterministic flag" in warnings[0]
    solver, applied = _path_solver(NewRt, {"deterministic": True}, [])
    assert applied is True and solver.deterministic is True
    _solver, applied = _path_solver(NewRt, {}, [])
    assert applied is False


# ---------------------------------------------------- S-17: test honesty


def test_coverage_occlusion_records_its_solver_entry():
    from seam_studio.schemas.sensing import SensingCoverageRequest
    from seam_studio.services.sensing_coverage import run_sensing_coverage

    from .test_sensing_coverage import _HalfBlocked
    from .test_trackb_p1_solvers import SOLVER_KEYS

    scene = _trp_scene()
    cov = run_sensing_coverage(
        _HalfBlocked(), Path("."), scene, load_default_library(), SimulationConfig(**MOCK_CFG),
        SensingCoverageRequest(center_xy=[0.0, 0.0], size_xy=[100.0, 100.0], cell_size_m=25.0),
    )
    solvers = cov.metadata["solver_inputs"]["solvers"]
    assert [s["role"] for s in solvers] == ["coverage_los"]
    assert SOLVER_KEYS <= set(solvers[0])


def test_solver_inputs_frame_targets_match_the_frame_truth():
    from .test_trackb_p1_solvers import _scenario

    result = _scenario(num_frames=4)
    frames = result.metadata["solver_inputs"]["frames"]
    assert [f["frame_index"] for f in frames] == [0, 1, 2, 3]
    for entry in frames:
        truth = result.frames[entry["frame_index"]].sensing.estimates[0].position_true
        (target,) = entry["targets"]
        assert target["center"] == pytest.approx(truth, abs=1e-6)


def test_engine_path_records_actor_states_not_applied(tmp_path: Path, monkeypatch):
    proj = tmp_path / "engine_states.seam"
    devices = [Device(id="tx_a", kind="tx", position=[0.0, 0.0, 10.0]),
               Device(id="rx_a", kind="rx", position=[20.0, 0.0, 1.5])]
    car = Actor(id="car_01", kind="car", position=[0.0, 0.0, 0.0], rf_material_id="metal")
    scene, lib = _compiled(proj, [("wall", "itu_concrete")], actors=[car], devices=devices)
    _engine_job_stub(monkeypatch, {"ok": True, "engine_version": "x", "paths": [],
                                   "warnings": [], "deterministic": False, "solver_kwargs": {}})
    states = [SimpleNamespace(id="car_01", position=[9.0, 9.0, 0.0],
                              orientation_deg=[0.0, 0.0, 0.0])]
    result = SionnaBackend().simulate_paths(proj, scene, lib,
                                            SimulationConfig(backend="sionna", engine="alt"),
                                            actor_states=states)
    blk = result.metadata["solver_inputs"]
    assert blk["solvers"][0]["actor_states_applied"] is False
    assert blk["actors"][0]["position"] == [0.0, 0.0, 0.0]


def test_paths_order_gate_is_off_unless_deterministic(monkeypatch):
    """Non-deterministic solves keep the conversion order byte for byte."""
    paths = [_path("rx", 2.0, -1.0, []), _path("rx", 1.0, -1.0, [])]
    same, dop = sionna_backend._ordered_paths(paths, [1.0, 2.0], deterministic=False)
    assert same is paths and dop == [1.0, 2.0]
    ordered, dop = sionna_backend._ordered_paths(paths, [1.0, 2.0], deterministic=True)
    assert [p.delay_ns for p in ordered] == [1.0, 2.0] and dop == [2.0, 1.0]


# ------------------------------------------- review 2 (follow-up findings)


def _with_metal_copies(**thickness_by_id) -> RFMaterialLibrary:
    lib = load_default_library()
    metal = lib.get("metal")
    copies = [metal.model_copy(update={"id": mat_id, "thickness_m": t})
              for mat_id, t in thickness_by_id.items()]
    return RFMaterialLibrary(materials=[*lib.materials, *copies])


def _share_warning(warnings: list[str]) -> str:
    shared = [w for w in warnings if "share itu_name='itu_metal'" in w]
    assert len(shared) == 1, warnings
    return shared[0]


def _compile_warnings(project_dir: Path, bindings, *, actors=(), library) -> list[str]:
    _write_glb(project_dir, [mesh for mesh, _ in bindings])
    scene = Scene(scene_id="review_s2", prims=[_prim(m, mat) for m, mat in bindings],
                  actors=list(actors))
    result = rf_compiler.compile_project(project_dir, scene, library)
    assert result.ok, result.errors
    return result.warnings


def test_shared_thickness_sentence_ignores_an_actor_only_material(tmp_path: Path):
    # Arrange: the car (own bsdf) is on metal; the only static surface is on
    # a metal copy with 0.05 m, which the shared mat-itu_metal bsdf carries.
    car = Actor(id="car_1", kind="car", position=[30.0, 5.0, 0.0], rf_material_id="metal")
    lib = _with_metal_copies(steel_sheet=0.05)

    # Act
    warnings = _compile_warnings(tmp_path / "a.seam", [("roof", "steel_sheet")],
                                 actors=[car], library=lib)

    # Assert: no static surface solves on another material's thickness.
    assert "slab thickness differs" not in _share_warning(warnings)


def test_shared_thickness_sentence_names_the_first_static_group(tmp_path: Path):
    # Arrange: actor on metal, two static copies with different thicknesses.
    car = Actor(id="car_1", kind="car", position=[30.0, 5.0, 0.0], rf_material_id="metal")
    lib = _with_metal_copies(steel_sheet=0.05, tin_sheet=0.02)
    proj = tmp_path / "b.seam"

    # Act
    warning = _share_warning(_compile_warnings(
        proj, [("roof", "tin_sheet"), ("wall", "steel_sheet")], actors=[car], library=lib))

    # Assert: the sentence names the group the shared bsdf is written for.
    root = ET.parse(proj / "rf" / "generated_scene.xml").getroot()
    shared = next(b for b in root.findall("bsdf") if b.get("id") == "mat-itu_metal")
    assert float(shared.find("float[@name='thickness']").get("value")) == 0.05
    assert "first one's (steel_sheet;" in warning, warning
    assert "metal: none" not in warning, warning


def test_null_thickness_note_skips_actors_hidden_by_the_solve(tmp_path: Path):
    # Arrange: the sensing target uav_01 is the only metal object.
    uav = Actor(id="uav_01", kind="uav", position=[30.0, 5.0, 40.0], rf_material_id="metal")
    proj = tmp_path / "hidden.seam"
    _compiled(proj, [("wall", "itu_concrete")], actors=[uav])
    xml_path = proj / "rf" / "generated_scene.xml"
    hidden_warnings: list[str] = []
    shown_warnings: list[str] = []

    # Act
    SionnaBackend._apply_custom_materials(proj, _FakeRtScene(xml_path), hidden_warnings,
                                          hidden_actor_ids=["uav_01"])
    SionnaBackend._apply_custom_materials(proj, _FakeRtScene(xml_path), shown_warnings)

    # Assert
    assert _notes(hidden_warnings) == []
    assert _notes(shown_warnings) == [null_thickness_note(["metal"])]


def test_null_thickness_note_keeps_a_material_a_visible_actor_still_uses(tmp_path: Path):
    uav = Actor(id="uav_01", kind="uav", position=[30.0, 5.0, 40.0], rf_material_id="metal")
    car = Actor(id="car_01", kind="car", position=[10.0, 5.0, 0.0], rf_material_id="metal")
    proj = tmp_path / "both.seam"
    _compiled(proj, [("wall", "itu_concrete")], actors=[uav, car])
    warnings: list[str] = []

    SionnaBackend._apply_custom_materials(
        proj, _FakeRtScene(proj / "rf" / "generated_scene.xml"), warnings,
        hidden_actor_ids=["uav_01"])

    assert _notes(warnings) == [null_thickness_note(["metal"])]


def test_compiler_and_visual_stale_projection_does_not_claim_scene_unchanged(tmp_path: Path):
    # Arrange: a v0.1.16-style manifest (no compiler stamp) whose GLB was
    # rewritten out of band afterwards.
    proj = tmp_path / "both_stale.seam"
    scene, lib = _compiled(proj, [("wall", "itu_concrete")])
    manifest_path = proj / "rf" / "compile_manifest.json"
    manifest = json.loads(manifest_path.read_text("utf-8"))
    manifest.pop("compiler_version")
    manifest_path.write_text(json.dumps(manifest), "utf-8")
    _write_glb(proj, ["wall", "extra_mesh"])
    warnings: list[str] = []

    # Act
    reason = rf_compiler.projection_stale_reason(proj, scene, lib)
    SionnaBackend()._ensure_projection(proj, scene, lib, warnings)

    # Assert
    assert reason == rf_compiler.STALE_VISUAL
    assert not any("scene unchanged" in w for w in warnings), warnings


def test_render_neutralizer_keeps_override_and_actor_bsdfs_neutral_gray():
    from seam_studio.services import scene_render

    # Arrange: a shared static ITU slab, its override variant and an actor,
    # all carrying a color child the way the compiler writes them.
    def bsdf(bsdf_id: str, kind: str = "itu-radio-material") -> str:
        return (f'<bsdf type="{kind}" id="{bsdf_id}"><string name="type" value="concrete"/>'
                '<float name="thickness" value="0.3"/>'
                '<rgb name="color" value="0.1 0.2 0.3"/></bsdf>')

    raw = ("<scene>" + bsdf("mat-itu_concrete") + bsdf("mat-itu_concrete__ovr_ab12cd")
           + bsdf("mat-actor-car_01") + bsdf("mat-asphalt_custom", "radio-material")
           + "</scene>")

    # Act
    root = ET.fromstring(scene_render._neutralize_radio_materials(raw).encode("utf-8"))

    # Assert: only the shared static slab shows its color (v0.1.16 look).
    reflectance = {b.get("id"): b.find("rgb[@name='reflectance']").get("value")
                   for b in root.iter("bsdf")}
    assert {b.get("type") for b in root.iter("bsdf")} == {"diffuse"}
    assert reflectance == {
        "mat-itu_concrete": "0.1 0.2 0.3",
        "mat-itu_concrete__ovr_ab12cd": scene_render._NEUTRAL_REFLECTANCE,
        "mat-actor-car_01": scene_render._NEUTRAL_REFLECTANCE,
        "mat-asphalt_custom": scene_render._NEUTRAL_REFLECTANCE,
    }


def test_render_neutralizer_keeps_the_static_itu_preview_color(tmp_path: Path):
    from seam_studio.services import scene_render

    # Arrange
    proj = tmp_path / "color.seam"
    _, lib = _compiled(proj, [("wall", "itu_concrete"), ("pane", "itu_glass")])
    raw = (proj / "rf" / "generated_scene.xml").read_text(encoding="utf-8")

    # Act
    root = ET.fromstring(scene_render._neutralize_radio_materials(raw).encode("utf-8"))

    # Assert: as in v0.1.16, the still render shows each material's color.
    reflectance = {b.get("id"): b.find("rgb[@name='reflectance']").get("value")
                   for b in root.iter("bsdf")}
    assert reflectance["mat-itu_glass"] == rf_compiler._hex_to_rgb01(
        lib.get("itu_glass").preview_color)
    assert reflectance["mat-itu_concrete"] == rf_compiler._hex_to_rgb01(
        lib.get("itu_concrete").preview_color)
