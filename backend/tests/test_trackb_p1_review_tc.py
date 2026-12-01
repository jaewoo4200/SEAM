"""v0.1.17 review-fix pass, owner TC (tracker core): truth-free track
initiation, the truth-blind association input, the ANEES interval, mixed
1-D / 2-D innovations and the reported duplicate track. Mock backend and
numpy only."""

from __future__ import annotations

import math
import types

import numpy as np
import pytest
from scipy.stats import chi2

from seam_studio.schemas.sensing import SensingTrackOptions, TrackingOptions
from seam_studio.services import sensing_track
from seam_studio.services.sensing_track import (
    ASSOCIATION_NOTE,
    Observation,
    SensingTracker,
    TargetEstimate,
    TruthTarget,
    consistency_stats,
    detection_constants,
    gate_statistic,
    measurement_sigmas,
)

from .test_sensing_track import TRPS, _config, _scenario, _trp_scene
from .test_trackb_detection_scenario import CFAR, GRID_S

SNR_DB = 20.0
P_TGT = np.array([30.0, 30.0, 60.0])
V_TGT = np.array([-30.0, 45.0, 5.0])  # every test link clears the MTI notch


# ------------------------------------------------------------------ helpers


def _tracker(association: str, txs: list[str], rxs: list[str], **tracking):
    options = SensingTrackOptions(
        tracking=TrackingOptions(enabled=True, association=association, **tracking)
    )
    consts = detection_constants(_config(), options)
    tracker = SensingTracker.for_replay(
        options, consts, txs, rxs, ["uav_01"], {"uav_01": "uav"}, noisy=True
    )
    return tracker, consts


def _echo(index: int, tx: str, rx: str, nodes: dict, consts: dict, *,
          p=P_TGT, v=V_TGT, doppler_bias_hz: float = 0.0, with_doppler: bool = True,
          origin: str = "uav_01") -> Observation:
    """An exact (noise-free) echo of the target at ``p`` moving at ``v``."""
    t, s = np.array(nodes[tx][0]), np.array(nodes[rx][0])
    dt, ds = p - t, p - s
    range_sum = float(np.linalg.norm(dt) + np.linalg.norm(ds))
    fd = -float(v @ (dt / np.linalg.norm(dt) + ds / np.linalg.norm(ds))) / consts["wavelength_m"]
    sr, sf = measurement_sigmas(SNR_DB, consts)
    return Observation(index, tx, rx, range_sum, fd + doppler_bias_hz if with_doppler else None,
                       SNR_DB, sr, sf, origin=origin)


def _truth() -> TruthTarget:
    return TruthTarget("uav_01", tuple(P_TGT), tuple(V_TGT))


def _static(points: dict) -> dict:
    return {k: ([float(c) for c in p], [0.0, 0.0, 0.0]) for k, p in points.items()}


MONO_NODES = _static({**TRPS, **{f"{k}_rx": p for k, p in TRPS.items()}})
ONE_TX = {"tx": (0.0, 0.0, 25.0)}
SPREAD_RX = {
    "rx0": (150.0, -40.0, 3.0), "rx1": (-120.0, 90.0, 6.0), "rx2": (60.0, 170.0, 2.0),
    "rx3": (-90.0, -130.0, 8.0), "rx4": (180.0, 140.0, 4.0),
}


# ------------------------------------------------- TC-02 + TC-03 initiation


@pytest.mark.parametrize("association", ["nn", "gnn", "jpda"])
@pytest.mark.parametrize("layout", ["mono4", "1tx4rx", "1tx5rx"])
def test_truth_free_start_with_four_or_five_ellipsoids(association, layout):
    # Arrange: clean echoes of one target on exactly 4 or 5 ellipsoids.
    if layout == "mono4":
        nodes = MONO_NODES
        links = [(k, f"{k}_rx") for k in TRPS]
    else:
        n_rx = int(layout[3])
        nodes = _static({**ONE_TX, **dict(list(SPREAD_RX.items())[:n_rx])})
        links = [("tx", rx) for rx in list(SPREAD_RX)[:n_rx]]
    tracker, consts = _tracker(association, sorted({t for t, _ in links}),
                               sorted({r for _, r in links}))
    obs = [_echo(i, t, r, nodes, consts) for i, (t, r) in enumerate(links)]
    assert all(abs(o.doppler_hz) > consts["mti_min_doppler_hz"] for o in obs)
    # Act
    estimates, assoc = tracker.track_frame(0, 0.0, [_truth()], [], nodes, observations=obs)
    # Assert: the oracle would start here, so the truth-free start does too.
    assert assoc.initiated == ["track_1"]
    est = estimates[0]
    assert est.track_status == "init" and est.track_id == "track_1"
    assert est.track_position_error_m < 1e-3


