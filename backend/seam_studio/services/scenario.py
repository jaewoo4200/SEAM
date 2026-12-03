"""Time-stepped multi-actor scenario simulation.

A scenario advances every trajectory-carrying actor frame by frame, moves any
devices attached to those actors and every receiver along its own route
(Device.route; a trajectory result replaces it per receiver), re-solves the
RF paths, and records
per-frame LinkMetrics for every tx->rx pair (plus the actor/device states and,
optionally, the full ray paths).

Backend handling (pinned):
- Sionna: the RF projection is compiled ONCE up front; each frame reuses the
  cached scene and moves the actor SceneObjects via apply_actor_states before
  solving (fast: one Mitsuba load for the whole scenario).
- Mock: there is no persistent scene, so each frame gets a deep-copied scene
  with the actors' authored positions overwritten and is solved normally. The
  mock backend only uses actor/prim anchors loosely, which is acceptable.

Metrics mirror the moving-RX trajectory service: RSS/path gain/RMS delay
spread from the per-pair paths, and SINR == SNR = RSS - noise_floor (no
interference model yet).

With ``request.sensing.enabled`` every frame also runs a sensing solve at the
frame's poses and records per-link detections plus a fused target estimate
(services/sensing_track.py) in ``ScenarioFrame.sensing``; with
``sensing.tracking.enabled`` the estimate also carries an EKF track that one
SensingTracker carries from frame to frame (frames run in time order).
"""

import math
from bisect import bisect_right
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from seam_studio.services import solve_ctx
from seam_studio.services import solver_inputs as si
from seam_studio.schemas.devices import Device, DeviceRoute
from seam_studio.schemas.actors import (
    ActorState,
    ScenarioDeviceState,
    LinkMetrics,
    ScenarioFrame,
    ScenarioResultSet,
    ScenarioSimulateRequest,
)
from seam_studio.schemas.materials import RFMaterialLibrary
from seam_studio.schemas.results import RayPath, TrajectoryResultSet, TrajectorySample
from seam_studio.schemas.scene import Actor, Scene
from seam_studio.schemas.simulation import SimulationConfig
from seam_studio.services.simulation_backends.base import (
    RayTracingBackend,
    collapse_thickness_notes,
    repeats_thickness_note,
)
from seam_studio.services.simulation_backends.sionna_backend import _array_key, noise_floor_dbm


def _wrap_progress(u: float, span: float, mode: str) -> float:
    """Fold unbounded progress ``u`` into [0, span] for a trajectory mode:
    - once:     clamp at the ends;
    - loop:     wrap - traversal jumps back to the start (no closing segment);
    - pingpong: reflect at both ends (0..span..0..).
    """
    if mode == "once":
        return max(0.0, min(u, span))
    if mode == "loop":
        return u % span
    # pingpong: triangle wave with period 2*span.
    period = 2.0 * span
    phase = u % period
    return phase if phase <= span else period - phase


def _param_at_distance(lengths: list[float], d: float) -> float:
    """Waypoint parameter s at arc length ``d``; zero-length segments are
    crossed instantly."""
    acc = 0.0
    for k, seg in enumerate(lengths):
        if seg > 0.0 and d <= acc + seg:
            return k + (d - acc) / seg
        acc += seg
    return float(len(lengths))


def _trajectory_param(traj, time_s: float) -> float:
    """Continuous waypoint parameter s in [0, n-1] at ``time_s``.

    Without a speed, s advances by 1 per trajectory dt_s (every segment takes
    dt_s, however long). With ``speed_m_s`` the arc length advances at that
    speed, so each segment takes length / speed; the mode then folds the
    distance over the polyline length instead of the waypoint count.
    """
    n = len(traj.waypoints)
    if n <= 1:
        return 0.0
    mode = traj.resolved_mode()
    if traj.speed_m_s is None:
        return _wrap_progress(time_s / traj.dt_s, float(n - 1), mode)
    lengths = traj.segment_lengths_m()
    total = sum(lengths)
    if total <= 0.0:
        return 0.0
    d = _wrap_progress(time_s * traj.speed_m_s, total, mode)
    return _param_at_distance(lengths, d)


