"""Track B P1 #27: EKF covariance / innovation / NIS / NEES diagnostics and
the filter options (r_inflation, Singer process noise, IEKF, UKF).

The Monte Carlo consistency test drives the tracker's own per-frame step
(SensingTracker._track_step after predict_state, the step track_frame runs
once a track exists) on synthetic link reports: a constant-velocity flight
with real DWNA acceleration noise of process_accel_sigma_m_s2, four
monostatic links always detected, range sum / Doppler noise drawn with the
measurement-noise rule's sigmas. Its NEES is the tracker's stored
track_nees_pos / track_nees (from the stored covariance and the truth); the
100-run average must sit in the chi2(300)/100 95 % interval [2.54, 3.50]
(position) the request gives, for the EKF, the IEKF and the UKF.
"""

import math

import numpy as np
import pytest
from scipy.stats import chi2

from seam_studio.schemas.results import SensingLinkReport, TargetEstimate
from seam_studio.schemas.sensing import SensingTrackOptions, TrackingOptions
from seam_studio.schemas.simulation import SimulationConfig
from seam_studio.services import sensing_track
from seam_studio.services.sensing_track import (
    SensingTracker,
    TrackMeasurement,
    covariance_upper,
    cv_predict,
    detection_constants,
    ekf_update,
    filter_scalar,
    measurement_sigmas,
    predict_state,
    singer_q,
    track_measurements,
)

from .ref import assoc_ref
from .test_sensing_track import C, F1, TRPS, _config, _scenario, _trp_scene

LAM = C / F1
NODES = {k: (list(p), [0.0, 0.0, 0.0]) for k, p in TRPS.items()}
NODES.update({f"{k}_rx": (list(p), [0.0, 0.0, 0.0]) for k, p in TRPS.items()})
DIAG_FIELDS = ("track_covariance", "track_innovation", "track_nis", "track_nis_dof",
               "track_nees", "track_nees_pos")


# ---------------------------------------------------------- stored fields


def test_diagnostics_match_an_independent_recomputation():
    res = _scenario(
        _trp_scene(), _config(), num_frames=12, cpi_pulses=4096, measurement_noise=True,
        noise_seed=3, tracking={"enabled": True, "diagnostics": True},
    )
    worst = 0.0
    checked = 0
    for frame in res.frames:
        e = frame.sensing.estimates[0]
        assert e.track_status in ("init", "tracking")
        assert len(e.track_covariance) == 21
        P = assoc_ref.upper_to_matrix(e.track_covariance)
        assert np.all(np.linalg.eigvalsh(P) > 0.0)
        # NEES from the stored covariance and the truth, numpy only.
        full, pos = assoc_ref.nees(e.track_position, e.track_velocity, e.track_covariance,
                                   e.position_true, e.velocity_true)
        worst = max(worst, abs(full - e.track_nees) / full, abs(pos - e.track_nees_pos) / pos)
        # sqrt(trace(P_pos)) is the v0.1.16 track_position_std_m.
        assert math.sqrt(np.trace(P[:3, :3])) == pytest.approx(e.track_position_std_m, rel=1e-12)
        if e.track_status == "init":
            assert e.track_innovation == [] and e.track_nis is None and e.track_nis_dof is None
            continue
        assert len(e.track_innovation) == e.track_updates == e.track_nis_dof
        assert e.track_nis == pytest.approx(
            sum(i.nu * i.nu / i.s for i in e.track_innovation), rel=1e-12
        )
        assert all(i.beta is None for i in e.track_innovation)
        # Sequential order: highest SNR first, range then Doppler per link.
        assert e.track_gated == 0
        assert [(i.kind, i.tx_id, i.rx_id) for i in e.track_innovation] == [
            (kind, r.tx_id, r.rx_id)
            for r in sorted((r for r in frame.sensing.links if r.detected),
                            key=lambda r: (-r.snr_db, r.tx_id, r.rx_id))
            for kind in ("range", "doppler")
        ]
        checked += 1
    assert worst < 1e-9 and checked == 11, (worst, checked)
    stats = res.metadata["sensing"]["targets"]["uav_01"]
    ests = [f.sensing.estimates[0] for f in res.frames]
    assert stats["nees_frames"] == 12 and stats["nis_frames"] == 11
    assert stats["anees"] == pytest.approx(np.mean([e.track_nees for e in ests]))
    assert stats["anees_pos"] == pytest.approx(np.mean([e.track_nees_pos for e in ests]))
    lo, hi = chi2.ppf([0.025, 0.975], 6)
    assert stats["nees_in_95"] == pytest.approx(
        np.mean([lo <= e.track_nees <= hi for e in ests]))
    # One run's NEES is autocorrelated: the interval of its mean uses the
    # effective sample size N (1 - rho) / (1 + rho), rho = lag-1 autocorrelation
    # r plus its short-run bias (1 + 4 r) / N and half a standard error.
    x = np.array([e.track_nees for e in ests]) - stats["anees"]
    r = float(x[:-1] @ x[1:] / (x @ x))
    rho = min(max(r + (1 + 4 * r) / 12 + 0.5 * np.sqrt((1 - r * r) / 12), 0.0), 0.99)
    n_eff = 12 * (1 - rho) / (1 + rho)
    assert stats["nees_n_eff"] == pytest.approx(n_eff, rel=1e-12)
    assert stats["anees_interval_95"] == pytest.approx(
        list(chi2.ppf([0.025, 0.975], 6 * n_eff) / n_eff))
    nis = [e for e in ests if e.track_nis is not None]
    assert stats["mean_nis"] == pytest.approx(np.mean([e.track_nis for e in nis]))
    assert stats["nis_in_95"] == pytest.approx(np.mean([
        chi2.ppf(0.025, e.track_nis_dof) <= e.track_nis <= chi2.ppf(0.975, e.track_nis_dof)
        for e in nis
    ]))
    assert "diagnostics" in res.metadata["sensing"]


