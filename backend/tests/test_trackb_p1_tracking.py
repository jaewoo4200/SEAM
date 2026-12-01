"""Track B P1 tracking (v0.1.17): truth-free association (#26) and the
retrack route (#28), mock backend.

#26: nn / gnn assignments and their misassociation / miss scores equal an
independent numpy reference (tests/ref/assoc_ref.py) on the same detection
list, with injected false alarms and a multipath ghost; jpda degenerates to
gnn when no gate holds a second measurement; R comes from the estimated SNR
only (changing the true echo power leaves a non-oracle run bit-identical,
the #29 R-perturbation case); the fusion tie-break options; the defaults
stay the v0.1.16 run.

#28: a retrack with a run's own detections reproduces its estimates bit for
bit (oracle replay with the hidden target_id, nn replay of a live nn run,
threshold and CFAR); a monostatic-only subset equals an independent replay
built on the stored links; persistence, request_hash, 400s, OpenAPI.
"""

import json
import math
import types

import numpy as np
import pytest

from seam_studio.schemas.results import SensingLinkReport, TargetEstimate
from seam_studio.schemas.scene import Actor, ActorTrajectory
from seam_studio.schemas.sensing import (
    FusionOptions,
    RetrackRequest,
    SensingTrackOptions,
    TrackingOptions,
    metadata_dump,
)
from seam_studio.services import sensing_track
from seam_studio.services.sensing_track import (
    TRACKING_MODEL,
    Observation,
    chi2_3dof_gate,
    covariance_from_upper,
    estimate_target,
    inflated_sigmas,
    mixture_update,
    solve_bistatic_position,
    tracking_model,
)

from .ref import assoc_ref
from .test_sensing_track import (
    MOCK_CFG,
    PID,
    TRPS,
    _api_scene,
    _car_scene,
    _config,
    _scenario,
    _trp_scene,
    _uav,
)
from .test_trackb_detection_scenario import CFAR, GRID_S

C = 299_792_458.0
LAM = C / 3.5e9
NEW_TRACK_FIELDS = (
    "track_id", "assoc_measurements", "assoc_assigned", "assoc_misassociated", "assoc_missed",
    "track_covariance", "track_innovation", "track_nis", "track_nis_dof", "track_nees",
    "track_nees_pos",
)


def _uav2() -> Actor:
    return Actor(
        id="uav_02", kind="uav", position=[100.0, 80.0, 45.0],
        trajectory=ActorTrajectory(
            waypoints=[[100.0, 80.0, 45.0], [-40.0, -20.0, 70.0]], speed_m_s=9.0, mode="once"
        ),
        sensing={"model": "tr38901", "object_type": "uav-small-size"},
    )


def _two_targets():
    return _trp_scene(actors=[_uav(), _uav2()])


def _nodes(frame) -> dict:
    return {n.id: (n.position, n.velocity) for n in frame.sensing.nodes}


def _meas_dicts(assoc) -> list[dict]:
    return [m.model_dump() for m in assoc.measurements]


# ------------------------------------------------------------------ options


def test_tracking_options_defaults_validation_and_dump():
    t = TrackingOptions()
    assert (t.association, t.association_gate_chi2, t.association_measurements) == (
        "oracle", 9.21, ["range", "doppler"]
    )
    assert (t.r_inflation, t.process_model, t.singer_tau_s) == (1.0, "dwna", 2.0)
    assert (t.filter, t.iekf_iterations, t.diagnostics) == ("ekf", 3, False)
    # Order-free component list; duplicates and empty lists are rejected.
    assert TrackingOptions(association_measurements=["doppler", "range"]) == TrackingOptions()
    for bad in ([], ["range", "range"], ["bearing"]):
        with pytest.raises(ValueError):
            TrackingOptions(association_measurements=bad)
    for bad in ({"r_inflation": 0.0}, {"iekf_iterations": 0}, {"singer_tau_s": 0.0},
                {"association_gate_chi2": 0.0}, {"filter": "pf"}, {"association": "mht"}):
        with pytest.raises(ValueError):
            TrackingOptions(**bad)
    with pytest.raises(ValueError, match="prior_z_m needs"):
        FusionOptions(prior_z_m=10.0)
    assert FusionOptions(tie_break="prior", prior_z_m=10.0).prior_z_m == 10.0
    # metadata_dump strips the v0.1.17 tracking defaults inside the nested
    # tracking block too, so a v0.1.16 request keeps its stored options.
    dump = metadata_dump(SensingTrackOptions(tracking={"enabled": True}))
    assert dump["tracking"] == {
        "enabled": True, "process_accel_sigma_m_s2": 2.0, "gate_chi2": 16.0,
        "init_from": "fusion", "coast_max_frames": 10, "max_position_std_m": 25.0,
        "use_as_prior": True,
    }
    assert "fusion" not in dump
    on = metadata_dump(SensingTrackOptions(
        tracking={"enabled": True, "association": "gnn", "diagnostics": True},
        fusion={"tie_break": "highest"},
    ))
    assert on["tracking"]["association"] == "gnn" and on["tracking"]["diagnostics"] is True
    assert "r_inflation" not in on["tracking"] and on["fusion"] == {
        "tie_break": "highest", "prior_z_m": None,
    }
    assert tracking_model(TrackingOptions(enabled=True)) == TRACKING_MODEL
    assert tracking_model(TrackingOptions(
        enabled=True, filter="ukf", process_model="singer", r_inflation=4.0, association="jpda",
    )) == (
        "CV UKF (alpha 1, beta 2, kappa 0), Singer-equivalent (tau 2 s) process noise, "
        "sequential scalar range/Doppler updates, chi2(1) gate, R x 4, JPDA association "
        "(chi2 gate 9.21 on range/doppler)"
    )