def _leg_at(path, time_s: float) -> tuple[int, float]:
    """(leg index i, fraction in [0, 1]) of a path of >= 2 waypoints at ``time_s``."""
    s = _trajectory_param(path, time_s)
    i = max(0, min(int(math.floor(s)), len(path.waypoints) - 2))
    return i, s - i


def path_position_at(path, fallback, time_s: float) -> list[float]:
    """Position on a paced path (ActorTrajectory or DeviceRoute) at ``time_s``:
    LINEAR INTERPOLATION between the waypoints (smooth motion), honoring
    once/loop/pingpong modes. Without a path: ``fallback``. The one pacing
    function of actors and routed receivers (the frontend's route preview
    mirrors it, pinned by tests/data/route_pacing_fixture.json)."""
    if path is None or not path.waypoints:
        return [float(c) for c in fallback]
    if len(path.waypoints) == 1:
        return [float(c) for c in path.waypoints[0]]
    i, frac = _leg_at(path, time_s)
    a, b = path.waypoints[i], path.waypoints[i + 1]
    return [float(a[k]) + (float(b[k]) - float(a[k])) * frac for k in range(3)]


def actor_position_at(actor: Actor, time_s: float) -> list[float]:
    """Actor base position at ``time_s`` (``path_position_at`` of its
    trajectory). Actors without a trajectory stay at their authored position."""
    return path_position_at(actor.trajectory, actor.position, time_s)


def actor_heading_at(actor: Actor, time_s: float, eps_s: float = 1e-3) -> float:
    """Yaw (deg) facing the direction of travel; authored yaw when static."""
    p0 = actor_position_at(actor, time_s)
    p1 = actor_position_at(actor, time_s + eps_s)
    dx, dy = p1[0] - p0[0], p1[1] - p0[1]
    if abs(dx) < 1e-9 and abs(dy) < 1e-9:
        return float(actor.orientation_deg[0])  # [yaw, pitch, roll]
    return math.degrees(math.atan2(dy, dx))


def _progress_knots(traj) -> tuple[float, float, list[float]]:
    """(rate, span, knots): progress u = t * rate advances 1 per dt_s step or
    speed_m_s metres per second; the legs end at ``knots`` in [0, span]."""
    n = len(traj.waypoints)
    if traj.speed_m_s is None:
        return 1.0 / traj.dt_s, float(n - 1), [float(k) for k in range(n)]
    knots = [0.0]
    for seg in traj.segment_lengths_m():
        knots.append(knots[-1] + seg)
    return float(traj.speed_m_s), knots[-1], knots


def _knots_between(traj, ua: float, ub: float) -> list[float]:
    """Leg boundaries in UNWRAPPED progress within [ua, ub]: the waypoints of
    a ``once`` pass, every repetition of a ``loop`` (its wrap included), and
    both directions of a ``pingpong`` (its turnarounds included)."""
    _rate, span, knots = _progress_knots(traj)
    mode = traj.resolved_mode()
    if mode == "once":
        return [k for k in knots if ua <= k <= ub]
    if mode == "loop":
        period, base = span, knots
    else:
        period = 2.0 * span
        base = sorted(set(knots + [period - k for k in knots]))
    out = []
    for m in range(math.floor(ua / period) - 1, math.floor(ub / period) + 2):
        out.extend(m * period + k for k in base if ua <= m * period + k <= ub)
    return out


