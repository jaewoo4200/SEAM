"""Tests for actor compilation, the scenario service, and live state-sync.

Covers (BE-ACTORS):
- rf_compiler emits each actor as its own shape + a manifest "actors" list;
- run_scenario (mock): frame count, actors move along waypoints, per-pair
  LinkMetrics with SINR filled, include_paths toggles the heavy paths field;
- POST /live/state: apply + persist roundtrip, unknown ids reported,
  resimulate returns links;
- a Sionna-guarded test that a compiled actor scene loads and one frame solves.
"""

import json
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest
import trimesh
from fastapi import FastAPI
from fastapi.testclient import TestClient

from seam_studio.schemas.actors import (
    ScenarioSimulateRequest,
)
from seam_studio.schemas.devices import Device
from seam_studio.schemas.materials import RFMaterialLibrary
from seam_studio.schemas.scene import (
    Actor,
    ActorTrajectory,
    MeshRef,
    Prim,
    RFBinding,
    Scene,
)
from seam_studio.schemas.simulation import SimulationConfig
from seam_studio.services import project_store
from seam_studio.services.rf_compiler import compile_project
from seam_studio.services.scenario import actor_position_at, run_scenario
from seam_studio.services.simulation_backends.mock_backend import MockBackend
from seam_studio.services.simulation_backends.sionna_backend import SionnaBackend

from .conftest import requires_sionna

WALL_ID = "/buildings/b01/wall"


def _build_glb(project_dir: Path) -> None:
    wall = trimesh.creation.box(extents=[4.0, 0.2, 3.0])
    wall.apply_translation([0.0, 0.0, 1.5])
    ground = trimesh.creation.box(extents=[60.0, 60.0, 0.2])
    ground.apply_translation([0.0, 0.0, -0.1])
    tm_scene = trimesh.Scene()
    tm_scene.add_geometry(wall, geom_name="wall_box", node_name="wall_box")
    tm_scene.add_geometry(ground, geom_name="ground_box", node_name="ground_box")
    visual = project_dir / "visual"
    visual.mkdir(parents=True, exist_ok=True)
    tm_scene.export(visual / "scene.glb")


def _car_actor() -> Actor:
    return Actor(
        id="car_001",
        kind="car",
        position=[-30.0, 0.0, 0.0],
        trajectory=ActorTrajectory(
            waypoints=[
                [-30.0, 0.0, 0.0],
                [-10.0, 0.0, 0.0],
                [10.0, 0.0, 0.0],
                [30.0, 0.0, 0.0],
            ],
            dt_s=0.5,
            loop=False,
        ),
    )


def _scene_with_actor() -> Scene:
    return Scene(
        scene_id="scenario_test",
        name="Scenario Test",
        prims=[
            Prim(
                id="/ground",
                name="ground",
                semantic_tags=["ground"],
                mesh_ref=MeshRef(mesh_name="ground_box"),
                rf=RFBinding(
                    material_id="ground_28ghz",
                    assignment_status="user_confirmed",
                    assignment_sources=["user"],
                ),
            ),
            Prim(
                id=WALL_ID,
                name="wall",
                semantic_tags=["building", "wall"],
                mesh_ref=MeshRef(mesh_name="wall_box"),
                rf=RFBinding(
                    material_id="itu_concrete",
                    assignment_status="user_confirmed",
                    assignment_sources=["user"],
                ),
            ),
        ],
        devices=[
            Device(id="tx_001", name="TX", kind="tx", position=[-40.0, 0.0, 8.0], power_dbm=30.0),
            Device(id="rx_001", name="RX", kind="rx", position=[40.0, 0.0, 1.5]),
        ],
        actors=[_car_actor()],
    )


@pytest.fixture()
def library() -> RFMaterialLibrary:
    return project_store.load_default_library()


@pytest.fixture()
def project(tmp_path: Path) -> Path:
    project_dir = tmp_path / "scenario_test.sionnatwin"
    _build_glb(project_dir)
    return project_dir


# --------------------------------------------------------- compiler: actors