def test_diagnostics_off_stores_nothing_new():
    res = _scenario(_trp_scene(), _config(), num_frames=4, cpi_pulses=4096,
                    tracking={"enabled": True})
    for frame in res.frames:
        dumped = frame.sensing.estimates[0].model_dump(mode="json")
        assert not set(DIAG_FIELDS) & set(dumped)
    stats = res.metadata["sensing"]["targets"]["uav_01"]
    assert "anees" not in stats and "mean_nis" not in stats
    assert "diagnostics" not in res.metadata["sensing"]


# ------------------------------------------------------------ the options


def test_r_inflation_scales_r():
    consts = detection_constants(_config(), SensingTrackOptions())
    reports = [SensingLinkReport(
        tx_id="trp1", rx_id="trp1_rx", target_id="uav_01", detected=True, reason="detected",
        snr_db=20.0, measured_range_m=150.0, measured_doppler_hz=40.0,
    )]
    base = track_measurements(reports, "uav_01", NODES, consts)
    four = track_measurements(reports, "uav_01", NODES, consts, r_inflation=4.0)
    assert [m.sigma for m in four] == pytest.approx([2.0 * m.sigma for m in base], rel=1e-15)
    assert [m.sigma for m in base] == list(measurement_sigmas(20.0, consts))
    one = track_measurements(reports, "uav_01", NODES, consts, r_inflation=1.0)
    assert [m.sigma for m in one] == [m.sigma for m in base]  # bit-identical
    # In a run: R x 4 doubles every innovation's measurement sigma.
    knobs = dict(num_frames=3, cpi_pulses=4096, measurement_noise=True)
    a = _scenario(_trp_scene(), _config(), tracking={"enabled": True, "diagnostics": True}, **knobs)
    b = _scenario(_trp_scene(), _config(),
                  tracking={"enabled": True, "diagnostics": True, "r_inflation": 4.0}, **knobs)
    assert a.frames[1].sensing.estimates[0].track_innovation != (
        b.frames[1].sensing.estimates[0].track_innovation)
    assert b.metadata["sensing"]["options"]["tracking"]["r_inflation"] == 4.0


