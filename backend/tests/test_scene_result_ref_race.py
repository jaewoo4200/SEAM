"""A solve's result-reference write never overwrites a concurrent authored edit.

The result-ref write of every solve (``simulate._persist_result``) used to
load the scene outside the store's scene lock and save it back later. A PUT
or an undo that landed in between was silently overwritten with the older
authored content, and since result-ref writes record no undo step, nothing
could bring it back (review findings of the hotfix, "devices that disappear").

The tests park the solve right after it has read the scene for its ref write,
issue the competing request, then let the solve finish. The invariant: a
request the server answered with 200 is never undone by the solve; a request
that had to wait sees the newer revision and gets a 409, which the client
handles by reloading.
"""

from __future__ import annotations

import sys
import threading

import pytest

from seam_studio.services.project_store import ProjectStore

MOCK = {"config": {"backend": "mock"}}
PID = "race_demo"
# How long the competing request may take before the parked solve resumes.
COMPETING_REQUEST_WAIT_S = 1.0
# Upper bound for any thread in this module (a hang fails, never blocks CI).
THREAD_TIMEOUT_S = 30.0


def _scene(client) -> dict:
    r = client.get(f"/api/projects/{PID}/scene")
    assert r.status_code == 200, r.text
    return r.json()


def _device_ids(scene: dict) -> list[str]:
    return [d["id"] for d in scene["devices"]]


def _called_from_result_ref_write() -> bool:
    frame = sys._getframe(2)
    while frame is not None:
        if frame.f_code.co_name == "_persist_result":
            return True
        frame = frame.f_back
    return False


@pytest.fixture()
def parked_solve(api_client, monkeypatch):
    """Start a mock paths solve and park it right after its ref-write read.

    Yields (client, resume) where resume() lets the solve finish and returns
    its response."""
    r = api_client.post(
        "/api/projects", json={"name": "Race", "template": "demo", "project_id": PID}
    )
    assert r.status_code == 201, r.text
    scene = _scene(api_client)
    scene["devices"].append(
        {"id": "rx_002", "name": "Receiver", "kind": "rx", "position": [5.0, 3.0, 1.5]}
    )
    assert api_client.put(f"/api/projects/{PID}/scene", json=scene).status_code == 200

    loaded, go = threading.Event(), threading.Event()
    real_load = ProjectStore.load_scene

    def parking_load(self, project_id):
        scene = real_load(self, project_id)
        if not go.is_set() and _called_from_result_ref_write():
            loaded.set()
            go.wait(THREAD_TIMEOUT_S)
        return scene

    monkeypatch.setattr(ProjectStore, "load_scene", parking_load)
    out: dict = {}
    solver = threading.Thread(
        target=lambda: out.setdefault(
            "r", api_client.post(f"/api/projects/{PID}/simulate/paths", json=MOCK)
        )
    )
    solver.start()
    assert loaded.wait(THREAD_TIMEOUT_S), "the solve never reached its ref write"

    def resume():
        go.set()
        solver.join(THREAD_TIMEOUT_S)
        return out["r"]

    yield api_client, resume
    go.set()
    solver.join(THREAD_TIMEOUT_S)


def _run_competing(fn) -> dict:
    out: dict = {}
    worker = threading.Thread(target=lambda: out.setdefault("r", fn()))
    worker.start()
    worker.join(COMPETING_REQUEST_WAIT_S)
    return {"thread": worker, "out": out}


def test_put_during_a_solve_ref_write_is_kept_or_refused(parked_solve):
    # Arrange
    client, resume = parked_solve
    scene = _scene(client)
    scene["devices"].append(
        {"id": "rx_003", "name": "Receiver", "kind": "rx", "position": [6.0, 3.0, 1.5]}
    )

    # Act
    competing = _run_competing(
        lambda: client.put(f"/api/projects/{PID}/scene", json=scene)
    )
    solve = resume()
    competing["thread"].join(THREAD_TIMEOUT_S)
    put = competing["out"]["r"]
    final = _scene(client)

    # Assert
    assert solve.status_code == 200, solve.text
    assert put.status_code in (200, 409), put.text
    if put.status_code == 200:
        assert "rx_003" in _device_ids(final)
    assert len(final["result_sets"]) == 1


def test_update_result_sets_refuses_an_authored_change(store, demo_project):
    # Arrange
    pid = demo_project.project_id
    before = store.load_scene(pid)

    def drop_devices(scene):
        scene.devices = []

    # Act
    with pytest.raises(ValueError, match="result_sets only"):
        store.update_result_sets(pid, drop_devices)

    # Assert
    assert store.load_scene(pid).devices == before.devices
    assert before.devices


def test_undo_during_a_solve_ref_write_is_not_reverted(parked_solve):
    # Arrange
    client, resume = parked_solve

    # Act
    competing = _run_competing(lambda: client.post(f"/api/projects/{PID}/scene/undo"))
    solve = resume()
    competing["thread"].join(THREAD_TIMEOUT_S)
    undo = competing["out"]["r"]
    final = _scene(client)
    depth = client.get(f"/api/projects/{PID}/scene/history").json()

    # Assert
    assert solve.status_code == 200, solve.text
    assert undo.status_code == 200, undo.text
    assert "rx_002" not in _device_ids(final)
    assert depth["redo_depth"] == 1
    assert len(final["result_sets"]) == 1
