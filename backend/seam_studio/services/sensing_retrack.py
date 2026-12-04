"""Retrack (#28): rerun the fusion + tracker of a stored scenario result
(no solve) on external detections, POST /projects/{id}/results/{result_id}/retrack.

Each request row is one detection of a stored frame on one TX -> sensing-RX
link: a range sum, a Doppler and the detector's estimated SNR (or explicit
sigmas). The source result supplies the frames' times and node states
(SensingFrame.nodes), the detection constants and options of its run
(metadata.sensing) and, for evaluation only, each target's truth
(estimates[].position_true / velocity_true). R comes from the rows only
(sigma_* when given, else the measurement-noise rule on snr_db, both x
sqrt(r_inflation)), never from the truth. Rows are fused as noisy
measurements unless every row repeats a stored measurement of the source
run (its own detections), which keeps that run's noise flag. Unlabelled
nn / gnn / jpda rows get an evaluation-only label from the source truth (the
truth gate) so their tracks are named and scored. The frames run through SensingTracker.track_frame, the step the
live loop runs, so a retrack of a run's own detections reproduces its
estimates bit for bit. The output is a new scenario result (backend
"retrack") whose frames keep the source's link reports (truth reference) and
carry the new estimates (and, for nn / gnn / jpda, the association), with
metadata.retrack naming the source, the detections' sha256 and the options.
"""

import hashlib
import json
import math
from collections import Counter
from dataclasses import dataclass
from typing import Callable, Optional

from seam_studio.schemas.actors import ScenarioFrame, ScenarioResultSet
from seam_studio.schemas.results import SensingFrame, SensingLinkReport
from seam_studio.schemas.scene import Scene
from seam_studio.schemas.sensing import (
    RetrackDetection,
    RetrackRequest,
    SensingTrackOptions,
    TrackingOptions,
)
from seam_studio.schemas.simulation import SimulationConfig
from seam_studio.services.sensing_track import (
    Observation,
    SensingTracker,
    TruthTarget,
    inflated_sigmas,
    origin_label,
)

# Backend name of a retrack result: result ids "retrack_scenario_<nnn>".
RETRACK_BACKEND = "retrack"
# metadata.sensing constants a retrack reuses from its source run.
CONST_KEYS = (
    "frequency_hz", "wavelength_m", "bandwidth_hz", "noise_figure_db", "noise_floor_dbm",
    "integration_gain_db", "threshold_db", "cpi_s", "mti_min_doppler_hz",
    "range_resolution_m", "bistatic_range_resolution_m", "doppler_resolution_hz",
    "velocity_resolution_m_s", "mti_blind_speed_m_s",
    "cpi_pulses", "b_occ_hz", "n_re_per_cpi", "symbols_per_cpi", "symbol_duration_s",
    "pilot_fraction", "grid_k", "grid_n", "n0_dbm_per_re", "numerology",
)
# Rows of one (frame, TX -> RX link): above the stored CFAR list's default
# per-link cap x 4, and it bounds the per-frame gating work (O(rows x tracks)).
MAX_RETRACK_ROWS_PER_LINK = 1024
REQUIRED_CONSTS = ("wavelength_m", "bistatic_range_resolution_m", "doppler_resolution_hz")
RETRACK_NOTE = (
    "fusion + tracking only (no solve) on the request's detections; node states, "
    "constants and options from the source run, truth (position_true / velocity_true) "
    "for evaluation only; R from each row's sigma_* or snr_db (x sqrt(r_inflation)), never "
    "the truth. Rows are fused one measurement per row (no CFAR peak consolidation) and as "
    "noisy measurements unless every row repeats a stored measurement of the source. "
    "Unlabelled rows of nn / gnn / jpda take an evaluation label from the truth gate. "
    "SensingFrame.links are the source run's link reports (truth reference); "
    "metadata.sensing detection statistics count the request rows by their labels."
)
# When no row of an nn / gnn / jpda request carries a replay label, each row
# is labelled (evaluation only) with the target whose
# bistatic range sum lies within TRUTH_GATE_SIGMAS x the row's range sigma
# plus one bistatic range cell of range_sum_m (the nearest one wins).
TRUTH_GATE_SIGMAS = 3.0
# metadata.retrack.labels: where the evaluation labels came from.
LABELS_REQUEST = "request"
LABELS_TRUTH_GATE = "truth_gate"


