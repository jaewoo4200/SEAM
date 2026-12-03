"""Device.route schema: DeviceRoute rules and the two Scene-level route rules.

Error cases 1, 2, 8 and 9 of the investigation's table (rx_route_model.md section 4),
plus the transmitter rule (decision 2) and the shape of a routed receiver's JSON.
"""

import json
import math

import pytest
from pydantic import ValidationError

from seam_studio.schemas.devices import Device, DeviceRoute
from seam_studio.schemas.motion import POSE_TOL_DEG, POSE_TOL_M, PacedPathMixin
from seam_studio.schemas.scene import Actor, ActorTrajectory, Scene

from .conftest import make_demo_scene


def _route(**kw) -> dict:
    base = {"waypoints": [[10.0, 0.0, 1.5], [30.0, 0.0, 1.5], [30.0, 20.0, 1.5]]}
    base.update(kw)
    return base


def _message(exc: pytest.ExceptionInfo) -> str:
    return " | ".join(e["msg"] for e in exc.value.errors())


def _scene_with(devices: list[dict], actors: list[dict] | None = None) -> Scene:
    base = make_demo_scene(with_devices=False).model_dump(mode="json")
    base["devices"] = devices
    base["actors"] = actors or []
    return Scene.model_validate(base)


RX_ROUTED = {
    "id": "rx_001",
    "kind": "rx",
    "position": [10.0, 0.0, 1.5],
    "route": _route(),
}


# ------------------------------------------------------------- DeviceRoute