def path_velocity_at(path, time_s: float, eps_s: float = 1e-3) -> list[float]:
    """Velocity [m/s] (world frame, Z-up) on a paced path at ``time_s``: the
    tangent x speed, from a central finite difference of the interpolated
    position inside a leg. A leg boundary (waypoint, loop wrap, pingpong
    turnaround, end of a ``once`` pass) at or just before ``time_s`` takes the
    OUTGOING leg (forward difference: 0 once a ``once`` path has stopped); a
    boundary just after it keeps the incoming leg (backward difference). Until
    v0.1.13 a boundary frame got the chord average of both legs. All-zero
    without a path or for a degenerate step."""
    traj = path
    if traj is None or not traj.waypoints:
        return [0.0, 0.0, 0.0]
    t0, t1 = max(0.0, time_s - eps_s), time_s + eps_s
    if len(traj.waypoints) > 1:
        rate, total, _ = _progress_knots(traj)
        mode = traj.resolved_mode()
        period = total if mode == "loop" else 2.0 * total
        # A window covering a whole loop/pingpong period has boundaries on both
        # sides (central difference); listing them would cost (t1 - t0) * rate /
        # period steps, unbounded for a near-zero-length path.
        if total > 0.0 and (mode == "once" or (t1 - t0) * rate < period):
            u = time_s * rate
            tol = 1e-9 * max(1.0, abs(u))
            knots = _knots_between(traj, t0 * rate, t1 * rate)
            passed = any(t0 * rate + tol < k <= u + tol or abs(k - u) <= tol for k in knots)
            ahead = any(k > u + tol for k in knots)
            if passed and not ahead:
                t0 = time_s
            elif ahead and not passed:
                t1 = time_s
    origin = traj.waypoints[0]
    p_before = path_position_at(traj, origin, t0)
    p_after = path_position_at(traj, origin, t1)
    span = t1 - t0
    if span <= 0.0:
        return [0.0, 0.0, 0.0]
    return [(p_after[a] - p_before[a]) / span for a in range(3)]


def actor_velocity_at(actor: Actor, time_s: float, eps_s: float = 1e-3) -> list[float]:
    """Actor velocity at ``time_s`` (``path_velocity_at`` of its trajectory);
    all-zero for a static actor."""
    return path_velocity_at(actor.trajectory, time_s, eps_s)


def path_orientation_at(path, time_s: float) -> Optional[list[float]]:
    """Orientation of the waypoint nearer in the pacing parameter (fraction
    < 0.5 -> the leg's start), falling back to the other end of the leg when
    that entry is null; None when the path carries no orientations (same
    fallback order as trajectory.resample_orientations)."""
    orientations = getattr(path, "orientations_deg", None) if path is not None else None
    if not orientations or not path.waypoints:
        return None
    if len(path.waypoints) == 1:
        first = orientations[0]
        return [float(a) for a in first] if first is not None else None
    i, frac = _leg_at(path, time_s)
    near = i if frac < 0.5 else i + 1
    for idx in (near, i, i + 1):
        entry = orientations[idx]
        if entry is not None:
            return [float(a) for a in entry]
    return None


def _actor_states_at(scene: Scene, time_s: float) -> list[ActorState]:
    """ActorState for every actor at ``time_s`` (moving and static alike).

    Moving actors face their direction of travel (yaw from the trajectory
    tangent), like vehicles/pedestrians do."""
    states: list[ActorState] = []
    for actor in scene.actors:
        # orientation_deg convention is [yaw, pitch, roll]; only yaw follows
        # the travel direction, pitch/roll keep the authored values.
        yaw = actor_heading_at(actor, time_s)
        pitch = float(actor.orientation_deg[1])
        roll = float(actor.orientation_deg[2])
        states.append(
            ActorState(
                id=actor.id,
                position=actor_position_at(actor, time_s),
                orientation_deg=[yaw, pitch, roll],
            )
        )
    return states


def _device_states_at(
    scene: Scene, actor_states: list[ActorState]
) -> tuple[list[ScenarioDeviceState], dict[str, list[float]]]:
    """Positions of devices attached to actors, translated by the actor's delta
    from its authored position. Returns the DeviceState list plus an id->pos map
    the mock path can splice into its scene copy."""
    state_by_actor = {s.id: s for s in actor_states}
    device_positions: dict[str, list[float]] = {}
    states: list[ScenarioDeviceState] = []
    for actor in scene.actors:
        if not actor.attached_device_ids:
            continue
        state = state_by_actor.get(actor.id)
        if state is None:
            continue
        delta = [state.position[i] - float(actor.position[i]) for i in range(3)]
        for dev_id in actor.attached_device_ids:
            dev = scene.device_by_id(dev_id)
            if dev is None:
                continue
            moved = [float(dev.position[i]) + delta[i] for i in range(3)]
            device_positions[dev_id] = moved
            states.append(ScenarioDeviceState(id=dev_id, position=moved))
    return states, device_positions