class RetrackError(ValueError):
    """A retrack request the source result cannot serve (HTTP 400)."""


@dataclass
class RetrackSetup:
    source: ScenarioResultSet
    request: RetrackRequest
    options: SensingTrackOptions
    tracking: TrackingOptions
    consts: dict
    tx_ids: list[str]
    rx_ids: list[str]
    target_ids: list[str]
    sensing_rx_rule: str
    kinds: dict[str, str]
    noisy: bool
    # Why noisy: "source" (the rows repeat the source's measurements) or "rows".
    noise_rule: str
    config: Optional[SimulationConfig]
    # frame index -> (request row index, row), request order.
    rows: dict[int, list[tuple[int, RetrackDetection]]]
    warnings: list[str]


def detections_sha256(detections: list[RetrackDetection]) -> str:
    """sha256 of the rows' canonical JSON array (every field, including the
    replay labels), "sha256:<hex>" like the result provenance hashes. Hashed
    row by row: the bytes equal json.dumps of the whole list."""
    digest = hashlib.sha256(b"[")
    for k, d in enumerate(detections):
        if k:
            digest.update(b",")
        digest.update(
            json.dumps(d.model_dump(mode="json"), sort_keys=True, separators=(",", ":")).encode(
                "utf-8"
            )
        )
    digest.update(b"]")
    return "sha256:" + digest.hexdigest()


def _stored_measurements(source: ScenarioResultSet) -> set[tuple]:
    """(frame, tx, rx, range sum, Doppler) of every detected link report of
    the source with a measurement: what a run's own detections repeat."""
    out: set[tuple] = set()
    for i, frame in enumerate(source.frames):
        if frame.sensing is None:
            continue
        for r in frame.sensing.links:
            if r.detected and r.measured_range_m is not None:
                out.add((i, r.tx_id, r.rx_id, r.measured_range_m, r.measured_doppler_hz))
    return out


def _rows_repeat_the_source(source: ScenarioResultSet, detections: list[RetrackDetection]) -> bool:
    """True when every row carries no explicit sigma and repeats a stored
    measurement of the source (its own detections, bit for bit)."""
    stored = _stored_measurements(source)
    return all(
        d.sigma_range_m is None
        and d.sigma_doppler_hz is None
        and (d.frame_index, d.tx_id, d.rx_id, d.range_sum_m, d.doppler_hz) in stored
        for d in detections
    )


def _check_rows_per_link(
    rows: dict[int, list[tuple[int, RetrackDetection]]], result_id: str
) -> None:
    """RetrackError when one (frame, link) holds more than
    MAX_RETRACK_ROWS_PER_LINK rows (the per-frame gating work is
    O(rows x tracks) and runs uncancellable inside the project's solve lock)."""
    for frame_index, frame_rows in rows.items():
        counts = Counter((d.tx_id, d.rx_id) for _, d in frame_rows)
        (tx, rx), n = counts.most_common(1)[0]
        if n > MAX_RETRACK_ROWS_PER_LINK:
            raise RetrackError(
                f"frame {frame_index} of {result_id}: {n} detections on {tx} -> {rx}; at most "
                f"{MAX_RETRACK_ROWS_PER_LINK} per frame and link (send one row per detection "
                "peak)"
            )