def test_compile_emits_actor_shapes(project: Path, library: RFMaterialLibrary) -> None:
    result = compile_project(project, _scene_with_actor(), library)
    assert result.ok is True

    # An actor mesh is exported per actor, base-center baked (car h=1.5 ->
    # centroid z = 0.75, size 4.5 x 1.8 x 1.5).
    car_ply = project / "rf" / "meshes" / "actor_car_001.ply"
    assert car_ply.is_file()
    mesh = trimesh.load_mesh(car_ply)
    centroid = mesh.bounds.mean(axis=0)
    assert centroid[2] == pytest.approx(0.75, abs=1e-4)
    assert list(mesh.extents) == pytest.approx([4.5, 1.8, 1.5], abs=1e-4)

    # Actor shape is its OWN shape id, separate from the material groups.
    root = ET.parse(project / "rf" / "generated_scene.xml").getroot()
    shape_ids = [s.attrib["id"] for s in root.findall("shape")]
    assert "shape-actor-car_001" in shape_ids
    # Existing group behavior is untouched.
    assert "shape-itu_concrete" in shape_ids
    actor_shape = next(
        s for s in root.findall("shape") if s.attrib["id"] == "shape-actor-car_001"
    )
    assert actor_shape.find("string").attrib["value"] == "meshes/actor_car_001.ply"
    # The actor gets its OWN unique bsdf (never shared with static geometry -
    # Sionna merges shapes sharing a bsdf, which would make the actor
    # immovable). ITU-backed materials use the itu-radio-material plugin so
    # the frequency-dependent ITU tables still apply.
    assert actor_shape.find("ref").attrib["id"] == "mat-actor-car_001"
    actor_bsdf = next(
        b for b in root.findall("bsdf") if b.attrib["id"] == "mat-actor-car_001"
    )
    assert actor_bsdf.attrib["type"] == "itu-radio-material"
    assert actor_bsdf.find("string[@name='type']").attrib["value"] == "metal"


def test_manifest_lists_actors(project: Path, library: RFMaterialLibrary) -> None:
    compile_project(project, _scene_with_actor(), library)
    manifest = json.loads(
        (project / "rf" / "compile_manifest.json").read_text(encoding="utf-8")
    )
    assert "actors" in manifest
    assert len(manifest["actors"]) == 1
    entry = manifest["actors"][0]
    assert entry["actor_id"] == "car_001"
    assert entry["mesh_file"] == "rf/meshes/actor_car_001.ply"
    assert entry["rf_material_id"] == "metal"
    assert entry["itu_name"] == "itu_metal"


def test_actors_are_deterministic(project: Path, library: RFMaterialLibrary) -> None:
    compile_project(project, _scene_with_actor(), library)
    xml_first = (project / "rf" / "generated_scene.xml").read_bytes()
    compile_project(project, _scene_with_actor(), library)
    assert (project / "rf" / "generated_scene.xml").read_bytes() == xml_first


# ------------------------------------------------------ scenario (mock run)


def test_actor_position_at_waypoints() -> None:
    actor = _car_actor()  # dt 0.5, 4 waypoints, no loop
    assert actor_position_at(actor, 0.0) == [-30.0, 0.0, 0.0]
    assert actor_position_at(actor, 0.5) == [-10.0, 0.0, 0.0]
    assert actor_position_at(actor, 1.0) == [10.0, 0.0, 0.0]
    # LINEAR INTERPOLATION between waypoints (smooth motion).
    assert actor_position_at(actor, 0.25) == pytest.approx([-20.0, 0.0, 0.0])
    # Clamp past the end (mode "once").
    assert actor_position_at(actor, 5.0) == [30.0, 0.0, 0.0]