def _velocities_at(
    scene: Scene, time_s: float
) -> tuple[dict[str, list[float]], dict[str, list[float]]]:
    """(actor_velocities, device_velocities) at ``time_s`` [m/s], for every
    MOVING actor and any device attached to one. A device rides with its
    actor, so it inherits the actor's velocity. Static actors/devices are
    omitted (no key) so the caller only sets velocity where something moves."""
    actor_velocities: dict[str, list[float]] = {}
    device_velocities: dict[str, list[float]] = {}
    for actor in scene.actors:
        v = actor_velocity_at(actor, time_s)
        # Epsilon, not exact-float: a pingpong turnaround frame's central
        # difference can be ~0 without being bitwise zero (audit polish).
        if all(abs(c) < 1e-9 for c in v):
            continue
        actor_velocities[actor.id] = v
        for dev_id in actor.attached_device_ids:
            device_velocities[dev_id] = v
    return actor_velocities, device_velocities


def _doppler_spread_hz(powers_dbm: list[float], doppler_hz: list[float]):
    """Power-weighted std of per-path Doppler [Hz]; None if misaligned/empty."""
    if not powers_dbm or len(powers_dbm) != len(doppler_hz):
        return None
    lin = [10.0 ** (p / 10.0) for p in powers_dbm]
    total = sum(lin)
    if total <= 0.0:
        return None
    mean = sum(w * d for w, d in zip(lin, doppler_hz)) / total
    var = sum(w * (d - mean) ** 2 for w, d in zip(lin, doppler_hz)) / total
    return math.sqrt(max(var, 0.0))


def _pair_metrics(
    paths: list[RayPath],
    tx_id: str,
    rx_id: str,
    tx_power_dbm: float,
    noise_floor: float,
) -> LinkMetrics:
    """Aggregate a tx->rx link's paths into one LinkMetrics row.

    The serving link is (tx_id -> rx_id); every OTHER TX's power arriving at
    the same RX in this frame counts as co-channel interference (full-buffer),
    so sinr_db is a true S/(I+N) - same convention as channel analysis and
    trajectories."""
    pair = [p for p in paths if p.tx_id == tx_id and p.rx_id == rx_id]
    intf_lin = sum(
        10.0 ** (p.power_dbm / 10.0)
        for p in paths
        if p.rx_id == rx_id and p.tx_id != tx_id
    )
    interference = 10.0 * math.log10(intf_lin) if intf_lin > 0.0 else None
    if not pair:
        return LinkMetrics(
            tx_id=tx_id, rx_id=rx_id, interference_dbm=interference, path_count=0
        )
    lin = [10.0 ** (p.power_dbm / 10.0) for p in pair]
    total = sum(lin)
    rss = 10.0 * math.log10(total) if total > 0 else None
    pg = (rss - tx_power_dbm) if rss is not None else None
    intf_plus_noise = 10.0 ** (noise_floor / 10.0) + intf_lin
    sinr = (
        rss - 10.0 * math.log10(intf_plus_noise) if rss is not None else None
    )
    rms: Optional[float] = None
    if total > 0:
        delays = [p.delay_ns for p in pair]
        mean_tau = sum(w * t for w, t in zip(lin, delays)) / total
        var = sum(w * (t - mean_tau) ** 2 for w, t in zip(lin, delays)) / total
        rms = math.sqrt(max(var, 0.0))
    return LinkMetrics(
        tx_id=tx_id,
        rx_id=rx_id,
        rss_dbm=rss,
        path_gain_db=pg,
        interference_dbm=interference,
        sinr_db=sinr,
        rms_delay_spread_ns=rms,
        path_count=len(pair),
    )


@dataclass
class ReceiverTrack:
    samples: list[TrajectorySample]
    times: list[float]

    def at(self, time_s: float) -> ScenarioDeviceState:
        index = max(0, bisect_right(self.times, time_s) - 1)
        if len(self.samples) == 1 or time_s < self.times[0] or time_s > self.times[-1]:
            sample = self.samples[index]
            return ScenarioDeviceState(
                id=sample.ue_id, position=sample.position,
                orientation_deg=sample.orientation_deg, velocity_m_s=[0.0, 0.0, 0.0],
            )
        # At the final recorded sample the original trajectory solver uses
        # the backward difference; at other knots it uses the forward leg.
        i = min(index, len(self.samples) - 2)
        a, b = self.samples[i:i + 2]
        dt = b.time_s - a.time_s
        frac = (time_s - a.time_s) / dt
        delta = [end - start for start, end in zip(a.position, b.position)]
        position = b.position if frac == 1.0 else [
            start + frac * diff for start, diff in zip(a.position, delta)
        ]
        return ScenarioDeviceState(
            id=a.ue_id, position=position, velocity_m_s=[diff / dt for diff in delta],
            orientation_deg=(a if frac < 0.5 else b).orientation_deg,
        )


