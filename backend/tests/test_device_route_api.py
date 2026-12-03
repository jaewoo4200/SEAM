"""Device.route on the authored save paths (phase B3 of the device-route blueprint).

PUT /scene pose check, validation codes, device import upsert, live state, undo,
drag preview, the npz probe, the load fallback reason and the old-client case.
Error cases 6, 8, 10, 12 and 13 of rx_route_model.md section 4.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path

import pytest

from seam_studio.schemas.devices import DeviceRoute
from seam_studio.schemas.scene import Scene
from seam_studio.services.project_store import (
    RECOVERY_DIRNAME,
    RECOVERY_FILENAME,
    SCENE_FILENAME,
)

PID = "route_api"
BASE = f"/api/projects/{PID}"
MOCK = {"config": {"backend": "mock"}}
START = [10.0, 0.0, 1.5]  # rx_001 of the demo template
WAYPOINTS = [START, [30.0, 0.0, 1.5], [30.0, 20.0, 1.5]]


def _create(client) -> dict:
    r = client.post(
        "/api/projects", json={"name": "Route API", "template": "demo", "project_id": PID}
    )
    assert r.status_code == 201, r.text
    return client.get(f"{BASE}/scene").json()


def _device(scene: dict, dev_id: str) -> dict:
    return next(d for d in scene["devices"] if d["id"] == dev_id)


def _actor(scene: dict, actor_id: str) -> dict:
    return next(a for a in scene["actors"] if a["id"] == actor_id)


def _with_route(scene: dict, dev_id: str = "rx_001", **route) -> dict:
    out = json.loads(json.dumps(scene))
    _device(out, dev_id)["route"] = {"waypoints": WAYPOINTS, "speed_m_s": 1.5, **route}
    return out


def _put(client, scene: dict):
    return client.put(f"{BASE}/scene", json=scene)


def _routed(client) -> dict:
    r = _put(client, _with_route(_create(client)))
    assert r.status_code == 200, r.text
    return r.json()


def _project_dir(client) -> Path:
    return Path(client.get(f"/api/projects/{PID}").json()["path"])


def _write_scene_file(client, scene: dict, *, recovery: bool = False) -> None:
    """Hand-edit the stored scene (a file written outside PUT)."""
    project_dir = _project_dir(client)
    text = json.dumps(scene, indent=2)
    (project_dir / SCENE_FILENAME).write_text(text, encoding="utf-8")
    if recovery:
        (project_dir / RECOVERY_DIRNAME / RECOVERY_FILENAME).write_text(text, encoding="utf-8")


# ------------------------------------------------------------ PUT pose check


def test_put_accepts_a_routed_rx_at_its_start(api_client):
    saved = _routed(api_client)

    stored = api_client.get(f"{BASE}/scene").json()
    assert _device(saved, "rx_001")["route"]["waypoints"] == WAYPOINTS
    assert _device(stored, "rx_001")["route"]["waypoints"] == WAYPOINTS
    assert "route" not in _device(stored, "tx_001_rx")


def test_put_rejects_position_off_route_start(api_client):
    scene = _with_route(_create(api_client))
    _device(scene, "rx_001")["position"] = [12.0, 0.0, 1.5]

    r = _put(api_client, scene)

    assert r.status_code == 422, r.text
    detail = r.json()["detail"]
    assert isinstance(detail, str)
    assert detail.startswith(
        "rx_001 starts its route at (10, 0, 1.5) but its position is (12, 0, 1.5)."
    )
    assert "move the device (its route moves with it)" in detail
    assert "route" not in _device(api_client.get(f"{BASE}/scene").json(), "rx_001")


def test_put_rejects_velocity_on_routed_rx(api_client):
    scene = _with_route(_create(api_client))
    _device(scene, "rx_001")["velocity_m_s"] = [1.0, 0.0, 0.0]

    r = _put(api_client, scene)

    assert r.status_code == 422, r.text
    assert r.json()["detail"] == (
        "rx_001 follows a route, so its velocity comes from the route. "
        "Clear its velocity (velocity_m_s: null)."
    )


def test_put_rejects_orientation_mismatch(api_client):
    scene = _with_route(
        _create(api_client), orientations_deg=[[90.0, 0.0, 0.0], None, None]
    )

    r = _put(api_client, scene)

    assert r.status_code == 422, r.text
    assert r.json()["detail"] == (
        "rx_001's orientation at the start (90, 0, 0) differs from its orientation "
        "(0, 0, 0). They must match: change one of them."
    )
    _device(scene, "rx_001")["orientation_deg"] = [90.0, 0.0, 0.0]
    assert _put(api_client, scene).status_code == 200


def test_put_tolerates_a_start_within_the_pose_tolerance(api_client):
    scene = _with_route(_create(api_client))
    _device(scene, "rx_001")["position"] = [10.0 + 1e-9, 0.0, 1.5]

    assert _put(api_client, scene).status_code == 200


def test_put_route_on_a_transmitter_names_the_device(api_client):
    scene = _with_route(_create(api_client), dev_id="tx_001")
    _device(scene, "tx_001")["route"]["waypoints"] = [
        [-9.0, 7.0, 10.5], [0.0, 7.0, 10.5]
    ]

    r = _put(api_client, scene)

    assert r.status_code == 422, r.text
    assert "tx_001 is a transmitter; only receivers can follow a route" in r.text


# --------------------------------------------------------- validation report


def test_validate_reports_route_pose_codes(api_client):
    scene = _create(api_client)
    for dev_id in ("rx_001", "tx_001_rx", "tx_002_rx"):
        pos = _device(scene, dev_id)["position"]
        _device(scene, dev_id)["route"] = {
            "waypoints": [pos, [pos[0] + 5.0, pos[1], pos[2]]]
        }
    _device(scene, "rx_001")["position"] = [11.0, 0.0, 1.5]
    _device(scene, "tx_001_rx")["velocity_m_s"] = [0.0, 1.0, 0.0]
    _device(scene, "tx_002_rx")["route"]["orientations_deg"] = [[45.0, 0.0, 0.0], None]
    _write_scene_file(api_client, scene)

    r = api_client.post(f"{BASE}/scene/validate")

    assert r.status_code == 200, r.text
    report = r.json()
    route_issues = {
        i["code"]: i for i in report["issues"] if i["code"].startswith("ROUTE_")
    }
    assert set(route_issues) == {
        "ROUTE_START_MISMATCH", "ROUTE_VELOCITY_SET", "ROUTE_ORIENTATION_MISMATCH"
    }
    assert route_issues["ROUTE_START_MISMATCH"]["device_id"] == "rx_001"
    assert route_issues["ROUTE_VELOCITY_SET"]["device_id"] == "tx_001_rx"
    assert route_issues["ROUTE_ORIENTATION_MISMATCH"]["device_id"] == "tx_002_rx"
    for issue in route_issues.values():
        assert issue["severity"] == "error"
        assert issue["suggested_actions"]
    assert report["ok"] is False


def test_validate_is_quiet_for_a_consistent_route(api_client):
    _routed(api_client)

    report = api_client.post(f"{BASE}/scene/validate").json()

    codes = {i["code"] for i in report["issues"]}
    assert not {c for c in codes if c.startswith("ROUTE_")}
    assert "ATTACHED_DEVICE_MISSING" not in codes


def test_validate_warns_on_missing_attached_device(api_client):
    scene = _create(api_client)
    _actor(scene, "uav_001")["attached_device_ids"] = ["rx_gone"]
    assert _put(api_client, scene).status_code == 200

    report = api_client.post(f"{BASE}/scene/validate").json()

    missing = [i for i in report["issues"] if i["code"] == "ATTACHED_DEVICE_MISSING"]
    assert len(missing) == 1
    assert missing[0]["severity"] == "warning"
    assert missing[0]["device_id"] == "rx_gone"
    assert missing[0]["message"] == (
        "actor 'uav_001' lists attached device 'rx_gone', which is not in the scene"
    )
    assert missing[0]["suggested_actions"] == [
        "Remove the id from the actor's Attached devices",
        "Or add the device back",
    ]


# ----------------------------------------------------------- import upsert


def _import(client, devices: list[dict]):
    return client.post(f"{BASE}/import/devices", json={"devices": devices})


def test_import_upsert_shifts_route(api_client):
    _routed(api_client)

    r = _import(api_client, [{"id": "rx_001", "position": [20.0, 5.0, 2.5]}])

    assert r.status_code == 200, r.text
    assert r.json()["updated_ids"] == ["rx_001"]
    assert (
        "device 'rx_001' already existed; updated its position/parameters in place; "
        "its route moved with it"
    ) in r.json()["warnings"]
    rx = _device(api_client.get(f"{BASE}/scene").json(), "rx_001")
    assert rx["position"] == [20.0, 5.0, 2.5]
    assert rx["route"]["waypoints"] == [[20.0, 5.0, 2.5], [40.0, 5.0, 2.5], [40.0, 25.0, 2.5]]
    assert rx["route"]["speed_m_s"] == 1.5
    assert api_client.post(f"{BASE}/scene/validate").json()["ok"] is True


def test_import_upsert_of_a_plain_device_keeps_its_warning(api_client):
    _create(api_client)

    r = _import(api_client, [{"id": "rx_001", "position": [20.0, 5.0, 2.5]}])

    assert r.status_code == 200, r.text
    assert r.json()["warnings"] == [
        "device 'rx_001' already existed; updated its position/parameters in place"
    ]
    assert "route" not in _device(api_client.get(f"{BASE}/scene").json(), "rx_001")


def test_import_cannot_make_routed_rx_a_tx(api_client):
    _routed(api_client)

    r = _import(api_client, [{"id": "rx_001", "kind": "tx", "position": START}])

    assert r.status_code == 400, r.text
    assert r.json()["detail"] == (
        "device 'rx_001': follows a route, and only receivers can. "
        "Remove its route before importing it as a transmitter."
    )
    assert _device(api_client.get(f"{BASE}/scene").json(), "rx_001")["kind"] == "rx"


def test_import_refuses_velocity_on_routed_rx(api_client):
    _routed(api_client)

    r = _import(
        api_client, [{"id": "rx_001", "position": START, "velocity_m_s": [1.0, 0.0, 0.0]}]
    )

    assert r.status_code == 400, r.text
    assert r.json()["detail"] == (
        "device 'rx_001': follows a route, so its velocity comes from the route; "
        "leave velocity out of the import."
    )


def test_import_orientation_onto_routed_rx(api_client):
    scene = _with_route(_create(api_client), orientations_deg=[[0.0, 0.0, 0.0], None, None])
    assert _put(api_client, scene).status_code == 200

    refused = _import(
        api_client, [{"id": "rx_001", "position": START, "orientation_deg": [30.0, 0.0, 0.0]}]
    )
    assert refused.status_code == 400, refused.text
    assert "its route sets its orientation per waypoint" in refused.json()["detail"]

    # Without per-waypoint orientations the import may set the orientation.
    plain = _with_route(api_client.get(f"{BASE}/scene").json())
    assert _put(api_client, plain).status_code == 200
    ok = _import(
        api_client, [{"id": "rx_001", "position": START, "orientation_deg": [30.0, 0.0, 0.0]}]
    )
    assert ok.status_code == 200, ok.text
    rx = _device(api_client.get(f"{BASE}/scene").json(), "rx_001")
    assert rx["orientation_deg"] == [30.0, 0.0, 0.0]


def test_shift_sets_start_exactly_at_large_coordinates():
    from seam_studio.services.device_routes import route_pose_problem, shifted_route

    origin = [320_000.1, 4_150_000.3, 37.7]
    route = DeviceRoute(waypoints=[origin, [320_010.7, 4_150_000.3, 37.7]])
    target = [119_143.852, 1_052_742.391, 1.713]
    delta = [target[k] - origin[k] for k in range(3)]
    # The values must expose "origin + delta": on every axis it misses target.
    assert all(origin[k] + delta[k] != target[k] for k in range(3))

    moved = shifted_route(route, delta, target)

    assert moved.waypoints[0] == target  # exact, not origin + delta
    # The start is assigned, whatever the delta says.
    off = [c + 1e-7 for c in target]
    assert shifted_route(route, delta, off).waypoints[0] == off
    assert moved.waypoints[1] == pytest.approx(
        [320_010.7 + delta[0], 4_150_000.3 + delta[1], 37.7 + delta[2]], abs=1e-6
    )
    assert route.waypoints[0] == origin  # never mutated in place
    scene = Scene(
        scene_id="s", name="s",
        devices=[{"id": "rx_001", "kind": "rx", "position": target, "route": moved}],
    )
    assert route_pose_problem(scene) is None


def test_import_upsert_at_large_coordinates_keeps_the_start_exact(api_client):
    scene = _create(api_client)
    far = [320_000.1, 4_150_000.3, 37.7]
    rx = _device(scene, "rx_001")
    rx["position"] = far
    rx["route"] = {"waypoints": [far, [320_010.7, 4_150_000.3, 37.7]]}
    assert _put(api_client, scene).status_code == 200
    target = [119_143.852, 1_052_742.391, 1.713]
    # The values must expose "start + delta": on every axis it misses target.
    assert all(far[k] + (target[k] - far[k]) != target[k] for k in range(3))

    r = _import(api_client, [{"id": "rx_001", "position": target}])

    assert r.status_code == 200, r.text
    stored = _device(api_client.get(f"{BASE}/scene").json(), "rx_001")
    assert stored["route"]["waypoints"][0] == stored["position"] == target
    assert api_client.post(f"{BASE}/scene/validate").json()["ok"] is True


# ---------------------------------------------------------------- live state


def test_live_state_skips_routed_rx(api_client):
    _routed(api_client)

    r = api_client.post(f"{BASE}/live/state", json={
        "devices": [
            {"id": "rx_001", "position": [50.0, 50.0, 1.5]},
            {"id": "tx_001_rx", "position": [1.0, 2.0, 3.0]},
        ],
        "persist": True,
    })

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["applied_devices"] == ["tx_001_rx"]
    assert body["unknown_ids"] == []
    assert (
        "rx_001 follows a route; live state does not move a routed receiver "
        "(remove its route to drive it live)"
    ) in body["warnings"]
    stored = api_client.get(f"{BASE}/scene").json()
    assert _device(stored, "rx_001")["position"] == START
    assert _device(stored, "tx_001_rx")["position"] == [1.0, 2.0, 3.0]


# ---------------------------------------------------------------- undo/redo


def test_undo_restores_route_and_position(api_client):
    routed = _routed(api_client)
    moved = json.loads(json.dumps(routed))
    rx = _device(moved, "rx_001")
    rx["position"] = [15.0, 2.0, 1.5]
    rx["route"]["waypoints"] = [[15.0, 2.0, 1.5], [35.0, 2.0, 1.5], [35.0, 22.0, 1.5]]
    assert _put(api_client, moved).status_code == 200

    first = api_client.post(f"{BASE}/scene/undo")
    assert first.status_code == 200, first.text
    after_one = _device(api_client.get(f"{BASE}/scene").json(), "rx_001")
    second = api_client.post(f"{BASE}/scene/undo")
    assert second.status_code == 200, second.text
    after_two = _device(api_client.get(f"{BASE}/scene").json(), "rx_001")
    redo = api_client.post(f"{BASE}/scene/redo")
    assert redo.status_code == 200, redo.text
    after_redo = _device(api_client.get(f"{BASE}/scene").json(), "rx_001")

    assert after_one["position"] == START
    assert after_one["route"]["waypoints"] == WAYPOINTS
    assert after_two["position"] == START
    assert "route" not in after_two
    assert after_redo["route"]["waypoints"] == WAYPOINTS


# ------------------------------------------------------------- drag preview


def test_drag_preview_of_routed_rx(api_client):
    routed = _routed(api_client)

    r = api_client.post(f"{BASE}/simulate/paths", json={
        **MOCK, "preview_move": {"kind": "device", "id": "rx_001", "position": [5.0, 5.0, 1.5]},
    })

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["result_id"] == "live_preview"
    # Parked off its route start, the receiver keeps today's "at rest" meaning.
    rx_paths = [p for p in body["paths"] if p["rx_id"] == "rx_001"]
    assert rx_paths
    assert all(abs(p.get("doppler_hz") or 0.0) < 1e-9 for p in rx_paths)
    stored = api_client.get(f"{BASE}/scene").json()
    assert _device(stored, "rx_001") == _device(routed, "rx_001")


# ---------------------------------------------------------------- npz probe


def test_npz_probe_drops_the_source_route():
    from seam_studio.services.channel_npz_export import _probe_device

    scene = Scene(
        scene_id="s", name="s",
        devices=[
            {"id": "tx_001", "kind": "tx", "position": [0.0, 0.0, 10.0]},
            {"id": "rx_001", "kind": "rx", "position": START,
             "route": {"waypoints": WAYPOINTS}},
        ],
    )

    probe = _probe_device(scene)

    assert probe.route is None
    assert "route" not in probe.model_dump(mode="json")
    assert scene.device_by_id("rx_001").route is not None


# ------------------------------------------------- load fallback, old client


def test_load_fallback_logs_reason(api_client, caplog):
    scene = _create(api_client)
    _device(scene, "rx_001")["route"] = {"waypoints": WAYPOINTS}
    _actor(scene, "uav_001")["attached_device_ids"] = ["rx_001"]
    _write_scene_file(api_client, scene)

    with caplog.at_level(logging.WARNING, logger="seam_studio.services.project_store"):
        r = api_client.get(f"{BASE}/scene")

    assert r.status_code == 200, r.text
    assert "route" not in _device(r.json(), "rx_001")  # recovered copy
    messages = [rec.getMessage() for rec in caplog.records]
    assert any(
        "failed validation (" in m
        and "rx_001 has a route and also rides actor uav_001" in m
        and "recovered from scene.last-good.json" in m
        for m in messages
    ), messages


def test_unreadable_scene_falls_back_and_editor_put_gets_409(api_client):
    # A newer version's scene (an unknown key stands in for the route an old
    # client cannot read) is written to the scene file and the recovery copy,
    # as a newer server's PUT does. The older reader shows the newest snapshot
    # it can parse, and its editor save is refused instead of overwriting.
    scene = _create(api_client)
    _device(scene, "rx_001")["name"] = "edited"
    edited = _put(api_client, scene)
    assert edited.status_code == 200, edited.text
    newer = edited.json()
    newer["revision"] = newer["revision"] + 1
    _device(newer, "rx_001")["name"] = "newer"
    _device(newer, "rx_001")["future_field"] = {"waypoints": WAYPOINTS}
    _write_scene_file(api_client, newer, recovery=True)

    shown = api_client.get(f"{BASE}/scene")

    assert shown.status_code == 200, shown.text
    assert _device(shown.json(), "rx_001")["name"] == "Street RX"  # last parseable snapshot
    stale = shown.json()
    _device(stale, "rx_001")["name"] = "old client edit"
    put = _put(api_client, stale)
    assert put.status_code == 409, put.text
    on_disk = json.loads((_project_dir(api_client) / SCENE_FILENAME).read_text("utf-8"))
    assert _device(on_disk, "rx_001")["future_field"] == {"waypoints": WAYPOINTS}