def test_singer_process_noise_limits_and_quadrature():
    dt, sa = 0.5, 2.0
    _, P_dwna = cv_predict(np.zeros(6), np.zeros((6, 6)), dt, sa)
    # tau >> dt: the DWNA Q; tau << dt: continuous white noise q = 2 sa^2 tau.
    assert singer_q(dt, sa, 1e9) == pytest.approx(P_dwna, rel=1e-8, abs=1e-15)
    tau = 1e-4
    q = 2.0 * sa * sa * tau
    cwna = np.zeros((6, 6))
    for i in range(3):
        cwna[i, i] = q * dt**3 / 3.0
        cwna[i, i + 3] = cwna[i + 3, i] = q * dt**2 / 2.0
        cwna[i + 3, i + 3] = q * dt
    assert singer_q(dt, sa, tau) == pytest.approx(cwna, rel=2e-3, abs=1e-12)
    # Closed form vs the defining double integral of the stationary
    # Gauss-Markov autocorrelation, across the series / closed-form switch.
    from scipy.integrate import dblquad

    for tau in (0.3, 0.999, 1.001, 2.0, 7.0):  # x = dt / tau around the 0.5 switch
        b = 1.0 / tau

        def integral(w1, w2):
            # Split at s = u, where |s - u| kinks: smooth on each triangle.
            f = lambda u, s: w1(s) * w2(u) * math.exp(-b * abs(s - u))  # noqa: E731
            lower = dblquad(f, 0.0, dt, 0.0, lambda s: s, epsabs=1e-15, epsrel=1e-13)[0]
            upper = dblquad(f, 0.0, dt, lambda s: s, dt, epsabs=1e-15, epsrel=1e-13)[0]
            return lower + upper

        one, lever = (lambda s: 1.0), (lambda s: dt - s)
        Q = singer_q(dt, sa, tau)
        assert Q[3, 3] == pytest.approx(sa * sa * integral(one, one), rel=1e-9)
        assert Q[0, 0] == pytest.approx(sa * sa * integral(lever, lever), rel=1e-9)
        assert Q[0, 3] == pytest.approx(sa * sa * integral(lever, one), rel=1e-9)
    tracking = TrackingOptions(enabled=True, process_model="singer", singer_tau_s=2.0)
    x = np.arange(6.0)
    x1, P1 = predict_state(x, np.eye(6), dt, tracking)
    F = np.eye(6)
    F[:3, 3:] = dt * np.eye(3)
    assert x1 == pytest.approx(F @ x)
    assert P1 == pytest.approx(F @ F.T + singer_q(dt, sa, 2.0))
    run = _scenario(_trp_scene(), _config(), num_frames=6, cpi_pulses=4096,
                    tracking={"enabled": True, "process_model": "singer"})
    assert all(f.sensing.estimates[0].track_status in ("init", "tracking") for f in run.frames)
    assert run.metadata["sensing"]["tracking_model"].startswith(
        "CV EKF, Singer-equivalent (tau 2 s) process noise")


def _scalar(kind="range"):
    m = TrackMeasurement(kind, 0.0, 0.5, NODES["trp1"], NODES["trp3_rx"], "trp1>trp3_rx")
    x = np.array([30.0, 30.0, 60.0, 8.0, -3.0, 0.5])
    h = sensing_track.measurement_model(m, x, LAM)[0]
    return m.__class__(m.kind, h + (1.0 if kind == "range" else 3.0), m.sigma, m.tx, m.rx,
                       m.link), x


