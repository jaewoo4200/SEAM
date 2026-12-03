"""Authored-pose rules of routed receivers (``Device.route``).

A routed receiver's ``position`` is its route's start (waypoint 1), its
velocity comes from the route, and a per-waypoint start orientation equals its
``orientation_deg``. These are not schema rules (the runtime parks and moves
devices through validated assignment); PUT /scene refuses a body that breaks
them and the validation report lists every receiver that does.
"""

from __future__ import annotations

import math
from collections.abc import Iterator, Sequence
from typing import Optional

from seam_studio.schemas.devices import DeviceRoute
from seam_studio.schemas.motion import POSE_TOL_DEG, POSE_TOL_M
from seam_studio.schemas.scene import Scene


# Codes of route_pose_problems. They describe the authored scene only: a solve
# moves routed receivers and sets their velocity on its own copy, so these
# never block an RF compile (device poses are not RF geometry).
ROUTE_POSE_CODES = frozenset(
    {"ROUTE_START_MISMATCH", "ROUTE_VELOCITY_SET", "ROUTE_ORIENTATION_MISMATCH"}
)


def _fmt(v: Sequence[float]) -> str:
    """``(10, 0, 1.5)``: short coordinates for messages."""
    return "(" + ", ".join(f"{float(c):.6g}" for c in v) + ")"


def route_pose_problems(scene: Scene) -> Iterator[tuple[str, str, str]]:
    """Every ``(device_id, code, message)`` authored-pose inconsistency of a
    routed receiver, in device order."""
    for d in scene.devices:
        r = d.route
        if r is None:
            continue
        if math.dist(d.position, r.waypoints[0]) > POSE_TOL_M:
            yield (
                d.id,
                "ROUTE_START_MISMATCH",
                f"{d.id} starts its route at {_fmt(r.waypoints[0])} but its position is "
                f"{_fmt(d.position)}. The position is the route's start (waypoint 1): "
                "move the device (its route moves with it) or set the start to the position.",
            )
        if d.velocity_m_s is not None:
            yield (
                d.id,
                "ROUTE_VELOCITY_SET",
                f"{d.id} follows a route, so its velocity comes from the route. "
                "Clear its velocity (velocity_m_s: null).",
            )
        o0 = r.orientations_deg[0] if r.orientations_deg else None
        if o0 is not None and any(
            abs(float(a) - float(b)) > POSE_TOL_DEG for a, b in zip(d.orientation_deg, o0)
        ):
            yield (
                d.id,
                "ROUTE_ORIENTATION_MISMATCH",
                f"{d.id}'s orientation at the start {_fmt(o0)} differs from its orientation "
                f"{_fmt(d.orientation_deg)}. They must match: change one of them.",
            )


def route_pose_problem(scene: Scene) -> Optional[tuple[str, str]]:
    """``(code, message)`` of the first authored-pose inconsistency, or None."""
    for _dev_id, code, message in route_pose_problems(scene):
        return code, message
    return None


def shifted_route(
    route: DeviceRoute, delta: Sequence[float], start: Sequence[float]
) -> DeviceRoute:
    """``route`` moved by ``delta`` with waypoint 1 set exactly to ``start``.

    Assigning the start (instead of adding the delta to it) keeps
    ``position == waypoints[0]`` exact at large coordinates. Returns a copy."""
    moved = [[float(w[k]) + float(delta[k]) for k in range(3)] for w in route.waypoints[1:]]
    return route.model_copy(update={"waypoints": [[float(c) for c in start], *moved]})