class TestDeviceRoute:
    def test_defaults(self):
        r = DeviceRoute.model_validate(_route())
        assert r.dt_s == 1.0
        assert r.speed_m_s is None
        assert r.mode == "once"
        assert r.orientations_deg is None
        assert r.resolved_mode() == "once"
        assert r.segment_lengths_m() == [20.0, 20.0]
        assert r.duration_s() == 2.0  # dt pacing: 2 steps of 1 s

    def test_speed_pacing_duration(self):
        r = DeviceRoute.model_validate(_route(speed_m_s=2.0))
        assert r.duration_s() == pytest.approx(20.0)

    @pytest.mark.parametrize("n", [0, 1])
    def test_route_needs_two_waypoints(self, n):
        with pytest.raises(ValidationError) as exc:
            DeviceRoute.model_validate({"waypoints": [[1.0, 2.0, 3.0]] * n})
        assert f"a route needs at least 2 waypoints (got {n}): add a second point" in _message(exc)

    def test_waypoint_must_have_three_coordinates(self):
        with pytest.raises(ValidationError):
            DeviceRoute.model_validate({"waypoints": [[0.0, 0.0, 0.0], [1.0, 0.0]]})

    def test_zero_length_route_rejected(self):
        with pytest.raises(ValidationError) as exc:
            DeviceRoute.model_validate({"waypoints": [[5.0, 5.0, 1.5]] * 3})
        msg = _message(exc)
        assert "route has no length: all its waypoints are at the same point" in msg
        assert "remove the route to keep the receiver fixed" in msg

    def test_repeated_waypoints_allowed(self):
        r = DeviceRoute.model_validate(
            {"waypoints": [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [3.0, 4.0, 0.0]]}
        )
        assert r.segment_lengths_m() == [0.0, 5.0]

    @pytest.mark.parametrize(
        "waypoints, where",
        [
            ([[math.nan, 0.0, 0.0], [1.0, 0.0, 0.0]], "the start (waypoint 1)"),
            ([[0.0, 0.0, 0.0], [1.0, math.inf, 0.0]], "waypoint 2"),
        ],
    )
    def test_non_finite_rejected(self, waypoints, where):
        with pytest.raises(ValidationError) as exc:
            DeviceRoute.model_validate({"waypoints": waypoints})
        assert f"route {where} is not a finite number" in _message(exc)

    @pytest.mark.parametrize("field", ["dt_s", "speed_m_s"])
    def test_non_finite_pacing_rejected(self, field):
        with pytest.raises(ValidationError) as exc:
            DeviceRoute.model_validate(_route(**{field: math.inf}))
        assert "route dt_s and speed_m_s must be finite numbers" in _message(exc)

    @pytest.mark.parametrize("value", [0.0, -1.5])
    def test_speed_must_be_positive(self, value):
        with pytest.raises(ValidationError) as exc:
            DeviceRoute.model_validate(_route(speed_m_s=value))
        assert exc.value.errors()[0]["loc"] == ("speed_m_s",)

    @pytest.mark.parametrize("value", [0.0, -1.0])
    def test_dt_must_be_positive(self, value):
        with pytest.raises(ValidationError) as exc:
            DeviceRoute.model_validate(_route(dt_s=value))
        assert exc.value.errors()[0]["loc"] == ("dt_s",)

    def test_mode_values(self):
        for mode in ("once", "loop", "pingpong"):
            assert DeviceRoute.model_validate(_route(mode=mode)).resolved_mode() == mode
        with pytest.raises(ValidationError):
            DeviceRoute.model_validate(_route(mode="bounce"))

    def test_orientations_parallel(self):
        with pytest.raises(ValidationError) as exc:
            DeviceRoute.model_validate(
                _route(
                    waypoints=[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0], [3.0, 0.0, 0.0]],
                    orientations_deg=[[0.0, 0.0, 0.0], None, [90.0, 0.0, 0.0]],
                )
            )
        assert "orientations_deg must be parallel to waypoints (3 != 4)" in _message(exc)

    def test_orientations_may_hold_nulls(self):
        r = DeviceRoute.model_validate(
            _route(orientations_deg=[[0.0, 0.0, 0.0], None, [90.0, 0.0, 0.0]])
        )
        assert r.orientations_deg[1] is None

    def test_non_finite_orientation_rejected(self):
        with pytest.raises(ValidationError) as exc:
            DeviceRoute.model_validate(
                _route(orientations_deg=[[0.0, 0.0, 0.0], [math.nan, 0.0, 0.0], None])
            )
        assert "route orientation 2 is not a finite number" in _message(exc)

    def test_unknown_key_rejected(self):
        with pytest.raises(ValidationError):
            DeviceRoute.model_validate(_route(loop=True))

    def test_optional_fields_left_out_of_dump_when_none(self):
        r = DeviceRoute.model_validate(_route())
        assert list(r.model_dump()) == ["waypoints", "dt_s", "mode"]
        full = DeviceRoute.model_validate(
            _route(speed_m_s=1.5, orientations_deg=[None, None, None])
        )
        assert list(full.model_dump()) == [
            "waypoints", "dt_s", "speed_m_s", "mode", "orientations_deg",
        ]


def test_pose_tolerances_are_tiny():
    assert 0 < POSE_TOL_M <= 1e-6
    assert 0 < POSE_TOL_DEG <= 1e-6


def test_actor_trajectory_uses_the_shared_mixin():
    assert issubclass(ActorTrajectory, PacedPathMixin)
    assert issubclass(DeviceRoute, PacedPathMixin)
    t = ActorTrajectory(waypoints=[[0.0, 0.0, 0.0], [3.0, 4.0, 0.0]], dt_s=0.5, loop=True)
    assert t.resolved_mode() == "loop"
    assert t.duration_s() == 0.5
    assert ActorTrajectory(waypoints=[[0.0, 0.0, 0.0]]).duration_s() == 0.0
    assert ActorTrajectory().duration_s() == 0.0
    sp = ActorTrajectory(waypoints=[[0.0, 0.0, 0.0], [3.0, 4.0, 0.0]], speed_m_s=2.0)
    assert sp.duration_s() == 2.5


# ------------------------------------------------------------- Device.route


