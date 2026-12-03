"""Shared helpers of the G1 ITU band tests (a one-prim scene and project)."""

from pathlib import Path

import trimesh
from fastapi.testclient import TestClient

from seam_studio.schemas.devices import Device
from seam_studio.schemas.scene import Actor, ActorTrajectory, MeshRef, Prim, RFBinding, Scene
from seam_studio.schemas.simulation import SimulationConfig

PID = "itu_band"


def band_scene(material: str, freqs=(28e9,)) -> Scene:
    return Scene(
        scene_id=PID,
        prims=[
            Prim(id="/floor", name="floor", mesh_ref=MeshRef(mesh_name="floor"),
                 rf=RFBinding(material_id=material, assignment_status="user_confirmed",
                              assignment_sources=["user"]))
        ],
        devices=[
            Device(id="tx_001", kind="tx", position=[0.0, 0.0, 3.0], power_dbm=30.0),
            Device(id="rx_001", kind="rx", position=[10.0, 0.0, 1.5]),
        ],
        simulation_configs=[
            SimulationConfig(id=f"c{i}", frequency_hz=f) for i, f in enumerate(freqs)
        ],
    )


def make_project(client: TestClient, material: str, *, with_target: bool = False,
                  project_id: str = PID) -> None:
    from seam_studio.api.deps import get_store

    store = get_store()
    store.create_project("ITU band", project_id=project_id)
    project_dir: Path = store.resolve(project_id)
    tm = trimesh.Scene()
    floor = trimesh.creation.box(extents=(40.0, 40.0, 0.2))
    floor.apply_translation((0.0, 0.0, -0.1))
    tm.add_geometry(floor, geom_name="floor", node_name="floor")
    (project_dir / "visual").mkdir(parents=True, exist_ok=True)
    (project_dir / "visual" / "scene.glb").write_bytes(tm.export(file_type="glb"))
    scene = band_scene(material)
    scene.scene_id = project_id
    if with_target:
        scene.actors = [
            Actor(id="person", kind="human", position=[6.0, 0.0, 0.0],
                  sensing={"model": "tr38901", "object_type": "human"},
                  trajectory=ActorTrajectory(waypoints=[[6.0, 0.0, 0.0], [8.0, 0.0, 0.0]],
                                             dt_s=0.5))
        ]
    store.save_scene(project_id, scene)