def test_association_note_states_the_real_start_rule():
    # The stored note must not claim ">= 3 links" alone: the anchor search
    # needs 4 anchors, and up to two supporting ellipsoids when they exist.
    assert ">= 3 links;" not in ASSOCIATION_NOTE
    assert "4 anchor ellipsoids" in ASSOCIATION_NOTE
    assert "min(2, G - 4)" in ASSOCIATION_NOTE


# ------------------------------------------------------- U1 bounded search


def test_initiation_work_is_bounded_on_a_many_receiver_layout(monkeypatch):
    # Arrange: 2 TX x 12 RX, one target on all 24 ellipsoids (C(24,4) = 10626
    # quadruples before the fix, one matrix_rank each).
    rng = np.random.default_rng(5)
    txs = {f"tx{i}": (*rng.uniform(-250, 250, 2), 25.0) for i in range(2)}
    rxs = {f"rx{j}": (*rng.uniform(-250, 250, 2), float(rng.uniform(1.5, 10))) for j in range(12)}
    nodes = _static({**txs, **rxs})
    tracker, consts = _tracker("nn", list(txs), list(rxs))
    obs = [_echo(i, t, r, nodes, consts, v=np.array([45.0, 30.0, 0.0]))
           for i, (t, r) in enumerate((t, r) for t in txs for r in rxs)]
    calls = {"n": 0}
    real_rank = np.linalg.matrix_rank

    def counting(*args, **kwargs):
        calls["n"] += 1
        return real_rank(*args, **kwargs)

    monkeypatch.setattr(np.linalg, "matrix_rank", counting)
    # Act
    _, assoc = tracker.track_frame(0, 0.0, [_truth()], [], nodes, observations=obs)
    # Assert: at most C(INIT_MAX_GROUPS, 4) rank tests per call, and it starts.
    per_call = math.comb(sensing_track.INIT_MAX_GROUPS, 4)
    assert assoc.initiated == ["track_1"]
    assert calls["n"] <= 2 * per_call + 4, calls["n"]


# ------------------------------------------------------- U3 Doppler test


SIX_SITES = {f"s{i}": p for i, p in enumerate(
    [(0, 0, 10), (200, 0, 25), (0, 200, 15), (200, 200, 30), (100, -80, 5), (-80, 100, 40)]
)}


def _six_site_start(bias_hz: float):
    nodes = _static(SIX_SITES)
    tracker, consts = _tracker("nn", list(SIX_SITES), list(SIX_SITES))
    p, v = np.array([90.0, 110.0, 60.0]), np.array([10.0, 0.0, 0.0])
    obs = [_echo(i, k, k, nodes, consts, p=p, v=v, doppler_bias_hz=bias_hz if k == "s1" else 0.0)
           for i, k in enumerate(SIX_SITES)]
    truth = TruthTarget("uav_01", tuple(p), tuple(v))
    estimates, assoc = tracker.track_frame(0, 0.0, [truth], [], nodes, observations=obs)
    return estimates[0], assoc, tracker, consts


@pytest.mark.parametrize("cells", [20.0, -50.0])
def test_start_rejects_a_clutter_doppler_on_one_link(cells):
    # Arrange / Act: exact ranges, one link's Doppler off by many cells.
    est, assoc, _, _ = _six_site_start(cells * consts_doppler_cell())
    # Assert: the start keeps a velocity within the noise of the truth.
    assert assoc.initiated == ["track_1"]
    assert est.track_velocity_error_m_s < 0.5, est.track_velocity_error_m_s