def test_explicit_tracking_defaults_equal_implicit():
    """Every v0.1.17 tracking / fusion option at its default (spelled out or
    not) is the v0.1.16 run: same model dump, no new key in the JSON."""
    explicit = {
        "association": "oracle", "association_gate_chi2": 9.21,
        "association_measurements": ["range", "doppler"], "r_inflation": 1.0,
        "process_model": "dwna", "singer_tau_s": 2.0, "filter": "ekf", "iekf_iterations": 3,
        "diagnostics": False,
    }
    cases = [
        (_trp_scene(), dict(num_frames=10, cpi_pulses=4096, measurement_noise=True, noise_seed=3)),
        (_two_targets(), dict(num_frames=6, cpi_pulses=4096, measurement_noise=True)),
        (_trp_scene(), dict(num_frames=4, waveform=GRID_S, detection=CFAR,
                            background={"mode": "both", "store": "both"})),
    ]
    for scene, knobs in cases:
        base = _scenario(scene, _config(), tracking={"enabled": True}, **knobs)
        spelled = _scenario(
            scene, _config(), tracking={"enabled": True, **explicit},
            fusion={"tie_break": "ground"}, **knobs,
        )
        a, b = base.model_dump(mode="json"), spelled.model_dump(mode="json")
        for res in (a, b):  # wall-clock solve times only
            meta = res["metadata"]["sensing"].get("background")
            if meta:
                meta.pop("solve_s_total", None)
            for f in res["frames"]:
                for h in ("h0", "h1"):
                    if (f["sensing"].get("background_meta") or {}).get(h):
                        f["sensing"]["background_meta"][h]["solve_s"] = 0.0
        assert a == b
        text = base.model_dump_json()
        for name in (*NEW_TRACK_FIELDS, "association", "fusion", "r_inflation", "diagnostics"):
            assert f'"{name}":' not in text, name
        summary = base.metadata["sensing"]
        assert summary["tracking_model"] == TRACKING_MODEL
        assert set(summary["options"]["tracking"]) == {
            "enabled", "process_accel_sigma_m_s2", "gate_chi2", "init_from",
            "coast_max_frames", "max_position_std_m", "use_as_prior",
        }


# ---------------------------------------------------------- #26 association


def _injecting(monkeypatch, seed=11):
    """frame_observations plus, every frame, a false alarm inside uav_01's
    gate on three links (1.2 sigma off in range, -0.8 sigma in Doppler), a
    multipath ghost of uav_02 on one link (2 range sigmas long) and two far
    clutter measurements. Origins (evaluation only) say what they are."""
    real = sensing_track.frame_observations
    rng = np.random.default_rng(seed)

    def inject(links, detections, consts, tracking, origins=None, peaks=None):
        obs = real(links, detections, consts, tracking, origins, peaks)
        extra = []
        own = [o for o in obs if o.origin == "uav_01"][:3]
        for o in own:
            extra.append(dict(
                tx_id=o.tx_id, rx_id=o.rx_id, range_sum_m=o.range_sum_m + 1.2 * o.sigma_range_m,
                doppler_hz=o.doppler_hz - 0.8 * o.sigma_doppler_hz, snr_db=o.snr_db, origin=None,
            ))
        ghost = [o for o in obs if o.origin == "uav_02"][:1]
        for o in ghost:
            extra.append(dict(
                tx_id=o.tx_id, rx_id=o.rx_id, range_sum_m=o.range_sum_m + 2.0 * o.sigma_range_m,
                doppler_hz=o.doppler_hz, snr_db=(o.snr_db or 0.0) - 6.0,
                origin="multipath:uav_02",
            ))
        names = sorted({(o.tx_id, o.rx_id) for o in obs})
        for _ in range(2):
            tx, rx = names[int(rng.integers(len(names)))]
            extra.append(dict(
                tx_id=tx, rx_id=rx, range_sum_m=float(rng.uniform(50.0, 600.0)),
                doppler_hz=float(rng.uniform(-300.0, 300.0)), snr_db=14.0, origin=None,
            ))
        for e in extra:
            sr, sf = inflated_sigmas(e["snr_db"], consts, tracking.r_inflation)
            obs.append(Observation(len(obs), e["tx_id"], e["rx_id"], e["range_sum_m"],
                                   e["doppler_hz"], e["snr_db"], sr, sf, origin=e["origin"]))
        return obs

    monkeypatch.setattr(sensing_track, "frame_observations", inject)


