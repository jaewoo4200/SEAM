"""The Starter (1 TX · 1 RX) demo template and its seeding (UI overhaul, stage 5).

The Starter is the Sample Demo filtered to tx_001, rx_001, car_001 and the
``default`` config, with the six mesh prims the demo leaves unassigned given
library ITU materials. It is generated in code at call time; the Sample Demo
itself must not change in any byte (scene dump, provenance hashes, GLB).
Float solver outputs are never pinned here (CI runs on Linux): only counts,
ids and warning strings.
"""

import hashlib
import json
from pathlib import Path

from seam_studio.services import demo_project
from seam_studio.services.demo_project import (
    STARTER_ACTOR_IDS,
    STARTER_CAR_DT_S,
    STARTER_CONFIG_IDS,
    STARTER_DEVICE_IDS,
    STARTER_ENVIRONMENT,
    STARTER_ID,
    STARTER_MATERIALS,
    STARTER_NAME,
    build_scene,
    build_starter_scene,
    create_demo_project,
    create_starter_project,
    seed_default_starter_project,
    seed_starter_project,
    starter_seeding_allowed,
)
from seam_studio.services.project_store import ProjectStore, load_default_library

from .conftest import requires_sionna

COMPAT = Path(__file__).parent / "data" / "route_compat_base"
MOCK_CONFIG = {"id": "t", "name": "t", "backend": "mock", "frequency_hz": 28e9, "max_depth": 2}


def _tree_digest(root: Path) -> dict[str, str]:
    return {
        str(p.relative_to(root)).replace("\\", "/"): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(root.rglob("*"))
        if p.is_file()
    }


def _mesh_prims(scene):
    return [p for p in scene.prims if p.type == "mesh_primitive"]


# ------------------------------------------------------------------ the scene


def test_build_starter_scene_keeps_the_sample_demo_prims_and_filters_the_rest():
    demo = build_scene()
    starter = build_starter_scene()
    assert starter.scene_id == STARTER_ID and starter.name == STARTER_NAME
    assert [p.id for p in starter.prims] == [p.id for p in demo.prims]
    assert [p.mesh_ref for p in starter.prims] == [p.mesh_ref for p in demo.prims]
    assert [p.visual for p in starter.prims] == [p.visual for p in demo.prims]
    assert tuple(a.id for a in starter.actors) == STARTER_ACTOR_IDS == ("car_001",)
    assert tuple(c.id for c in starter.simulation_configs) == STARTER_CONFIG_IDS == ("default",)
    assert starter.simulation_configs[0] == demo.simulation_configs[0]
    # The car is the demo's car apart from its pace (see the car test below).
    car, demo_car = starter.actors[0], demo.actors[0]
    assert car.model_copy(update={"trajectory": None}) == demo_car.model_copy(update={"trajectory": None})
    assert car.trajectory.model_copy(update={"dt_s": demo_car.trajectory.dt_s}) == demo_car.trajectory
    assert starter.assets == demo.assets


def test_the_starter_car_drives_at_5_m_s_and_the_demo_car_keeps_30_m_s():
    # The demo car covers each 15 m leg in 0.5 s; fitted to a walking receiver
    # on the Motion card it jumped ~12 m per frame. The Starter's car takes 3 s
    # per leg; the Sample Demo is untouched.
    car = build_starter_scene().actors[0].trajectory
    assert STARTER_CAR_DT_S == 3.0
    assert car.dt_s == 3.0 and car.speed_m_s is None
    assert car.segment_lengths_m() == [15.0] * 4
    assert car.duration_s() == 12.0  # one pass, 60 m at 5 m/s
    demo_car = build_scene().actors[0].trajectory
    assert demo_car.dt_s == 0.5 and demo_car.speed_m_s is None
    assert demo_car.waypoints == car.waypoints and demo_car.loop is car.loop is True


def test_the_starter_is_an_outdoor_scene_and_the_sample_demo_stays_auto():
    # With tx_002 / tx_003 gone, the device and prim span is 19 m, under the
    # frontend's 25 m indoor threshold, so "auto" would give a street scene the
    # indoor presets (0.25 m radio-map cells, depth 5, refraction).
    assert STARTER_ENVIRONMENT == "outdoor"
    assert build_starter_scene().environment == "outdoor"
    assert build_scene().environment == "auto"