def test_start_velocity_covariance_follows_the_doppler_fit():
    # Arrange / Act: a clean start.
    est, _, tracker, _ = _six_site_start(0.0)
    track = tracker._tracks["track_1"]
    # Assert: P0 velocity is never below the v0.1.16 25 (m/s)^2 and is
    # wider on the axis the Doppler geometry resolves worst.
    vel_var = np.diag(track.P)[3:]
    assert np.all(vel_var >= 25.0)
    assert est.track_velocity_error_m_s < 1e-6


def consts_doppler_cell() -> float:
    _, consts = _tracker("nn", ["a"], ["b"])
    return float(consts["doppler_resolution_hz"])


# ------------------------------------------------------- U2 reported track


def _est(key: str, std: float) -> TargetEstimate:
    return TargetEstimate(
        target_id=key, status="ok", position_true=[0.0, 0.0, 0.0], velocity_true=[0.0] * 3,
        track_status="tracking", track_position_std_m=std,
    )


def test_report_picks_the_labelled_track_with_the_most_measurements():
    # Arrange: two live tracks labelled uav_01; the newer took more.
    tracker, consts = _tracker("gnn", ["tx"], ["rx0"])
    nodes = _static({**ONE_TX, "rx0": SPREAD_RX["rx0"]})
    obs = [_echo(i, "tx", "rx0", nodes, consts) for i in range(4)]
    by_index = {o.index: o for o in obs}
    for key in ("track_1", "track_2"):
        tracker._labels[key] = "uav_01"
        tracker._tracks[key] = sensing_track.TargetTrack(np.zeros(6), np.eye(6), 0.0)
    processed = [("track_1", _est("track_1", 2.0), [0]),
                 ("track_2", _est("track_2", 3.0), [1, 2, 3])]
    # Act
    est = tracker._report(_truth(), processed, obs, by_index)
    # Assert
    assert est.track_id == "track_2" and est.assoc_assigned == 3


def test_report_ties_go_to_the_smaller_posterior_std_then_the_oldest():
    tracker, consts = _tracker("gnn", ["tx"], ["rx0"])
    nodes = _static({**ONE_TX, "rx0": SPREAD_RX["rx0"]})
    obs = [_echo(i, "tx", "rx0", nodes, consts) for i in range(2)]
    by_index = {o.index: o for o in obs}
    for key in ("track_1", "track_2", "track_3"):
        tracker._labels[key] = "uav_01"
        tracker._tracks[key] = sensing_track.TargetTrack(np.zeros(6), np.eye(6), 0.0)
    tight = [("track_1", _est("track_1", 4.0), [0]), ("track_2", _est("track_2", 1.0), [1])]
    equal = [("track_3", _est("track_3", 1.0), [1]), ("track_2", _est("track_2", 1.0), [0])]
    assert tracker._report(_truth(), tight, obs, by_index).track_id == "track_2"
    assert tracker._report(_truth(), equal, obs, by_index).track_id == "track_2"


def test_summary_lists_every_labelled_track_and_counts_duplicate_frames():
    # Arrange: the guide's Grid S CFAR gnn run (no r_inflation) keeps a
    # drifting duplicate of uav_01 alive.
    res = _scenario(
        _trp_scene(), _config(), num_frames=20, waveform=GRID_S,
        detection={**CFAR, "cfar": {"pfa_cell": 1e-4}},
        background={"mode": "both", "store": "both"},
        tracking={"enabled": True, "association": "gnn"},
    )
    stats = res.metadata["sensing"]["targets"]["uav_01"]
    labelled = sorted({
        t.track_id for f in res.frames for t in f.sensing.association.tracks
        if t.label == "uav_01"
    }, key=lambda k: int(k.split("_")[1]))
    dup = sum(
        sum(t.label == "uav_01" and t.status in ("init", "tracking", "coasting")
            for t in f.sensing.association.tracks) > 1
        for f in res.frames
    )
    # Assert: summary keys; the reported track is the one that took most.
    assert stats["track_ids"] == labelled and len(labelled) >= 2
    assert stats["duplicate_track_frames"] == dup and dup >= 5
    assert stats["median_track_position_error_m"] < 2.0, stats["median_track_position_error_m"]
    for f in res.frames:
        est = f.sensing.estimates[0]
        live = [t for t in f.sensing.association.tracks
                if t.label == "uav_01" and t.status in ("init", "tracking", "coasting")]
        if len(live) > 1:
            assert len(est.assoc_measurements) == max(len(t.assigned) for t in live)