@pytest.mark.parametrize("kind", ["range", "doppler"])
def test_iekf_and_ukf_steps(kind):
    m, x = _scalar(kind)
    P = np.diag([4.0] * 3 + [1.0] * 3)
    ekf = filter_scalar(x, P, m, LAM, 16.0)
    one = filter_scalar(x, P, m, LAM, 16.0, TrackingOptions(filter="iekf", iekf_iterations=1))
    assert all(np.array_equal(a, b) for a, b in zip(ekf[:2], one[:2])) and ekf[2:] == one[2:]
    iekf = filter_scalar(x, P, m, LAM, 16.0, TrackingOptions(filter="iekf", iekf_iterations=8))
    # The iterated estimate fits the measurement at least as well (MAP).
    def cost(xx):
        r = m.value - sensing_track.measurement_model(m, xx, LAM)[0]
        d = xx - x
        return r * r / m.sigma**2 + d @ np.linalg.solve(P, d)
    assert cost(iekf[0]) <= cost(ekf[0]) + 1e-12
    assert iekf[3:] == ekf[3:]  # gate / innovation at the prior
    ukf = filter_scalar(x, P, m, LAM, 16.0, TrackingOptions(filter="ukf"))
    assert ukf[2] and np.all(np.linalg.eigvalsh(ukf[1]) > 0.0)
    # The unscented transform: its predicted measurement mean is closer to
    # E[h(x)], x ~ N(x_hat, P) (Monte Carlo), than h(x_hat), and its
    # variance close to Var h + R.
    draws = np.random.default_rng(5).multivariate_normal(x, P, 200_000)
    hs = sensing_track._measurement_values(m, draws, LAM)
    z_ukf, z_ekf = m.value - ukf[3], m.value - ekf[3]
    assert abs(z_ukf - hs.mean()) < abs(z_ekf - hs.mean())
    assert ukf[4] == pytest.approx(hs.var() + m.sigma**2, rel=0.03)
    # A gated scalar leaves the state alone in every filter.
    far = m.__class__(m.kind, m.value + 1e4, m.sigma, m.tx, m.rx, m.link)
    for opts in (None, TrackingOptions(filter="iekf"), TrackingOptions(filter="ukf")):
        out = filter_scalar(x, P, far, LAM, 16.0, opts)
        assert not out[2] and out[0] is x and out[1] is P


def test_filters_in_a_run_and_the_record():
    for filt in ("iekf", "ukf"):
        res = _scenario(
            _trp_scene(), _config(), num_frames=8, cpi_pulses=4096, measurement_noise=True,
            tracking={"enabled": True, "filter": filt, "diagnostics": True},
        )
        ests = [f.sensing.estimates[0] for f in res.frames]
        assert [e.track_status for e in ests] == ["init"] + ["tracking"] * 7
        assert all(e.track_position_error_m < 1.0 for e in ests[3:])
        assert res.metadata["sensing"]["tracking_model"].startswith(
            "CV IEKF (3 linearizations" if filt == "iekf" else "CV UKF (alpha 1, beta 2, kappa 0)")
    # ekf_update's record: one entry per accepted scalar, nu and s as used.
    consts = detection_constants(_config(), SensingTrackOptions())
    p = np.array([30.0, 30.0, 60.0])
    reports = []
    for k in ("trp1", "trp3"):
        t = np.array(TRPS[k])
        reports.append(SensingLinkReport(
            tx_id=k, rx_id=f"{k}_rx", target_id="uav_01", detected=True, reason="detected",
            snr_db=20.0, measured_range_m=2.0 * float(np.linalg.norm(p - t)) + 0.4,
            measured_doppler_hz=5.0,
        ))
    meas = track_measurements(reports, "uav_01", NODES, consts)
    x = np.array([*p, 1.0, 0.0, 0.0])
    P = np.diag([1.0] * 3 + [4.0] * 3)
    record: list = []
    out = ekf_update(x, P, meas, LAM, 16.0, record=record)
    assert len(record) == out[2] == 4
    xs, Ps = x, P
    for m, rec in zip(meas, record):
        h, H = sensing_track.measurement_model(m, xs, LAM)
        assert (rec.kind, rec.nu, rec.s) == (m.kind, m.value - h, float(H @ (Ps @ H)) + m.sigma**2)
        xs, Ps, _ = sensing_track.scalar_update(xs, Ps, m.value, h, H, m.sigma, 16.0)
    assert covariance_upper(Ps) == covariance_upper(out[1])


# ------------------------------------------------- Monte Carlo consistency

DT = 0.1
SNR_DB = 25.0


def _h(p, v, site):
    d = p - site
    r = float(np.linalg.norm(d))
    return 2.0 * r, -2.0 * float(v @ d) / (r * LAM)