def prepare_retrack(
    scene: Scene,
    source: ScenarioResultSet,
    request: RetrackRequest,
    scene_hash: Optional[str] = None,
) -> RetrackSetup:
    """Validate a retrack request against its source (RetrackError = 400):
    the source ran sensing, every row names a stored sensing frame and one
    of its TX -> sensing-RX links, oracle rows carry a known target_id (one
    per frame, link and target), and nn / gnn / jpda run with tracking on."""
    meta = source.metadata.get("sensing")
    sensed = [i for i, f in enumerate(source.frames) if f.sensing is not None]
    if not isinstance(meta, dict) or not sensed:
        raise RetrackError(f"result {source.result_id} has no sensing frames")
    try:
        options = SensingTrackOptions.model_validate(meta.get("options") or {})
    except ValueError as exc:
        raise RetrackError(f"result {source.result_id}: unreadable sensing options ({exc})")
    if request.tracking is not None:
        tracking = request.tracking
    elif options.tracking_enabled():
        assert options.tracking is not None
        tracking = options.tracking
    else:
        tracking = TrackingOptions(enabled=True)
    if request.association is not None:
        tracking = tracking.model_copy(update={"association": request.association})
    if tracking.association != "oracle" and not tracking.enabled:
        raise RetrackError(f"association '{tracking.association}' needs tracking.enabled")
    fusion = request.fusion if request.fusion is not None else options.fusion
    options = options.model_copy(update={"tracking": tracking, "fusion": fusion})

    consts = {k: meta[k] for k in CONST_KEYS if k in meta}
    missing = [k for k in REQUIRED_CONSTS if not isinstance(consts.get(k), (int, float))]
    if missing:
        raise RetrackError(f"result {source.result_id}: metadata.sensing lacks {missing}")
    target_ids = [str(t) for t in meta.get("target_ids") or []]
    first = source.frames[sensed[0]].sensing
    assert first is not None
    node_ids = [n.id for n in first.nodes or []]
    rx_ids = [str(r) for r in meta.get("sensing_rx_ids") or []] or sorted(
        {r.rx_id for r in first.links}
    )
    tx_ids = [str(t) for t in meta.get("sensing_tx_ids") or []] or [
        n for n in node_ids if n not in rx_ids
    ]

    oracle = tracking.association == "oracle"
    rows: dict[int, list[tuple[int, RetrackDetection]]] = {}
    seen: set[tuple] = set()
    for k, d in enumerate(request.detections):
        where = f"detections[{k}]"
        if d.frame_index >= len(source.frames):
            raise RetrackError(
                f"{where}: frame_index {d.frame_index} is not a frame of {source.result_id} "
                f"({len(source.frames)} frames)"
            )
        sensing = source.frames[d.frame_index].sensing
        if sensing is None or not sensing.nodes:
            raise RetrackError(f"{where}: frame {d.frame_index} has no sensing nodes")
        if d.tx_id not in tx_ids or d.rx_id not in rx_ids:
            raise RetrackError(
                f"{where}: {d.tx_id} -> {d.rx_id} is not a sensing link of "
                f"{source.result_id} (tx {tx_ids}, rx {rx_ids})"
            )
        if d.target_id is not None and d.target_id not in target_ids:
            raise RetrackError(f"{where}: unknown target_id {d.target_id!r} (targets {target_ids})")
        if oracle:
            if d.target_id is None:
                raise RetrackError(
                    f"{where}: association 'oracle' needs target_id on every detection "
                    "(nn / gnn / jpda run without labels)"
                )
            key = (d.frame_index, d.tx_id, d.rx_id, d.target_id)
            if key in seen:
                raise RetrackError(
                    f"{where}: association 'oracle' takes one detection per frame, link and "
                    f"target ({d.frame_index}, {d.tx_id} -> {d.rx_id}, {d.target_id})"
                )
            seen.add(key)
        rows.setdefault(d.frame_index, []).append((k, d))
    _check_rows_per_link(rows, source.result_id)

    warnings: list[str] = []
    if scene_hash is not None and source.metadata.get("scene_hash") not in (None, scene_hash):
        warnings.append(
            f"the scene changed since {source.result_id} ran (scene_hash differs); the "
            "retrack keeps that run's node states and truth, and takes the actor kinds "
            "(fusion tie-break 'ground') from the current scene"
        )
    snapshot = source.metadata.get("config_snapshot")
    config: Optional[SimulationConfig] = None
    if isinstance(snapshot, dict):
        try:
            config = SimulationConfig.model_validate(snapshot)
        except ValueError:
            config = None
    return RetrackSetup(
        source=source,
        request=request,
        options=options,
        tracking=tracking,
        consts=consts,
        tx_ids=tx_ids,
        rx_ids=rx_ids,
        target_ids=target_ids,
        sensing_rx_rule=str(meta.get("sensing_rx_rule") or "all_rx"),
        kinds={a.id: a.kind for a in scene.actors},
        **_noise_flag(source, options, request.detections),
        config=config,
        rows=rows,
        warnings=warnings,
    )


