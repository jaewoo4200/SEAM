"""Moving-RX (UE) trajectory RF metrics.

Solves ray paths with one RX stepped along a set of waypoints and aggregates
per-waypoint metrics (RSS, path gain, RMS delay spread, path count) — the
per-trajectory-point metrics the FTC repro/eval workflow reports. Backend
agnostic: any RayTracingBackend that produces PathResultSet works.
"""

import math
from pathlib import Path
from typing import Optional

from seam_studio.services import solve_ctx
from seam_studio.schemas.materials import RFMaterialLibrary
from seam_studio.schemas.results import PathResultSet, RayPath, TrajectoryResultSet, TrajectorySample
from seam_studio.schemas.scene import Scene
from seam_studio.schemas.simulation import SimulationConfig, TrajectorySimulateRequest
from seam_studio.services.simulation_backends.base import UNSAVED_RESULT_ID, RayTracingBackend
from seam_studio.services.simulation_backends.sionna_backend import _array_key, noise_floor_dbm


def resolve_waypoints(request: TrajectorySimulateRequest) -> list[list[float]]:
    if request.waypoints:
        return [[float(c) for c in wp] for wp in request.waypoints]
    if request.start_m and request.end_m:
        n = request.num_points
        start, end = request.start_m, request.end_m
        return [
            [start[a] + (end[a] - start[a]) * i / (n - 1) for a in range(3)]
            for i in range(n)
        ]
    raise ValueError("trajectory needs either 'waypoints' or 'start_m'+'end_m'")


def resample_polyline(waypoints: list[list[float]], n: int) -> list[list[float]]:
    """Resample a waypoint polyline to exactly ``n`` positions, equally spaced
    by arc length (linear interpolation along the segments). A 2-point polyline
    yields the same straight line the single-UE start/end path produces; a
    zero-length polyline (all waypoints coincident) collapses to n copies of
    the first point."""
    wps = [[float(c) for c in wp] for wp in waypoints]
    if n <= 1:
        return [list(wps[0])]
    # Cumulative arc length at each waypoint.
    cum = [0.0]
    for a, b in zip(wps, wps[1:]):
        cum.append(cum[-1] + math.dist(a, b))
    total = cum[-1]
    if total <= 0.0:
        return [list(wps[0]) for _ in range(n)]
    out: list[list[float]] = []
    seg = 0
    for i in range(n):
        target = total * i / (n - 1)
        # Advance to the segment [cum[seg], cum[seg+1]] containing target.
        while seg < len(cum) - 2 and cum[seg + 1] < target:
            seg += 1
        span = cum[seg + 1] - cum[seg]
        t = (target - cum[seg]) / span if span > 0.0 else 0.0
        a, b = wps[seg], wps[seg + 1]
        out.append([a[k] + (b[k] - a[k]) * t for k in range(3)])
    return out


def resample_orientations(
    waypoints: list[list[float]],
    orientations: list[Optional[list[float]]],
    n: int,
) -> list[Optional[list[float]]]:
    """Resample per-waypoint orientations to ``n`` steps, matched to the SAME
    arc-length parameterization ``resample_polyline`` uses for positions.

    Orientation is authored discretely per waypoint (a UE points a certain way
    AT each waypoint), so each resampled step inherits the orientation of the
    NEAREST original waypoint by arc length — piecewise-constant, no yaw
    wrap-around interpolation artifacts. Returns a list of length ``n`` of
    ``[yaw, pitch, roll]`` or None (None where the nearest waypoints carried
    no orientation)."""
    if not orientations or all(o is None for o in orientations):
        return [None] * max(n, 1)
    if n <= 1:
        return [orientations[0]]
    wps = [[float(c) for c in wp] for wp in waypoints]
    cum = [0.0]
    for a, b in zip(wps, wps[1:]):
        cum.append(cum[-1] + math.dist(a, b))
    total = cum[-1]
    if total <= 0.0:
        return [orientations[0] for _ in range(n)]

    def pick(near: int, seg: int) -> Optional[list[float]]:
        # Nearest endpoint's orientation, falling back to the other endpoint of
        # the segment when the nearer one is null.
        for idx in (near, seg, seg + 1):
            o = orientations[idx] if 0 <= idx < len(orientations) else None
            if o is not None:
                return [float(a) for a in o]
        return None

    out: list[Optional[list[float]]] = []
    seg = 0
    for i in range(n):
        target = total * i / (n - 1)
        while seg < len(cum) - 2 and cum[seg + 1] < target:
            seg += 1
        span = cum[seg + 1] - cum[seg]
        t = (target - cum[seg]) / span if span > 0.0 else 0.0
        near = seg if t < 0.5 else seg + 1
        out.append(pick(near, seg))
    return out


