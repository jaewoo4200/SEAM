"""Pacing helpers shared by ActorTrajectory and DeviceRoute.

A mixin without fields: neither model's field order nor its dump changes (a
field-carrying base class would reorder ActorTrajectory's dump and move the
scene hash of every scene with an actor trajectory).
"""

import math
from typing import Literal

MotionMode = Literal["once", "loop", "pingpong"]

# A routed receiver "is at its route start" within this tolerance (PUT pose
# check, plain-solve velocity rule). Start waypoints are always assigned
# exactly, so the tolerance only absorbs JSON round trips.
POSE_TOL_M = 1e-6
POSE_TOL_DEG = 1e-6


class PacedPathMixin:
    """Mode and duration of a path of ``waypoints`` paced by ``dt_s`` or ``speed_m_s``."""

    def resolved_mode(self) -> str:
        mode = getattr(self, "mode", None)
        if mode is not None:
            return mode
        return "loop" if getattr(self, "loop", False) else "once"

    def segment_lengths_m(self) -> list[float]:
        return [math.dist(a, b) for a, b in zip(self.waypoints, self.waypoints[1:])]

    def duration_s(self) -> float:
        """Time of one pass from the first waypoint to the last."""
        if self.speed_m_s is None:
            return self.dt_s * max(len(self.waypoints) - 1, 0)
        return sum(self.segment_lengths_m()) / self.speed_m_s