@pytest.mark.parametrize("method", ["nn", "gnn"])
def test_assignments_match_the_independent_reference(monkeypatch, method):
    _injecting(monkeypatch)
    result = _scenario(
        _two_targets(), _config(), num_frames=16, cpi_pulses=4096, measurement_noise=True,
        noise_seed=4, tracking={"enabled": True, "association": method, "diagnostics": True},
    )
    meta = result.metadata["sensing"]
    sigma_a = 2.0
    compared = contested = ref_mis = 0
    prev: dict[str, TargetEstimate] = {}
    for i, frame in enumerate(result.frames):
        assoc = frame.sensing.association
        assert assoc is not None and assoc.method == method
        meas = _meas_dicts(assoc)
        assert [m["index"] for m in meas] == list(range(len(meas)))
        nodes = _nodes(frame)
        tracks = [t for t in assoc.tracks if t.predicted_state is not None]
        predicted = [
            (t.track_id, np.array(t.predicted_state), covariance_from_upper(t.predicted_covariance))
            for t in tracks
        ]
        # The stored prediction is the DWNA step of the previous posterior.
        for key, x, P in predicted:
            if key in prev and prev[key].track_covariance is not None:
                e = prev[key]
                x_ref, P_ref = assoc_ref.predict_dwna(
                    np.array([*e.track_position, *e.track_velocity]),
                    assoc_ref.upper_to_matrix(e.track_covariance), 0.5, sigma_a,
                )
                assert np.allclose(x, x_ref, rtol=1e-12, atol=1e-9)
                assert np.allclose(P, P_ref, rtol=1e-9, atol=1e-12)
        ref = assoc_ref.assign(method, predicted, meas, nodes, meta["wavelength_m"], 9.21,
                               ["range", "doppler"])
        for t in tracks:
            assert t.assigned == ref[t.track_id], (i, t.track_id)
            compared += 1
            for link in {(m["tx_id"], m["rx_id"]) for m in meas}:
                gated = [m for m in meas if (m["tx_id"], m["rx_id"]) == link and (
                    assoc_ref.gate_d2(np.array(t.predicted_state),
                                      covariance_from_upper(t.predicted_covariance),
                                      m, nodes, meta["wavelength_m"], ["range", "doppler"])
                    or 1e9) <= 9.21]
                contested += len(gated) > 1
        for est in frame.sensing.estimates:
            rec = next((t for t in tracks if t.track_id == est.track_id), None)
            if rec is None:  # no track, or one started this frame (no association)
                continue
            mis, missed = assoc_ref.score(ref[rec.track_id], meas, est.target_id)
            assert (est.assoc_assigned, est.assoc_misassociated, est.assoc_missed) == (
                len(ref[rec.track_id]), mis, missed,
            ), (i, est.target_id)
            assert est.assoc_measurements == ref[rec.track_id]
            ref_mis += mis
        prev = {e.track_id: e for e in frame.sensing.estimates if e.track_id is not None}
    # Non-trivial: both targets tracked, gates held false alarms / the ghost,
    # and some were taken.
    assert compared >= 2 * 12 and contested >= 10 and ref_mis >= 1, (compared, contested, ref_mis)
    for aid in ("uav_01", "uav_02"):
        stats = meta["targets"][aid]
        assert stats["tracked_frames"] >= 12
        assert stats["assoc_misassociated"] == sum(
            f.sensing.estimates[k].assoc_misassociated
            for f in result.frames for k in range(2) if f.sensing.estimates[k].target_id == aid
        )
    assert meta["association"]["method"] == method
    assert meta["association"]["false_tracks"] == 0


def test_assignment_solvers_match_brute_force():
    """nn_pairs / gnn_pairs on random gated d^2 tables (up to 4 tracks x 5
    measurements, sparse gates) equal the reference's greedy and
    brute-force optimum; GNN beats greedy NN somewhere."""
    rng = np.random.default_rng(7)
    differ = 0
    for _ in range(600):
        n_t, n_m = int(rng.integers(1, 5)), int(rng.integers(1, 6))
        stats = {
            (t, m): (float(rng.uniform(0.0, 9.21)), 0.0)
            for t in range(n_t) for m in range(n_m) if rng.random() < 0.6
        }
        if not stats:
            continue
        d2 = {k: v[0] for k, v in stats.items()}
        assert sensing_track.nn_pairs(stats) == assoc_ref.nn_pairs(d2)
        gnn = sensing_track.gnn_pairs(stats, n_t, n_m)
        assert gnn == assoc_ref.gnn_pairs(d2, n_t, n_m)
        differ += gnn != sensing_track.nn_pairs(stats)
    assert differ >= 20, differ


def test_jpda_degenerates_to_gnn_without_shared_gates():
    """Two well-separated targets, no false alarms: every gate holds one
    measurement, so every JPDA weight is 1 and the run is the GNN run."""
    knobs = dict(num_frames=12, cpi_pulses=4096, measurement_noise=True, noise_seed=2)
    gnn = _scenario(_two_targets(), _config(), tracking={"enabled": True, "association": "gnn"},
                    **knobs)
    jpda = _scenario(_two_targets(), _config(),
                     tracking={"enabled": True, "association": "jpda"}, **knobs)
    tracked = 0
    for fg, fj in zip(gnn.frames, jpda.frames):
        assert fj.sensing.estimates == fg.sensing.estimates
        for tg, tj in zip(fg.sensing.association.tracks, fj.sensing.association.tracks):
            assert tj.assigned == tg.assigned and tj.track_id == tg.track_id
            if tj.beta is not None:
                assert tj.beta == [1.0] * len(tj.assigned)
        tracked += sum(e.track_status == "tracking" for e in fg.sensing.estimates)
    assert tracked >= 18


