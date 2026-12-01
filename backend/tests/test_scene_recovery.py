"""A corrupt scene file recovers to the last scene the server wrote.

``load_scene`` falls back when the scene file fails validation (hand edit,
partial sync). Its source used to be the newest undo snapshot only. Since
result-ref writes and the template's first save record no undo snapshot, that
source is missing (fresh template project: a 500) or one authored edit behind
with no result references. The recovery copy written on every save fixes both.
"""

from __future__ import annotations

from pathlib import Path

MOCK = {"config": {"backend": "mock"}}
PID = "recover_demo"
SOLVES = 3


def _create_demo(client) -> dict:
    r = client.post(
        "/api/projects", json={"name": "Recover", "template": "demo", "project_id": PID}
    )
    assert r.status_code == 201, r.text
    return client.get(f"/api/projects/{PID}/scene").json()


def _corrupt_scene_file(client) -> None:
    project_dir = Path(client.get(f"/api/projects/{PID}").json()["path"])
    (project_dir / "scene.seam.json").write_text('{"broken": true}', encoding="utf-8")


def _ids(items: list[dict], key: str) -> list[str]:
    return [item[key] for item in items]


def test_fresh_template_project_with_a_corrupt_scene_still_opens(api_client):
    # Arrange
    template = _create_demo(api_client)
    _corrupt_scene_file(api_client)

    # Act
    r = api_client.get(f"/api/projects/{PID}/scene")

    # Assert
    assert r.status_code == 200, r.text
    assert _ids(r.json()["devices"], "id") == _ids(template["devices"], "id")


def test_corrupt_scene_recovers_the_last_edit_and_every_result_ref(api_client):
    # Arrange
    scene = _create_demo(api_client)
    scene["devices"].append(
        {"id": "rx_009", "name": "Receiver", "kind": "rx", "position": [5.0, 3.0, 1.5]}
    )
    assert api_client.put(f"/api/projects/{PID}/scene", json=scene).status_code == 200
    for _ in range(SOLVES):
        r = api_client.post(f"/api/projects/{PID}/simulate/paths", json=MOCK)
        assert r.status_code == 200, r.text
    before = api_client.get(f"/api/projects/{PID}/scene").json()
    _corrupt_scene_file(api_client)

    # Act
    r = api_client.get(f"/api/projects/{PID}/scene")

    # Assert
    assert r.status_code == 200, r.text
    recovered = r.json()
    assert "rx_009" in _ids(recovered["devices"], "id")
    assert _ids(recovered["result_sets"], "result_id") == _ids(
        before["result_sets"], "result_id"
    )
    assert len(recovered["result_sets"]) == SOLVES