def _aggregate(
    powers_dbm: list[float],
    delays_ns: list[float],
    tx_power_dbm: float,
    phases_rad: Optional[list[float]] = None,
):
    """RSS, path gain, RMS delay spread (+ coherent RSS) from per-path data.

    The default rss_dbm is the NONCOHERENT power sum (wideband-average
    quantity, RSRP-like). rss_coherent_dbm is |sum a_l e^{j phi_l}|^2 — the
    narrowband received power a CW receiver sees, fading nulls included;
    None when phases are missing/misaligned.
    """
    if not powers_dbm:
        return None, None, None, None, None
    lin = [10.0 ** (p / 10.0) for p in powers_dbm]
    total = sum(lin)
    rss_dbm = 10.0 * math.log10(total) if total > 0 else None
    path_gain_db = (rss_dbm - tx_power_dbm) if rss_dbm is not None else None
    # Power-weighted mean and RMS delay spread.
    mean_tau = sum(w * t for w, t in zip(lin, delays_ns)) / total
    var = sum(w * (t - mean_tau) ** 2 for w, t in zip(lin, delays_ns)) / total
    rms = math.sqrt(max(var, 0.0))
    strongest_delay = delays_ns[max(range(len(lin)), key=lambda i: lin[i])]
    rss_coherent_dbm: Optional[float] = None
    if phases_rad is not None and len(phases_rad) == len(powers_dbm):
        acc = complex(0.0, 0.0)
        for p_dbm, phi in zip(powers_dbm, phases_rad):
            amp = 10.0 ** (p_dbm / 20.0)
            acc += complex(amp * math.cos(phi), amp * math.sin(phi))
        mag_sq = abs(acc) ** 2
        rss_coherent_dbm = 10.0 * math.log10(mag_sq) if mag_sq > 0.0 else None
    return rss_dbm, path_gain_db, rms, strongest_delay, rss_coherent_dbm


def _waypoint_velocity(
    waypoints: list[list[float]], i: int, dt_s: float
) -> list[float]:
    """UE velocity [m/s] at waypoint ``i`` from a finite difference of adjacent
    waypoints over dt. Forward difference in the interior/start, backward at the
    last point; zero when there is only one waypoint or dt is degenerate."""
    n = len(waypoints)
    if n < 2 or dt_s <= 0.0:
        return [0.0, 0.0, 0.0]
    j = i + 1 if i + 1 < n else i  # backward diff at the last point
    k = j - 1
    return [(waypoints[j][a] - waypoints[k][a]) / dt_s for a in range(3)]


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


def _frame_rays_by_rx(
    result: PathResultSet, request: TrajectorySimulateRequest, config: SimulationConfig
) -> Optional[dict[str, list[RayPath]]]:
    if not request.include_paths:
        return None
    by_rx: dict[str, list[RayPath]] = {}
    for path in result.frame_rays(config.max_returned_paths_per_tx):
        by_rx.setdefault(path.rx_id, []).append(path)
    for rays in by_rx.values():
        rays.sort(key=lambda p: p.power_dbm, reverse=True)
        if config.max_returned_paths_per_tx is None:
            # Preserve the original playback payload bound for older callers.
            del rays[100:]
    return by_rx