@dataclass(frozen=True)
class RouteTrack:
    """A receiver's own route (Device.route) on the scenario clock. Not
    sampled into a ReceiverTrack, which clamps like ``once``."""

    device_id: str
    route: DeviceRoute

    def at(self, time_s: float) -> ScenarioDeviceState:
        return ScenarioDeviceState(
            id=self.device_id,
            position=path_position_at(self.route, self.route.waypoints[0], time_s),
            velocity_m_s=path_velocity_at(self.route, time_s),
            orientation_deg=path_orientation_at(self.route, time_s),
        )


def device_route_tracks(scene: Scene) -> dict[str, RouteTrack]:
    """A RouteTrack per routed receiver, in scene order."""
    return {
        d.id: RouteTrack(d.id, d.route)
        for d in scene.devices
        if d.kind == "rx" and d.route is not None
    }


def _arc_length_at(path, time_s: float) -> float:
    """Distance travelled along ``path`` (of >= 2 waypoints) at ``time_s``."""
    lengths = path.segment_lengths_m()
    i, frac = _leg_at(path, time_s)
    return sum(lengths[:i]) + frac * lengths[i]


def _warn_differing_route_antennas(
    rxs: list[Device], route_ids: list[str], warnings: list[str]
) -> None:
    """Error case 15: sionna has one scene-level receiver array, the antenna
    of the first selected receiver (``rxs``: scene order after config.rx_ids,
    as ``sionna_backend._apply_arrays`` picks it), routed or not. Routed
    receivers whose antenna differs from it are not each honored."""
    if not rxs:
        return
    applied = rxs[0]
    key = _array_key(applied.antenna)
    routed = set(route_ids)
    differing = [
        d.id for d in rxs[1:] if d.id in routed and _array_key(d.antenna) != key
    ]
    if differing:
        warnings.append(
            f"sionna applies rx antenna of '{applied.id}' to all selected RXs "
            f"(scene-level array); differing antennas on routed receivers "
            f"{', '.join(differing)} are not individually honored"
        )


def _warn_short_scenario(
    route_tracks: dict[str, RouteTrack],
    route_ids: list[str],
    request: ScenarioSimulateRequest,
    warnings: list[str],
) -> None:
    """A ``once`` route that outlasts the scenario's last frame: say how far
    short of its last waypoint the receiver stops. Scene routes only."""
    span = (request.num_frames - 1) * request.dt_s
    for uid in route_ids:
        route = route_tracks[uid].route
        if route.resolved_mode() != "once":
            continue
        duration = route.duration_s()
        if duration <= span + 1e-9:
            continue
        left = sum(route.segment_lengths_m()) - _arc_length_at(route, span)
        warnings.append(
            f"{uid}'s route takes {duration:.1f} s for one pass; the scenario covers "
            f"{span:.1f} s, so {uid} stops {left:.1f} m before its last waypoint. "
            "Raise the time step or the frame count."
        )


def receiver_tracks(scene: Scene, trajectory: TrajectoryResultSet) -> dict[str, ReceiverTrack]:
    static = set(trajectory.metadata.get("static_rx_ids", []))
    by_rx: dict[str, list[TrajectorySample]] = {}
    for sample in trajectory.samples:
        if sample.ue_id not in static:
            by_rx.setdefault(sample.ue_id, []).append(sample)
    if not by_rx:
        raise ValueError("The selected trajectory contains no routed receiver samples.")
    tracks = {}
    for uid, samples in by_rx.items():
        device = scene.device_by_id(uid)
        if device is None or device.kind != "rx":
            raise ValueError(f"The selected trajectory's receiver {uid!r} is missing from the scene.")
        samples.sort(key=lambda sample: sample.time_s)
        times = [sample.time_s for sample in samples]
        if len(set(times)) != len(times) or not all(map(math.isfinite, times)):
            raise ValueError(f"Invalid or duplicate sample times for receiver {uid!r}.")
        tracks[uid] = ReceiverTrack(samples, times)
    return tracks