def test_actor_position_loop_and_pingpong() -> None:
    actor = _car_actor()  # 4 waypoints span=3, dt 0.5
    actor.trajectory.loop = True  # legacy flag -> mode "loop"
    # s = t/dt wraps over the span (3): t=2.0 -> s=4 -> s%3=1 -> waypoint 1.
    assert actor_position_at(actor, 2.0) == pytest.approx([-10.0, 0.0, 0.0])

    actor.trajectory.mode = "pingpong"
    # s=4 on a 0..3 triangle (period 6) -> reflected to 2 -> waypoint 2.
    assert actor_position_at(actor, 2.0) == pytest.approx([10.0, 0.0, 0.0])
    # s=5 -> reflected to 1.
    assert actor_position_at(actor, 2.5) == pytest.approx([-10.0, 0.0, 0.0])


def test_scenario_mock_frames_and_movement(project, library) -> None:
    backend = MockBackend()
    config = SimulationConfig(backend="mock")
    request = ScenarioSimulateRequest(num_frames=4, dt_s=0.5, include_paths=True)

    result = run_scenario(backend, project, _scene_with_actor(), library, config, request)

    assert result.backend == "mock"
    assert len(result.frames) == 4
    assert [f.time_s for f in result.frames] == [0.0, 0.5, 1.0, 1.5]

    # The actor moves along its waypoints: its per-frame position changes.
    car_positions = [
        next(s.position for s in f.actor_states if s.id == "car_001")
        for f in result.frames
    ]
    assert car_positions[0] != car_positions[1]
    assert car_positions == [
        [-30.0, 0.0, 0.0],
        [-10.0, 0.0, 0.0],
        [10.0, 0.0, 0.0],
        [30.0, 0.0, 0.0],
    ]


def test_scenario_mock_links_have_sinr(project, library) -> None:
    backend = MockBackend()
    config = SimulationConfig(backend="mock")
    request = ScenarioSimulateRequest(num_frames=2, dt_s=0.5, include_paths=True)
    result = run_scenario(backend, project, _scene_with_actor(), library, config, request)

    for frame in result.frames:
        # One LinkMetrics per tx x rx pair (1 x 1 here).
        assert len(frame.links) == 1
        link = frame.links[0]
        assert link.tx_id == "tx_001"
        assert link.rx_id == "rx_001"
        assert link.path_count > 0
        assert link.rss_dbm is not None
        assert link.path_gain_db is not None
        assert link.sinr_db is not None
        # Single TX: no interferer, SINR degenerates to SNR semantics.
        assert link.interference_dbm is None


def test_scenario_two_tx_per_link_interference(project, library) -> None:
    """With two TXs each link's SINR is S/(I+N): the other TX's power at the
    same RX counts as co-channel interference, and the two links swap the
    signal/interferer roles symmetrically."""
    import math

    from seam_studio.schemas.devices import Device

    backend = MockBackend()
    scene = _scene_with_actor()
    scene.devices.append(
        Device(id="tx_002", kind="tx", position=[50.0, -20.0, 10.0])
    )
    config = SimulationConfig(backend="mock")
    request = ScenarioSimulateRequest(num_frames=1, dt_s=0.5)
    result = run_scenario(backend, project, scene, library, config, request)

    links = {l.tx_id: l for l in result.frames[0].links}
    assert set(links) == {"tx_001", "tx_002"}
    lin = lambda d: 10.0 ** (d / 10.0)  # noqa: E731
    noise = -87.0  # 100 MHz + NF 7 dB thermal floor (see noise_floor_dbm)
    for tx_id, other in (("tx_001", "tx_002"), ("tx_002", "tx_001")):
        link = links[tx_id]
        assert link.interference_dbm is not None
        # The interferer's received power IS the other link's RSS.
        assert link.interference_dbm == pytest.approx(links[other].rss_dbm, abs=1e-9)
        expect = link.rss_dbm - 10.0 * math.log10(lin(noise) + lin(link.interference_dbm))
        assert link.sinr_db == pytest.approx(expect, abs=0.2)
        # Interference dominates this geometry: SINR well below SNR.
        assert link.sinr_db < (link.rss_dbm - noise) - 1.0