def _sample_from_result(
    result,
    *,
    time_s: float,
    ue_id: str,
    position: list[float],
    rx_id: Optional[str],
    serving_tx,
    tx_power: float,
    noise_floor: float,
    frame_rays: Optional[dict[str, list[RayPath]]],
) -> tuple[TrajectorySample, Optional[float]]:
    """Build one TrajectorySample (and its Doppler spread) for ``ue_id`` from a
    solved PathResultSet. When ``rx_id`` is given the paths are first filtered
    to that receiver (multi-UE: one solve carries every routed UE's paths); the
    serving/interference split and metric math are identical to the single-UE
    path. Returns (sample, doppler_spread)."""
    ue_paths = [p for p in result.paths if rx_id is None or p.rx_id == rx_id]
    # Serving-link metrics come from the serving TX's paths only; the other
    # TXs' received power is co-channel interference (full-buffer).
    serving_paths = [
        p for p in ue_paths if serving_tx is None or p.tx_id == serving_tx.id
    ]
    intf_lin = sum(
        10.0 ** (p.power_dbm / 10.0)
        for p in ue_paths
        if serving_tx is not None and p.tx_id != serving_tx.id
    )
    interference = 10.0 * math.log10(intf_lin) if intf_lin > 0.0 else None
    powers = [p.power_dbm for p in serving_paths]
    delays = [p.delay_ns for p in serving_paths]
    phases = [p.phase_rad for p in serving_paths]
    rss, gain, rms, strongest, rss_coh = _aggregate(powers, delays, tx_power, phases)
    # Per-waypoint Doppler spread (power-weighted std of per-path Doppler), from
    # the backend's per-path doppler_hz (aligned to the complete solve).
    spread: Optional[float] = None
    raw_doppler = result.metadata.get("doppler_hz")
    if isinstance(raw_doppler, list) and len(raw_doppler) == len(result.paths):
        shifts = [
            shift for p, shift in zip(result.paths, raw_doppler)
            if rx_id is None or p.rx_id == rx_id
        ]
        spread = _doppler_spread_hz([p.power_dbm for p in ue_paths], shifts)
    # SINR over interference + noise; equals SNR when nothing interferes.
    intf_plus_noise = 10.0 ** (noise_floor / 10.0) + intf_lin
    sinr = rss - 10.0 * math.log10(intf_plus_noise) if rss is not None else None
    sample = TrajectorySample(
        time_s=time_s,
        ue_id=ue_id,
        position=[float(c) for c in position],
        rss_dbm=rss,
        path_gain_db=gain,
        rss_coherent_dbm=rss_coh,
        interference_dbm=interference,
        sinr_db=sinr,  # S/(I+N); equals SNR when nothing interferes
        rms_delay_spread_ns=rms,
        # Serving-link path count (interferer paths still render via
        # frame_paths, which keeps every TX's rays for playback).
        path_count=len(serving_paths),
        strongest_delay_ns=strongest,
        paths=frame_rays.get(ue_id, []) if frame_rays is not None else None,
    )
    return sample, spread




def _per_tx_rss_dbm(paths, rx_id, tx_ids: list[str]) -> dict:
    """Received power per TX at one step (linear per-path sum, dBm).

    None marks a TX that contributed no paths to this RX — distinct from a
    weak-but-present cell, so the handover tracker never hands over to a hole.
    """
    out: dict = {}
    for tid in tx_ids:
        lin = sum(
            10.0 ** (p.power_dbm / 10.0)
            for p in paths
            if p.tx_id == tid and (rx_id is None or p.rx_id == rx_id)
        )
        out[tid] = 10.0 * math.log10(lin) if lin > 0.0 else None
    return out