def _frame_scene(
    scene: Scene,
    actor_states: list[ActorState],
    device_positions: dict[str, list[float]],
    device_velocities: dict[str, list[float]],
    *,
    move_actors: bool,
    device_orientations: Optional[dict[str, list[float]]] = None,
) -> Scene:
    """The scene as one frame sees it: attached devices at their frame
    position/velocity and, with ``move_actors`` (backends without a cached
    scene), actors at their frame pose in a deep copy. Without it (Sionna:
    actors move as SceneObjects) the scene is only copied when a device moves."""
    if not move_actors and not (device_positions or device_velocities or device_orientations):
        return scene
    frame_scene = scene.model_copy(deep=True)
    if move_actors:
        state_by_id = {s.id: s for s in actor_states}
        for actor in frame_scene.actors:
            st = state_by_id.get(actor.id)
            if st is not None:
                actor.position = [float(c) for c in st.position]
                actor.orientation_deg = [float(a) for a in st.orientation_deg]
    for dev in frame_scene.devices:
        if dev.id in device_positions:
            dev.position = [float(c) for c in device_positions[dev.id]]
        if dev.id in device_velocities:
            dev.velocity_m_s = [float(c) for c in device_velocities[dev.id]]
        if device_orientations and dev.id in device_orientations:
            dev.orientation_deg = device_orientations[dev.id]
    return frame_scene


def _solve_frame_paths(
    backend: RayTracingBackend,
    project_dir: Path,
    scene: Scene,
    library: RFMaterialLibrary,
    config: SimulationConfig,
    actor_states: list[ActorState],
    device_positions: dict[str, list[float]],
    actor_velocities: dict[str, list[float]],
    device_velocities: dict[str, list[float]],
    device_orientations: Optional[dict[str, list[float]]] = None,
):
    """Solve one frame's paths. Sionna moves the cached scene's actor objects;
    every other backend gets a deep-copied scene with actor (and attached
    device) positions overwritten. Actor/device velocities (from the trajectory
    tangent) are applied so moving actors and attached devices carry Doppler."""
    if backend.name == "sionna":
        # Attached devices still need to move: splice their positions into a
        # light scene copy (cheap vs. the Mitsuba solve) so the transmitters/
        # receivers are placed correctly, while actors move via SceneObjects.
        # Attached-device velocity rides on the same copy (RadioDevice.velocity).
        frame_scene = _frame_scene(
            scene, actor_states, device_positions, device_velocities, move_actors=False,
            device_orientations=device_orientations,
        )
        return backend.simulate_paths(
            project_dir, frame_scene, library, config,
            actor_states=actor_states, actor_velocities=actor_velocities or None,
        )
    # Mock / other backends: move actor authored positions in a scene copy.
    frame_scene = _frame_scene(
        scene, actor_states, device_positions, device_velocities, move_actors=True,
        device_orientations=device_orientations,
    )
    return backend.simulate_paths(project_dir, frame_scene, library, config)


def _moved_device(
    dev, device_positions: dict, device_velocities: dict,
    device_orientations: Optional[dict] = None,
):
    """``dev`` at its frame position / velocity (riders move with their actor)
    and, for a receiver routed by a trajectory, its frame orientation."""
    orientations = device_orientations or {}
    if (
        dev.id not in device_positions
        and dev.id not in device_velocities
        and dev.id not in orientations
    ):
        return dev
    update: dict = {}
    if dev.id in device_positions:
        update["position"] = [float(c) for c in device_positions[dev.id]]
    if dev.id in device_velocities:
        update["velocity_m_s"] = [float(c) for c in device_velocities[dev.id]]
    if dev.id in orientations:
        update["orientation_deg"] = [float(c) for c in orientations[dev.id]]
    return dev.model_copy(update=update)