def test_starter_devices_are_tx_001_and_rx_001_in_that_order():
    starter = build_starter_scene()
    assert tuple(d.id for d in starter.devices) == STARTER_DEVICE_IDS == ("tx_001", "rx_001")
    assert [d.kind for d in starter.devices] == ["tx", "rx"]
    demo = {d.id: d for d in build_scene().devices}
    assert all(d == demo[d.id] for d in starter.devices)


def test_every_mesh_prim_of_the_starter_has_an_rf_material():
    starter = build_starter_scene()
    library = load_default_library()
    for prim in _mesh_prims(starter):
        assert prim.rf.material_id is not None, prim.id
        assert library.get(prim.rf.material_id) is not None, prim.id
    for prim_id, material_id in STARTER_MATERIALS.items():
        rf = next(p.rf for p in starter.prims if p.id == prim_id)
        assert rf.material_id == material_id
        assert rf.assignment_status == "user_confirmed"
        assert rf.assignment_sources == ["user"] and rf.confidence == 1.0
    # Ground and road keep the demo's bindings (the road stays a suggestion).
    demo = {p.id: p.rf for p in build_scene().prims}
    for prim in starter.prims:
        if prim.id not in STARTER_MATERIALS:
            assert prim.rf == demo[prim.id], prim.id


def test_starter_scene_round_trips_through_the_schema():
    from seam_studio.schemas import Scene

    dumped = build_starter_scene().model_dump_json(indent=2)
    assert Scene.model_validate_json(dumped).model_dump_json(indent=2) == dumped


def test_build_scene_is_unchanged():
    # Same recorded dump test_device_route_compat pins; re-asserted here after
    # the Starter was built, so a shared-object mutation would show.
    build_starter_scene()
    recorded = (COMPAT / "demo_template.json").read_text(encoding="utf-8")
    assert build_scene().model_dump_json(indent=2) == recorded


def test_the_sample_demo_bindings_are_unchanged_by_build_starter_scene():
    before = build_scene().model_dump_json(indent=2)
    build_starter_scene()
    build_starter_scene(scene_id="x", name="x")
    assert build_scene().model_dump_json(indent=2) == before
    assert sum(p.rf.material_id is not None for p in _mesh_prims(build_scene())) == 2


def test_build_starter_scene_names_only_existing_prims():
    prim_ids = {p.id for p in build_scene().prims}
    assert set(STARTER_MATERIALS) <= prim_ids
    assert set(STARTER_MATERIALS) == {
        p.id for p in _mesh_prims(build_scene()) if p.rf.material_id is None
    }


# --------------------------------------------------------------- the project


def test_create_demo_project_output_is_unchanged_by_the_scene_builder_keyword(tmp_path: Path):
    # The default keyword and an explicit build_scene produce the same bytes
    # (provenance carries a timestamp and is compared without it).
    a = create_demo_project(ProjectStore(roots=[tmp_path / "a"]))
    b = create_demo_project(ProjectStore(roots=[tmp_path / "b"]), scene_builder=build_scene)
    da, db = _tree_digest(a), _tree_digest(b)
    da.pop("provenance.json"), db.pop("provenance.json")
    assert da == db
    for d in (a, b):
        prov = json.loads((d / "provenance.json").read_text(encoding="utf-8"))
        assert prov["created_by"].endswith("(demo template)") and prov["events"] == []


def test_create_demo_project_writes_the_recorded_sample_demo_scene(tmp_path: Path):
    store = ProjectStore(roots=[tmp_path])
    create_demo_project(store)
    recorded = json.loads((COMPAT / "demo_template.json").read_text(encoding="utf-8"))
    saved = json.loads((tmp_path / "sample_demo.seam" / "scene.seam.json").read_text("utf-8"))
    saved.pop("revision", None)
    recorded.pop("revision", None)
    assert saved == recorded