# ------------------------------------------- TC-04 + TC-09 truth-blind input


def _capped_cfar_run(gate_cells: int):
    return _scenario(
        _trp_scene(), _config(), num_frames=5, waveform=GRID_S,
        detection={**CFAR, "cfar": {"pfa_cell": 1e-2}, "max_detections_per_link": 3,
                   "oracle_gate_cells": gate_cells},
        background={"mode": "both", "store": "both"},
        tracking={"enabled": True, "association": "gnn", "r_inflation": 25.0,
                  "diagnostics": True},
    )


def _association_input(frame) -> list[tuple]:
    return [(m.index, m.tx_id, m.rx_id, m.range_sum_m, m.doppler_hz, m.snr_db,
             m.sigma_range_m, m.sigma_doppler_hz) for m in frame.sensing.association.measurements]


def _association_output(frame) -> list[tuple]:
    a = frame.sensing.association
    return [a.initiated, a.unassigned] + [
        (t.track_id, t.assigned, t.predicted_state, t.predicted_covariance) for t in a.tracks
    ]


def test_moving_the_truth_gate_leaves_the_association_input_identical():
    # Arrange / Act: the same maps, an oracle gate of 1 vs 4 cells, cap 3.
    narrow = _capped_cfar_run(1)
    wide = _capped_cfar_run(4)
    # Assert: the stored lists differ (the gate forced other cells past the
    # cap) but the truth-free association sees the same measurements.
    assert any(a.sensing.detections != b.sensing.detections
               for a, b in zip(narrow.frames, wide.frames))
    for a, b in zip(narrow.frames, wide.frames):
        assert _association_input(a) == _association_input(b)
        assert _association_output(a) == _association_output(b)
    cap = 3
    for f in wide.frames:
        per_link: dict = {}
        for d in f.sensing.detections:
            per_link.setdefault((d.tx_id, d.rx_id), []).append(d)
        blind = {id(d) for v in per_link.values() for d in v[:cap]}
        for m in f.sensing.association.measurements:
            assert id(f.sensing.detections[m.source_index]) in blind


# ----------------------------------------------------- TC-07 ANEES interval


def _ar1_nees_runs(runs: int, frames: int, a: float, dof: int, seed: int) -> np.ndarray:
    """NEES series of ``runs`` runs: sums of ``dof`` squared unit AR(1)
    Gaussians with coefficient ``a`` (stationary, chi2(dof) marginals)."""
    rng = np.random.default_rng(seed)
    e = np.empty((runs, frames, dof))
    e[:, 0] = rng.standard_normal((runs, dof))
    scale = math.sqrt(1.0 - a * a)
    for k in range(1, frames):
        e[:, k] = a * e[:, k - 1] + scale * rng.standard_normal((runs, dof))
    return np.sum(e * e, axis=2)


def test_anees_interval_covers_a_consistent_but_correlated_run():
    # Arrange: 200 consistent runs whose NEES is autocorrelated over time.
    nees6 = _ar1_nees_runs(200, 300, 0.8, 6, seed=1)
    nees3 = _ar1_nees_runs(200, 300, 0.8, 3, seed=2)
    outside6 = outside3 = 0
    for r6, r3 in zip(nees6, nees3):
        ests = [types.SimpleNamespace(track_nis=None, track_nis_dof=None,
                                      track_nees=float(a), track_nees_pos=float(b))
                for a, b in zip(r6, r3)]
        # Act
        s = consistency_stats(ests)
        lo, hi = s["anees_interval_95"]
        outside6 += not lo <= s["anees"] <= hi
        lo, hi = s["anees_pos_interval_95"]
        outside3 += not lo <= s["anees_pos"] <= hi
    # Assert: close to the nominal 5 % (the independent-sample interval
    # missed about half of these runs).
    assert outside6 / 200 < 0.12 and outside3 / 200 < 0.12, (outside6, outside3)


