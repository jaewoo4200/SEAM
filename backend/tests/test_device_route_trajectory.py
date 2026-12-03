"""Receiver routes in a UE trajectory run (blueprint 2.3, B4 integration).

A trajectory run never reads ``device.route`` for the receivers it moves. A
scene-routed receiver that the run leaves out but solves as a static RX
(``include_static_rx``) stands still for the whole run, so it must carry no
Doppler: the plain-solve rule "route t = 0 velocity at the route start"
(``with_route_velocities``) must not reach it.
"""

from seam_studio.schemas.devices import Device, DeviceRoute
from seam_studio.schemas.materials import RFMaterialLibrary
from seam_studio.schemas.scene import Scene
from seam_studio.schemas.simulation import (
    SimulationConfig,
    TrajectorySimulateRequest,
    UERoute,
)
from seam_studio.services.sensing import with_route_velocities
from seam_studio.services.simulation_backends.mock_backend import MockBackend
from seam_studio.services.trajectory import run_trajectory

ROUTE = DeviceRoute(waypoints=[[0.0, 10.0, 1.5], [20.0, 10.0, 1.5]], speed_m_s=5.0)


class _SpyBackend(MockBackend):
    """Mock backend that records every scene a step solves."""

    def __init__(self):
        super().__init__()
        self.scenes: list[Scene] = []

    def simulate_paths(self, project_dir, scene, library, config):
        self.scenes.append(scene)
        return super().simulate_paths(project_dir, scene, library, config)


def _scene(static_route) -> Scene:
    return Scene(
        scene_id="route_traj",
        devices=[
            Device(id="tx_001", kind="tx", position=[-40.0, 0.0, 8.0], power_dbm=30.0),
            Device(id="rx_001", kind="rx", position=[40.0, 0.0, 1.5]),
            Device(
                id="rx_002", kind="rx",
                position=list(static_route.waypoints[0]) if static_route else [0.0, 10.0, 1.5],
                route=static_route,
            ),
        ],
    )


def _run(scene: Scene, tmp_path) -> _SpyBackend:
    backend = _SpyBackend()
    request = TrajectorySimulateRequest(
        routes=[UERoute(ue_id="rx_001", waypoints=[[40.0, 0.0, 1.5], [40.0, 30.0, 1.5]])],
        num_points=4,
        dt_s=1.0,
        include_static_rx=True,
    )
    run_trajectory(
        backend, tmp_path, scene, RFMaterialLibrary(), SimulationConfig(backend="mock"), request,
    )
    assert len(backend.scenes) == 4
    return backend


def _velocity(scene: Scene, dev_id: str):
    return next(d for d in scene.devices if d.id == dev_id).velocity_m_s


def test_static_routed_rx_in_a_trajectory_run_carries_no_route_velocity(tmp_path):
    backend = _run(_scene(ROUTE), tmp_path)
    for step_scene in backend.scenes:
        # What the backends solve: the plain-solve route rule applied on top.
        solved = with_route_velocities(step_scene)
        v = _velocity(solved, "rx_002")
        assert v is not None and all(abs(c) < 1e-12 for c in v), v
        # The moving UE keeps the run's own finite-difference velocity.
        assert _velocity(solved, "rx_001") == _velocity(step_scene, "rx_001")
        assert _velocity(step_scene, "rx_001")[1] > 0.0


def test_static_rx_without_route_is_left_untouched(tmp_path):
    backend = _run(_scene(None), tmp_path)
    for step_scene in backend.scenes:
        assert _velocity(step_scene, "rx_002") is None
        assert with_route_velocities(step_scene) is step_scene


# --------------------- RF compile of a scene the runtime moved (B2 x B3)


def _moved_scene(**rx_update) -> Scene:
    scene = _scene(ROUTE)
    devices = [
        d.model_copy(update=rx_update) if d.id == "rx_002" else d for d in scene.devices
    ]
    return scene.model_copy(update={"devices": devices})


def test_rf_compile_ignores_runtime_poses_of_routed_receivers(tmp_path):
    """Solves compile the RF projection on demand from the scene they solve:
    a routed receiver given its route velocity (plain solve), pinned at rest
    (trajectory static RX) or moved along its route (scenario frame). Device
    poses are not RF geometry, so the route pose codes must not block it."""
    from seam_studio.services.project_store import load_default_library
    from seam_studio.services.rf_compiler import compile_project

    for update in (
        {"velocity_m_s": [5.0, 0.0, 0.0]},
        {"velocity_m_s": [0.0, 0.0, 0.0]},
        {"position": [10.0, 10.0, 1.5], "velocity_m_s": [5.0, 0.0, 0.0]},
    ):
        proj = tmp_path / f"p{len(list(tmp_path.iterdir()))}.seam"
        proj.mkdir()
        result = compile_project(proj, _moved_scene(**update), load_default_library())
        assert not [e for e in result.errors if e.startswith("ROUTE_")], result.errors
        assert result.ok, result.errors