def test_scenario_tx_ids_filter_limits_link_tables(project, library) -> None:
    """config.tx_ids restricts which transmitters appear in the frame link
    tables: with two TXs in the scene but tx_ids=['tx_001'], every frame's links
    cover only tx_001 (matching the backend's solved tx->rx pairs)."""
    from seam_studio.schemas.devices import Device

    backend = MockBackend()
    scene = _scene_with_actor()
    scene.devices.append(
        Device(id="tx_002", kind="tx", position=[50.0, -20.0, 10.0])
    )
    config = SimulationConfig(backend="mock", tx_ids=["tx_001"])
    request = ScenarioSimulateRequest(num_frames=2, dt_s=0.5)
    result = run_scenario(backend, project, scene, library, config, request)

    for frame in result.frames:
        link_txs = {link.tx_id for link in frame.links}
        assert link_txs == {"tx_001"}
        assert "tx_002" not in link_txs
        # One link per active-tx x rx pair (1 x 1 here) — the excluded TX adds
        # no rows.
        assert len(frame.links) == 1


def test_scenario_include_paths_toggle(project, library) -> None:
    backend = MockBackend()
    config = SimulationConfig(backend="mock")

    with_paths = run_scenario(
        backend, project, _scene_with_actor(), library, config,
        ScenarioSimulateRequest(num_frames=1, include_paths=True),
    )
    assert with_paths.frames[0].paths is not None
    assert len(with_paths.frames[0].paths) > 0

    without = run_scenario(
        backend, project, _scene_with_actor(), library, config,
        ScenarioSimulateRequest(num_frames=1, include_paths=False),
    )
    assert without.frames[0].paths is None


# --------------------------------------------------------------- live/state


def _test_app() -> FastAPI:
    from seam_studio.api import frame_rays
    """Minimal app wiring the simulate + scenario routers (main.py wiring is
    the lead's job; this keeps the API tests self-contained)."""
    from seam_studio.api import scenario as scenario_api
    from seam_studio.api import scene as scene_api
    from seam_studio.api import simulate as simulate_api

    app = FastAPI()
    app.include_router(frame_rays.router, prefix="/api")
    app.include_router(simulate_api.router, prefix="/api")
    app.include_router(scenario_api.router, prefix="/api")
    app.include_router(scene_api.router, prefix="/api")
    return app


@pytest.fixture()
def api_client(tmp_path, monkeypatch):
    monkeypatch.setenv("SEAM_PROJECT_ROOTS", str(tmp_path))
    from seam_studio.api.deps import get_store
    from seam_studio.core.config import get_settings

    get_settings.cache_clear()
    get_store.cache_clear()

    store = get_store()
    store.create_project("Scenario Test", project_id="scenario_test")
    # Build the GLB inside the created project so the compile has geometry.
    project_dir = store.resolve("scenario_test")
    _build_glb(project_dir)
    store.save_scene("scenario_test", _scene_with_actor())

    client = TestClient(_test_app())
    try:
        yield client, tmp_path
    finally:
        get_settings.cache_clear()
        get_store.cache_clear()


MOCK_CFG = {"config": {"backend": "mock"}}


@pytest.mark.parametrize("include_paths", [True, False])
def test_independent_receiver_route_and_actor_playback(api_client, include_paths):
    client, _root = api_client
    base = "/api/projects/scenario_test"
    route = client.post(f"{base}/simulate/trajectory", json={
        **MOCK_CFG, "ue_id": "rx_001", "start_m": [8, 0, 1.5], "end_m": [8, 4, 1.5],
        "num_points": 2, "dt_s": 0.5,
    })
    assert route.status_code == 200, route.text
    route_id = route.json()["result_id"]
    scenario = client.post(f"{base}/simulate/scenario", json={
        **MOCK_CFG, "num_frames": 4, "dt_s": 0.25, "trajectory_result_id": route_id,
        "include_paths": include_paths,
    })
    assert scenario.status_code == 200, scenario.text
    result = scenario.json()
    assert result["metadata"]["trajectory_result_id"] == route_id
    frames = result["frames"]
    assert [f["actor_states"][0]["position"][0] for f in frames] == [-30, -20, -10, 0]
    positions = [[8, 0, 1.5], [8, 2, 1.5], [8, 4, 1.5], [8, 4, 1.5]]
    assert [f["device_states"][0]["position"] for f in frames] == positions
    assert frames[-1]["device_states"][0]["velocity_m_s"] == [0, 0, 0]

    preview = client.post(f"{base}/results/scenario/{result['result_id']}/frame-rays",
                          json={"max_returned_paths_per_tx": 1})
    assert preview.status_code == 200, preview.text
    paths = preview.json()["paths"]
    assert [len(frame) for frame in paths] == [1] * len(positions)
    assert [frame[0]["vertices"][-1] for frame in paths] == positions


