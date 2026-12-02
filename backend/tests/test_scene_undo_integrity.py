"""Undo / redo never loses authored scene content (the "RX disappears" defect).

HTTP-level reproductions of the GUI sequences found on v0.1.17 with the mock
backend: undo walked through result-reference writes and the scaffold save of
a template project, emptied the scene, deleted what it consumed (no redo) and
reused revision numbers so a stale tab could overwrite the restore.
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

MOCK = {"config": {"backend": "mock"}}
PID = "undo_demo"


# ------------------------------------------------------------------ helpers


def _create_demo(client, pid: str = PID) -> dict:
    r = client.post(
        "/api/projects", json={"name": "Undo demo", "template": "demo", "project_id": pid}
    )
    assert r.status_code == 201, r.text
    return _scene(client, pid)


def _scene(client, pid: str = PID) -> dict:
    r = client.get(f"/api/projects/{pid}/scene")
    assert r.status_code == 200, r.text
    return r.json()


def _put(client, scene: dict, pid: str = PID) -> dict:
    r = client.put(f"/api/projects/{pid}/scene", json=scene)
    assert r.status_code == 200, r.text
    return r.json()


def _device_ids(scene: dict) -> list[str]:
    return [d["id"] for d in scene["devices"]]


def _actor_pos(scene: dict, actor_id: str) -> list[float] | None:
    return next((a["position"] for a in scene["actors"] if a["id"] == actor_id), None)


def _history(client, pid: str = PID) -> dict:
    r = client.get(f"/api/projects/{pid}/scene/history")
    assert r.status_code == 200, r.text
    return r.json()


def _undo(client, pid: str = PID):
    return client.post(f"/api/projects/{pid}/scene/undo")


def _redo(client, pid: str = PID):
    return client.post(f"/api/projects/{pid}/scene/redo")


def _add_rx(client, rx_id: str = "rx_002", pid: str = PID) -> dict:
    scene = _scene(client, pid)
    scene["devices"].append(
        {"id": rx_id, "name": "Receiver", "kind": "rx", "position": [5.0, 3.0, 1.5]}
    )
    return _put(client, scene, pid)


def _move_actor(client, actor_id: str, pos: list[float], pid: str = PID) -> dict:
    scene = _scene(client, pid)
    for actor in scene["actors"]:
        if actor["id"] == actor_id:
            actor["position"] = pos
    return _put(client, scene, pid)


def _compute_paths(client, pid: str = PID) -> None:
    r = client.post(f"/api/projects/{pid}/simulate/paths", json=MOCK)
    assert r.status_code == 200, r.text


def _simulate_scenario(client, pid: str = PID) -> None:
    r = client.post(
        f"/api/projects/{pid}/simulate/scenario",
        json={"num_frames": 3, "dt_s": 0.5, "include_paths": False, **MOCK},
    )
    assert r.status_code == 200, r.text


def _project_dir(api_client, pid: str = PID) -> Path:
    r = api_client.get(f"/api/projects/{pid}")
    assert r.status_code == 200, r.text
    return Path(r.json()["path"])


# ------------------------------------------------- template projects (item 1)


def test_fresh_demo_template_project_has_nothing_to_undo(api_client):
    # Arrange
    template = _create_demo(api_client)

    # Act
    depth = _history(api_client)
    r = _undo(api_client)
    legacy = api_client.post(f"/api/projects/{PID}/scene/restore")

    # Assert
    assert depth["depth"] == 0
    assert depth["redo_depth"] == 0
    assert r.status_code == 404
    assert "nothing" in r.json()["detail"].lower()
    assert legacy.status_code == 404
    after = _scene(api_client)
    assert _device_ids(after) == _device_ids(template)
    assert len(after["prims"]) == len(template["prims"]) > 0


def test_solves_prune_and_label_record_no_undo_step(api_client):
    # Arrange
    _create_demo(api_client)

    # Act
    _compute_paths(api_client)
    _simulate_scenario(api_client)
    refs = _scene(api_client)["result_sets"]
    api_client.patch(
        f"/api/projects/{PID}/results/{refs[0]['result_id']}/label", json={"label": "base"}
    )
    api_client.post(f"/api/projects/{PID}/results/prune", json={"keep_latest": 1})

    # Assert
    assert _history(api_client)["depth"] == 0


# ------------------------------------------- GUI sequence 1 (items 1, 2, 4, 5)


def test_undo_sequence_after_solves_steps_only_through_authored_edits(api_client):
    # Arrange: add an RX; Compute paths; Simulate scenario; move the car.
    template = _create_demo(api_client)
    car_home = _actor_pos(template, "car_001")
    _add_rx(api_client)
    _compute_paths(api_client)
    _simulate_scenario(api_client)
    _move_actor(api_client, "car_001", [-25.0, 0.0, 0.0])
    _compute_paths(api_client)  # the auto-paths rerun after the drag
    refs_before = [r["result_id"] for r in _scene(api_client)["result_sets"]]
    assert _history(api_client)["depth"] == 2

    # Act 1: the first press moves the car back.
    first = _undo(api_client)

    # Assert 1
    assert first.status_code == 200, first.text
    body = first.json()
    assert _actor_pos(body["scene"], "car_001") == car_home
    assert body["change"]["actors"]["changed"] == ["car_001"]
    assert body["change"]["devices"] == {
        "added": [], "removed": [], "changed": [],
        "added_count": 0, "removed_count": 0, "changed_count": 0,
    }
    assert "rx_002" in _device_ids(body["scene"])
    assert [r["result_id"] for r in body["scene"]["result_sets"]] == refs_before
    assert (body["undo_depth"], body["redo_depth"]) == (1, 1)

    # Act 2: the second press removes the RX added earlier.
    second = _undo(api_client)

    # Assert 2
    assert second.status_code == 200, second.text
    body = second.json()
    assert "rx_002" not in _device_ids(body["scene"])
    assert body["change"]["devices"]["removed"] == ["rx_002"]
    assert [r["result_id"] for r in body["scene"]["result_sets"]] == refs_before
    assert (body["undo_depth"], body["redo_depth"]) == (0, 2)

    # Act 3: nothing is left; the template content survives.
    third = _undo(api_client)

    # Assert 3
    assert third.status_code == 404
    final = _scene(api_client)
    assert _device_ids(final) == _device_ids(template)
    assert len(final["actors"]) == len(template["actors"]) > 0
    assert len(final["prims"]) == len(template["prims"]) > 0
    assert [r["result_id"] for r in final["result_sets"]] == refs_before


def test_every_legacy_restore_press_changes_authored_content_and_never_empties(
    api_client,
):
    # Arrange: the GUI sequence 1 of the hotfix brief, pressed on the route the
    # v0.1.17 Undo button calls (POST /scene/restore).
    template = _create_demo(api_client)
    _add_rx(api_client)
    _compute_paths(api_client)
    _simulate_scenario(api_client)
    _move_actor(api_client, "car_001", [-25.0, 0.0, 0.0])
    _compute_paths(api_client)
    states = [_scene(api_client)]

    # Act: press Undo until the server says nothing is left (bounded).
    for _ in range(10):
        r = api_client.post(f"/api/projects/{PID}/scene/restore")
        if r.status_code == 404:
            break
        assert r.status_code == 200, r.text
        states.append(r.json())

    # Assert: two presses, each visible; the template content survives.
    def visible(scene: dict) -> tuple:
        return (_device_ids(scene), _actor_pos(scene, "car_001"))

    assert len(states) == 3
    for before, after in zip(states, states[1:]):
        assert visible(before) != visible(after)
    assert _device_ids(states[-1]) == _device_ids(template)
    assert len(states[-1]["prims"]) == len(template["prims"]) > 0


def test_device_deleted_by_key_comes_back_with_one_undo_after_a_solve(api_client):
    # Arrange: GUI sequence 2 as the server sees it: Compute paths; the
    # Backspace deletion (a PUT without rx_001); the auto-paths rerun.
    _create_demo(api_client)
    _compute_paths(api_client)
    scene = _scene(api_client)
    _put(api_client, dict(scene, devices=[d for d in scene["devices"] if d["id"] != "rx_001"]))
    _compute_paths(api_client)

    # Act
    r = api_client.post(f"/api/projects/{PID}/scene/restore")

    # Assert
    assert r.status_code == 200, r.text
    assert "rx_001" in _device_ids(r.json())
    assert len(r.json()["result_sets"]) == 2


def test_redo_brings_back_what_undo_replaced(api_client):
    # Arrange
    _create_demo(api_client)
    _add_rx(api_client)
    _move_actor(api_client, "car_001", [-25.0, 0.0, 0.0])
    assert _undo(api_client).status_code == 200
    assert _undo(api_client).status_code == 200

    # Act
    first = _redo(api_client)
    second = _redo(api_client)
    third = _redo(api_client)

    # Assert
    assert first.status_code == 200, first.text
    assert first.json()["change"]["devices"]["added"] == ["rx_002"]
    assert second.status_code == 200, second.text
    assert second.json()["change"]["actors"]["changed"] == ["car_001"]
    assert (second.json()["undo_depth"], second.json()["redo_depth"]) == (2, 0)
    assert third.status_code == 404
    scene = _scene(api_client)
    assert "rx_002" in _device_ids(scene)
    assert _actor_pos(scene, "car_001") == [-25.0, 0.0, 0.0]


def test_new_authored_edit_clears_redo_but_a_solve_does_not(api_client):
    # Arrange
    _create_demo(api_client)
    _add_rx(api_client)
    assert _undo(api_client).status_code == 200

    # Act 1: a solve between undo and redo keeps the redo step.
    _compute_paths(api_client)
    depth_after_solve = _history(api_client)

    # Act 2: an authored edit drops it.
    _move_actor(api_client, "car_001", [-20.0, 0.0, 0.0])
    depth_after_edit = _history(api_client)

    # Assert
    assert depth_after_solve == {"depth": 0, "redo_depth": 1}
    assert depth_after_edit == {"depth": 1, "redo_depth": 0}
    assert _redo(api_client).status_code == 404


def test_legacy_restore_route_keeps_returning_a_scene(api_client):
    # Arrange
    _create_demo(api_client)
    _add_rx(api_client)
    _compute_paths(api_client)

    # Act
    r = api_client.post(f"/api/projects/{PID}/scene/restore")

    # Assert
    assert r.status_code == 200, r.text
    scene = r.json()
    assert "rx_002" not in _device_ids(scene)
    assert len(scene["result_sets"]) == 1
    assert set(scene) >= {"scene_id", "devices", "revision"}
    assert "change" not in scene


# --------------------------------------------------- revisions (item 6)


def test_stale_tab_cannot_overwrite_an_undo(api_client):
    # Arrange: tab 1 deletes rx_001, tab 2 fetches that state, tab 1 undoes.
    scene = _create_demo(api_client)
    tab1 = dict(scene, devices=[d for d in scene["devices"] if d["id"] != "rx_001"])
    _put(api_client, tab1)
    tab2 = _scene(api_client)
    assert _undo(api_client).status_code == 200

    # Act: tab 2 moves an actor from its stale copy.
    tab2["actors"][0]["position"] = [-20.0, 0.0, 0.0]
    r = api_client.put(f"/api/projects/{PID}/scene", json=tab2)

    # Assert
    assert r.status_code == 409
    assert "rx_001" in _device_ids(_scene(api_client))


def test_save_never_reuses_a_revision_from_disk(api_client):
    # Arrange
    scene = _create_demo(api_client)
    on_disk = scene["revision"]

    # Act: a client that sends no revision (older tools) saves twice.
    no_rev = dict(scene, revision=None)
    first = _put(api_client, no_rev)
    second = _put(api_client, dict(first, revision=None, name="renamed"))

    # Assert
    assert first["revision"] == on_disk + 1
    assert second["revision"] == on_disk + 2


# ----------------------------------------- rings written by v0.1.17 (item 3)


def _write_v0117_ring(project_dir: Path, states: list[dict]) -> None:
    """History ring the way v0.1.17's _rotate_history leaves it: one
    ``history/scene.<UTC stamp>.json`` copy per save, oldest first."""
    hist = project_dir / "history"
    hist.mkdir(exist_ok=True)
    for i, state in enumerate(states):
        stamp = f"20261130T1200{i:02d}000000"
        (hist / f"scene.{stamp}.json").write_text(json.dumps(state, indent=2), encoding="utf-8")


@pytest.fixture()
def old_ring_project(api_client):
    """A v0.1.17 template project after: template; add rx_002; Compute paths;
    Scenario. Its ring holds the empty scaffold (revision None, written by
    create_project), the template, the pre-solve state and the post-paths
    state, which differ from their successors only in result references."""
    template = _create_demo(api_client)
    project_dir = _project_dir(api_client)
    with_rx = _add_rx(api_client)
    _compute_paths(api_client)
    with_paths = _scene(api_client)
    _simulate_scenario(api_client)
    scaffold = {"scene_id": PID, "name": "Undo demo", "revision": None}
    shutil.rmtree(project_dir / "history", ignore_errors=True)
    shutil.rmtree(project_dir / "redo", ignore_errors=True)
    _write_v0117_ring(project_dir, [scaffold, template, with_rx, with_paths])
    return template


def test_old_ring_undo_skips_result_only_snapshots_and_the_scaffold(
    api_client, old_ring_project
):
    # Arrange
    template = old_ring_project
    refs_before = [r["result_id"] for r in _scene(api_client)["result_sets"]]

    # Act
    depth = _history(api_client)
    first = _undo(api_client)
    second = _undo(api_client)

    # Assert
    assert depth["depth"] == 1
    assert first.status_code == 200, first.text
    assert first.json()["change"]["devices"]["removed"] == ["rx_002"]
    assert second.status_code == 404
    final = _scene(api_client)
    assert _device_ids(final) == _device_ids(template)
    assert len(final["prims"]) == len(template["prims"]) > 0
    assert [r["result_id"] for r in final["result_sets"]] == refs_before


def test_old_ring_files_stay_readable_by_the_v0117_layout(api_client, old_ring_project):
    # Arrange
    project_dir = _project_dir(api_client)

    # Act
    _undo(api_client)
    _add_rx(api_client, "rx_003")

    # Assert: history/ still holds plain scene.<stamp>.json Scene documents.
    snaps = sorted((project_dir / "history").glob("scene.*.json"))
    assert snaps
    for snap in snaps:
        assert "scene_id" in json.loads(snap.read_text(encoding="utf-8"))


def test_blank_project_can_still_undo_back_to_empty(api_client):
    # Arrange: a project created WITHOUT a template starts empty on screen.
    r = api_client.post("/api/projects", json={"name": "Blank", "project_id": "blank"})
    assert r.status_code == 201, r.text
    _add_rx(api_client, "rx_100", pid="blank")

    # Act
    depth = _history(api_client, "blank")
    undone = _undo(api_client, "blank")

    # Assert
    assert depth["depth"] == 1
    assert undone.status_code == 200, undone.text
    assert _device_ids(undone.json()["scene"]) == []


def test_undo_on_unknown_project_is_404(api_client):
    assert _undo(api_client, "nope").status_code == 404
    assert _redo(api_client, "nope").status_code == 404
