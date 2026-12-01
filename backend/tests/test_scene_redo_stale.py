"""Redo never runs over an authored edit it did not see.

redo/ is cleared by this version's save_scene. v0.1.17 (an older install, or a
collaborator on a shared project folder) ignores the folder, so after an undo
here an edit made with v0.1.17 left the redo entry in place, and a later redo
silently replaced that edit with the pre-undo content.
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

MOCK = {"config": {"backend": "mock"}}
PID = "redo_stale"


def _scene(client) -> dict:
    r = client.get(f"/api/projects/{PID}/scene")
    assert r.status_code == 200, r.text
    return r.json()


def _ids(scene: dict) -> list[str]:
    return [d["id"] for d in scene["devices"]]


def _add_device(scene: dict, device_id: str, x: float) -> dict:
    device = {"id": device_id, "name": "Receiver", "kind": "rx", "position": [x, 3.0, 1.5]}
    return dict(scene, devices=[*scene["devices"], device])


def _write_like_v0117(project_dir: Path, scene: dict) -> None:
    """What v0.1.17's save_scene does: copy the current file into history/,
    then write the new scene with revision + 1. It never looks at redo/."""
    scene_file = project_dir / "scene.seam.json"
    current = json.loads(scene_file.read_text(encoding="utf-8"))
    shutil.copy2(scene_file, project_dir / "history" / "scene.29991231T000000000000.json")
    scene = dict(scene, revision=(current.get("revision") or 0) + 1)
    scene_file.write_text(json.dumps(scene, indent=2), encoding="utf-8")


def _undone_project(client) -> Path:
    r = client.post(
        "/api/projects", json={"name": "Stale", "template": "demo", "project_id": PID}
    )
    assert r.status_code == 201, r.text
    assert client.put(
        f"/api/projects/{PID}/scene", json=_add_device(_scene(client), "rx_a", 1.0)
    ).status_code == 200
    assert client.post(f"/api/projects/{PID}/scene/undo").status_code == 200
    return Path(client.get(f"/api/projects/{PID}").json()["path"])


def test_redo_is_refused_after_an_edit_by_an_older_version(api_client):
    # Arrange
    project_dir = _undone_project(api_client)
    _write_like_v0117(project_dir, _add_device(_scene(api_client), "rx_v17", 3.0))

    # Act
    depth = api_client.get(f"/api/projects/{PID}/scene/history").json()
    r = api_client.post(f"/api/projects/{PID}/scene/redo")

    # Assert
    assert depth["redo_depth"] == 0
    assert r.status_code == 404
    assert "nothing to redo" in r.json()["detail"]
    final = _ids(_scene(api_client))
    assert "rx_v17" in final
    assert "rx_a" not in final


def test_redo_still_works_after_a_solve_and_after_a_redo(api_client):
    # Arrange: two undone edits, then a solve (a result-ref write).
    _undone_project(api_client)
    assert api_client.put(
        f"/api/projects/{PID}/scene", json=_add_device(_scene(api_client), "rx_b", 2.0)
    ).status_code == 200
    assert api_client.post(f"/api/projects/{PID}/scene/undo").status_code == 200
    assert api_client.post(f"/api/projects/{PID}/simulate/paths", json=MOCK).status_code == 200

    # Act
    r = api_client.post(f"/api/projects/{PID}/scene/redo")

    # Assert
    assert r.status_code == 200, r.text
    assert r.json()["change"]["devices"]["added"] == ["rx_b"]
    assert "rx_b" in _ids(_scene(api_client))