class _HandoverTracker:
    """A3-style serving-cell tracker for one UE.

    The candidate must beat the serving RSS by ``hysteresis_db`` for
    ``time_to_trigger_steps`` CONSECUTIVE steps; the handover executes at the
    trigger step (that step's metrics already use the new cell). Ping-pongs
    are immediate A->B->A returns within a short window — the standard
    mobility-robustness symptom this exists to expose.
    """

    def __init__(self, initial_tx_id, hysteresis_db: float, ttt_steps: int):
        self.serving = initial_tx_id
        self.hysteresis_db = hysteresis_db
        self.ttt_steps = ttt_steps
        self.events: list[dict] = []
        self._streak_tx = None
        self._streak = 0

    def update(self, per_tx_rss: dict, step: int, time_s: float):
        candidates = {t: v for t, v in per_tx_rss.items() if v is not None}
        if not candidates:
            return self.serving
        if self.serving not in per_tx_rss:
            # Initial cell vanished from the active set: adopt the strongest.
            self.serving = max(candidates, key=candidates.get)
            return self.serving
        best = max(candidates, key=candidates.get)
        serving_rss = per_tx_rss.get(self.serving)
        entered = (
            best != self.serving
            and (
                serving_rss is None
                or candidates[best] >= serving_rss + self.hysteresis_db
            )
        )
        if entered:
            self._streak = self._streak + 1 if best == self._streak_tx else 1
            self._streak_tx = best
            if self._streak >= self.ttt_steps:
                self.events.append(
                    {
                        "step": step,
                        "time_s": time_s,
                        "from_tx": self.serving,
                        "to_tx": best,
                    }
                )
                self.serving = best
                self._streak = 0
                self._streak_tx = None
        else:
            self._streak = 0
            self._streak_tx = None
        return self.serving

    def summary(self) -> dict:
        window = max(2 * self.ttt_steps, 3)
        ping_pongs = sum(
            1
            for a, b in zip(self.events, self.events[1:])
            if b["to_tx"] == a["from_tx"] and b["step"] - a["step"] <= window
        )
        return {
            "events": self.events,
            "count": len(self.events),
            "ping_pongs": ping_pongs,
        }