def test_jpda_mixes_a_contested_gate():
    """A second measurement inside one gate: the JPDA weights follow the
    Gaussian likelihoods and the update is the moment-matched mixture of
    the per-hypothesis EKF updates."""
    tracking = TrackingOptions(enabled=True, association="jpda")
    nodes = {k: (list(p), [0.0] * 3) for k, p in TRPS.items()}
    nodes.update({f"{k}_rx": (list(p), [0.0] * 3) for k, p in TRPS.items()})
    x = np.array([30.0, 30.0, 60.0, 8.0, -3.0, 0.5])
    P = np.diag([0.5] * 3 + [1.0] * 3)
    t = np.array(TRPS["trp1"])
    r_true, _ = assoc_ref.range_sum(x[:3], t, t)
    f_true, _ = assoc_ref.doppler(x, (t, [0.0] * 3), (t, [0.0] * 3), LAM)
    obs = [
        Observation(0, "trp1", "trp1_rx", r_true + 0.3, f_true + 1.0, 20.0, 1.0, 5.0),
        Observation(1, "trp1", "trp1_rx", r_true - 0.9, f_true - 2.0, 18.0, 1.2, 6.0),
    ]
    hyps, gated, _ = sensing_track.associate(
        "jpda", [("track_1", x, P)], obs, nodes, LAM, 9.21, ["range", "doppler"]
    )
    assert gated == {0, 1}
    pairs = hyps["track_1"]["trp1>trp1_rx"]
    assert [i for _, i in pairs] == [0, 1]
    lik = []
    for o in obs:
        H = np.array([assoc_ref.range_sum(x[:3], t, t)[1].tolist() + [0, 0, 0],
                      assoc_ref.doppler(x, (t, [0.0] * 3), (t, [0.0] * 3), LAM)[1]])
        S = H @ P @ H.T + np.diag([o.sigma_range_m**2, o.sigma_doppler_hz**2])
        nu = np.array([o.range_sum_m - r_true, o.doppler_hz - f_true])
        lik.append(math.exp(-0.5 * nu @ np.linalg.solve(S, nu)) / math.sqrt(np.linalg.det(2 * math.pi * S)))
    beta_ref = np.array(lik) / sum(lik)
    assert [b for b, _ in pairs] == pytest.approx(beta_ref.tolist(), rel=1e-9)
    groups = [(b, sensing_track.observation_measurements(obs[i], nodes)) for b, i in pairs]
    x_mix, P_mix, _, _ = mixture_update(x, P, groups, LAM, 16.0, tracking)
    parts = [sensing_track.ekf_update(x, P, m, LAM, 16.0)[:2] for _, m in groups]
    x_ref = sum(b * xi for (b, _), (xi, _) in zip(groups, parts))
    P_ref = sum(b * (Pi + np.outer(xi - x_ref, xi - x_ref)) for (b, _), (xi, Pi) in zip(groups, parts))
    assert np.allclose(x_mix, x_ref, rtol=1e-12, atol=1e-12)
    assert np.allclose(P_mix, P_ref, rtol=1e-12, atol=1e-12)


def _cfar_assoc(monkeypatch=None, boost_db=0.0, **tracking):
    if monkeypatch is not None and boost_db:
        real = sensing_track.link_report

        def boosted(*args, **kwargs):
            r = real(*args, **kwargs)
            if r.snr_db is None:
                return r
            return r.model_copy(update={"snr_db": r.snr_db + boost_db,
                                        "echo_power_dbm": r.echo_power_dbm + boost_db})

        monkeypatch.setattr(sensing_track, "link_report", boosted)
    return _scenario(
        _trp_scene(), _config(), num_frames=10, waveform=GRID_S,
        detection={**CFAR, "cfar": {"pfa_cell": 1e-4}},
        background={"mode": "both", "store": "both"}, tracking={"enabled": True, **tracking},
    )


def test_r_comes_from_the_estimated_snr_only(monkeypatch):
    """#29 R-perturbation case: +10 dB on every true echo power / SNR (truth
    only: the CFAR maps do not read it) leaves a non-oracle run bit-identical,
    while the oracle run, whose R uses the true SNR, changes."""
    knobs = {"association": "gnn", "r_inflation": 25.0, "diagnostics": True}
    base = _cfar_assoc(**knobs)
    oracle_base = _cfar_assoc()
    with monkeypatch.context() as m:
        moved = _cfar_assoc(m, 10.0, **knobs)
        oracle_moved = _cfar_assoc(m, 10.0)
    assert any(
        a.snr_db != b.snr_db for fa, fb in zip(base.frames, moved.frames)
        for a, b in zip(fa.sensing.links, fb.sensing.links)
    )
    for fa, fb in zip(base.frames, moved.frames):
        assert fb.sensing.detections == fa.sensing.detections
        assert fb.sensing.estimates == fa.sensing.estimates
        assert fb.sensing.association == fa.sensing.association
    assert sum(e.track_status == "tracking" for f in base.frames for e in f.sensing.estimates) >= 7
    assert [f.sensing.estimates for f in oracle_moved.frames] != [
        f.sensing.estimates for f in oracle_base.frames
    ]


def test_cfar_association_uses_one_measurement_per_peak():
    """CFAR runs associate the detections that are local maxima of their
    link's map; every detection inside an oracle gate is labelled with its
    target (evaluation only)."""
    res = _cfar_assoc(association="gnn", r_inflation=25.0)
    for frame in res.frames:
        assoc = frame.sensing.association
        dets = frame.sensing.detections
        assert len(assoc.measurements) <= len(dets)
        sources = [m.source_index for m in assoc.measurements]
        assert sources == sorted(sources)
        for m in assoc.measurements:
            d = dets[m.source_index]
            assert (m.tx_id, m.rx_id, m.range_sum_m, m.doppler_hz, m.snr_db) == (
                d.tx_id, d.rx_id, d.range_sum_m, d.doppler_hz, d.snr_est_db,
            )
            # A stronger detection of the same link within one cell would win.
            for j, other in enumerate(dets):
                if j != m.source_index and (other.tx_id, other.rx_id) == (d.tx_id, d.rx_id):
                    near = abs(other.cell_tau - d.cell_tau) <= 1 and abs(other.cell_nu - d.cell_nu) <= 1
                    assert not (near and other.statistic > d.statistic)
        for r in frame.sensing.links:
            if r.detection_index is not None and r.detection_index in sources:
                m = assoc.measurements[sources.index(r.detection_index)]
                assert m.origin == r.target_id
    stats = res.metadata["sensing"]["targets"]["uav_01"]
    assert stats["tracked_frames"] >= 8
    assert stats["median_track_position_error_m"] < 2.0
    assert stats["assoc_misassociated"] <= 0.05 * stats["assoc_assigned"]