@pytest.mark.parametrize("a", [0.7, 0.9])  # lag-1 NEES correlation a^2 = 0.49 / 0.81
def test_anees_interval_covers_short_correlated_runs(a):
    # Arrange: 1000 consistent 20-frame runs (the guides' run length); the
    # in-sample lag-1 autocorrelation of so short a series is biased low.
    runs = 1000
    nees6 = _ar1_nees_runs(runs, 20, a, 6, seed=11)
    nees3 = _ar1_nees_runs(runs, 20, a, 3, seed=12)
    outside6 = outside3 = 0
    for r6, r3 in zip(nees6, nees3):
        ests = [types.SimpleNamespace(track_nis=None, track_nis_dof=None,
                                      track_nees=float(x), track_nees_pos=float(y))
                for x, y in zip(r6, r3)]
        # Act
        s = consistency_stats(ests)
        lo, hi = s["anees_interval_95"]
        outside6 += not lo <= s["anees"] <= hi
        lo, hi = s["anees_pos_interval_95"]
        outside3 += not lo <= s["anees_pos"] <= hi
    # Assert: near the nominal 5 % (the plain lag-1 estimate missed 9-17 %).
    assert outside6 / runs < 0.08 and outside3 / runs < 0.08, (outside6, outside3)


def test_anees_interval_reduces_to_chi2_for_independent_frames():
    rng = np.random.default_rng(3)
    values = chi2.rvs(6, size=400, random_state=rng)
    ests = [types.SimpleNamespace(track_nis=None, track_nis_dof=None, track_nees=float(v),
                                  track_nees_pos=None) for v in values]
    s = consistency_stats(ests)
    # No positive lag-1 correlation to speak of: N_eff close to N.
    assert s["nees_n_eff"] == pytest.approx(400, rel=0.15)
    lo, hi = s["anees_interval_95"]
    n = s["nees_n_eff"]
    assert (lo, hi) == pytest.approx(tuple(chi2.ppf([0.025, 0.975], 6 * n) / n))


# ------------------------------------------- TC-08 mixed 1-D / 2-D rows


def _one_track_two_rows(sigma_f_hz: float):
    tracker, consts = _tracker("jpda", ["trp1"], ["trp1_rx"])
    x = np.array([*P_TGT, *V_TGT])
    P = np.diag([0.5] * 3 + [1.0] * 3)
    base = _echo(0, "trp1", "trp1_rx", MONO_NODES, consts)
    rows = [
        Observation(0, "trp1", "trp1_rx", base.range_sum_m + 0.6, None, SNR_DB,
                    base.sigma_range_m, sigma_f_hz),
        Observation(1, "trp1", "trp1_rx", base.range_sum_m - 0.6, base.doppler_hz, SNR_DB,
                    base.sigma_range_m, sigma_f_hz),
    ]
    return x, P, rows, consts


@pytest.mark.parametrize("sigma_f_hz", [1.0, 100.0])
def test_jpda_weights_do_not_depend_on_the_doppler_unit(sigma_f_hz):
    # Arrange: equal range residuals; row 1 also matches in Doppler.
    x, P, rows, consts = _one_track_two_rows(sigma_f_hz)
    # Act
    hyps, gated, _ = sensing_track.associate(
        "jpda", [("track_1", x, P)], rows, MONO_NODES, consts["wavelength_m"], 9.21,
        ["range", "doppler"],
    )
    beta = dict((i, b) for b, i in hyps["track_1"]["trp1>trp1_rx"])
    # Assert: the Doppler-carrying row is not penalized for its extra dimension.
    assert gated == {0, 1}
    assert beta[1] >= beta[0] - 1e-12
    assert beta[0] == pytest.approx(0.5, abs=1e-9)