@pytest.mark.parametrize("include_paths", [True, False])
def test_frame_rays_without_a_limit_return_every_path(api_client, include_paths):
    # PR #4 must-fix 2: the GUI sends no max_returned_paths_per_tx while the
    # user has set none; the route then keeps every completed path.
    client, _root = api_client
    base = "/api/projects/scenario_test"
    scenario = client.post(f"{base}/simulate/scenario", json={
        **MOCK_CFG, "num_frames": 3, "dt_s": 0.25, "include_paths": include_paths,
    })
    assert scenario.status_code == 200, scenario.text
    result_id = scenario.json()["result_id"]
    url = f"{base}/results/scenario/{result_id}/frame-rays"
    unlimited = client.post(url, json={})
    assert unlimited.status_code == 200, unlimited.text
    counts = [len(frame) for frame in unlimited.json()["paths"]]
    assert counts and min(counts) > 1
    if include_paths:
        stored = [len(f["paths"]) for f in scenario.json()["frames"]]
        assert counts == stored
    limited = client.post(url, json={"max_returned_paths_per_tx": 1})
    assert [len(frame) for frame in limited.json()["paths"]] == [1] * len(counts)
    bad = client.post(url, json={"max_returned_paths_per_tx": 0})
    assert bad.status_code == 422