def test_threshold_association_record_and_summary():
    res = _scenario(
        _two_targets(), _config(), num_frames=8, cpi_pulses=4096, measurement_noise=True,
        tracking={"enabled": True, "association": "nn"},
    )
    started = set()
    for frame in res.frames:
        s = frame.sensing
        assoc = s.association
        detected = [(j, r) for j, r in enumerate(s.links) if r.detected]
        assert [m.source_index for m in assoc.measurements] == [j for j, _ in detected]
        for m, (_, r) in zip(assoc.measurements, detected):
            assert m.origin == r.target_id and m.snr_db == r.snr_db
            assert (m.sigma_range_m, m.sigma_doppler_hz) == sensing_track.measurement_sigmas(
                r.snr_db, res.metadata["sensing"])
        taken = {i for t in assoc.tracks for i in t.assigned}
        assert set(assoc.unassigned) == {m.index for m in assoc.measurements} - taken
        started |= set(assoc.initiated)
        for e in s.estimates:
            assert e.target_id in ("uav_01", "uav_02")
            if e.track_id is not None:
                rec = next(t for t in assoc.tracks if t.track_id == e.track_id)
                assert rec.label == e.target_id and e.assoc_measurements == rec.assigned
    summary = res.metadata["sensing"]
    assert summary["association"]["tracks_started"] == len(started) == 2
    assert summary["association"]["false_tracks"] == 0
    for aid in ("uav_01", "uav_02"):
        stats = summary["targets"][aid]
        ests = [f.sensing.estimates[k] for f in res.frames for k in range(2)
                if f.sensing.estimates[k].target_id == aid]
        assert stats["assoc_assigned"] == sum(e.assoc_assigned for e in ests)
        assert stats["assoc_missed"] == sum(e.assoc_missed for e in ests)
        assert stats["track_ids"] and stats["assoc_misassociated"] == 0
        assert stats["median_track_position_error_m"] < 1.0


def test_fusion_tie_break_options():
    # Four coplanar sites (z = 10): every root has an exact mirror at 2*10 - z.
    sites = [(0.0, 0.0, 10.0), (120.0, 0.0, 10.0), (0.0, 120.0, 10.0), (120.0, 120.0, 10.0)]
    p = np.array([40.0, 70.0, 50.0])
    ranges = [2.0 * float(np.linalg.norm(p - np.array(s))) for s in sites]
    kw = dict(range_sigma_m=0.1)
    high = solve_bistatic_position(sites, sites, ranges, **kw)
    ground = solve_bistatic_position(sites, sites, ranges, ground_target=True, **kw)
    near = solve_bistatic_position(sites, sites, ranges, tie_z_m=45.0, **kw)
    low = solve_bistatic_position(sites, sites, ranges, tie_z_m=-20.0, **kw)
    assert high.position[2] == pytest.approx(50.0, abs=1e-6)
    assert ground.position[2] == pytest.approx(-30.0, abs=1e-6)
    assert near.position[2] == pytest.approx(50.0, abs=1e-6)
    assert low.position[2] == pytest.approx(-30.0, abs=1e-6)
    # In a run: a car under rooftop TRPs. "ground" (the v0.1.16 rule, from the
    # actor kind) and the truth-free "prior" at z = 0 keep it on the road;
    # "highest" takes its mirror ~40 m up in the frames where both fit.
    knobs = dict(num_frames=8, cpi_pulses=512, cpi_s=0.05, measurement_noise=True, noise_seed=0)
    default = _scenario(_car_scene(), _config(), **knobs)
    ground = _scenario(_car_scene(), _config(), fusion={"tie_break": "ground"}, **knobs)
    prior0 = _scenario(_car_scene(), _config(), fusion={"tie_break": "prior"}, **knobs)
    highest = _scenario(_car_scene(), _config(), fusion={"tie_break": "highest"}, **knobs)
    assert [f.sensing.estimates for f in ground.frames] == [f.sensing.estimates for f in default.frames]
    assert all(f.sensing.estimates[0].position_est[2] < 5.0 for f in prior0.frames)
    assert any(f.sensing.estimates[0].position_est[2] > 20.0 for f in highest.frames)
    assert prior0.metadata["sensing"]["options"]["fusion"] == {"tie_break": "prior", "prior_z_m": None}


# ------------------------------------------------------------------- #28


@pytest.fixture()
def client(api_client):
    resp = api_client.post("/api/projects", json={"name": "Retrack", "project_id": PID})
    assert resp.status_code == 201, resp.text
    scene = _api_scene()
    scene["actors"].append(_uav2().model_dump(mode="json"))
    put = api_client.put(f"/api/projects/{PID}/scene", json=scene)
    assert put.status_code == 200, put.text
    return api_client


def _run(client, sensing, num_frames=8):
    payload = {"config": MOCK_CFG, "num_frames": num_frames, "dt_s": 0.5,
               "include_paths": False, "sensing": {"enabled": True, **sensing}}
    resp = client.post(f"/api/projects/{PID}/simulate/scenario", json=payload)
    assert resp.status_code == 200, resp.text
    return resp.json()


def _retrack(client, result_id, **body):
    return client.post(f"/api/projects/{PID}/results/{result_id}/retrack", json=body)


def _rows_from_links(run, keep=lambda tx, rx: True):
    rows = []
    for i, frame in enumerate(run["frames"]):
        for r in frame["sensing"]["links"]:
            if r["detected"] and r["measured_range_m"] is not None and keep(r["tx_id"], r["rx_id"]):
                rows.append({
                    "frame_index": i, "tx_id": r["tx_id"], "rx_id": r["rx_id"],
                    "range_sum_m": r["measured_range_m"], "doppler_hz": r["measured_doppler_hz"],
                    "snr_db": r["snr_db"], "target_id": r["target_id"], "multipath": r["multipath"],
                })
    return rows