def test_create_starter_project_materializes_the_starter(tmp_path: Path):
    store = ProjectStore(roots=[tmp_path])
    project_dir = create_starter_project(store)
    assert project_dir.name == "starter.seam"
    scene = store.load_scene(STARTER_ID)
    assert scene.name == STARTER_NAME
    assert [d.id for d in scene.devices] == ["tx_001", "rx_001"]
    glb = project_dir / "visual" / "scene.glb"
    assert glb.is_file() and glb.stat().st_size > 10_000
    object_map = json.loads((project_dir / "mapping" / "object_map.json").read_text("utf-8"))
    assert set(object_map) == {p.id for p in _mesh_prims(scene)}
    for prim_id, material_id in STARTER_MATERIALS.items():
        assert object_map[prim_id]["rf_material_id"] == material_id
    # Same GLB bytes as the Sample Demo: same geometry, generated the same way.
    demo_dir = create_demo_project(ProjectStore(roots=[tmp_path / "demo"]))
    assert glb.read_bytes() == (demo_dir / "visual" / "scene.glb").read_bytes()


def test_provenance_marks_the_starter_as_generated(tmp_path: Path):
    from seam_studio.services.scene_history import provenance_marks_generated

    project_dir = create_starter_project(ProjectStore(roots=[tmp_path]))
    prov = json.loads((project_dir / "provenance.json").read_text(encoding="utf-8"))
    assert prov["created_by"].endswith("(demo template)")
    assert provenance_marks_generated(prov)
    store = ProjectStore(roots=[tmp_path])
    assert store.history_depth(STARTER_ID) == (0, 0)


def test_the_starter_validates_clean_and_compiles_without_material_warnings(tmp_path: Path):
    from seam_studio.services.rf_compiler import compile_project
    from seam_studio.services.scene_validator import validate_scene

    store = ProjectStore(roots=[tmp_path])
    project_dir = create_starter_project(store)
    scene = store.load_scene(STARTER_ID)
    library = store.load_materials(STARTER_ID)
    report = validate_scene(scene, library, project_dir)
    assert report.ok
    blocking = [i for i in report.issues if i.severity in ("error", "warning")]
    assert blocking == [], blocking
    result = compile_project(project_dir, scene, library)
    assert result.ok, result.errors
    assert result.skipped_prim_ids == []
    assert not any("has no RF material assigned" in w for w in result.warnings), result.warnings


# ----------------------------------------------------------------------- API


def test_post_template_starter_creates_project_starter(api_client):
    resp = api_client.post("/api/projects", json={"name": STARTER_NAME, "template": "starter"})
    assert resp.status_code == 201, resp.text
    info = resp.json()
    assert info["project_id"] == "starter" and info["name"] == STARTER_NAME
    scene = api_client.get("/api/projects/starter/scene").json()
    assert [d["id"] for d in scene["devices"]] == ["tx_001", "rx_001"]
    assert [a["id"] for a in scene["actors"]] == ["car_001"]
    assert [c["id"] for c in scene["simulation_configs"]] == ["default"]


def test_a_second_post_template_starter_returns_400(api_client):
    body = {"name": STARTER_NAME, "template": "starter"}
    assert api_client.post("/api/projects", json=body).status_code == 201
    again = api_client.post("/api/projects", json=body)
    assert again.status_code == 400
    assert "already exists" in again.json()["detail"]
    other = api_client.post("/api/projects", json={**body, "project_id": "starter_2"})
    assert other.status_code == 201, other.text


def test_a_mock_paths_solve_on_the_starter_gives_one_link(api_client):
    assert api_client.post(
        "/api/projects", json={"name": STARTER_NAME, "template": "starter"}
    ).status_code == 201
    sim = api_client.post("/api/projects/starter/simulate/paths", json={"config": MOCK_CONFIG})
    assert sim.status_code == 200, sim.text
    result = sim.json()
    assert result["backend"] == "mock"
    assert len(result["paths"]) >= 1
    assert {(p["tx_id"], p["rx_id"]) for p in result["paths"]} == {("tx_001", "rx_001")}


@requires_sionna
def test_a_live_sionna_paths_solve_on_the_starter_sees_every_prim(api_client):
    assert api_client.post(
        "/api/projects", json={"name": STARTER_NAME, "template": "starter"}
    ).status_code == 201
    sim = api_client.post(
        "/api/projects/starter/simulate/paths", json={"config_id": "default"}
    )
    assert sim.status_code == 200, sim.text
    result = sim.json()
    assert result["backend"] == "sionna", result["warnings"]
    assert not any("no RF material" in w for w in result["warnings"]), result["warnings"]
    assert len(result["paths"]) >= 1
    assert {(p["tx_id"], p["rx_id"]) for p in result["paths"]} == {("tx_001", "rx_001")}