def test_live_state_apply_and_persist(api_client) -> None:
    client, _root = api_client
    resp = client.post(
        "/api/projects/scenario_test/live/state",
        json={
            "actors": [{"id": "car_001", "position": [5.0, 1.0, 0.0]}],
            "devices": [{"id": "rx_001", "position": [12.0, 0.0, 1.5]}],
            "persist": True,
            "resimulate": False,
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["applied_actors"] == ["car_001"]
    assert body["applied_devices"] == ["rx_001"]
    assert body["unknown_ids"] == []

    # Persisted: the stored scene now reflects the pushed positions.
    from seam_studio.api.deps import get_store

    scene = get_store().load_scene("scenario_test")
    car = next(a for a in scene.actors if a.id == "car_001")
    assert car.position == [5.0, 1.0, 0.0]
    rx = next(d for d in scene.devices if d.id == "rx_001")
    assert rx.position == [12.0, 0.0, 1.5]


def test_live_state_reports_unknown_ids(api_client) -> None:
    client, _root = api_client
    resp = client.post(
        "/api/projects/scenario_test/live/state",
        json={
            "actors": [{"id": "ghost_actor", "position": [0.0, 0.0, 0.0]}],
            "devices": [{"id": "ghost_device", "position": [0.0, 0.0, 0.0]}],
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert set(body["unknown_ids"]) == {"ghost_actor", "ghost_device"}
    assert body["applied_actors"] == []
    assert body["applied_devices"] == []


def test_live_state_nonpersisted_survives_a_solve_without_touching_disk(api_client) -> None:
    """Regression (Codex): a persist=false push must NOT leak to disk when a
    later /simulate/* runs (those append a result ref and save the scene). The
    solve follows the live positions, but the scene FILE keeps the pushed
    positions out, and the live overlay survives so the next solve still
    follows the feed."""
    client, _root = api_client
    from seam_studio.api.deps import get_store

    disk_before = next(
        d for d in get_store().load_scene("scenario_test").devices if d.id == "rx_001"
    ).position

    # Non-persisted push moves rx_001.
    r = client.post(
        "/api/projects/scenario_test/live/state",
        json={"devices": [{"id": "rx_001", "position": [42.0, 0.0, 1.5]}], "persist": False},
    )
    assert r.status_code == 200

    # GET /scene follows the overlay (viewer Live sync).
    seen = client.get("/api/projects/scenario_test/scene").json()
    assert next(d for d in seen["devices"] if d["id"] == "rx_001")["position"] == [42.0, 0.0, 1.5]

    # A solve that appends a result ref must not persist the overlaid position.
    sim = client.post("/api/projects/scenario_test/simulate/paths", json=MOCK_CFG)
    assert sim.status_code == 200

    disk_after = next(
        d for d in get_store().load_scene("scenario_test").devices if d.id == "rx_001"
    ).position
    assert disk_after == disk_before  # the file never gained the live position
    assert disk_after != [42.0, 0.0, 1.5]

    # The overlay survives the solve, so a subsequent GET/solve still follows it.
    seen2 = client.get("/api/projects/scenario_test/scene").json()
    assert next(d for d in seen2["devices"] if d["id"] == "rx_001")["position"] == [42.0, 0.0, 1.5]

    # An authoritative persist=true push DOES write it and clears the overlay.
    client.post(
        "/api/projects/scenario_test/live/state",
        json={"devices": [{"id": "rx_001", "position": [7.0, 7.0, 1.5]}], "persist": True},
    )
    disk_final = next(
        d for d in get_store().load_scene("scenario_test").devices if d.id == "rx_001"
    ).position
    assert disk_final == [7.0, 7.0, 1.5]


def test_live_state_resimulate_returns_links(api_client) -> None:
    client, _root = api_client
    resp = client.post(
        "/api/projects/scenario_test/live/state",
        json={
            "actors": [{"id": "car_001", "position": [0.0, 0.0, 0.0]}],
            "resimulate": True,
            "persist": False,
        },
    )
    # LiveStateUpdate carries no config; resimulate resolves the scene's default
    # config and runs whatever backend "auto" picks (sionna if installed, else
    # mock). Either way we get a well-formed link row per tx->rx pair.
    assert resp.status_code == 200
    body = resp.json()
    assert body["applied_actors"] == ["car_001"]
    assert len(body["links"]) == 1
    assert body["links"][0]["tx_id"] == "tx_001"
    assert body["links"][0]["rx_id"] == "rx_001"


def test_scenario_api_roundtrip(api_client) -> None:
    client, _root = api_client
    resp = client.post(
        "/api/projects/scenario_test/simulate/scenario",
        json={"num_frames": 3, "dt_s": 0.5, "include_paths": False, **MOCK_CFG},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["kind"] == "scenario"
    assert body["backend"] == "mock"
    assert body["result_id"] == "mock_scenario_001"
    assert len(body["frames"]) == 3

    fetched = client.get("/api/projects/scenario_test/results/scenario")
    assert fetched.status_code == 200
    assert fetched.json()["result_id"] == "mock_scenario_001"


# ------------------------------------------------------- sionna-guarded


@requires_sionna
def test_sionna_scenario_frame_solves(project, library) -> None:
    backend = SionnaBackend()
    # 3.5 GHz keeps ITU ground/metal in-band; small sample budget for speed.
    config = SimulationConfig(
        backend="sionna", frequency_hz=3.5e9, max_depth=2, num_samples=200_000
    )
    request = ScenarioSimulateRequest(num_frames=2, dt_s=0.5, include_paths=True)

    result = run_scenario(backend, project, _scene_with_actor(), library, config, request)

    assert result.backend == "sionna"
    assert len(result.frames) == 2
    # The compiled actor scene loaded and at least one frame produced a link
    # with paths (the tx->rx LoS is clear, so a path is expected).
    total_paths = sum(len(f.paths or []) for f in result.frames)
    assert total_paths > 0, f"expected some paths; warnings={result.warnings}"
    # Actor moved between frames.
    car0 = next(s.position for s in result.frames[0].actor_states if s.id == "car_001")
    car1 = next(s.position for s in result.frames[1].actor_states if s.id == "car_001")
    assert car0 != car1


def test_uav_actor_defaults_and_altitude() -> None:
    """UAV is a first-class actor kind: metal airframe defaults, and its
    position.z / waypoint z are the flight altitude (no ground clamping),
    covering both a hovering (static) and a flying (trajectory) UAV."""
    hovering = Actor(id="uav_001", kind="uav", position=[0.0, 0.0, 25.0])
    assert hovering.rf_material_id == "metal"
    assert hovering.color == "#38bdf8"
    assert hovering.shape.size_m == [0.6, 0.6, 0.25]
    assert hovering.position[2] == 25.0  # hovers where authored
    assert hovering.trajectory is None  # static UAV needs no trajectory

    flying = Actor(
        id="uav_002",
        kind="uav",
        position=[0.0, 0.0, 30.0],
        trajectory=ActorTrajectory(
            waypoints=[[0.0, 0.0, 30.0], [20.0, 0.0, 40.0], [40.0, 10.0, 35.0]],
            dt_s=0.5,
        ),
    )
    # Per-waypoint z is preserved verbatim — climbing/descending flight paths.
    assert [wp[2] for wp in flying.trajectory.waypoints] == [30.0, 40.0, 35.0]


def test_routed_receiver_orientation_reaches_solver_inputs_frames(tmp_path):
    # Trial merge of PR #4 with v0.1.17: metadata.solver_inputs.frames must
    # record the routed receiver's per-frame orientation the solve used.
    from seam_studio.schemas.results import TrajectoryResultSet, TrajectorySample
    from seam_studio.services.scenario import receiver_tracks

    scene = _scene_with_actor()
    route = TrajectoryResultSet(
        result_id="route", backend="mock", simulation_config_id="c", ue_id="rx_001",
        samples=[
            TrajectorySample(time_s=0.0, ue_id="rx_001", position=[8, 0, 1.5],
                             orientation_deg=[0, 0, 0]),
            TrajectorySample(time_s=1.0, ue_id="rx_001", position=[8, 4, 1.5],
                             orientation_deg=[90, 0, 0]),
        ],
    )
    config = SimulationConfig(backend="mock")
    result = run_scenario(
        MockBackend(), tmp_path, scene, RFMaterialLibrary(), config,
        ScenarioSimulateRequest(num_frames=3, dt_s=0.5, trajectory_result_id="route"),
        rx_tracks=receiver_tracks(scene, route),
    )
    recorded = {
        frame["frame_index"]: dev["orientation"]
        for frame in result.metadata["solver_inputs"]["frames"]
        for dev in frame.get("devices", [])
        if dev["id"] == "rx_001"
    }
    used = [
        next(d.orientation_deg for d in f.device_states if d.id == "rx_001")
        for f in result.frames
    ]
    assert used == [[0.0, 0.0, 0.0], [90.0, 0.0, 0.0], [90.0, 0.0, 0.0]]
    assert recorded == {0: [0.0, 0.0, 0.0], 1: [90.0, 0.0, 0.0], 2: [90.0, 0.0, 0.0]}


# ------------------------------------------- PR #4 x v0.1.18 scene bookkeeping


def _scene_state(client, base):
    scene = client.get(f"{base}/scene").json()
    history = client.get(f"{base}/scene/history").json()
    refs = [r["result_id"] for r in scene["result_sets"]]
    authored = {k: v for k, v in scene.items() if k not in ("result_sets", "revision")}
    return scene["revision"], refs, authored, (history["depth"], history["redo_depth"])


def test_pr4_solves_write_refs_under_the_lock_and_add_no_undo_step(api_client, monkeypatch):
    # v0.1.18: every result-reference write goes through
    # ProjectStore.update_result_sets (scene lock, no undo step). The PR's
    # routed scenario, frame-rays and preview solves must keep to that.
    from seam_studio.services.project_store import ProjectStore

    client, _root = api_client
    base = "/api/projects/scenario_test"
    calls = {"refs": 0, "save": 0}
    real_refs, real_save = ProjectStore.update_result_sets, ProjectStore.save_scene

    def spy_refs(self, *args, **kwargs):
        calls["refs"] += 1
        return real_refs(self, *args, **kwargs)

    def spy_save(self, *args, **kwargs):
        calls["save"] += 1
        return real_save(self, *args, **kwargs)

    monkeypatch.setattr(ProjectStore, "update_result_sets", spy_refs)
    monkeypatch.setattr(ProjectStore, "save_scene", spy_save)
    rev0, refs0, authored0, depth0 = _scene_state(client, base)

    route = client.post(f"{base}/simulate/trajectory", json={
        **MOCK_CFG, "ue_id": "rx_001", "start_m": [8, 0, 1.5], "end_m": [8, 4, 1.5],
        "num_points": 2, "dt_s": 0.5,
    })
    assert route.status_code == 200, route.text
    scenario = client.post(f"{base}/simulate/scenario", json={
        **MOCK_CFG, "num_frames": 3, "dt_s": 0.25, "include_paths": False,
        "trajectory_result_id": route.json()["result_id"],
    })
    assert scenario.status_code == 200, scenario.text
    rev1, refs1, authored1, depth1 = _scene_state(client, base)
    assert calls == {"refs": 2, "save": 0}
    assert refs1 == refs0 + [route.json()["result_id"], scenario.json()["result_id"]]
    assert authored1 == authored0 and depth1 == depth0 and rev1 > rev0

    rays = client.post(
        f"{base}/results/scenario/{scenario.json()['result_id']}/frame-rays", json={}
    )
    assert rays.status_code == 200, rays.text
    preview = client.post(f"{base}/simulate/paths", json={**MOCK_CFG, "persist": False})
    assert preview.status_code == 200, preview.text
    drag = client.post(f"{base}/simulate/paths", json={
        **MOCK_CFG, "preview_move": {"kind": "device", "id": "rx_001", "position": [5, 5, 1.5]},
    })
    assert drag.status_code == 200, drag.text
    assert drag.json()["result_id"] == "live_preview"
    # Read-only routes: no write at all, so the revision does not move.
    assert calls == {"refs": 2, "save": 0}
    assert _scene_state(client, base) == (rev1, refs1, authored1, depth1)


def test_pr4_returned_path_limit_is_authored_only_when_set(api_client):
    # SimulationConfig.max_returned_paths_per_tx lives in simulation_configs,
    # which is authored content: setting it is one undo step, while the unset
    # default stays out of the dump so an untouched scene is no change.
    from seam_studio.schemas.simulation import SimulationConfig

    client, _root = api_client
    base = "/api/projects/scenario_test"
    assert "max_returned_paths_per_tx" not in SimulationConfig().model_dump(mode="json")
    scene = client.get(f"{base}/scene").json()
    scene["simulation_configs"] = [SimulationConfig(id="default").model_dump(mode="json")]
    first = client.put(f"{base}/scene", json=scene)
    assert first.status_code == 200, first.text
    depth = client.get(f"{base}/scene/history").json()["depth"]

    same = client.put(f"{base}/scene", json=first.json())
    assert same.status_code == 200, same.text
    assert client.get(f"{base}/scene/history").json()["depth"] == depth

    edited = same.json()
    edited["simulation_configs"][0]["max_returned_paths_per_tx"] = 5
    put = client.put(f"{base}/scene", json=edited)
    assert put.status_code == 200, put.text
    assert client.get(f"{base}/scene/history").json()["depth"] == depth + 1
    undo = client.post(f"{base}/scene/undo")
    assert undo.status_code == 200, undo.text
    assert "max_returned_paths_per_tx" not in undo.json()["scene"]["simulation_configs"][0]
    assert undo.json()["change"]["fields_changed"] == ["simulation_configs"]