def _noise_flag(
    source: ScenarioResultSet, options: SensingTrackOptions, detections: list[RetrackDetection]
) -> dict:
    """RetrackSetup noisy / noise_rule: a noisy (or CFAR) source stays
    noisy; on a noise-free source the rows are noisy measurements unless
    every one repeats a stored measurement (the run's own detections, so
    the replay keeps the run's exact fusion)."""
    if options.measurement_noise or options.cfar_enabled():
        return {"noisy": True, "noise_rule": "source"}
    if _rows_repeat_the_source(source, detections):
        return {"noisy": False, "noise_rule": "source"}
    return {"noisy": True, "noise_rule": "rows"}


def _bistatic_range_sum(
    position: tuple, tx: Optional[tuple], rx: Optional[tuple]
) -> Optional[float]:
    if tx is None or rx is None:
        return None
    return math.dist(position, tx) + math.dist(position, rx)


def truth_gate_label(
    d: RetrackDetection,
    sigma_range_m: float,
    targets: list[TruthTarget],
    nodes: dict[str, tuple[list[float], list[float]]],
    range_cell_m: float,
) -> Optional[str]:
    """Evaluation label of an unlabelled row: the target whose true bistatic
    range sum (stored node positions and position_true) lies within
    TRUTH_GATE_SIGMAS x sigma_range_m + one range cell of range_sum_m, the
    nearest one; None (clutter) when no target does. The filter never reads
    it; it only names the tracks the rows start (majority of their labels)."""
    tx = nodes.get(d.tx_id)
    rx = nodes.get(d.rx_id)
    gate = TRUTH_GATE_SIGMAS * sigma_range_m + range_cell_m
    best: Optional[tuple[float, str]] = None
    for t in targets:
        expected = _bistatic_range_sum(
            tuple(t.center), tuple(tx[0]) if tx else None, tuple(rx[0]) if rx else None
        )
        if expected is None:
            continue
        miss = abs(d.range_sum_m - expected)
        if miss <= gate and (best is None or miss < best[0]):
            best = (miss, t.actor_id)
    return None if best is None else best[1]


def _row_label(
    d: RetrackDetection,
    sigma_r: float,
    targets: list[TruthTarget],
    nodes: dict,
    range_cell_m: float,
    truth_gate: bool,
) -> Optional[str]:
    """Observation.origin of a row: its replay label (an unlabelled row of a
    labelled request is clutter, as in the run it replays), else, when no
    row carries a label, the truth gate."""
    if d.target_id is not None:
        return origin_label(d.target_id, d.multipath)
    return truth_gate_label(d, sigma_r, targets, nodes, range_cell_m) if truth_gate else None


def _uses_truth_gate(setup: "RetrackSetup") -> bool:
    """nn / gnn / jpda rows of which none carries a replay label."""
    oracle = setup.tracking.association == "oracle" or not setup.tracking.enabled
    return not oracle and all(d.target_id is None for d in setup.request.detections)


def _row_detection_stats(
    summary: dict, labels: dict[tuple[int, str, str], set[str]], n_frames: int, n_links: int
) -> None:
    """Replace the per-target detected_frames / detection_rate /
    link_detection_rate of the summary (the source's link reports) by the
    request rows': a (frame, link) is a detection of a target when a row on
    it carries that target's label (direct or multipath)."""
    for aid, stats in (summary.get("targets") or {}).items():
        hits = [key for key, owners in labels.items() if aid in owners]
        frames = {key[0] for key in hits}
        stats["detected_frames"] = len(frames)
        stats["detection_rate"] = len(frames) / n_frames if n_frames else 0.0
        stats["link_detection_rate"] = (
            len(hits) / (n_frames * n_links) if n_frames * n_links else 0.0
        )