# ------------------------------------------------------------------- seeding


def test_seed_starter_project_creates_once_and_then_skips(tmp_path: Path):
    root = tmp_path / "projects"
    store = ProjectStore(roots=[root])
    assert seed_starter_project(store) is True
    assert sorted(p.name for p in root.iterdir()) == ["starter.seam"]
    before = _tree_digest(root)
    assert seed_starter_project(store) is False
    assert _tree_digest(root) == before
    assert [p.project_id for p in store.list_projects()] == ["starter"]


def test_seed_starter_project_never_rewrites_other_projects(tmp_path: Path):
    root = tmp_path / "projects"
    store = ProjectStore(roots=[root])
    create_demo_project(store)
    before = _tree_digest(root / "sample_demo.seam")
    assert seed_starter_project(store) is True
    assert _tree_digest(root / "sample_demo.seam") == before
    assert sorted(p.name for p in root.iterdir()) == ["sample_demo.seam", "starter.seam"]


def test_seed_starter_project_skips_when_starter_sionnatwin_exists(tmp_path: Path):
    root = tmp_path / "projects"
    legacy = root / "starter.sionnatwin"
    legacy.mkdir(parents=True)
    (legacy / "scene.sionnatwin.json").write_bytes(b"{}")
    assert seed_starter_project(ProjectStore(roots=[root])) is False
    assert sorted(p.name for p in root.iterdir()) == ["starter.sionnatwin"]
    assert (legacy / "scene.sionnatwin.json").read_bytes() == b"{}"


def test_seed_starter_project_skips_when_starter_resolves_in_another_root(tmp_path: Path):
    first, second = tmp_path / "first", tmp_path / "second"
    first.mkdir()
    create_starter_project(ProjectStore(roots=[second]))
    store = ProjectStore(roots=[first, second])
    assert seed_starter_project(store) is False
    assert list(first.iterdir()) == []


def test_seed_starter_project_never_raises_when_the_root_is_read_only(
    monkeypatch, tmp_path: Path
):
    def refuse(self, *args, **kwargs):
        raise PermissionError("read-only root")

    monkeypatch.setattr(ProjectStore, "create_project", refuse)
    root = tmp_path / "projects"
    root.mkdir()
    assert seed_starter_project(ProjectStore(roots=[root])) is False
    assert list(root.iterdir()) == []  # no staging folder or half-built project left


def test_seed_starter_project_removes_a_stale_staging_folder(tmp_path: Path):
    root = tmp_path / "projects"
    stale = root / ".starter.seam.seeding" / "starter.seam"
    stale.mkdir(parents=True)
    (stale / "half.txt").write_text("x", encoding="utf-8")
    assert seed_starter_project(ProjectStore(roots=[root])) is True
    assert sorted(p.name for p in root.iterdir()) == ["starter.seam"]


def test_starter_seeding_allowed_is_false_for_explicit_roots():
    assert starter_seeding_allowed(explicit_roots=True) is False
    assert starter_seeding_allowed(explicit_roots=False) is True


def test_seed_default_starter_project_is_a_noop_with_explicit_env_roots(
    monkeypatch, tmp_path: Path
):
    calls = []
    monkeypatch.setattr(demo_project, "seed_starter_project", lambda s: calls.append(s) or True)
    monkeypatch.setenv("SEAM_PROJECT_ROOTS", str(tmp_path))
    assert seed_default_starter_project() is False
    monkeypatch.delenv("SEAM_PROJECT_ROOTS")
    monkeypatch.setenv("SIONNATWIN_PROJECT_ROOTS", str(tmp_path))
    assert seed_default_starter_project() is False
    assert calls == []
    assert list(tmp_path.iterdir()) == []


def test_seed_default_starter_project_targets_the_checkout_projects_root(monkeypatch):
    from seam_studio.core import config, paths

    calls = []
    monkeypatch.setattr(demo_project, "seed_starter_project", lambda s: calls.append(s) or True)
    monkeypatch.delenv("SEAM_PROJECT_ROOTS", raising=False)
    monkeypatch.delenv("SIONNATWIN_PROJECT_ROOTS", raising=False)
    config.get_settings.cache_clear()
    try:
        assert seed_default_starter_project() is True
    finally:
        config.get_settings.cache_clear()
    assert len(calls) == 1 and calls[0].roots == [paths.REPO_ROOT / "projects"]


