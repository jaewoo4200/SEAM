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

from seam_studio.services.demo_project import (
    STARTER_ACTOR_IDS,
    STARTER_CONFIG_IDS,
    STARTER_DEVICE_IDS,
    STARTER_ID,
    STARTER_MATERIALS,
    STARTER_NAME,
    build_scene,
    build_starter_scene,
    create_demo_project,
    create_starter_project,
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
    assert starter.actors[0] == demo.actors[0]
    assert starter.assets == demo.assets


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