def _merge_sensing_warnings(
    warnings: list[str], sensing_warnings: list[str], frame_index: int, seen: set[str]
) -> None:
    """Frame 0's sensing warnings as "sensing: ..."; later frames add only
    messages no earlier frame raised, tagged with their frame index."""
    for w in sensing_warnings:
        if w in seen:
            continue
        seen.add(w)
        # #33: the null-thickness note names materials, not solves; the echo,
        # comm-with-targets and background solves repeat the frame-0 comm
        # solve's note under their prefixes, so keep one per run.
        if repeats_thickness_note(w, warnings):
            continue
        warnings.append(
            f"sensing: {w}" if frame_index == 0 else f"sensing frame {frame_index}: {w}"
        )


def run_scenario(
    backend: RayTracingBackend,
    project_dir: Path,
    scene: Scene,
    library: RFMaterialLibrary,
    config: SimulationConfig,
    request: ScenarioSimulateRequest,
    *,
    rx_tracks: Optional[dict[str, ReceiverTrack]] = None,
) -> ScenarioResultSet:
    if request.trajectory_result_id and not rx_tracks:
        raise ValueError("The requested receiver trajectory must be loaded before solving.")
    # Honor the config's device filters so the frame link tables cover exactly
    # the solved tx->rx pairs (the backend already filters by tx_ids/rx_ids).
    txs = [
        d for d in scene.devices
        if d.kind == "tx" and (config.tx_ids is None or d.id in config.tx_ids)
    ]
    rxs = [
        d for d in scene.devices
        if d.kind == "rx" and (config.rx_ids is None or d.id in config.rx_ids)
    ]
    tx_power = {d.id: d.power_dbm for d in txs}
    noise_floor = noise_floor_dbm(config)

    opts = request.sensing if (request.sensing is not None and request.sensing.enabled) else None
    tracker = None
    if opts is not None:
        # sensing_track imports this module's frame helpers.
        from seam_studio.services.sensing import select_targets
        from seam_studio.services.sensing_track import SensingTracker, resolve_sensing_rxs

        target_ids = [
            t.actor_id
            for t in select_targets(
                scene, opts.target_actor_ids, allow_empty=opts.background_enabled()
            )
        ]
        # Radar receivers only; the comm link table below keeps every rx.
        sensing_rxs, rule = resolve_sensing_rxs(txs, rxs, opts.sensing_rx_ids)
        tracker = SensingTracker(
            backend, project_dir, scene, library, config, opts, txs, sensing_rxs,
            target_ids, sensing_rx_rule=rule,
        )

    # Sionna: compile the RF projection ONCE up front so every frame reuses the
    # cached Mitsuba scene (the per-frame apply_actor_states just nudges objects).
    warnings: list[str] = []
    if backend.name == "sionna":
        compile_result = backend.compile(project_dir, scene, library)
        if not compile_result.ok:
            warnings.append(
                "scenario compile failed: "
                + "; ".join(compile_result.errors or ["unknown compile error"])
            )
        else:
            warnings.extend(compile_result.warnings)
    if tracker is not None:
        # Run-wide sensing notes (numerology, detector), already "sensing: ...".
        warnings.extend(tracker.warnings)

    # Routed receivers move on the scenario clock; a trajectory result
    # (``rx_tracks``) replaces the routes of the receivers it contains.
    route_tracks = device_route_tracks(scene)
    result_tracks = rx_tracks or {}
    tracks = {**route_tracks, **result_tracks}
    route_ids = sorted(uid for uid in route_tracks if uid not in result_tracks)
    if not scene.actors and not tracks:
        warnings.append("scene has no actors; scenario frames are static")
    if route_ids:
        _warn_differing_route_antennas(rxs, route_ids, warnings)
    _warn_short_scenario(route_tracks, route_ids, request, warnings)

    frames: list[ScenarioFrame] = []
    frame_doppler_spread: list[Optional[float]] = []
    seen_sensing_warnings: set[str] = set()
    # solver_inputs (#34): frame 0's comm-path solve, then per frame the
    # device / target states (diffed into metadata["solver_inputs"]["frames"]).
    paths_inputs: Optional[dict] = None
    frame_states = si.FrameDiffer()
    for i in range(request.num_frames):
        solve_ctx.tick(i, request.num_frames)
        t = i * request.dt_s
        actor_states = _actor_states_at(scene, t)
        device_states, device_positions = _device_states_at(scene, actor_states)
        actor_velocities, device_velocities = _velocities_at(scene, t)
        device_orientations = {}
        if tracks:
            # An explicitly routed receiver has one pose even when the actor
            # also names it as a rider. Other attached devices follow the actor.
            states = {state.id: state for state in device_states}
            for uid, track in tracks.items():
                state = track.at(t)
                states[uid] = state
                device_positions[uid] = state.position
                device_velocities[uid] = state.velocity_m_s
                if state.orientation_deg is not None:
                    device_orientations[uid] = state.orientation_deg
            device_states = list(states.values())

        result = _solve_frame_paths(
            backend, project_dir, scene, library, config,
            actor_states, device_positions,
            actor_velocities, device_velocities, device_orientations,
        )
        if i == 0:
            warnings.extend(result.warnings)
            paths_inputs = result.metadata.get("solver_inputs")
        # Per-frame Doppler spread [Hz]: power-weighted std of per-path Doppler
        # across every path in the frame (backend supplies doppler_hz aligned to
        # result.paths). None when nothing moves or the backend has no Doppler.
        raw_doppler = result.metadata.get("doppler_hz")
        if isinstance(raw_doppler, list) and len(raw_doppler) == len(result.paths):
            frame_doppler_spread.append(
                _doppler_spread_hz(
                    [p.power_dbm for p in result.paths], raw_doppler
                )
            )
        else:
            frame_doppler_spread.append(None)

        links = [
            _pair_metrics(result.paths, tx.id, rx.id, tx_power.get(tx.id, 0.0), noise_floor)
            for tx in txs
            for rx in rxs
        ]
        frame_sensing = None
        if tracker is not None:
            frame_sensing, sensing_warnings = tracker.frame(
                i, t, actor_states, actor_velocities, device_positions, device_velocities,
                device_orientations=device_orientations,
            )
            _merge_sensing_warnings(warnings, sensing_warnings, i, seen_sensing_warnings)
        # Every selected device in frame 0; later only those riding an actor
        # or following a route or trajectory track (the others cannot move).
        frame_states.add(
            i, t,
            [
                si.device_entry(
                    _moved_device(d, device_positions, device_velocities, device_orientations)
                )
                for d in [*txs, *rxs]
                if i == 0 or d.id in device_positions or d.id in device_velocities
                or d.id in device_orientations
            ],
            list(tracker.last_targets) if tracker is not None else [],
        )
        frames.append(
            ScenarioFrame(
                time_s=t,
                actor_states=actor_states,
                device_states=device_states,
                links=links,
                paths=(
                    result.frame_rays(config.max_returned_paths_per_tx)
                    if request.include_paths else None
                ),
                sensing=frame_sensing,
            )
        )

    metadata = {
        "frequency_hz": config.frequency_hz,
        "num_frames": request.num_frames,
        "dt_s": request.dt_s,
        "num_actors": len(scene.actors),
        **({"trajectory_result_id": request.trajectory_result_id} if rx_tracks else {}),
        **({"device_route_ids": route_ids} if route_ids else {}),
        "engine": backend.name,
        # Per-frame Doppler spread [Hz] aligned to ``frames``. Omitted when
        # no frame produced a Doppler value (mock output stays unchanged).
        **(
            {"doppler_spread_hz": frame_doppler_spread}
            if any(s is not None for s in frame_doppler_spread)
            else {}
        ),
    }
    if tracker is not None:
        metadata["sensing"] = tracker.summary(frames)
        warnings.extend(tracker.run_warnings())
    inputs = si.merge([paths_inputs, tracker.solver_inputs() if tracker is not None else None])
    if inputs is not None:
        inputs["frames"] = frame_states.frames
        if frame_states.cut:
            inputs["frames_truncated"] = frame_states.cut
        metadata["solver_inputs"] = inputs

    return ScenarioResultSet(
        result_id="unsaved",
        backend=backend.name,
        simulation_config_id=config.id,
        frames=frames,
        warnings=collapse_thickness_notes(warnings),
        metadata=metadata,
    )