def _monte_carlo(filt, runs, frames, seed):
    """(position NEES, 6-D NEES) per run and frame, from the tracker's
    stored fields."""
    tracking = TrackingOptions(enabled=True, filter=filt, diagnostics=True)
    options = SensingTrackOptions(tracking=tracking)
    config = SimulationConfig(backend="mock", frequency_hz=F1, bandwidth_hz=2e7,
                              noise_figure_db=7.0)
    consts = detection_constants(config, options)
    sig_r, sig_f = measurement_sigmas(SNR_DB, consts)
    sites = {k: np.array(p) for k, p in TRPS.items()}
    sa = tracking.process_accel_sigma_m_s2
    rng = np.random.default_rng(seed)
    n3 = np.zeros((runs, frames))
    n6 = np.zeros((runs, frames))
    p0 = np.array([0.25] * 3 + [25.0] * 3)
    for r in range(runs):
        tracker = SensingTracker.for_replay(
            options, consts, list(TRPS), [f"{k}_rx" for k in TRPS], ["uav_01"],
            {"uav_01": "uav"}, noisy=True,
        )
        x = np.array([-20.0, 10.0, 60.0, 6.0, -3.0, 0.5])
        for k in range(frames):
            if k:
                a = rng.normal(0.0, sa, 3)
                x = np.concatenate([x[:3] + x[3:] * DT + a * DT * DT / 2.0, x[3:] + a * DT])
            reports = []
            for name, site in sites.items():
                rng_sum, dop = _h(x[:3], x[3:], site)
                reports.append(SensingLinkReport(
                    tx_id=name, rx_id=f"{name}_rx", target_id="uav_01", detected=True,
                    reason="detected", snr_db=SNR_DB,
                    measured_range_m=rng_sum + rng.normal(0.0, sig_r),
                    measured_doppler_hz=dop + rng.normal(0.0, sig_f),
                ))
            truth = dict(position_true=[float(c) for c in x[:3]],
                         velocity_true=[float(c) for c in x[3:]])
            t = k * DT
            if k == 0:
                # The fusion start, drawn consistent with init_track's P0
                # (GDOP 1: 0.25 m^2 per axis; 25 (m/s)^2 with a velocity).
                x0 = x + rng.normal(0.0, 1.0, 6) * np.sqrt(p0)
                est = TargetEstimate(
                    target_id="uav_01", status="ok", n_links_used=4, gdop=1.0,
                    links_used=[f"{n}>{n}_rx" for n in TRPS],
                    position_est=[float(c) for c in x0[:3]],
                    velocity_est=[float(c) for c in x0[3:]], **truth,
                )
                est = tracker._track_step(est, reports, NODES, t, None, tracking)
                assert np.diag(tracker._tracks["uav_01"].P) == pytest.approx(p0)
            else:
                track = tracker._tracks["uav_01"]
                predicted = predict_state(track.x, track.P, t - track.time_s, tracking)
                est = TargetEstimate(target_id="uav_01", status="insufficient_links", **truth)
                est = tracker._track_step(est, reports, NODES, t, predicted, tracking)
                assert est.track_status == "tracking"
            n3[r, k] = est.track_nees_pos
            n6[r, k] = est.track_nees
    return n3, n6


@pytest.mark.parametrize("filt,frames", [("ekf", 300), ("iekf", 100), ("ukf", 100)])
def test_nees_monte_carlo_is_consistent(filt, frames):
    """100 runs: the 100-run average position NEES lies in chi2(300)/100's
    95 % interval (~2.54-3.50, the request's bound) over the run and in
    >= 90 % of the frames (95 % expected); the 6-D NEES likewise in
    chi2(600)/100's."""
    runs = 100
    lo3, hi3 = chi2.ppf([0.025, 0.975], 3 * runs) / runs
    lo6, hi6 = chi2.ppf([0.025, 0.975], 6 * runs) / runs
    assert (round(lo3, 2), round(hi3, 2)) == (2.54, 3.5)
    n3, n6 = _monte_carlo(filt, runs, frames, seed=2026)
    a3, a6 = n3.mean(axis=0), n6.mean(axis=0)
    assert lo3 <= n3.mean() <= hi3, n3.mean()
    assert lo6 <= n6.mean() <= hi6, n6.mean()
    assert np.mean((a3 >= lo3) & (a3 <= hi3)) >= 0.90
    assert np.mean((a6 >= lo6) & (a6 <= hi6)) >= 0.90