def _rows_from_association(run):
    rows = []
    for i, frame in enumerate(run["frames"]):
        for m in frame["sensing"]["association"]["measurements"]:
            origin = m["origin"]
            row = {"frame_index": i, "tx_id": m["tx_id"], "rx_id": m["rx_id"],
                   "range_sum_m": m["range_sum_m"], "doppler_hz": m["doppler_hz"],
                   "snr_db": m["snr_db"]}
            if origin is not None:
                row["target_id"] = origin.removeprefix("multipath:")
                row["multipath"] = origin.startswith("multipath:")
            rows.append(row)
    return rows


THRESHOLD = {"cpi_pulses": 4096, "measurement_noise": True, "noise_seed": 3}
CFAR_RUN = {"waveform": GRID_S, "detection": {**CFAR, "cfar": {"pfa_cell": 1e-4}},
            "background": {"mode": "both", "store": "both"}}


@pytest.mark.parametrize("knobs", [THRESHOLD, CFAR_RUN], ids=["threshold", "cfar"])
def test_oracle_retrack_reproduces_the_run(client, knobs):
    run = _run(client, {**knobs, "tracking": {"enabled": True, "diagnostics": True}})
    rows = _rows_from_links(run)
    resp = _retrack(client, run["result_id"], detections=rows)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["result_id"] == "retrack_scenario_001" and body["backend"] == "retrack"
    for src, new in zip(run["frames"], body["frames"]):
        assert new["sensing"]["estimates"] == src["sensing"]["estimates"]
        assert new["sensing"]["links"] == src["sensing"]["links"]
        assert new["sensing"]["nodes"] == src["sensing"]["nodes"]
        assert new["sensing"]["echoes"] == [] and "association" not in new["sensing"]
    assert sum(e["track_status"] == "tracking" for f in body["frames"]
               for e in f["sensing"]["estimates"]) >= 8
    summary, source = body["metadata"]["sensing"], run["metadata"]["sensing"]
    assert summary["targets"] == source["targets"]
    assert summary["tracking_model"] == source["tracking_model"]
    assert "echo_model" not in summary