def _run_trajectory_routes(
    backend: RayTracingBackend,
    project_dir: Path,
    scene: Scene,
    library: RFMaterialLibrary,
    config: SimulationConfig,
    request: TrajectorySimulateRequest,
) -> TrajectoryResultSet:
    """Multi-UE trajectory: every route's polyline is resampled to num_points
    steps by arc length; per step all routed UEs move to their step positions
    and ONE paths solve (all TXs, rx_ids = routed UEs) yields each UE's metrics.
    Samples are STEP-MAJOR, UE in routes order."""
    routes = request.routes or []
    if not routes:
        raise ValueError("routes must contain at least one UE route")
    rxs = [d for d in scene.devices if d.kind == "rx"]
    rx_ids = {d.id for d in rxs}
    ue_ids = [r.ue_id for r in routes]
    if len(set(ue_ids)) != len(ue_ids):
        raise ValueError("duplicate ue_id in routes")
    for uid in ue_ids:
        if uid not in rx_ids:
            raise ValueError(f"unknown rx device: {uid}")

    # Honor the config's TX filter: only devices selected by tx_ids are active
    # transmitters, so the default serving TX is the first ACTIVE one and a
    # serving_tx_id excluded by the filter is rejected (mirrors the backend,
    # whose solved paths already carry only these TXs).
    txs = [
        d for d in scene.devices
        if d.kind == "tx" and (config.tx_ids is None or d.id in config.tx_ids)
    ]
    serving_tx = next(
        (d for d in txs if d.id == request.serving_tx_id),
        txs[0] if txs else None,
    )
    if request.serving_tx_id and (
        serving_tx is None or serving_tx.id != request.serving_tx_id
    ):
        raise ValueError(f"unknown tx device: {request.serving_tx_id}")
    tx_power = serving_tx.power_dbm if serving_tx else 0.0
    noise_floor = noise_floor_dbm(config)

    n = request.num_points
    # Resample each route to exactly num_points positions by arc length.
    positions: list[list[list[float]]] = [
        resample_polyline(r.waypoints, n) for r in routes
    ]
    # Per-step orientation for each route (None list when a route carries no
    # per-waypoint orientation). A step's orientation aims the moving UE's
    # antenna for that solve (Sionna honors device orientation; the mock
    # backend is isotropic and unaffected).
    orientations: list[list[Optional[list[float]]]] = [
        resample_orientations(r.waypoints, r.orientations_deg or [], n)
        for r in routes
    ]
    warnings: list[str] = []
    # Sionna applies ONE scene-level rx_array, taken from the FIRST selected RX
    # device's antenna (sionna_backend._apply_arrays: rt_scene.rx_array =
    # rxs[0].antenna, where rxs is filtered from scene.devices in SCENE order,
    # not routes order). So when routed UEs carry non-identical antenna configs,
    # only that first UE's antenna is honored for every UE. The mock backend is
    # per-device isotropic and unaffected; warn regardless so the result is
    # honest about the sionna solve it stands in for. Name the applied UE by
    # scene order so the message matches what sionna actually does.
    routed = set(ue_ids)
    ue_devices = {d.id: d for d in rxs}  # rxs preserves scene device order
    # Optionally also solve every STATIC (un-routed) RX at its fixed scene
    # position each step, so fixed and moving UEs share one solve — one link
    # table / interference context. A static RX is any scene rx that isn't
    # routed and still passes the config's rx filter (config.rx_ids selects the
    # active RXs; None = all). Scene device order, appended after the routed
    # UEs. Their positions never change; they carry no route velocity.
    static_rx_ids: list[str] = (
        [
            d.id
            for d in rxs
            if d.id not in routed
            and (config.rx_ids is None or d.id in config.rx_ids)
        ]
        if request.include_static_rx
        else []
    )
    solve_rx_ids = list(ue_ids) + static_rx_ids
    static_rx_set = set(static_rx_ids)
    applied_uid = next(d.id for d in rxs if d.id in routed)
    applied_key = _array_key(ue_devices[applied_uid].antenna)
    differing = [
        d.id
        for d in rxs
        if d.id in routed
        and d.id != applied_uid
        and _array_key(d.antenna) != applied_key
    ]
    if differing:
        warnings.append(
            f"sionna applies rx antenna of '{applied_uid}' to all routed UEs "
            f"(scene-level array); differing antennas on "
            f"{', '.join(differing)} are not individually honored"
        )
    if request.follow_terrain:
        from seam_studio.services.terrain import snap_to_terrain

        positions = [
            snap_to_terrain(
                project_dir, scene, pos, request.follow_height_m, warnings,
                fill_gaps=request.drape_fill_gaps,
            )
            for pos in positions
        ]

    samples: list[TrajectorySample] = []
    # Per-sample Doppler spread (Hz), parallel to samples, for the result
    # metadata — same as the single-UE path (Codex: this was dropped here).
    doppler_spreads: list[Optional[float]] = []
    tx_by_id = {t.id: t for t in txs}
    tx_id_list = [t.id for t in txs]
    initial_serving = serving_tx.id if serving_tx else None
    trackers = (
        {
            uid: _HandoverTracker(
                initial_serving,
                request.handover.hysteresis_db,
                request.handover.time_to_trigger_steps,
            )
            for uid in ue_ids
        }
        if request.handover
        else {}
    )
    tx_rss_series: dict = {uid: {tid: [] for tid in tx_id_list} for uid in ue_ids}
    for step in range(n):
        solve_ctx.tick(step, n)
        # Move ALL routed UEs to their step positions in one scene, with each
        # UE's finite-difference velocity so solved paths carry moving-UE
        # Doppler (velocity does not move the RX geometry).
        step_scene = scene.model_copy(deep=True)
        step_positions = {ue_ids[u]: positions[u][step] for u in range(len(routes))}
        for u in range(len(routes)):
            uid = ue_ids[u]
            vel = _waypoint_velocity(positions[u], step, request.dt_s)
            orient = orientations[u][step]
            for dev in step_scene.devices:
                if dev.id == uid:
                    dev.position = [float(c) for c in positions[u][step]]
                    dev.velocity_m_s = vel
                    # Aim the moving UE's antenna per waypoint when supplied.
                    if orient is not None:
                        dev.orientation_deg = [float(a) for a in orient]
        # A static RX that has a scene route stands still for this run: pin it
        # at rest so the plain-solve rule (route t = 0 velocity at the route
        # start) does not give it Doppler. Route-free static RXs are untouched.
        for dev in step_scene.devices:
            if dev.id in static_rx_set and dev.route is not None:
                dev.velocity_m_s = [0.0, 0.0, 0.0]
        step_cfg = config.model_copy(update={"rx_ids": solve_rx_ids})
        result = backend.simulate_paths(project_dir, step_scene, library, step_cfg)
        if step == 0:
            warnings.extend(result.warnings)
        frame_rays = _frame_rays_by_rx(result, request, config)
        for u in range(len(routes)):
            uid = ue_ids[u]
            step_serving = serving_tx
            if request.handover and txs:
                per_tx = _per_tx_rss_dbm(result.paths, uid, tx_id_list)
                for tid in tx_id_list:
                    tx_rss_series[uid][tid].append(per_tx[tid])
                serving_id = trackers[uid].update(
                    per_tx, step, step * request.dt_s
                )
                step_serving = tx_by_id.get(serving_id, serving_tx)
            sample, spread = _sample_from_result(
                result,
                time_s=step * request.dt_s,
                ue_id=uid,
                position=step_positions[uid],
                rx_id=uid,
                serving_tx=step_serving,
                tx_power=step_serving.power_dbm if step_serving else 0.0,
                noise_floor=noise_floor,
                frame_rays=frame_rays,
            )
            sample.serving_tx_id = step_serving.id if step_serving else None
            if orientations[u][step] is not None:
                sample.orientation_deg = orientations[u][step]
            samples.append(sample)
            doppler_spreads.append(spread)
        # Static RXs: same sample schema, keyed by their own rx id, at their
        # constant scene position every step. RXs don't interfere with each
        # other — _sample_from_result filters the shared solve to this rx's
        # paths, so the routed UEs' metrics are untouched (no double-count).
        for suid in static_rx_ids:
            sample, spread = _sample_from_result(
                result,
                time_s=step * request.dt_s,
                ue_id=suid,
                position=ue_devices[suid].position,
                rx_id=suid,
                serving_tx=serving_tx,
                tx_power=tx_power,
                noise_floor=noise_floor,
                frame_rays=frame_rays,
            )
            sample.serving_tx_id = serving_tx.id if serving_tx else None
            samples.append(sample)
            doppler_spreads.append(spread)

    zero_count = sum(1 for s in samples if s.path_count == 0)
    if zero_count == len(samples) and samples:
        warnings.append(
            f"ALL {len(samples)} samples produced zero paths — the routes are "
            "almost certainly outside the scene geometry. Pick the endpoints "
            "in the viewport or use scene bounds."
        )
    elif zero_count > len(samples) / 2:
        warnings.append(
            f"{zero_count}/{len(samples)} samples produced zero paths (UE "
            "outside the scene or fully occluded)"
        )

    return TrajectoryResultSet(
        result_id=UNSAVED_RESULT_ID,
        backend=backend.name,
        simulation_config_id=config.id,
        ue_id=ue_ids[0],
        samples=samples,
        warnings=warnings,
        metadata={
            "frequency_hz": config.frequency_hz,
            "num_waypoints": n,
            "engine": backend.name,
            # All UE ids appearing in samples, in within-step order (routed then
            # static), so len(samples) == num_steps * len(ue_ids). Byte-identical
            # to the routed-only list when include_static_rx is off.
            "ue_ids": list(ue_ids) + static_rx_ids,
            "num_steps": n,
            # Marks which of ue_ids are fixed (un-routed) RXs; omitted (so output
            # is unchanged) when include_static_rx is off.
            **({"static_rx_ids": static_rx_ids} if static_rx_ids else {}),
            # Handover mode: per-UE A3 event log + per-TX RSS series (aligned
            # to steps). Omitted entirely on fixed-serving runs.
            **(
                {
                    "handover": {
                        uid: trackers[uid].summary() for uid in ue_ids
                    },
                    "tx_rss_dbm": tx_rss_series,
                }
                if request.handover
                else {}
            ),
            # Per-sample Doppler spread (parallel to samples), matching the
            # single-UE path; omitted when no sample had a defined spread.
            **(
                {"doppler_spread_hz": doppler_spreads}
                if any(s is not None for s in doppler_spreads)
                else {}
            ),
        },
    )