def _target_of(origin: Optional[str]) -> Optional[str]:
    return None if origin is None else origin.removeprefix("multipath:")


def _frame_targets(setup: RetrackSetup, i: int, sensing: SensingFrame) -> list[TruthTarget]:
    truth_by_id = {e.target_id: e for e in sensing.estimates}
    targets = []
    for aid in setup.target_ids:
        est = truth_by_id.get(aid)
        if est is None:
            raise RetrackError(f"frame {i} of {setup.source.result_id} has no estimate of {aid}")
        targets.append(TruthTarget(aid, tuple(est.position_true), tuple(est.velocity_true)))
    return targets


def _oracle_frame(tracker: SensingTracker, setup: RetrackSetup, i: int, time_s: float,
                  targets: list[TruthTarget], nodes: dict, rows: list) -> tuple:
    r_inf = setup.tracking.r_inflation
    links = [
        SensingLinkReport(
            tx_id=d.tx_id, rx_id=d.rx_id, target_id=d.target_id or "",
            detected=True, reason="detected", multipath=d.multipath,
            snr_db=d.snr_db, measured_range_m=d.range_sum_m,
            measured_doppler_hz=d.doppler_hz,
        )
        for _, d in rows
    ]
    sigma_of: dict[str, dict[str, tuple[float, float]]] = {}
    for _, d in rows:
        if d.sigma_range_m is not None or d.sigma_doppler_hz is not None:
            sigma_of.setdefault(d.target_id or "", {})[f"{d.tx_id}>{d.rx_id}"] = (
                inflated_sigmas(d.snr_db, setup.consts, r_inf, d.sigma_range_m, d.sigma_doppler_hz)
            )
    return tracker.track_frame(i, time_s, targets, links, nodes, sigma_of=sigma_of or None)


def _associated_observations(setup: RetrackSetup, targets: list[TruthTarget], nodes: dict,
                             rows: list) -> list[Observation]:
    r_inf = setup.tracking.r_inflation
    cell = float(setup.consts["bistatic_range_resolution_m"])
    truth_gate = _uses_truth_gate(setup)
    observations = []
    for k, d in rows:
        sigma_r, sigma_f = inflated_sigmas(
            d.snr_db, setup.consts, r_inf, d.sigma_range_m, d.sigma_doppler_hz
        )
        observations.append(Observation(
            len(observations), d.tx_id, d.rx_id, float(d.range_sum_m),
            None if d.doppler_hz is None else float(d.doppler_hz), d.snr_db,
            sigma_r, sigma_f, source_index=k,
            origin=_row_label(d, sigma_r, targets, nodes, cell, truth_gate),
        ))
    return observations


def run_retrack(
    setup: RetrackSetup, tick: Optional[Callable[[int, int], None]] = None
) -> ScenarioResultSet:
    """The retrack result (unsaved): every source frame with sensing runs
    track_frame on its rows; frames without sensing stay without."""
    source, tracking = setup.source, setup.tracking
    tracker = SensingTracker.for_replay(
        setup.options, setup.consts, setup.tx_ids, setup.rx_ids, setup.target_ids,
        setup.kinds, noisy=setup.noisy, sensing_rx_rule=setup.sensing_rx_rule,
    )
    oracle = tracking.association == "oracle" or not tracking.enabled
    frames: list[ScenarioFrame] = []
    # (frame, tx, rx) -> targets a row on it is labelled with (detection stats).
    labels: dict[tuple[int, str, str], set[str]] = {}
    n = len(source.frames)
    for i, frame in enumerate(source.frames):
        if tick is not None:
            tick(i, n)
        sensing = frame.sensing
        if sensing is None:
            frames.append(frame.model_copy(update={"paths": None}))
            continue
        nodes = {
            s.id: ([float(c) for c in s.position], [float(c) for c in s.velocity])
            for s in sensing.nodes or []
        }
        targets = _frame_targets(setup, i, sensing)
        rows = setup.rows.get(i, [])
        if oracle:
            estimates, association = _oracle_frame(
                tracker, setup, i, frame.time_s, targets, nodes, rows
            )
            origins = [(d, d.target_id) for _, d in rows]
        else:
            observations = _associated_observations(setup, targets, nodes, rows)
            estimates, association = tracker.track_frame(
                i, frame.time_s, targets, [], nodes, observations=observations
            )
            origins = [(d, _target_of(o.origin)) for (_, d), o in zip(rows, observations)]
        for d, aid in origins:
            if aid is not None:
                labels.setdefault((i, d.tx_id, d.rx_id), set()).add(aid)
        frames.append(frame.model_copy(update={
            "paths": None,
            "sensing": SensingFrame(
                echoes=[],
                links=sensing.links,
                estimates=estimates,
                nodes=sensing.nodes,
                association=association,
            ),
        }))
    summary = tracker.summary(frames)
    _row_detection_stats(summary, labels, n, len(setup.tx_ids) * len(setup.rx_ids))
    _carry_rcs_model_peak(summary, setup.source)
    return _result(setup, tracker, frames, summary)