@pytest.mark.parametrize("knobs", [THRESHOLD, CFAR_RUN], ids=["threshold", "cfar"])
def test_nn_retrack_reproduces_a_live_nn_run(client, knobs):
    tracking = {"enabled": True, "association": "nn", "diagnostics": True}
    if knobs is CFAR_RUN:
        tracking["r_inflation"] = 25.0
    run = _run(client, {**knobs, "tracking": tracking})
    rows = _rows_from_association(run)
    resp = _retrack(client, run["result_id"], detections=rows)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    tracked = 0
    for src, new in zip(run["frames"], body["frames"]):
        assert new["sensing"]["estimates"] == src["sensing"]["estimates"]
        a, b = src["sensing"]["association"], new["sensing"]["association"]
        assert [m["source_index"] for m in b["measurements"]] == list(
            range(sum(len(f["sensing"]["association"]["measurements"])
                      for f in run["frames"][: run["frames"].index(src)]),
                  sum(len(f["sensing"]["association"]["measurements"])
                      for f in run["frames"][: run["frames"].index(src) + 1])))
        for m in (*a["measurements"], *b["measurements"]):
            m.pop("source_index")
        assert a == b
        tracked += sum(e["track_status"] == "tracking" for e in src["sensing"]["estimates"])
    assert tracked >= 5
    assert body["metadata"]["retrack"]["association"] == "nn"
    # The association override on a source tracked with the oracle.
    oracle = _run(client, {**knobs, "tracking": {"enabled": True}})
    resp = _retrack(client, oracle["result_id"], detections=_rows_from_association(run),
                    association="nn",
                    tracking={**tracking, "association": "oracle"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["metadata"]["retrack"]["tracking"]["association"] == "nn"


def _independent_replay(run, keep):
    """replay_track.py's method on the stored links (with the tracker's own
    ground tie-break and noise flag): estimate_target -> cv_predict ->
    SensingTracker._track_step on a bare tracker, per target."""
    meta = run["metadata"]["sensing"]
    options = SensingTrackOptions.model_validate(meta["options"])
    tracking = options.tracking
    tracker = sensing_track.SensingTracker.__new__(sensing_track.SensingTracker)
    tracker.consts = {k: meta[k] for k in ("wavelength_m", "bistatic_range_resolution_m",
                                            "doppler_resolution_hz")}
    tracker._tracks, tracker._track_started, tracker._lost_by_std = {}, set(), {}
    tracker._restart_gate = chi2_3dof_gate(tracking.gate_chi2)
    priors: dict = {}
    out = []
    for frame in run["frames"]:
        s = frame["sensing"]
        time_s = frame["time_s"]
        nodes = {n["id"]: (n["position"], n["velocity"]) for n in s["nodes"]}
        links = [SensingLinkReport.model_validate(r) for r in s["links"]
                 if keep(r["tx_id"], r["rx_id"])]
        ests = []
        for stored in s["estimates"]:
            aid = stored["target_id"]
            target = types.SimpleNamespace(actor_id=aid, center=stored["position_true"],
                                           velocity_m_s=stored["velocity_true"])
            prior = priors.get(aid)
            predicted = None
            if aid in tracker._tracks:
                tr = tracker._tracks[aid]
                predicted = sensing_track.cv_predict(tr.x, tr.P, time_s - tr.time_s,
                                                     tracking.process_accel_sigma_m_s2)
                prior = ([float(c) for c in predicted[0][:3]], None, time_s)
            est = estimate_target(target, links, nodes, tracker.consts, prior, time_s,
                                  measurement_noise=options.measurement_noise,
                                  ground_target=False)
            if est.status == "ok":
                priors[aid] = (est.position_est, est.velocity_est, time_s)
            ests.append(tracker._track_step(est, links, nodes, time_s, predicted, tracking)
                        .model_dump(mode="json"))
        out.append(ests)
    return out


def test_subset_retrack_matches_an_independent_replay(client):
    run = _run(client, {**THRESHOLD, "tracking": {"enabled": True}}, num_frames=10)
    mono = lambda tx, rx: rx == f"{tx}_rx"  # noqa: E731
    rows = _rows_from_links(run, mono)
    assert {(r["tx_id"], r["rx_id"]) for r in rows} <= {(k, f"{k}_rx") for k in TRPS}
    resp = _retrack(client, run["result_id"], detections=rows)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    ref = _independent_replay(run, mono)
    assert [f["sensing"]["estimates"] for f in body["frames"]] == ref
    # Monostatic links alone still track (4 sites).
    assert any(e["track_status"] == "tracking" for f in body["frames"]
               for e in f["sensing"]["estimates"])
    assert ref != [f["sensing"]["estimates"] for f in run["frames"]]


def test_retrack_persists_with_provenance(client):
    run = _run(client, {**THRESHOLD, "tracking": {"enabled": True}}, num_frames=4)
    rows = _rows_from_links(run)
    resp = _retrack(client, run["result_id"], detections=rows, association="gnn",
                    fusion={"tie_break": "highest"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    meta = body["metadata"]
    retrack = meta["retrack"]
    blob = json.dumps(RetrackRequest(detections=rows).model_dump(mode="json")["detections"],
                      sort_keys=True, separators=(",", ":"))
    import hashlib

    assert retrack["detections_sha256"] == "sha256:" + hashlib.sha256(blob.encode()).hexdigest()
    assert retrack["source_result_id"] == run["result_id"] and retrack["n_detections"] == len(rows)
    assert retrack["association"] == "gnn" and retrack["tracking"]["association"] == "gnn"
    assert retrack["fusion"] == {"tie_break": "highest", "prior_z_m": None}
    assert retrack["source_scene_hash"] == run["metadata"]["scene_hash"]
    assert meta["config_snapshot"] == run["metadata"]["config_snapshot"]
    assert meta["sim_config_hash"] == run["metadata"]["sim_config_hash"]
    blob = json.dumps(retrack, sort_keys=True, separators=(",", ":"), default=str)
    assert meta["request_hash"] == "sha256:" + hashlib.sha256(blob.encode()).hexdigest()
    assert "request_hash" not in run["metadata"]
    stored = client.get(f"/api/projects/{PID}/results/scenario",
                        params={"result_id": body["result_id"]})
    assert stored.status_code == 200 and stored.json() == body
    refs = client.get(f"/api/projects/{PID}/scene").json()["result_sets"]
    ref = next(r for r in refs if r["result_id"] == body["result_id"])
    assert (ref["kind"], ref["backend"], ref["label"]) == ("scenario", "retrack", None)
    # Same request again: a new result, the same request_hash.
    again = _retrack(client, run["result_id"], detections=rows, association="gnn",
                     fusion={"tie_break": "highest"}).json()
    assert again["result_id"] == "retrack_scenario_002"
    assert again["metadata"]["request_hash"] == meta["request_hash"]
    # Explicit sigmas replace the SNR rule (x r_inflation).
    sig = [{**r, "sigma_range_m": 2.0, "sigma_doppler_hz": 7.0} for r in rows]
    resp = _retrack(client, run["result_id"], detections=sig, association="nn",
                    tracking={"enabled": True, "r_inflation": 4.0})
    meas = resp.json()["frames"][0]["sensing"]["association"]["measurements"]
    assert {(m["sigma_range_m"], m["sigma_doppler_hz"]) for m in meas} == {(4.0, 14.0)}


def test_retrack_errors(client):
    plain = client.post(f"/api/projects/{PID}/simulate/scenario", json={
        "config": MOCK_CFG, "num_frames": 2, "dt_s": 0.5}).json()
    run = _run(client, {**THRESHOLD, "tracking": {"enabled": True}}, num_frames=3)
    rid = run["result_id"]
    row = {"frame_index": 0, "tx_id": "trp1", "rx_id": "trp1_rx", "range_sum_m": 100.0,
           "doppler_hz": 10.0, "snr_db": 20.0, "target_id": "uav_01"}

    def status(result_id, **body):
        resp = _retrack(client, result_id, **body)
        return resp.status_code, resp.json().get("detail")

    code, detail = status(plain["result_id"], detections=[row])
    assert code == 400 and "no sensing frames" in detail
    assert status(rid, detections=[{**row, "frame_index": 3}])[0] == 400
    code, detail = status(rid, detections=[{**row, "rx_id": "trp9_rx"}])
    assert code == 400 and "not a sensing link" in detail
    code, detail = status(rid, detections=[{**row, "target_id": None}])
    assert code == 400 and "needs target_id" in detail
    code, detail = status(rid, detections=[row, row])
    assert code == 400 and "one detection per frame" in detail
    assert status(rid, detections=[{**row, "target_id": "ghost"}])[0] == 400
    code, detail = status(rid, detections=[row], association="nn",
                          tracking={"enabled": False})
    assert code == 422 or (code == 400 and "needs tracking.enabled" in detail)
    assert status("mock_scenario_999", detections=[row])[0] == 404
    assert status(rid, detections=[{**row, "range_sum_m": "x"}])[0] == 422
    assert status(rid, detections=[{**row, "sigma_range_m": 0.0}])[0] == 422
    # nn rows need no label; an empty request retracks to "no track".
    ok = _retrack(client, rid, detections=[], association="nn")
    assert ok.status_code == 200
    assert all(e["track_status"] == "none" for f in ok.json()["frames"]
               for e in f["sensing"]["estimates"])
    assert len([r for r in client.get(f"/api/projects/{PID}/scene").json()["result_sets"]
                if r["backend"] == "retrack"]) == 1


def test_openapi_has_the_retrack_route():
    from seam_studio.main import app

    schema = app.openapi()
    route = schema["paths"]["/api/projects/{project_id}/results/{result_id}/retrack"]["post"]
    assert route["requestBody"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "RetrackRequest")
    assert route["responses"]["200"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "ScenarioResultSet")
    comps = schema["components"]["schemas"]
    assert set(comps["RetrackRequest"]["properties"]) == {
        "detections", "tracking", "association", "fusion"}
    # The replay labels are accepted but kept out of the published schema.
    assert set(comps["RetrackDetection"]["properties"]) == {
        "frame_index", "tx_id", "rx_id", "range_sum_m", "doppler_hz", "snr_db",
        "sigma_range_m", "sigma_doppler_hz"}
    for name in ("TrackInnovation", "AssociationFrame", "AssociationTrack",
                 "AssociationMeasurement", "FusionOptions"):
        assert name in comps, name
    assert "association" in comps["SensingFrame"]["properties"]
    assert set(NEW_TRACK_FIELDS) <= set(comps["TargetEstimate"]["properties"])


def test_frame_rays_of_a_retrack_equal_its_source(client):
    # PR #4 x #28: a retrack stores frames without paths; playback with Rays
    # on asks frame-rays, which re-solves them from the source's config at
    # the recorded poses. On mock that reproduces the source's own rays.
    payload = {"config": MOCK_CFG, "num_frames": 3, "dt_s": 0.5, "include_paths": True,
               "sensing": {"enabled": True, **THRESHOLD}}
    run = client.post(f"/api/projects/{PID}/simulate/scenario", json=payload).json()
    retrack = _retrack(client, run["result_id"], detections=_rows_from_links(run)).json()
    assert retrack["backend"] == "retrack"
    assert all(f["paths"] is None for f in retrack["frames"])

    def rays(result_id):
        resp = client.post(f"/api/projects/{PID}/results/scenario/{result_id}/frame-rays",
                           json={"max_returned_paths_per_tx": 3})
        assert resp.status_code == 200, resp.text
        return resp.json()

    source, replay = rays(run["result_id"]), rays(retrack["result_id"])
    assert source["warnings"] == [] and any(source["paths"])
    assert replay["paths"] == source["paths"]
    assert any("Reconstructed rays" in w for w in replay["warnings"])


def test_frame_rays_of_a_sionna_retrack_solve_without_symlinks(client, monkeypatch):
    # A retrack of a Sionna run re-solves through the Sionna workspace: on a
    # plain Windows account that answered 500 (symlink privilege). The
    # stand-in keeps Sionna's on-disk contract and the mock's rays.
    from seam_studio.api import frame_rays as frame_rays_api
    from seam_studio.api.deps import get_store

    from .test_frame_rays_workspace import _SionnaStandIn, _tree

    payload = {"config": MOCK_CFG, "num_frames": 3, "dt_s": 0.5, "include_paths": True,
               "sensing": {"enabled": True, **THRESHOLD}}
    run = client.post(f"/api/projects/{PID}/simulate/scenario", json=payload).json()
    retrack = _retrack(client, run["result_id"], detections=_rows_from_links(run)).json()
    store = get_store()
    project_dir = store.resolve(PID)
    ref = next(r for r in store.load_scene(PID).result_sets
               if r.result_id == retrack["result_id"])
    raw = json.loads((project_dir / ref.uri).read_text(encoding="utf-8"))
    raw["metadata"]["config_snapshot"]["backend"] = "sionna"
    (project_dir / ref.uri).write_text(json.dumps(raw), encoding="utf-8")
    before = _tree(project_dir)
    backend = _SionnaStandIn()
    monkeypatch.setattr(frame_rays_api, "resolve_backend", lambda config: backend)

    resp = client.post(f"/api/projects/{PID}/results/scenario/{retrack['result_id']}/frame-rays",
                       json={"max_returned_paths_per_tx": 3})

    assert resp.status_code == 200, resp.text
    source = client.post(f"/api/projects/{PID}/results/scenario/{run['result_id']}/frame-rays",
                         json={"max_returned_paths_per_tx": 3}).json()
    assert resp.json()["paths"] == source["paths"]
    assert len(backend.dirs) == 3 and not any(d.exists() for d in backend.dirs)
    assert _tree(project_dir) == before


def test_retrack_of_a_routed_run_keeps_its_receiver_route(client):
    # PR #4 x #28: the GUI scenario form takes its RX route from
    # metadata.trajectory_result_id; a retrack of a routed run must keep it,
    # or a re-run from the loaded retrack solves with the RX fixed.
    x, y, z = TRPS["trp6"]
    route = client.post(f"/api/projects/{PID}/simulate/trajectory", json={
        "config": MOCK_CFG, "ue_id": "trp6_rx", "start_m": [x, y, z],
        "end_m": [x + 4.0, y, z], "num_points": 2, "dt_s": 0.5,
    })
    assert route.status_code == 200, route.text
    route_id = route.json()["result_id"]
    payload = {"config": MOCK_CFG, "num_frames": 3, "dt_s": 0.5, "include_paths": False,
               "trajectory_result_id": route_id, "sensing": {"enabled": True, **THRESHOLD}}
    run = client.post(f"/api/projects/{PID}/simulate/scenario", json=payload)
    assert run.status_code == 200, run.text
    run = run.json()
    assert run["metadata"]["trajectory_result_id"] == route_id

    retrack = _retrack(client, run["result_id"], detections=_rows_from_links(run))

    assert retrack.status_code == 200, retrack.text
    assert retrack.json()["metadata"]["trajectory_result_id"] == route_id
    plain = _run(client, THRESHOLD, num_frames=3)
    again = _retrack(client, plain["result_id"], detections=_rows_from_links(plain)).json()
    assert "trajectory_result_id" not in again["metadata"]