def run_trajectory(
    backend: RayTracingBackend,
    project_dir: Path,
    scene: Scene,
    library: RFMaterialLibrary,
    config: SimulationConfig,
    request: TrajectorySimulateRequest,
) -> TrajectoryResultSet:
    if request.routes is not None:
        return _run_trajectory_routes(
            backend, project_dir, scene, library, config, request
        )
    rxs = [d for d in scene.devices if d.kind == "rx"]
    if not rxs:
        raise ValueError("scene has no receiver to move along a trajectory")
    ue_id = request.ue_id or rxs[0].id
    if not any(d.id == ue_id for d in rxs):
        raise ValueError(f"unknown rx device: {ue_id}")

    waypoints = resolve_waypoints(request)
    # Honor the config's TX filter: only tx_ids-selected devices are active
    # transmitters (mirrors the backend's solved paths).
    txs = [
        d for d in scene.devices
        if d.kind == "tx" and (config.tx_ids is None or d.id in config.tx_ids)
    ]
    # Serving TX: explicit id or the first ACTIVE TX. Every OTHER active TX's
    # power at the UE counts as co-channel interference in the per-sample SINR.
    serving_tx = next(
        (d for d in txs if d.id == request.serving_tx_id),
        txs[0] if txs else None,
    )
    if request.serving_tx_id and (serving_tx is None or serving_tx.id != request.serving_tx_id):
        raise ValueError(f"unknown tx device: {request.serving_tx_id}")
    # SNR reference floor (thermal + NF). No interference model yet, so the
    # reported sinr_db is really an SNR = rss_dbm - noise_floor.
    noise_floor = noise_floor_dbm(config)

    warnings: list[str] = []
    if request.follow_terrain:
        from seam_studio.services.terrain import snap_to_terrain

        waypoints = snap_to_terrain(
            project_dir, scene, waypoints, request.follow_height_m, warnings,
            fill_gaps=request.drape_fill_gaps,
        )
    samples: list[TrajectorySample] = []
    doppler_spreads: list[Optional[float]] = []
    tx_by_id = {t.id: t for t in txs}
    tx_id_list = [t.id for t in txs]
    tracker = (
        _HandoverTracker(
            serving_tx.id if serving_tx else None,
            request.handover.hysteresis_db,
            request.handover.time_to_trigger_steps,
        )
        if request.handover
        else None
    )
    tx_rss_series: dict = {tid: [] for tid in tx_id_list}
    for i, wp in enumerate(waypoints):
        solve_ctx.tick(i, len(waypoints))
        # Solve with the UE parked at this waypoint; only this RX is active. Its
        # velocity is the finite difference of adjacent waypoints over dt, so
        # the solved paths carry the moving-UE Doppler (effect #2 in
        # docs/dynamic_scattering.md). Velocity does not move the RX geometry.
        ue_velocity = _waypoint_velocity(waypoints, i, request.dt_s)
        step_scene = scene.model_copy(deep=True)
        for dev in step_scene.devices:
            if dev.id == ue_id:
                dev.position = [float(c) for c in wp]
                dev.velocity_m_s = ue_velocity
        step_cfg = config.model_copy(update={"rx_ids": [ue_id]})
        result = backend.simulate_paths(project_dir, step_scene, library, step_cfg)
        # Deduplicated across ALL steps: the old first-step-only gate silently
        # dropped mid-run solver failures (graceful degradation turns any solve
        # exception into paths=[] + a warning), making them indistinguishable
        # from geometric zero-path steps.
        for w in result.warnings:
            if w not in warnings:
                warnings.append(w)
        step_serving = serving_tx
        if tracker is not None and txs:
            per_tx = _per_tx_rss_dbm(result.paths, None, tx_id_list)
            for tid in tx_id_list:
                tx_rss_series[tid].append(per_tx[tid])
            serving_id = tracker.update(per_tx, i, i * request.dt_s)
            step_serving = tx_by_id.get(serving_id, serving_tx)
        # Single-UE: rx_id=None keeps the legacy behavior (metrics over the whole
        # solve, per-path Doppler spread from result.metadata).
        sample, spread = _sample_from_result(
            result,
            time_s=i * request.dt_s,
            ue_id=ue_id,
            position=wp,
            rx_id=None,
            serving_tx=step_serving,
            tx_power=step_serving.power_dbm if step_serving else 0.0,
            noise_floor=noise_floor,
            frame_rays=_frame_rays_by_rx(result, request, config),
        )
        sample.serving_tx_id = step_serving.id if step_serving else None
        doppler_spreads.append(spread)
        samples.append(sample)

    # A trajectory that mostly walks out of the scene looks like a successful
    # run with NaN/0 samples; make that loud (mirrors the dataset guard).
    zero_count = sum(1 for s in samples if s.path_count == 0)
    if zero_count == len(samples) and samples:
        # Enumerate the real causes with the solve context instead of the old
        # single "outside the scene geometry" claim — occlusion, an enclosed
        # TX, disabled mechanisms or per-step solver failures produce the very
        # same all-zero outcome (verification misattributed one such state).
        tx_desc = (
            f"TX '{serving_tx.id}' at {[round(c, 1) for c in serving_tx.position]}"
            if serving_tx
            else "no TX"
        )
        warnings.append(
            f"ALL {len(samples)} waypoints produced zero paths from {tx_desc} "
            f"(backend {backend.name}, los={config.los}, "
            f"reflection={config.reflection}, max_depth={config.max_depth}) — "
            "the waypoints may be outside the scene or fully occluded, the TX "
            "may be blocked/enclosed, or every per-step solve may have failed "
            "(see the other warnings)."
        )
    elif zero_count > len(samples) / 2:
        warnings.append(
            f"{zero_count}/{len(samples)} waypoints produced zero paths (UE "
            "outside the scene or fully occluded)"
        )

    return TrajectoryResultSet(
        result_id=UNSAVED_RESULT_ID,
        backend=backend.name,
        simulation_config_id=config.id,
        ue_id=ue_id,
        samples=samples,
        warnings=warnings,
        metadata={
            "frequency_hz": config.frequency_hz,
            "num_waypoints": len(waypoints),
            "engine": backend.name,
            # Handover mode: A3 event log + per-TX RSS series (aligned to
            # waypoints). Omitted entirely on fixed-serving runs.
            **(
                {"handover": tracker.summary(), "tx_rss_dbm": tx_rss_series}
                if tracker is not None
                else {}
            ),
            # Per-waypoint Doppler spread [Hz] (power-weighted std of per-path
            # Doppler), aligned to ``samples``. None where the backend does not
            # model Doppler or the UE is momentarily stationary. Omitted when no
            # waypoint produced a Doppler value (keeps mock output unchanged).
            **(
                {"doppler_spread_hz": doppler_spreads}
                if any(s is not None for s in doppler_spreads)
                else {}
            ),
        },
    )