def test_gate_tests_each_row_at_its_own_dof():
    # Arrange: a Doppler-less row with d^2 between chi2_1(0.99) = 6.63 and
    # the 2-dof gate 9.21.
    tracker, consts = _tracker("nn", ["trp1"], ["trp1_rx"])
    x = np.array([*P_TGT, *V_TGT])
    P = np.diag([0.5] * 3 + [1.0] * 3)
    base = _echo(0, "trp1", "trp1_rx", MONO_NODES, consts)
    probe = Observation(0, "trp1", "trp1_rx", base.range_sum_m, None, SNR_DB,
                        base.sigma_range_m, base.sigma_doppler_hz)
    s = gate_statistic(x, P, probe, MONO_NODES, consts["wavelength_m"], ["range"])
    assert s[0] == pytest.approx(0.0, abs=1e-12)
    # At nu = 0, log N = -0.5 log(2 pi S): sqrt(S) puts d^2 = 8 at sqrt(8) sqrt(S).
    nu_scale = math.sqrt(math.exp(-2.0 * s[1]) / (2.0 * math.pi))
    row = Observation(0, "trp1", "trp1_rx", base.range_sum_m + math.sqrt(8.0) * nu_scale, None,
                      SNR_DB, base.sigma_range_m, base.sigma_doppler_hz)
    d2 = gate_statistic(x, P, row, MONO_NODES, consts["wavelength_m"], ["range", "doppler"])[0]
    assert d2 == pytest.approx(8.0, rel=1e-9)
    # Act
    _, gated, _ = sensing_track.associate(
        "nn", [("track_1", x, P)], [row], MONO_NODES, consts["wavelength_m"], 9.21,
        ["range", "doppler"],
    )
    # Assert: 9.21 is the 2-dof 99 % gate; a 1-dof row gates at 6.63.
    assert gated == set()


# ------------------------------- REVIEW2 threshold-mode direct-path element gains


def test_threshold_run_synthesizes_the_direct_path_with_element_gains():
    # Arrange: the DD panel scene (tr38901 panels at mutual boresight, 300 m
    # apart), background off, default threshold detection (no "detection" key).
    from pathlib import Path

    from seam_studio.schemas.actors import ScenarioSimulateRequest
    from seam_studio.schemas.scene import Scene
    from seam_studio.schemas.simulation import SimulationConfig
    from seam_studio.services.project_store import load_default_library
    from seam_studio.services.scenario import run_scenario
    from seam_studio.services.simulation_backends.mock_backend import MockBackend

    from .test_sensing_track import MOCK_CFG, _uav
    from .test_trackb_p1_review_dd import _expected_antenna_db, _panel

    tx, rx = _panel("tx_a", "tx", 0.0, 0.0), _panel("rx_bi", "rx", 300.0, 180.0)
    scene = Scene(scene_id="dp_thr", devices=[tx, rx], actors=[_uav()])
    request = ScenarioSimulateRequest(num_frames=1, dt_s=0.5, include_paths=False, sensing={
        "enabled": True, "waveform": GRID_S, "sensing_rx_ids": ["rx_bi"],
        "direct_path": {"bistatic": {"mode": "reference_cancel", "residual_db": -40.0}},
    })
    speed_of_light = 299_792_458.0
    iso = -20 * math.log10(4 * math.pi * 300.0 * MOCK_CFG["frequency_hz"] / speed_of_light)
    antenna_db = _expected_antenna_db(tx, rx)
    # Act
    run = run_scenario(MockBackend(), Path("."), scene, load_default_library(),
                       SimulationConfig(**MOCK_CFG), request)
    # Assert: the threshold tracker's DirectPathModel applies G_tx + G_rx + L_pol.
    assert request.sensing.detection is None  # v0.1.16 default: threshold mode
    link = run.metadata["sensing"]["direct_path"]["links"]["tx_a>rx_bi"]
    assert antenna_db > 10.0  # mutual boresight: about +16 dBi, far from isotropic
    assert link["source"] == "synthesized"
    assert link["direct_power_db_before"] == pytest.approx(iso + antenna_db, abs=1e-6)