def _carry_rcs_model_peak(summary: dict, source: ScenarioResultSet) -> None:
    """Copy each target's rcs_model_peak_dbsm from the source run (a replay
    has no actors to resolve the RCS model from). A source stored before the
    field existed, or a constant target, has none and the replay has none."""
    src_sensing = source.metadata.get("sensing")
    src_targets = src_sensing.get("targets") if isinstance(src_sensing, dict) else None
    if not isinstance(src_targets, dict):
        return
    for aid, stats in (summary.get("targets") or {}).items():
        src = src_targets.get(aid)
        peak = src.get("rcs_model_peak_dbsm") if isinstance(src, dict) else None
        if isinstance(peak, (int, float)):
            stats["rcs_model_peak_dbsm"] = float(peak)


def _labels_rule(setup: RetrackSetup) -> str:
    return LABELS_TRUTH_GATE if _uses_truth_gate(setup) else LABELS_REQUEST


def _root_result_id(source: ScenarioResultSet) -> str:
    """The solved run a retrack chain started from.

    A retrack of a retrack keeps its source's root, so every replay of one
    solve names the same run even when an intermediate retrack is deleted or
    left out of a dataset export (the split unit of #29 groups by this id).
    """
    if source.backend != RETRACK_BACKEND:
        return source.result_id
    src_retrack = source.metadata.get("retrack")
    if not isinstance(src_retrack, dict):
        return source.result_id
    root = src_retrack.get("root_result_id") or src_retrack.get("source_result_id")
    return root if isinstance(root, str) and root else source.result_id


def _result(setup: RetrackSetup, tracker: SensingTracker, frames: list[ScenarioFrame],
            summary: dict) -> ScenarioResultSet:
    source, tracking = setup.source, setup.tracking
    src_meta = source.metadata
    metadata: dict = {
        key: src_meta[key]
        for key in ("frequency_hz", "num_frames", "dt_s", "num_actors",
                    "trajectory_result_id")
        if key in src_meta
    }
    metadata["engine"] = RETRACK_BACKEND
    metadata["sensing"] = summary
    metadata["retrack"] = {
        "source_result_id": source.result_id,
        "root_result_id": _root_result_id(source),
        "source_backend": source.backend,
        "n_detections": len(setup.request.detections),
        "detections_sha256": detections_sha256(setup.request.detections),
        "association": tracking.association,
        "tracking": tracking.model_dump(mode="json"),
        "fusion": setup.options.fusion.model_dump(mode="json"),
        "measurement_noise": setup.noisy,
        "measurement_noise_rule": setup.noise_rule,
        "labels": _labels_rule(setup),
        "note": RETRACK_NOTE,
    }
    if "scene_hash" in src_meta:
        metadata["retrack"]["source_scene_hash"] = src_meta["scene_hash"]
    if isinstance(src_meta.get("config_snapshot"), dict):
        metadata["config_snapshot"] = src_meta["config_snapshot"]
    return ScenarioResultSet(
        result_id="unsaved",
        backend=RETRACK_BACKEND,
        simulation_config_id=source.simulation_config_id,
        frames=frames,
        warnings=[*setup.warnings, *tracker.run_warnings()],
        metadata=metadata,
    )