def test_lifespan_does_not_seed_the_starter_under_explicit_roots(api_client):
    # conftest's api_client sets SEAM_PROJECT_ROOTS; the lifespan ran.
    assert api_client.get("/api/projects").json() == []


# ----------------------------------------------------------------------- CLI


def test_cli_bootstrap_starter_does_not_write_into_an_explicit_project_root(tmp_path: Path):
    from seam_studio import cli

    root = tmp_path / "curated"
    root.mkdir()
    (root / "keep.txt").write_text("mine", encoding="utf-8")
    before = _tree_digest(root)
    cli._bootstrap_starter(ProjectStore(roots=[root]), explicit_roots=True)
    assert _tree_digest(root) == before
    assert sorted(p.name for p in root.iterdir()) == ["keep.txt"]


def test_cli_bootstrap_starter_seeds_a_default_root(tmp_path: Path, capsys):
    from seam_studio import cli

    root = tmp_path / "default"
    cli._bootstrap_starter(ProjectStore(roots=[root]), explicit_roots=False)
    assert sorted(p.name for p in root.iterdir()) == ["starter.seam"]
    assert "Starter" in capsys.readouterr().out


def test_cli_bootstrap_starter_warns_when_seeding_fails(tmp_path: Path, capsys, monkeypatch):
    from seam_studio import cli

    def fail(_store):
        raise OSError("disk full")

    # seed_starter_project logs the error and returns False; the CLI says so.
    monkeypatch.setattr(demo_project, "create_starter_project", fail)
    root = tmp_path / "default"
    cli._bootstrap_starter(ProjectStore(roots=[root]), explicit_roots=False)
    assert list(root.iterdir()) == []
    out = capsys.readouterr().out
    assert "warning: could not create the Starter project" in out
    assert out.isascii()


def test_cli_bootstrap_starter_is_quiet_when_the_starter_exists(tmp_path: Path, capsys):
    from seam_studio import cli

    root = tmp_path / "default"
    cli._bootstrap_starter(ProjectStore(roots=[root]), explicit_roots=False)
    capsys.readouterr()
    cli._bootstrap_starter(ProjectStore(roots=[root]), explicit_roots=False)
    assert capsys.readouterr().out == ""


def test_cli_bootstrap_starter_never_raises_when_the_root_cannot_be_listed(
    tmp_path: Path, capsys, monkeypatch
):
    from seam_studio import cli

    def denied(self, *args, **kwargs):
        raise PermissionError("Access is denied")

    # Seeding fails and the Starter check cannot list the root either: the CLI
    # prints its warning and starts the server anyway.
    monkeypatch.setattr(demo_project, "seed_starter_project", lambda _store: False)
    monkeypatch.setattr(ProjectStore, "resolve", denied)
    root = tmp_path / "default"
    cli._bootstrap_starter(ProjectStore(roots=[root]), explicit_roots=False)
    out = capsys.readouterr().out
    assert "warning: could not create the Starter project" in out
    assert out.isascii()


def test_cli_explicit_roots_detection(monkeypatch):
    from seam_studio import cli

    monkeypatch.delenv("SEAM_PROJECT_ROOTS", raising=False)
    monkeypatch.delenv("SIONNATWIN_PROJECT_ROOTS", raising=False)
    assert cli._explicit_roots(None) is False
    assert cli._explicit_roots("D:/twins") is True
    monkeypatch.setenv("SEAM_PROJECT_ROOTS", "D:/twins")
    assert cli._explicit_roots(None) is True
    monkeypatch.delenv("SEAM_PROJECT_ROOTS")
    monkeypatch.setenv("SIONNATWIN_PROJECT_ROOTS", "D:/twins")
    assert cli._explicit_roots(None) is True


def test_openapi_lists_the_starter_template():
    template = "starter"
    from seam_studio.main import create_app

    schema = create_app().openapi()
    enum = schema["components"]["schemas"]["ProjectCreateRequest"]["properties"]["template"]
    assert template in enum["enum"]
    committed = json.loads(
        (Path(__file__).resolve().parents[1] / "openapi.json").read_text(encoding="utf-8")
    )
    committed_enum = committed["components"]["schemas"]["ProjectCreateRequest"]["properties"][
        "template"
    ]["enum"]
    assert template in committed_enum