class TestDeviceField:
    def test_route_free_device_has_no_route_key(self):
        d = Device(id="rx_001", kind="rx", position=[0.0, 0.0, 1.5])
        assert d.route is None
        assert "route" not in d.model_dump()
        assert "route" not in json.loads(d.model_dump_json())
        # velocity_m_s keeps dumping null (unchanged)
        assert d.model_dump()["velocity_m_s"] is None

    def test_route_is_last_key(self):
        d = Device.model_validate(RX_ROUTED)
        assert list(d.model_dump())[-1] == "route"

    def test_routed_rx_json_shape(self):
        doc = {
            "id": "rx_001", "name": "Receiver", "kind": "rx",
            "position": [10.0, 0.0, 1.5],
            "route": _route(speed_m_s=1.5),
        }
        dumped = json.loads(Device.model_validate(doc).model_dump_json())
        assert dumped["route"] == {
            "waypoints": [[10.0, 0.0, 1.5], [30.0, 0.0, 1.5], [30.0, 20.0, 1.5]],
            "dt_s": 1.0, "speed_m_s": 1.5, "mode": "once",
        }
        assert list(dumped) == [
            "id", "name", "kind", "position", "orientation_deg", "velocity_m_s",
            "power_dbm", "antenna", "color", "route",
        ]

    def test_device_has_no_pose_validator(self):
        # Runtime code assigns poses in place (validate_assignment=True reruns model
        # validators): a routed device must accept a position off its route.
        d = Device.model_validate(RX_ROUTED)
        d.position = [99.0, 99.0, 1.5]
        d.velocity_m_s = [1.0, 0.0, 0.0]
        assert d.position == [99.0, 99.0, 1.5]

    def test_route_round_trip(self):
        d = Device.model_validate(RX_ROUTED)
        again = Device.model_validate_json(d.model_dump_json())
        assert again == d


# ------------------------------------------------------------- Scene rules


class TestSceneRouteRules:
    def test_routed_rx_scene_is_valid(self):
        s = _scene_with([{"id": "tx_001", "kind": "tx", "position": [0.0, 0.0, 10.0]}, RX_ROUTED])
        assert s.device_by_id("rx_001").route is not None

    def test_transmitter_route_rejected(self):
        tx = {"id": "tx_001", "kind": "tx", "position": [10.0, 0.0, 1.5], "route": _route()}
        with pytest.raises(ValidationError) as exc:
            _scene_with([tx])
        assert (
            "tx_001 is a transmitter; only receivers can follow a route. "
            "Remove the route or make tx_001 a receiver."
        ) in _message(exc)

    def test_routed_rx_cannot_ride_an_actor(self):
        actor = {"id": "uav_001", "kind": "uav", "position": [0.0, 0.0, 30.0],
                 "attached_device_ids": ["rx_001"]}
        with pytest.raises(ValidationError) as exc:
            _scene_with([RX_ROUTED], [actor])
        msg = _message(exc)
        assert "rx_001 has a route and also rides actor uav_001." in msg
        assert "remove the route, or detach rx_001 from uav_001" in msg

    def test_unrouted_rider_still_valid(self):
        rx = {"id": "rx_001", "kind": "rx", "position": [0.0, 0.0, 30.5]}
        actor = {"id": "uav_001", "kind": "uav", "position": [0.0, 0.0, 30.0],
                 "attached_device_ids": ["rx_001"]}
        s = _scene_with([rx], [actor])
        assert s.actors[0].attached_device_ids == ["rx_001"]

    def test_dangling_attached_ids_stay_legal(self):
        actor = {"id": "uav_001", "kind": "uav", "position": [0.0, 0.0, 30.0],
                 "attached_device_ids": ["rx_gone"]}
        s = _scene_with([RX_ROUTED], [actor])
        assert s.actors[0].attached_device_ids == ["rx_gone"]

    def test_pose_mismatch_is_not_a_schema_rule(self):
        # The start == position invariant is checked at PUT /scene, not here
        # (GET /scene in live mode returns moved positions).
        rx = {**RX_ROUTED, "position": [50.0, 50.0, 1.5], "velocity_m_s": [1.0, 0.0, 0.0]}
        s = _scene_with([rx])
        assert s.devices[0].position == [50.0, 50.0, 1.5]

    def test_actor_model_unchanged(self):
        a = Actor(id="car_001", kind="car", position=[0.0, 0.0, 0.0])
        assert "route" not in a.model_dump()
