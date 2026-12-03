"""Radio devices (transmitters/receivers) placed in the canonical scene.

Decision: device ids are short ("tx_001", "rx_001"), not path-like prim ids.
Devices are not geometry prims; result schemas reference these short ids
directly (HANDOFF.md section 11 examples). The frontend scene tree shows them
under a synthetic "/devices" node.
"""

import math
from typing import Literal, Optional

from pydantic import Field, model_validator

from .common import StrictModel, Vec3
from .motion import PacedPathMixin


def _is_none(value: object) -> bool:
    return value is None


class Antenna(StrictModel):
    # Sionna RT antenna pattern name ("iso", "dipole", "hw_dipole", "tr38901").
    pattern: str = "iso"
    polarization: Literal["V", "H", "VH", "cross"] = "V"
    num_rows: int = Field(default=1, ge=1)
    num_cols: int = Field(default=1, ge=1)
    # Element spacing in wavelengths (sionna PlanarArray convention; 0.5 =
    # half-wavelength). Exposed for parity with the Sionna RT GUI array panel.
    vertical_spacing: float = Field(default=0.5, gt=0.0)
    horizontal_spacing: float = Field(default=0.5, gt=0.0)


class DeviceRoute(StrictModel, PacedPathMixin):
    """A receiver's own route. waypoints[0] is the device's position (t = 0).

    Paced like ActorTrajectory (PacedPathMixin). Waypoints are counted from 1
    in messages, and waypoint 1 is called "the start". Never mutated in place:
    editors build a new route.
    """

    waypoints: list[Vec3]
    # Seconds per waypoint step, whatever the step's length. Ignored while
    # speed_m_s is set.
    dt_s: float = Field(default=1.0, gt=0.0)
    # Constant travel speed [m/s]: each segment takes length / speed.
    speed_m_s: Optional[float] = Field(default=None, gt=0.0, exclude_if=_is_none)
    # once: stop at the last waypoint; loop: jump back to the start; pingpong:
    # reverse direction at each end.
    mode: Literal["once", "loop", "pingpong"] = "once"
    # Optional [yaw, pitch, roll] per waypoint, parallel to waypoints; a null
    # entry takes the neighbouring waypoint's orientation.
    orientations_deg: Optional[list[Optional[Vec3]]] = Field(
        default=None, exclude_if=_is_none
    )

    @model_validator(mode="after")
    def _check_route(self) -> "DeviceRoute":
        n = len(self.waypoints)
        if n < 2:
            raise ValueError(
                f"a route needs at least 2 waypoints (got {n}): add a second point"
            )
        for i, w in enumerate(self.waypoints):
            if not all(math.isfinite(c) for c in w):
                name = "the start (waypoint 1)" if i == 0 else f"waypoint {i + 1}"
                raise ValueError(f"route {name} is not a finite number: {list(w)}")
        if not math.isfinite(self.dt_s) or (
            self.speed_m_s is not None and not math.isfinite(self.speed_m_s)
        ):
            raise ValueError("route dt_s and speed_m_s must be finite numbers")
        if sum(self.segment_lengths_m()) <= 0.0:
            raise ValueError(
                "route has no length: all its waypoints are at the same point. "
                "Move one of them, or remove the route to keep the receiver fixed."
            )
        o = self.orientations_deg
        if o is not None:
            if len(o) != n:
                raise ValueError(
                    f"orientations_deg must be parallel to waypoints ({len(o)} != {n})"
                )
            for i, e in enumerate(o):
                if e is not None and not all(math.isfinite(c) for c in e):
                    raise ValueError(
                        f"route orientation {i + 1} is not a finite number: {list(e)}"
                    )
        return self


class Device(StrictModel):
    id: str = Field(pattern=r"^[a-z0-9_\-]+$")
    name: str = ""
    kind: Literal["tx", "rx"]
    position: Vec3
    # Yaw, pitch, roll in degrees (ENU frame).
    orientation_deg: Vec3 = Field(default_factory=lambda: [0.0, 0.0, 0.0])
    # Velocity [vx, vy, vz] m/s in the scene's Z-up world frame. When set, the
    # Sionna backend applies it to this device's Transmitter/Receiver so solved
    # paths carry a per-path Doppler shift (f_d = v.k/lambda). None (default) =
    # stationary; the device geometry/ray tracing is unaffected either way.
    velocity_m_s: Optional[Vec3] = None
    # Transmit power; ignored for rx.
    power_dbm: float = 30.0
    antenna: Antenna = Field(default_factory=Antenna)
    # Display color for viewer markers; defaults by kind per the AODT legend
    # (TX red, UE/RX blue) when not explicitly set.
    color: Optional[str] = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    # The receiver's own route; None = fixed at position. Declared last and
    # left out of dumps when None, so scenes without routes stay byte-identical
    # (and keep their hashes). "position is the route's start" and "receivers
    # only" are checked at PUT /scene and by Scene, not here: runtime code
    # assigns poses in place and validate_assignment reruns model validators.
    route: Optional[DeviceRoute] = Field(default=None, exclude_if=_is_none)

    @model_validator(mode="after")
    def _default_color_by_kind(self) -> "Device":
        if self.color is None:
            object.__setattr__(
                self, "color", "#ff0000" if self.kind == "tx" else "#2e9bff"
            )
        return self
