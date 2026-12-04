"""Per-frame sensing for scenarios: echo -> link detection (SNR, MTI) ->
multistatic fusion (bistatic ranges, Doppler).

Every scenario frame with ``ScenarioSimulateRequest.sensing.enabled`` runs one
sensing solve at the frame's actor poses/velocities and rider positions. For
each TX -> RX link and target the strongest direct echo (interactions ==
["sensing"]) is tested against a noise-limited threshold

    snr_db = echo_power_dbm - noise_floor_dbm + 10*log10(cpi_pulses)

and an MTI notch (|f_D - f_nodes| >= mti_min_doppler_hz, where f_nodes is the
Doppler TX/RX motion alone gives the echo's path: 0 for static nodes). The
detected, geometrically
distinct direct echoes of a target are fused: Gauss-Newton on the bistatic
range sums |p - t_i| + |p - s_i| = R_i gives the position, then a linear
least-squares fit of the Doppler gives the velocity, with Sionna's sign
convention (positive = closing):

    lambda * f_D = v_tx . k_ts - v_rx . k_sr + v_t . (k_sr - k_ts)

where k_ts = unit(TX -> target) and k_sr = unit(target -> RX).

With ``sensing.tracking.enabled`` a constant-velocity EKF per target runs on
top: it starts (and, after a manoeuvre its prediction cannot explain,
restarts) from an ok fusion, predicts over each frame's dt, and updates
with every detected direct link's range sum and Doppler one scalar at a time
(chi-square gated), so frames with one or two links still refine the track.
A track is dropped after too many frames without an accepted scalar or once
its position sigma exceeds ``max_position_std_m``.

Association (tracking.association): "oracle" (the default, v0.1.16) takes
the ray tracer's labels of each echo's target and direct/multipath type,
which a real receiver would have to infer. "nn" / "gnn" / "jpda" (v0.1.17,
#26) work on unlabelled measurements - the CFAR detections, or in threshold
mode the detected link reports stripped of their labels - with R from the
measurement's estimated SNR: every live track is predicted, gated per link
on its joint (range sum, Doppler) innovation, assigned (greedy nearest
neighbour, optimal assignment or joint probabilistic weights) and updated;
tracks start from the fusion of unassociated measurements of >= 3 links.
Truth only labels the tracks and scores the assignments (evaluation).

SensingTracker.track_frame is the pure fusion + tracking step (no solve)
the live loop and POST .../retrack (#28) share.
"""

import itertools
import math
import random
import statistics
from collections import Counter, defaultdict
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable, Optional, Sequence

import numpy as np

from seam_studio.schemas.actors import ActorState, ScenarioFrame
from seam_studio.schemas.devices import Device
from seam_studio.schemas.materials import RFMaterialLibrary
from seam_studio.schemas.results import (
    AssociationFrame,
    AssociationMeasurement,
    AssociationTrack,
    RayPath,
    SensingDetection,
    SensingFrame,
    SensingLinkReport,
    SensingNodeState,
    TargetEstimate,
    TrackInnovation,
)
from seam_studio.schemas.scene import Scene
from seam_studio.schemas.sensing import (
    SensingSimulateRequest,
    SensingTrackOptions,
    TrackingOptions,
    metadata_dump,
)
from seam_studio.schemas.simulation import SimulationConfig
from seam_studio.services.detector import monte_carlo_pd, pd_swerling
from seam_studio.services.direct_path import DirectPathModel
from seam_studio.services import solver_inputs as si
from seam_studio.services.numerology import (
    Numerology,
    effective_cpi_pulses,
    resolve_numerology,
)
from seam_studio.services.scenario import _frame_scene
from seam_studio.services.sensing import (
    COLOCATED_SENSING_RX_M,
    ResolvedSensingTarget,
    SensingRequestError,
    echo_model,
    geometry_groups,
    model_peak_dbsm,
    resolve_target,
    resolve_target_state,
    site_index,
)
from seam_studio.services.sensing_background import BackgroundRunner
from seam_studio.services.simulation_backends.base import RayTracingBackend
from seam_studio.services.simulation_backends.sionna_backend import noise_floor_dbm

SPEED_OF_LIGHT = 299_792_458.0
GN_MAX_ITER = 50
GN_STEP_TOL_M = 1e-7
GN_MIN_STEP_SCALE = 1.0 / 1024.0
COND_MAX = 1e8  # J or B condition number above this: degenerate geometry
ROOT_SEPARATION_M = 1.0  # converged candidates closer than this are one root
GROUND_TOL_M = 2.0  # a 3-link root more than this below z = 0 is underground
GROUND_KINDS = ("car", "human")  # actor kinds whose fusion tie goes toward z = 0

# Floor for the linear SNR in the measurement-noise sigma (-300 dB), so an
# absurdly weak echo cannot divide by zero.
_MIN_SNR_LIN = 1e-30
# Floor of the EKF measurement sigmas (m, Hz): a very strong echo must not
# make the innovation variance vanish.
_MIN_TRACK_SIGMA = 1e-3

TRACKING_MODEL = (
    "CV EKF, DWNA process noise, sequential scalar range/Doppler updates, chi2(1) gate"
)
TRACKED_STATUSES = ("init", "tracking", "coasting")
# UKF sigma-point parameters (filter "ukf"): lambda = alpha^2 (n + kappa) - n
# = 0 for the 6-D state, so the centre point has mean weight 0 and
# covariance weight 1 - alpha^2 + beta = 2, the 12 others 1 / 12.
UKF_ALPHA, UKF_BETA, UKF_KAPPA = 1.0, 2.0, 0.0
# Truth-free association (#26): tracks per frame a run may start at most,
# and joint events one JPDA cluster may enumerate before it falls back to
# the GNN assignment (a warning says so).
MAX_NEW_TRACKS_PER_FRAME = 16
# Track initiation (#26): candidates per anchor link and fusions per start.
INIT_CANDIDATES = 2
MAX_INIT_ATTEMPTS = 32
# A started track's anchor fit must locate the target (mirror roots: large GDOP).
INIT_MAX_GDOP = 50.0
# Started-track consistency: the anchors' largest leverage and the chi-square
# probability of the anchor / final range fits.
INIT_MAX_LEVERAGE = 0.99
INIT_FIT_PROB = 0.999
INIT_RANGE_FLOOR = 0.29
# Other ellipsoids a start's anchor root must explain, capped at what the
# frame can provide: min(INIT_MIN_SUPPORT, G - 4) with G free ellipsoids.
INIT_MIN_SUPPORT = 2
# Anchor search width: only the INIT_MAX_GROUPS ellipsoids with the most,
# then the strongest, candidates form anchor quadruples (C(12, 4) = 495), so
# a many-RX layout does not enumerate C(G, 4) quadruples per call.
INIT_MAX_GROUPS = 12
# Start Doppler test: sigma_doppler_hz floored at this many Doppler cells in
# the chi-square test only (R is unchanged): a CFAR peak's Doppler carries an
# interpolation / mean_subtract bias of up to about a cell.
INIT_DOPPLER_FLOOR = 0.5
# Lower bound of a started track's P0 velocity variance per axis ((m/s)^2),
# the v0.1.16 value with a Doppler velocity.
INIT_MIN_VEL_VAR = 25.0
MAX_JPDA_EVENTS = 20_000
# ANEES interval of one run: the lag-1 autocorrelation of its NEES series is
# capped here before the effective sample size N (1 - rho) / (1 + rho).
NEES_RHO_MAX = 0.99
# Short-run correction of that lag-1 estimate r (biased low by about
# (1 + 4 r) / N, Kendall 1954; noisy by sqrt((1 - r^2) / N), Bartlett): the
# bias is added back plus this many standard errors, so a 20-frame run's
# interval keeps about its nominal coverage instead of missing 10-17 %.
NEES_RHO_SE_MARGIN = 0.5
ASSOCIATION_NOTE = (
    "nn / gnn / jpda: unlabelled measurements (CFAR detections: per link only the "
    "first max_detections_per_link stored cells, the truth-blind subset, at their "
    "local peaks; threshold mode: the detected link reports without target / "
    "multipath labels, whose snr_db equals the true SNR) gated per link on the joint "
    "range-sum / Doppler innovation, d^2 = nu^T S^-1 nu, S = H P H^T + R, R from the "
    "measurement's estimated SNR (x r_inflation); a row without Doppler is gated at "
    "the same tail probability for its one dof; nn: greedy by d^2; gnn: the "
    "maximum-cardinality assignment of least total d^2; jpda: single-scan joint "
    "events of maximum cardinality (P_D = 1 inside the gate, so the clutter density "
    "cancels), Gaussian likelihoods (on the components every row of the link "
    "carries), the per-hypothesis posteriors moment-matched. Track start (static "
    "radars skip |f_D| < mti_min_doppler_hz), with G ellipsoids holding free "
    "measurements: G = 3, or no 4 independent range sums: the fusion of the "
    "strongest measurement per link; else 4 anchor ellipsoids whose root explains "
    "min(2, G - 4) further ellipsoids, fused; the start passes chi-square range and "
    "Doppler fit tests (the worst Doppler is dropped until it fits) and its P0 "
    "velocity follows the Doppler fit (>= 25 (m/s)^2). Each target is reported from "
    "its labelled track that took the most measurements this frame. Labels, origins "
    "and the assoc_* counts are evaluation only."
)
DIAGNOSTICS_NOTE = (
    "per frame: track_covariance = the 21 upper-triangle entries of the posterior P "
    "over [x, y, z, vx, vy, vz] (row-major), track_innovation = the accepted scalar "
    "innovations (nu, s = H P H^T + R at each sequential prior; jpda: every hypothesis "
    "with its beta), track_nis = sum beta nu^2 / s, track_nis_dof = distinct accepted "
    "scalars; evaluation only: track_nees / track_nees_pos = e^T P^-1 e of the 6-D "
    "state / the position against position_true / velocity_true. NIS and its dof "
    "cover the accepted scalars only; gated scalars (track_gated) drop out."
)


def tracking_model(tracking: Optional[TrackingOptions]) -> str:
    """metadata.sensing.tracking_model: TRACKING_MODEL for the v0.1.16
    filter, else the same sentence naming the chosen options."""
    if tracking is None:
        return TRACKING_MODEL
    filt = {
        "ekf": "EKF",
        "iekf": f"IEKF ({tracking.iekf_iterations} linearizations per scalar)",
        "ukf": f"UKF (alpha {UKF_ALPHA:g}, beta {UKF_BETA:g}, kappa {UKF_KAPPA:g})",
    }[tracking.filter]
    process = (
        "DWNA"
        if tracking.process_model == "dwna"
        else f"Singer-equivalent (tau {tracking.singer_tau_s:g} s)"
    )
    text = (
        f"CV {filt}, {process} process noise, sequential scalar range/Doppler updates, "
        "chi2(1) gate"
    )
    if tracking.r_inflation != 1.0:
        text += f", R x {tracking.r_inflation:g}"
    if tracking.association != "oracle":
        comps = "/".join(tracking.association_measurements)
        text += (
            f", {tracking.association.upper()} association "
            f"(chi2 gate {tracking.association_gate_chi2:g} on {comps})"
        )
    return text

# Which echo a link report describes (#36): metadata.sensing["link_rule"]
# and the sensing dataset manifest / README. link_report: pool = direct
# echoes or, without one, every echo of the target; pick = the strongest.
LINK_RULE = (
    "link SNR, range-sum and Doppler come from the single strongest direct echo; "
    "if there is no direct echo, from the strongest multipath echo (multipath=true)"
)
# Seed of frame f's echo solve under rcs_seed_policy per_frame / per_cpi (#17).
RCS_SEED_RULE = (
    "int(numpy.random.SeedSequence([base_seed, frame_index]).generate_state(1)[0])"
)


def rcs_frame_seed(base_seed: int, frame_index: int) -> int:
    """The echo-solve seed of ``frame_index`` (RCS_SEED_RULE): a uint32,
    statistically independent across frames for one base seed."""
    return int(np.random.SeedSequence([int(base_seed), int(frame_index)]).generate_state(1)[0])

# Node id -> (position, velocity) in one frame.
Nodes = dict[str, tuple[list[float], list[float]]]
# (position_est, velocity_est or None, time_s) of a target's last ok frame.
Prior = tuple[list[float], Optional[list[float]], float]


@dataclass(frozen=True)
class FusionResult:
    position: Optional[list[float]]
    status: str  # "ok" | "insufficient_links" | "diverged"
    iterations: int
    gdop: Optional[float]
    rms_residual_m: Optional[float]


def is_direct_echo(path: RayPath) -> bool:
    """TX -> scattering point -> RX with no other interaction."""
    return [i.type for i in path.interactions] == ["sensing"]


def detection_constants(config: SimulationConfig, options: SensingTrackOptions) -> dict:
    """Run-wide detection constants (also the head of metadata["sensing"]).
    With ``options.waveform`` the noise floor, integration gain and
    resolutions come from its numerology (services/numerology.py) and the
    numerology keys follow; without it the v0.1.15 dict, unchanged."""
    bandwidth = float(config.bandwidth_hz)
    wavelength = SPEED_OF_LIGHT / float(config.frequency_hz)
    f_min = float(options.resolved_mti_min_doppler_hz())
    consts = {
        "frequency_hz": float(config.frequency_hz),
        "wavelength_m": wavelength,
        "bandwidth_hz": bandwidth,
        "noise_figure_db": float(config.noise_figure_db),
        "noise_floor_dbm": noise_floor_dbm(config),
        "integration_gain_db": 10.0 * math.log10(options.cpi_pulses),
        "threshold_db": float(options.threshold_db),
        "cpi_s": float(options.cpi_s),
        "mti_min_doppler_hz": f_min,
        "range_resolution_m": SPEED_OF_LIGHT / (2.0 * bandwidth),
        "bistatic_range_resolution_m": SPEED_OF_LIGHT / bandwidth,
        "doppler_resolution_hz": 1.0 / options.cpi_s,
        "velocity_resolution_m_s": wavelength / (2.0 * options.cpi_s),
        "mti_blind_speed_m_s": wavelength * f_min / 2.0,
    }
    if options.waveform is None:
        return consts
    num = resolve_numerology(options.waveform, options.cpi_s)
    nf = float(config.noise_figure_db)
    consts.update(
        noise_floor_dbm=num.noise_floor_dbm(nf),
        integration_gain_db=num.integration_gain_db,
        range_resolution_m=num.range_resolution_m,
        bistatic_range_resolution_m=num.bistatic_range_resolution_m,
        doppler_resolution_hz=num.doppler_resolution_hz,
        velocity_resolution_m_s=wavelength * num.doppler_resolution_hz / 2.0,
    )
    consts.update(
        cpi_pulses=num.n_re_per_cpi,
        b_occ_hz=num.b_occ_hz,
        n_re_per_cpi=num.n_re_per_cpi,
        symbols_per_cpi=num.symbols_per_cpi,
        symbol_duration_s=num.symbol_duration_s,
        pilot_fraction=num.pilot_fraction,
        grid_k=num.grid_k,
        grid_n=num.grid_n,
        n0_dbm_per_re=num.n0_dbm_per_re(nf),
        numerology=num.as_dict(),
    )
    return consts


def swerling1_pd(snr_db: Optional[float], pfa: float) -> float:
    """Detection probability of a Swerling-1 target with a square-law detector
    on the coherently integrated sample: Pfa = e^-T and Pd = e^(-T / (1 + SNR))
    give Pd = Pfa^(1 / (1 + SNR)). No echo (None) detects at the false-alarm
    rate."""
    if snr_db is None:
        return pfa
    return pfa ** (1.0 / (1.0 + 10.0 ** (snr_db / 10.0)))


def _node_doppler_hz(
    path: RayPath,
    tx: tuple[list[float], list[float]],
    rx: tuple[list[float], list[float]],
    wavelength_m: float,
) -> float:
    """Doppler [Hz] of ``path`` from the TX/RX motion alone (every scatterer at
    rest): (v_tx . k_dep - v_rx . k_arr) / lambda, with k_dep = unit(TX -> first
    interaction) and k_arr = unit(last interaction -> RX)."""
    (t_pos, t_vel), (r_pos, r_vel) = tx, rx
    k_dep = _unit(np.asarray(path.interactions[0].point, dtype=float) - np.asarray(t_pos))
    k_arr = _unit(np.asarray(r_pos, dtype=float) - np.asarray(path.interactions[-1].point))
    return (float(np.dot(t_vel, k_dep)) - float(np.dot(r_vel, k_arr))) / wavelength_m


def link_report(
    tx_id: str,
    rx_id: str,
    target_id: str,
    echoes: list[RayPath],
    consts: dict,
    options: SensingTrackOptions,
    frame_index: int,
    nodes: Optional[Nodes] = None,
) -> SensingLinkReport:
    """Detection of ``target_id`` on one link from the frame's echoes.

    ``nodes`` (the frame's TX/RX positions and velocities) moves the MTI
    notch onto the static scene's Doppler: with a TX or RX riding a moving
    actor a static scatterer is not at 0 Hz, so the notch tests the echo's
    Doppler minus the node-motion Doppler of its own path."""
    mine = [
        p for p in echoes
        if p.tx_id == tx_id and p.rx_id == rx_id and p.target_id == target_id
    ]
    direct = [p for p in mine if is_direct_echo(p)]
    pool = direct or mine
    if not pool:
        return SensingLinkReport(tx_id=tx_id, rx_id=rx_id, target_id=target_id)
    pick = max(pool, key=lambda p: p.power_dbm)

    bistatic_range = SPEED_OF_LIGHT * pick.delay_ns * 1e-9
    doppler = pick.doppler_hz
    snr_db = pick.power_dbm - consts["noise_floor_dbm"] + consts["integration_gain_db"]
    target_doppler = doppler or 0.0
    if doppler is not None and nodes is not None and pick.interactions:
        tx, rx = nodes[tx_id], nodes[rx_id]
        if any(tx[1]) or any(rx[1]):  # static nodes: static scene sits at 0 Hz
            target_doppler = doppler - _node_doppler_hz(pick, tx, rx, consts["wavelength_m"])
    # Decisions use the exact solver values, never the noisy measurements.
    if snr_db < options.threshold_db:
        reason = "below_threshold"
    elif abs(target_doppler) < consts["mti_min_doppler_hz"]:
        reason = "mti_rejected"
    else:
        reason = "detected"

    measured_range = bistatic_range
    measured_doppler = doppler
    if options.measurement_noise:
        # A str seed hashes deterministically (unlike hash()) across processes.
        rng = random.Random(
            f"{options.noise_seed}:{frame_index}:{tx_id}:{rx_id}:{target_id}"
        )
        snr_lin = max(10.0 ** (snr_db / 10.0), _MIN_SNR_LIN)
        sigma_r = consts["bistatic_range_resolution_m"] / math.sqrt(2.0 * snr_lin)
        sigma_f = consts["doppler_resolution_hz"] / math.sqrt(2.0 * snr_lin)
        measured_range = bistatic_range + rng.gauss(0.0, sigma_r)  # range draw first
        doppler_noise = rng.gauss(0.0, sigma_f)
        if doppler is not None:
            measured_doppler = doppler + doppler_noise

    return SensingLinkReport(
        tx_id=tx_id,
        rx_id=rx_id,
        target_id=target_id,
        path_id=pick.path_id,
        num_echoes=len(mine),
        multipath=not direct,
        bistatic_range_m=bistatic_range,
        doppler_hz=doppler,
        echo_power_dbm=pick.power_dbm,
        snr_db=snr_db,
        measured_range_m=measured_range,
        measured_doppler_hz=measured_doppler,
        range_bin=math.floor(measured_range / consts["bistatic_range_resolution_m"]),
        doppler_bin=(
            round(measured_doppler * consts["cpi_s"]) if measured_doppler is not None else None
        ),
        detected=reason == "detected",
        reason=reason,
    )


def with_link_pd(
    report: SensingLinkReport,
    options: SensingTrackOptions,
    frame_index: int,
    link_index: int,
) -> SensingLinkReport:
    """``report`` with its Pd at ``options.pfa`` under the detector model, and
    a Monte Carlo of it (seeded by frame and link) when trials > 0 and there
    is an echo. Detection itself stays the snr_db >= threshold_db test."""
    if options.pfa is None:
        return report
    det = options.detector
    pd = float(pd_swerling(report.snr_db, options.pfa, det.model))
    pd_mc: Optional[float] = None
    if det.monte_carlo_trials > 0 and report.snr_db is not None:
        pd_mc = float(
            monte_carlo_pd(
                report.snr_db,
                options.pfa,
                det.monte_carlo_trials,
                det.model,
                seed=[det.seed, frame_index, link_index],
                cpi_pulses=options.cpi_pulses,
                empirical_threshold=det.empirical_threshold,
                measure_pfa=False,
            ).pd
        )
    return report.model_copy(update={"pd": pd, "pd_mc": pd_mc})


# ------------------------------------------------------------------ fusion


def _unit(v: np.ndarray) -> np.ndarray:
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-12 else np.zeros(3)


def _cond(m: np.ndarray) -> float:
    try:
        c = float(np.linalg.cond(m))
    except np.linalg.LinAlgError:
        return math.inf
    return c if math.isfinite(c) else math.inf


class _Ellipsoids:
    """Bistatic range-sum residuals r_i(p) = |p - t_i| + |p - s_i| - R_i."""

    def __init__(self, tx: np.ndarray, rx: np.ndarray, ranges: np.ndarray):
        self.tx, self.rx, self.ranges = tx, rx, ranges

    def residuals(self, p: np.ndarray) -> np.ndarray:
        return (
            np.linalg.norm(p - self.tx, axis=1)
            + np.linalg.norm(p - self.rx, axis=1)
            - self.ranges
        )

    def cost(self, p: np.ndarray) -> float:
        r = self.residuals(p)
        return 0.5 * float(r @ r)

    def jacobian(self, p: np.ndarray) -> np.ndarray:
        jac = np.zeros((len(self.ranges), 3))
        for i in range(len(self.ranges)):
            for focus in (self.tx[i], self.rx[i]):
                d = p - focus
                n = float(np.linalg.norm(d))
                if n >= 1e-9:
                    jac[i] += d / n
        return jac

    def gauss_newton(self, p0: np.ndarray) -> tuple[np.ndarray, float, int, bool]:
        """(p, F, iterations, converged) with a halving line search."""
        p = np.array(p0, dtype=float)
        f = self.cost(p)
        for it in range(1, GN_MAX_ITER + 1):
            r = self.residuals(p)
            jac = self.jacobian(p)
            try:
                delta = np.linalg.lstsq(jac, -r, rcond=None)[0]
            except np.linalg.LinAlgError:
                return p, f, it, False
            alpha = 1.0
            f_new = self.cost(p + alpha * delta)
            while f_new > f and alpha >= GN_MIN_STEP_SCALE:
                alpha /= 2.0
                f_new = self.cost(p + alpha * delta)
            if not f_new <= f:  # no descent (or NaN): stationary iff the gradient vanished
                return p, f, it, float(np.linalg.norm(jac.T @ r)) < 1e-6
            step = alpha * delta
            p = p + step
            f = f_new
            if float(np.linalg.norm(step)) < GN_STEP_TOL_M or f < 1e-20:
                return p, f, it, True
        return p, f, GN_MAX_ITER, False


def solve_bistatic_position(
    tx_pos: Sequence[Sequence[float]],
    rx_pos: Sequence[Sequence[float]],
    ranges_m: Sequence[float],
    *,
    prior: Optional[Sequence[float]] = None,
    max_rms_residual_m: float = math.inf,
    range_sigma_m: float = 0.0,
    ground_target: bool = False,
    tie_z_m: Optional[float] = None,
) -> FusionResult:
    """Target position from >= 3 bistatic range sums (Gauss-Newton).

    Multi-start: ``prior`` (the predicted position, when known), then the
    centroid of the link midpoints shifted up and down by h = max(median R / 4,
    1 m). Rooftop TRPs are nearly coplanar, so the centroid sits where the
    Jacobian's z column vanishes and the ellipsoids have a mirror solution
    about that plane; the off-plane starts land on both. Without a prior,
    every link midpoint + h and the centroid + 2h are tried too: three range
    sums have several exact roots, and two starts often miss the true one.

    Tied set: candidates whose cost is within 1e-9 + 1e-6 F_min of the
    minimum, plus 4.5 ``range_sigma_m``^2 (delta chi^2 <= 9 for that 1-sigma
    range-sum noise): with noisy ranges the mirror often fits slightly better
    by chance. Among them the one nearest ``prior`` wins; else, for a
    ``ground_target``, the one closest to z = 0, with ``tie_z_m`` the one
    closest to that altitude (fusion.tie_break "prior"), otherwise the
    highest.
    With exactly 3 links and no prior every root fits exactly, so more than
    one distinct tied root not below ground (z >= -GROUND_TOL_M) is
    ambiguous and reported "diverged"."""
    tx = np.asarray(tx_pos, dtype=float).reshape(-1, 3)
    rx = np.asarray(rx_pos, dtype=float).reshape(-1, 3)
    ranges = np.asarray(ranges_m, dtype=float).reshape(-1)
    if len(ranges) < 3:
        return FusionResult(None, "insufficient_links", 0, None, None)
    model = _Ellipsoids(tx, rx, ranges)

    center = ((tx + rx) / 2.0).mean(axis=0)
    h = max(float(np.median(ranges)) / 4.0, 1.0)
    up = np.array([0.0, 0.0, h])
    prior_arr = np.asarray(prior, dtype=float) if prior is not None else None
    starts = [] if prior_arr is None else [prior_arr]
    starts += [center + up, center - up]
    if prior_arr is None:
        starts += [(t + s) / 2.0 + up for t, s in zip(tx, rx)] + [center + 2.0 * up]

    candidates: list[tuple[float, np.ndarray, int]] = []
    for p0 in starts:
        p, f, it, converged = model.gauss_newton(p0)
        if converged and np.all(np.isfinite(p)) and math.isfinite(f):
            candidates.append((f, p, it))
    if not candidates:
        return FusionResult(None, "diverged", 0, None, None)

    f_min = min(c[0] for c in candidates)
    tol = 1e-9 + 1e-6 * f_min + 4.5 * range_sigma_m * range_sigma_m
    tied = [c for c in candidates if c[0] - f_min <= tol]
    ambiguous = False
    if prior_arr is not None:
        f, p, it = min(tied, key=lambda c: float(np.linalg.norm(c[1] - prior_arr)))
    else:
        if len(ranges) == 3:
            tied = [c for c in tied if c[1][2] >= -GROUND_TOL_M] or tied
            roots: list[np.ndarray] = []
            for c in tied:
                if all(float(np.linalg.norm(c[1] - q)) > ROOT_SEPARATION_M for q in roots):
                    roots.append(c[1])
            ambiguous = len(roots) > 1
        if ground_target:
            f, p, it = min(tied, key=lambda c: abs(float(c[1][2])))
        elif tie_z_m is not None:
            z0 = float(tie_z_m)
            f, p, it = min(tied, key=lambda c: abs(float(c[1][2]) - z0))
        else:
            f, p, it = max(tied, key=lambda c: float(c[1][2]))

    jac = model.jacobian(p)
    gdop: Optional[float] = None
    try:
        g = float(np.trace(np.linalg.inv(jac.T @ jac)))
        if math.isfinite(g) and g >= 0.0:
            gdop = math.sqrt(g)
    except np.linalg.LinAlgError:
        pass
    rms = math.sqrt(2.0 * f / len(ranges))
    position = [float(c) for c in p]
    status = "ok"
    if ambiguous or _cond(jac) > COND_MAX or rms > max_rms_residual_m:
        status = "diverged"
    return FusionResult(position, status, it, gdop, rms)


def solve_doppler_velocity(
    position: Sequence[float],
    tx_pos: Sequence[Sequence[float]],
    rx_pos: Sequence[Sequence[float]],
    doppler_hz: Sequence[Optional[float]],
    wavelength_m: float,
    tx_vel: Optional[Sequence[Sequence[float]]] = None,
    rx_vel: Optional[Sequence[Sequence[float]]] = None,
) -> Optional[list[float]]:
    """Target velocity from the links' Doppler at a known position (linear LS).

    Row i: (k_sr - k_ts) . v = lambda f_D - v_tx . k_ts + v_rx . k_sr. Never
    k_ts + k_sr: that flips the TX leg's sign. None when the rows do not span
    3-D (rank < 3 or ill-conditioned)."""
    p = np.asarray(position, dtype=float)
    rows: list[np.ndarray] = []
    rhs: list[float] = []
    for i, fd in enumerate(doppler_hz):
        if fd is None:
            continue
        k_ts = _unit(p - np.asarray(tx_pos[i], dtype=float))
        k_sr = _unit(np.asarray(rx_pos[i], dtype=float) - p)
        y = wavelength_m * float(fd)
        if tx_vel is not None:
            y -= float(np.dot(np.asarray(tx_vel[i], dtype=float), k_ts))
        if rx_vel is not None:
            y += float(np.dot(np.asarray(rx_vel[i], dtype=float), k_sr))
        rows.append(k_sr - k_ts)
        rhs.append(y)
    if len(rows) < 3:
        return None
    b = np.array(rows)
    if np.linalg.matrix_rank(b) < 3 or _cond(b) > COND_MAX:
        return None
    v = np.linalg.lstsq(b, np.asarray(rhs), rcond=None)[0]
    if not np.all(np.isfinite(v)):
        return None
    return [float(c) for c in v]


def estimate_target(
    target: ResolvedSensingTarget,
    reports: list[SensingLinkReport],
    nodes: Nodes,
    consts: dict,
    prior: Optional[Prior],
    time_s: float,
    *,
    measurement_noise: bool = False,
    ground_target: bool = False,
    tie_z_m: Optional[float] = None,
    range_sigma_of: Optional[dict[str, float]] = None,
) -> TargetEstimate:
    """Fuse one target's detected direct echoes into a position/velocity
    estimate scored against the frame's truth. ``measurement_noise`` widens
    the fusion's tie to the expected range noise (exact ranges keep the exact
    root); ``ground_target`` (car, human) breaks a tie toward the ground,
    ``tie_z_m`` toward that altitude. ``range_sigma_of`` ("tx>rx" -> sigma):
    explicit range-sum sigmas (a retrack row's sigma_range_m) replacing the
    SNR rule of that link in the tie width."""
    mine = [r for r in reports if r.target_id == target.actor_id]
    detected = [r for r in mine if r.detected]
    candidates = sorted(
        (r for r in detected if not r.multipath),
        key=lambda r: (-(r.snr_db or 0.0), r.tx_id, r.rx_id),
    )
    # One link per bistatic ellipsoid (sites within COLOCATED_SENSING_RX_M,
    # either order), the highest-SNR one.
    groups = geometry_groups([(nodes[r.tx_id][0], nodes[r.rx_id][0]) for r in candidates])
    seen: set[int] = set()
    kept: list[SensingLinkReport] = []
    for r, g in zip(candidates, groups):
        if g not in seen:
            seen.add(g)
            kept.append(r)

    position_true = [float(c) for c in target.center]
    velocity_true = [float(c) for c in target.velocity_m_s]
    base = dict(
        target_id=target.actor_id,
        n_links_detected=len(detected),
        n_links_used=len(kept),
        links_used=[f"{r.tx_id}>{r.rx_id}" for r in kept],
        position_true=position_true,
        velocity_true=velocity_true,
    )
    if len(kept) < 3:
        return TargetEstimate(status="insufficient_links", **base)

    predicted: Optional[list[float]] = None
    if prior is not None:
        prior_pos, prior_vel, prior_t = prior
        dt = time_s - prior_t
        predicted = [
            prior_pos[k] + (prior_vel[k] * dt if prior_vel is not None else 0.0)
            for k in range(3)
        ]
    tx_pos = [nodes[r.tx_id][0] for r in kept]
    rx_pos = [nodes[r.rx_id][0] for r in kept]
    # With noisy ranges, fits within delta chi^2 <= 9 of the best under the
    # expected range accuracy (the same cell / sqrt(2 SNR) rule as the
    # measurement noise) are indistinguishable. Exact ranges: no such tie.
    cell = consts["bistatic_range_resolution_m"]
    range_sigma = 0.0
    if measurement_noise:
        sigmas = [
            cell / math.sqrt(2.0 * max(10.0 ** ((r.snr_db or 0.0) / 10.0), _MIN_SNR_LIN))
            if range_sigma_of is None or f"{r.tx_id}>{r.rx_id}" not in range_sigma_of
            else range_sigma_of[f"{r.tx_id}>{r.rx_id}"]
            for r in kept
        ]
        range_sigma = min(math.sqrt(sum(s * s for s in sigmas) / len(sigmas)), cell / 3.0)
    fusion = solve_bistatic_position(
        tx_pos,
        rx_pos,
        [float(r.measured_range_m) for r in kept],  # type: ignore[arg-type]
        prior=predicted,
        max_rms_residual_m=cell,
        range_sigma_m=range_sigma,
        ground_target=ground_target,
        tie_z_m=tie_z_m,
    )
    fused = dict(
        position_est=fusion.position,
        gdop=fusion.gdop,
        rms_residual_m=fusion.rms_residual_m,
        iterations=fusion.iterations,
    )
    if fusion.status != "ok" or fusion.position is None:
        return TargetEstimate(status=fusion.status, **base, **fused)

    velocity = solve_doppler_velocity(
        fusion.position,
        tx_pos,
        rx_pos,
        [r.measured_doppler_hz for r in kept],
        consts["wavelength_m"],
        tx_vel=[nodes[r.tx_id][1] for r in kept],
        rx_vel=[nodes[r.rx_id][1] for r in kept],
    )
    return TargetEstimate(
        status="ok",
        **base,
        **fused,
        velocity_est=velocity,
        position_error_m=math.dist(fusion.position, position_true),
        velocity_error_m_s=(
            math.dist(velocity, velocity_true) if velocity is not None else None
        ),
    )


# ------------------------------------------------------------------ EKF
#
# State x = [p (3), v (3)] in the world frame, constant velocity between
# frames. Measurements are scalars, one range sum and one Doppler per detected
# direct link, applied one at a time and re-linearized at the current state
# (tracking.filter "iekf": several times per scalar; "ukf": sigma points).


@dataclass(frozen=True)
class TrackMeasurement:
    kind: str  # "range" | "doppler"
    value: float
    sigma: float
    tx: tuple[list[float], list[float]]  # (position, velocity)
    rx: tuple[list[float], list[float]]
    link: str  # "tx_id>rx_id"


@dataclass
class TargetTrack:
    x: np.ndarray  # [6]
    P: np.ndarray  # [6, 6]
    time_s: float
    coast: int = 0  # consecutive frames without an accepted measurement


def measurement_sigmas(snr_db: Optional[float], consts: dict) -> tuple[float, float]:
    """(range-sum sigma [m], Doppler sigma [Hz]) of one link: cell / sqrt(2 SNR),
    cell = c/B and 1/CPI, the measurement-noise rule, floored at 1e-3."""
    snr_lin = max(10.0 ** ((snr_db or 0.0) / 10.0), _MIN_SNR_LIN)
    root = math.sqrt(2.0 * snr_lin)
    return (
        max(consts["bistatic_range_resolution_m"] / root, _MIN_TRACK_SIGMA),
        max(consts["doppler_resolution_hz"] / root, _MIN_TRACK_SIGMA),
    )


def inflated_sigmas(
    snr_db: Optional[float],
    consts: dict,
    r_inflation: float = 1.0,
    sigma_range_m: Optional[float] = None,
    sigma_doppler_hz: Optional[float] = None,
) -> tuple[float, float]:
    """The (range, Doppler) sigmas the tracker uses: explicit ones when given,
    else measurement_sigmas(snr_db); R = r_inflation x their squares."""
    sigma_r, sigma_f = measurement_sigmas(snr_db, consts)
    if sigma_range_m is not None:
        sigma_r = float(sigma_range_m)
    if sigma_doppler_hz is not None:
        sigma_f = float(sigma_doppler_hz)
    if r_inflation != 1.0:
        root = math.sqrt(r_inflation)
        sigma_r, sigma_f = sigma_r * root, sigma_f * root
    return sigma_r, sigma_f


def cv_predict(
    x: np.ndarray, P: np.ndarray, dt: float, accel_sigma: float
) -> tuple[np.ndarray, np.ndarray]:
    """Constant-velocity prediction over ``dt`` with discrete white noise
    acceleration (piecewise constant over the step, std ``accel_sigma``):
    Q = sigma_a^2 [[dt^4/4 I, dt^3/2 I], [dt^3/2 I, dt^2 I]]."""
    eye = np.eye(3)
    F = np.eye(6)
    F[:3, 3:] = dt * eye
    q = accel_sigma * accel_sigma
    Q = np.zeros((6, 6))
    Q[:3, :3] = q * dt**4 / 4.0 * eye
    Q[:3, 3:] = Q[3:, :3] = q * dt**3 / 2.0 * eye
    Q[3:, 3:] = q * dt * dt * eye
    return F @ x, F @ P @ F.T + Q


def _singer_g(x: float) -> tuple[float, float]:
    """g1(x) = (x - 1 + e^-x) / x^2 and g2(x) = 2/(3x) - 1/x^2 + 2 (1 - (1 + x)
    e^-x) / x^4 of singer_q; below x = 0.5 by their Taylor series
    g1 = sum_{k>=2} (-x)^(k-2) / k!, g2 = sum_{k>=4} 2 (k-1) (-x)^(k-4) / k!
    (the closed forms cancel there). g1(0) = 1/2, g2(0) = 1/4."""
    if x < 0.5:
        g1 = sum((-x) ** (k - 2) / math.factorial(k) for k in range(2, 26))
        g2 = sum(2.0 * (k - 1) * (-x) ** (k - 4) / math.factorial(k) for k in range(4, 28))
        return g1, g2
    e = math.exp(-x)
    return (
        (x - 1.0 + e) / (x * x),
        2.0 / (3.0 * x) - 1.0 / (x * x) + 2.0 * (1.0 - (1.0 + x) * e) / x**4,
    )


def singer_q(dt: float, accel_sigma: float, tau_s: float) -> np.ndarray:
    """Process noise of the 6-D CV state under a Singer acceleration
    (process_model "singer"): the covariance of the position / velocity
    increments over T = ``dt`` driven by a stationary first-order
    Gauss-Markov acceleration per axis (std ``accel_sigma``, autocorrelation
    sigma^2 e^(-|t| / tau)), with x = T / tau:

        Q_pp = sigma^2 T^4 g2(x),  Q_pv = sigma^2 T^3 g1(x),  Q_vv = 2 sigma^2 T^2 g1(x).

    tau >> T gives cv_predict's DWNA Q (g1 -> 1/2, g2 -> 1/4); tau << T the
    continuous white-noise acceleration Q with spectral density 2 sigma^2 tau.
    No acceleration state: the step-to-step correlation of the acceleration
    is not carried (documented approximation)."""
    q = accel_sigma * accel_sigma
    g1, g2 = _singer_g(abs(dt) / tau_s)
    eye = np.eye(3)
    Q = np.zeros((6, 6))
    Q[:3, :3] = q * dt**4 * g2 * eye
    Q[:3, 3:] = Q[3:, :3] = q * dt**3 * g1 * eye
    Q[3:, 3:] = 2.0 * q * dt * dt * g1 * eye
    return Q


def predict_state(
    x: np.ndarray, P: np.ndarray, dt: float, tracking: TrackingOptions
) -> tuple[np.ndarray, np.ndarray]:
    """The track's prediction over ``dt`` under tracking.process_model
    (dwna: cv_predict, the v0.1.16 step)."""
    if tracking.process_model == "dwna":
        return cv_predict(x, P, dt, tracking.process_accel_sigma_m_s2)
    F = np.eye(6)
    F[:3, 3:] = dt * np.eye(3)
    Q = singer_q(dt, tracking.process_accel_sigma_m_s2, tracking.singer_tau_s)
    return F @ x, F @ P @ F.T + Q


def _safe_unit(v: np.ndarray) -> tuple[np.ndarray, float]:
    n = float(np.linalg.norm(v))
    return (v / n, n) if n > 1e-9 else (np.zeros(3), n)


def range_model(
    x: np.ndarray, tx_pos: Sequence[float], rx_pos: Sequence[float]
) -> tuple[float, np.ndarray]:
    """h_R = |p - t| + |p - s| and its Jacobian [u(p - t) + u(p - s), 0]."""
    p = x[:3]
    u_t, n_t = _safe_unit(p - np.asarray(tx_pos, dtype=float))
    u_s, n_s = _safe_unit(p - np.asarray(rx_pos, dtype=float))
    H = np.zeros(6)
    H[:3] = u_t + u_s
    return n_t + n_s, H


def doppler_model(
    x: np.ndarray,
    tx: tuple[Sequence[float], Sequence[float]],
    rx: tuple[Sequence[float], Sequence[float]],
    wavelength_m: float,
) -> tuple[float, np.ndarray]:
    """h_f = (v_t . k_ts - v_s . k_sr + v . (k_sr - k_ts)) / lambda (positive =
    closing, the solve_doppler_velocity row model) and its Jacobian:
    dh/dp = [(I - k_ts k_ts^T)(v_t - v)/|p - t| + (I - k_sr k_sr^T)(v_s - v)/|s - p|] / lambda,
    dh/dv = (k_sr - k_ts) / lambda."""
    p, v = x[:3], x[3:]
    t, v_t = np.asarray(tx[0], dtype=float), np.asarray(tx[1], dtype=float)
    s, v_s = np.asarray(rx[0], dtype=float), np.asarray(rx[1], dtype=float)
    k_ts, r_t = _safe_unit(p - t)
    k_sr, r_s = _safe_unit(s - p)
    h = (float(v_t @ k_ts) - float(v_s @ k_sr) + float(v @ (k_sr - k_ts))) / wavelength_m
    eye = np.eye(3)
    dp = np.zeros(3)
    if r_t > 1e-9:
        dp += (eye - np.outer(k_ts, k_ts)) @ (v_t - v) / r_t
    if r_s > 1e-9:
        dp += (eye - np.outer(k_sr, k_sr)) @ (v_s - v) / r_s
    H = np.zeros(6)
    H[:3] = dp / wavelength_m
    H[3:] = (k_sr - k_ts) / wavelength_m
    return h, H


def measurement_model(
    m: TrackMeasurement, x: np.ndarray, wavelength_m: float
) -> tuple[float, np.ndarray]:
    """(h(x), H) of one scalar measurement."""
    if m.kind == "range":
        return range_model(x, m.tx[0], m.rx[0])
    return doppler_model(x, m.tx, m.rx, wavelength_m)


def _measurement_values(m: TrackMeasurement, X: np.ndarray, wavelength_m: float) -> np.ndarray:
    """h of one scalar measurement at every row of ``X`` (states), the
    vectorized range_model / doppler_model value (UKF sigma points)."""
    p, v = X[:, :3], X[:, 3:]
    t = np.asarray(m.tx[0], dtype=float)
    s = np.asarray(m.rx[0], dtype=float)
    d_t, d_s = p - t, s - p
    n_t = np.linalg.norm(d_t, axis=1)
    n_s = np.linalg.norm(d_s, axis=1)
    if m.kind == "range":
        return n_t + n_s
    k_ts = np.where(n_t[:, None] > 1e-9, d_t / np.maximum(n_t, 1e-300)[:, None], 0.0)
    k_sr = np.where(n_s[:, None] > 1e-9, d_s / np.maximum(n_s, 1e-300)[:, None], 0.0)
    v_t = np.asarray(m.tx[1], dtype=float)
    v_s = np.asarray(m.rx[1], dtype=float)
    return (k_ts @ v_t - k_sr @ v_s + np.sum(v * (k_sr - k_ts), axis=1)) / wavelength_m


def _gated_out(nu: float, S: float, gate_chi2: float) -> bool:
    return not (math.isfinite(nu) and math.isfinite(S) and S > 0.0) or nu * nu / S > gate_chi2


def _scalar_update_nu(
    x: np.ndarray,
    P: np.ndarray,
    z: float,
    h: float,
    H: np.ndarray,
    sigma: float,
    gate_chi2: float,
) -> tuple[np.ndarray, np.ndarray, bool, float, float]:
    """scalar_update plus the innovation nu and its variance S."""
    nu = float(z) - float(h)
    PHt = P @ H
    S = float(H @ PHt) + sigma * sigma
    if _gated_out(nu, S, gate_chi2):
        return x, P, False, nu, S
    K = PHt / S
    A = np.eye(len(x)) - np.outer(K, H)
    P_new = A @ P @ A.T + sigma * sigma * np.outer(K, K)
    return x + K * nu, 0.5 * (P_new + P_new.T), True, nu, S


def scalar_update(
    x: np.ndarray,
    P: np.ndarray,
    z: float,
    h: float,
    H: np.ndarray,
    sigma: float,
    gate_chi2: float,
) -> tuple[np.ndarray, np.ndarray, bool]:
    """One gated scalar EKF update (Joseph form). Rejected (state unchanged)
    when nu^2 / S > gate_chi2, S = H P H^T + sigma^2."""
    x, P, ok, _, _ = _scalar_update_nu(x, P, z, h, H, sigma, gate_chi2)
    return x, P, ok


def _iekf_scalar(
    x: np.ndarray,
    P: np.ndarray,
    m: TrackMeasurement,
    wavelength_m: float,
    gate_chi2: float,
    iterations: int,
) -> tuple[np.ndarray, np.ndarray, bool, float, float]:
    """Iterated EKF scalar update: gate on the prior's innovation (as the
    EKF), then x_{i+1} = x + K_i (z - h(x_i) - H_i (x - x_i)) with H_i, K_i at
    x_i, ``iterations`` linearizations in all (1 = the EKF step); Joseph
    covariance with the last H, K."""
    h, H = measurement_model(m, x, wavelength_m)
    sigma2 = m.sigma * m.sigma
    nu = float(m.value) - float(h)
    PHt = P @ H
    S = float(H @ PHt) + sigma2
    if _gated_out(nu, S, gate_chi2):
        return x, P, False, nu, S
    K = PHt / S
    xi = x + K * nu
    for _ in range(iterations - 1):
        hi, Hi = measurement_model(m, xi, wavelength_m)
        PHt_i = P @ Hi
        S_i = float(Hi @ PHt_i) + sigma2
        if not (math.isfinite(S_i) and S_i > 0.0):
            break
        K, H = PHt_i / S_i, Hi
        xi = x + K * (float(m.value) - float(hi) - float(Hi @ (x - xi)))
    A = np.eye(len(x)) - np.outer(K, H)
    P_new = A @ P @ A.T + sigma2 * np.outer(K, K)
    return xi, 0.5 * (P_new + P_new.T), True, nu, S


def _sqrt_psd(M: np.ndarray) -> np.ndarray:
    """A square root L L^T = M (Cholesky; eigen-decomposition with negative
    eigenvalues clipped when M is not numerically positive definite)."""
    try:
        return np.linalg.cholesky(M)
    except np.linalg.LinAlgError:
        w, V = np.linalg.eigh(0.5 * (M + M.T))
        return V * np.sqrt(np.clip(w, 0.0, None))


def _ukf_scalar(
    x: np.ndarray,
    P: np.ndarray,
    m: TrackMeasurement,
    wavelength_m: float,
    gate_chi2: float,
) -> tuple[np.ndarray, np.ndarray, bool, float, float]:
    """Unscented scalar update: 2n + 1 sigma points x, x +- columns of
    sqrt((n + lambda) P), lambda = alpha^2 (n + kappa) - n (UKF_ALPHA /
    UKF_BETA / UKF_KAPPA); z_hat, S = sum Wc (z_i - z_hat)^2 + sigma^2 and
    the cross covariance C give K = C / S, P - S K K^T. Gated on
    nu^2 / S like the EKF step."""
    n = len(x)
    lam = UKF_ALPHA * UKF_ALPHA * (n + UKF_KAPPA) - n
    c = n + lam
    L = _sqrt_psd(c * P)
    X = np.vstack([x, x + L.T, x - L.T])
    Z = _measurement_values(m, X, wavelength_m)
    wm = np.full(2 * n + 1, 1.0 / (2.0 * c))
    wc = wm.copy()
    wm[0] = lam / c
    wc[0] = lam / c + (1.0 - UKF_ALPHA * UKF_ALPHA + UKF_BETA)
    z_hat = float(wm @ Z)
    dz = Z - z_hat
    S = float(wc @ (dz * dz)) + m.sigma * m.sigma
    nu = float(m.value) - z_hat
    if _gated_out(nu, S, gate_chi2):
        return x, P, False, nu, S
    C = (wc * dz) @ (X - x)
    K = C / S
    P_new = P - S * np.outer(K, K)
    return x + K * nu, 0.5 * (P_new + P_new.T), True, nu, S


def filter_scalar(
    x: np.ndarray,
    P: np.ndarray,
    m: TrackMeasurement,
    wavelength_m: float,
    gate_chi2: float,
    tracking: Optional[TrackingOptions] = None,
) -> tuple[np.ndarray, np.ndarray, bool, float, float]:
    """One gated scalar update under tracking.filter ((x, P, accepted, nu,
    S)); None / "ekf" is the v0.1.16 EKF step."""
    kind = "ekf" if tracking is None else tracking.filter
    if kind == "ukf":
        return _ukf_scalar(x, P, m, wavelength_m, gate_chi2)
    if kind == "iekf" and tracking is not None and tracking.iekf_iterations > 1:
        return _iekf_scalar(x, P, m, wavelength_m, gate_chi2, tracking.iekf_iterations)
    h, H = measurement_model(m, x, wavelength_m)
    return _scalar_update_nu(x, P, m.value, h, H, m.sigma, gate_chi2)


def track_measurements(
    reports: list[SensingLinkReport],
    target_id: str,
    nodes: Nodes,
    consts: dict,
    *,
    r_inflation: float = 1.0,
    sigma_of: Optional[dict[str, tuple[float, float]]] = None,
) -> list[TrackMeasurement]:
    """The target's detected direct links, highest SNR first, as scalars: the
    range sum, then the Doppler (when the echo has one). No geometry dedup:
    two links of one ellipsoid are independent receiver draws. Sigmas:
    ``sigma_of`` ("tx>rx" -> final (range, Doppler) sigmas) where given, else
    measurement_sigmas(snr_db) x sqrt(r_inflation)."""
    links = sorted(
        (
            r for r in reports
            if r.target_id == target_id and r.detected and not r.multipath
            and r.measured_range_m is not None
        ),
        key=lambda r: (-(r.snr_db or 0.0), r.tx_id, r.rx_id),
    )
    out: list[TrackMeasurement] = []
    for r in links:
        name = f"{r.tx_id}>{r.rx_id}"
        if sigma_of is not None and name in sigma_of:
            sigma_r, sigma_f = sigma_of[name]
        else:
            sigma_r, sigma_f = inflated_sigmas(r.snr_db, consts, r_inflation)
        tx, rx = nodes[r.tx_id], nodes[r.rx_id]
        out.append(TrackMeasurement("range", float(r.measured_range_m), sigma_r, tx, rx, name))  # type: ignore[arg-type]
        if r.measured_doppler_hz is not None:
            out.append(
                TrackMeasurement("doppler", float(r.measured_doppler_hz), sigma_f, tx, rx, name)
            )
    return out


def _link_ids(link: str) -> tuple[str, str]:
    tx_id, _, rx_id = link.partition(">")
    return tx_id, rx_id


def ekf_update(
    x: np.ndarray,
    P: np.ndarray,
    measurements: list[TrackMeasurement],
    wavelength_m: float,
    gate_chi2: float,
    *,
    tracking: Optional[TrackingOptions] = None,
    record: Optional[list[TrackInnovation]] = None,
    beta: Optional[float] = None,
) -> tuple[np.ndarray, np.ndarray, int, int]:
    """Sequential gated scalar updates: (x, P, accepted, gated). ``tracking``
    picks the filter (None: EKF); ``record`` collects one TrackInnovation
    per accepted scalar (``beta``: its JPDA weight)."""
    accepted = gated = 0
    for m in measurements:
        x, P, ok, nu, S = filter_scalar(x, P, m, wavelength_m, gate_chi2, tracking)
        if ok:
            accepted += 1
            if record is not None:
                tx_id, rx_id = _link_ids(m.link)
                record.append(TrackInnovation(
                    kind=m.kind, tx_id=tx_id, rx_id=rx_id, nu=nu, s=S, beta=beta,  # type: ignore[arg-type]
                ))
        else:
            gated += 1
    return x, P, accepted, gated


# One link's hypotheses for a track: (beta, the measurement's scalars; [] =
# no measurement), the betas summing to 1.
Hypotheses = list[tuple[float, list[TrackMeasurement]]]


def mixture_update(
    x: np.ndarray,
    P: np.ndarray,
    hypotheses: Hypotheses,
    wavelength_m: float,
    gate_chi2: float,
    tracking: Optional[TrackingOptions] = None,
    record: Optional[list[TrackInnovation]] = None,
) -> tuple[np.ndarray, np.ndarray, int, int]:
    """One link's update over its association hypotheses: a single certain
    hypothesis is the plain sequential update (nn / gnn, or jpda with
    beta = 1); else every hypothesis is updated and the Gaussian mixture is
    moment-matched, x = sum b_i x_i, P = sum b_i (P_i + (x_i - x)(x_i - x)^T)
    (jpda). Counts: the most probable hypothesis's; innovations: every
    hypothesis's, with its beta."""
    if len(hypotheses) == 1 and hypotheses[0][0] == 1.0:
        return ekf_update(
            x, P, hypotheses[0][1], wavelength_m, gate_chi2, tracking=tracking, record=record
        )
    outs = []
    for beta, meas in hypotheses:
        rec: Optional[list[TrackInnovation]] = [] if record is not None else None
        xi, Pi, acc, gat = ekf_update(
            x, P, meas, wavelength_m, gate_chi2, tracking=tracking, record=rec, beta=beta
        )
        outs.append((beta, xi, Pi, acc, gat, rec))
    x_mix = np.zeros_like(x)
    for b, xi, *_ in outs:
        x_mix = x_mix + b * xi
    P_mix = np.zeros_like(P)
    for b, xi, Pi, *_ in outs:
        d = xi - x_mix
        P_mix = P_mix + b * (Pi + np.outer(d, d))
    best = max(outs, key=lambda o: o[0])
    if record is not None:
        for o in outs:
            record.extend(o[5] or [])
    return x_mix, 0.5 * (P_mix + P_mix.T), best[3], best[4]


def chi2_3dof_gate(gate_1dof: float) -> float:
    """The chi-square (3 dof) value whose tail probability equals that of a
    1-dof ``gate_1dof`` (16 -> 22.06, both 6.3e-5). Tails: 1 dof erfc(z),
    3 dof erfc(z) + sqrt(2x/pi) e^-x/2, z = sqrt(x/2)."""

    def log_tail(x: float, three: bool) -> float:
        z = math.sqrt(x / 2.0)
        extra = math.sqrt(2.0 * x / math.pi) if three else 0.0
        if z < 25.0:
            return math.log(math.erfc(z) + extra * math.exp(-z * z))
        # erfc(z) ~ e^-z^2 / (z sqrt(pi)): keeps the log finite past underflow.
        return -z * z + math.log(1.0 / (z * math.sqrt(math.pi)) + extra)

    target = log_tail(gate_1dof, False)
    lo, hi = gate_1dof, 2.0 * gate_1dof + 10.0
    while log_tail(hi, True) > target:
        lo, hi = hi, 2.0 * hi
    for _ in range(100):
        mid = 0.5 * (lo + hi)
        if log_tail(mid, True) > target:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def init_track(
    est: TargetEstimate,
    reports: list[SensingLinkReport],
    consts: dict,
    time_s: float,
    *,
    r_inflation: float = 1.0,
    sigma_of: Optional[dict[str, tuple[float, float]]] = None,
    vel_var: Optional[Sequence[float]] = None,
) -> TargetTrack:
    """A track from an ok fusion: x0 = [position_est, velocity_est or 0],
    P0 = diag(max(GDOP^2 sigma_R^2 / 3, 0.25) per position axis (100 m^2
    without a GDOP), 25 (m/s)^2 per velocity axis with a Doppler velocity,
    400 without), sigma_R^2 = the mean range-sum variance of links_used
    (the tracker's R: ``sigma_of`` / r_inflation as in track_measurements).
    ``vel_var`` (a truth-free start with a Doppler velocity): the three
    velocity variances instead of the 25 / 400 rule."""
    used = set(est.links_used)
    variances = []
    for r in reports:
        name = f"{r.tx_id}>{r.rx_id}"
        if r.target_id != est.target_id or name not in used:
            continue
        if sigma_of is not None and name in sigma_of:
            variances.append(sigma_of[name][0] ** 2)
            continue
        var = measurement_sigmas(r.snr_db, consts)[0] ** 2
        variances.append(var if r_inflation == 1.0 else var * r_inflation)
    pos_var = 100.0
    if est.gdop is not None and variances:
        pos_var = max(est.gdop**2 * (sum(variances) / len(variances)) / 3.0, 0.25)
    if vel_var is None or est.velocity_est is None:
        vel_diag = [25.0 if est.velocity_est is not None else 400.0] * 3
    else:
        vel_diag = [float(v) for v in vel_var]
    x0 = np.array(
        [*est.position_est, *(est.velocity_est or [0.0, 0.0, 0.0])],  # type: ignore[misc]
        dtype=float,
    )
    return TargetTrack(x0, np.diag([pos_var] * 3 + vel_diag), time_s)


def covariance_upper(P: np.ndarray) -> list[float]:
    """TargetEstimate.track_covariance: the 21 upper-triangle entries of the
    6x6 P, row-major (P00, P01, ..., P05, P11, ..., P55)."""
    return [float(P[i, j]) for i in range(6) for j in range(i, 6)]


def covariance_from_upper(values: Sequence[float]) -> np.ndarray:
    """The symmetric 6x6 P of covariance_upper's 21 entries."""
    P = np.zeros((6, 6))
    k = 0
    for i in range(6):
        for j in range(i, 6):
            P[i, j] = P[j, i] = float(values[k])
            k += 1
    return P


def nees(
    x: np.ndarray, P: np.ndarray, position_true: Sequence[float], velocity_true: Sequence[float]
) -> tuple[Optional[float], Optional[float]]:
    """(NEES of the 6-D state, NEES of the position): e^T P^-1 e with
    e = estimate - truth (evaluation only); None when P is singular."""
    e = np.asarray(x, dtype=float) - np.array([*position_true, *velocity_true], dtype=float)
    out: list[Optional[float]] = []
    for n in (6, 3):
        try:
            value = float(e[:n] @ np.linalg.solve(P[:n, :n], e[:n]))
        except np.linalg.LinAlgError:
            value = math.nan
        out.append(value if math.isfinite(value) else None)
    return out[0], out[1]


# ------------------------------------------------------------- association
#
# Truth-free measurement-to-track association (tracking.association nn /
# gnn / jpda, #26). Per link (one TX -> RX map), every live track's
# prediction is gated against the link's measurements on the joint (range
# sum, Doppler) innovation; assignments never cross links (a track takes at
# most one measurement per link, a measurement at most one track).


@dataclass(frozen=True)
class Observation:
    """One unlabelled measurement of a frame. ``sigma_*``: the final sigmas
    (r_inflation applied). ``origin`` (evaluation: target id,
    "multipath:<id>", None) is never read by the association."""

    index: int
    tx_id: str
    rx_id: str
    range_sum_m: float
    doppler_hz: Optional[float]
    snr_db: Optional[float]
    sigma_range_m: float
    sigma_doppler_hz: float
    source_index: Optional[int] = None
    origin: Optional[str] = None

    @property
    def link(self) -> str:
        return f"{self.tx_id}>{self.rx_id}"


def origin_label(target_id: str, multipath: bool) -> str:
    """Observation.origin of a target's echo (evaluation)."""
    return f"multipath:{target_id}" if multipath else target_id


def frame_observations(
    links: list[SensingLinkReport],
    detections: Optional[list[SensingDetection]],
    consts: dict,
    tracking: TrackingOptions,
    origins: Optional[dict[int, str]] = None,
    peaks: Optional[list[int]] = None,
) -> list[Observation]:
    """The frame's unlabelled measurements: the CFAR detections (``peaks``:
    only these indices, SignalDetector.peak_indices; SNR = snr_est_db), or
    in threshold mode every detected link report with its
    measured range sum / Doppler (SNR = its snr_db, which is the true SNR
    there). Origins come from the oracle labels (evaluation only): CFAR
    ``origins`` (SignalDetector.gate_origins: every detection inside a
    report's oracle gate), else the detection a report matched
    (detection_index, direct reports first); a threshold report's own target
    / multipath flag."""
    r_inf = tracking.r_inflation
    out: list[Observation] = []
    if detections is not None:
        origin: dict[int, str] = dict(origins) if origins is not None else {}
        for direct_pass in (True, False):
            for r in links if origins is None else ():
                if (
                    r.detected and r.detection_index is not None
                    and r.multipath != direct_pass and r.detection_index not in origin
                ):
                    origin[r.detection_index] = origin_label(r.target_id, r.multipath)
        for i in range(len(detections)) if peaks is None else peaks:
            d = detections[i]
            sigma_r, sigma_f = inflated_sigmas(d.snr_est_db, consts, r_inf)
            out.append(Observation(
                len(out), d.tx_id, d.rx_id, float(d.range_sum_m), float(d.doppler_hz),
                d.snr_est_db, sigma_r, sigma_f, source_index=i, origin=origin.get(i),
            ))
        return out
    for j, r in enumerate(links):
        if not r.detected or r.measured_range_m is None:
            continue
        sigma_r, sigma_f = inflated_sigmas(r.snr_db, consts, r_inf)
        out.append(Observation(
            len(out), r.tx_id, r.rx_id, float(r.measured_range_m),
            None if r.measured_doppler_hz is None else float(r.measured_doppler_hz),
            r.snr_db, sigma_r, sigma_f, source_index=j,
            origin=origin_label(r.target_id, r.multipath),
        ))
    return out


def observation_measurements(o: Observation, nodes: Nodes) -> list[TrackMeasurement]:
    """The observation's scalars for the update: range sum, then Doppler."""
    tx, rx = nodes[o.tx_id], nodes[o.rx_id]
    out = [TrackMeasurement("range", float(o.range_sum_m), o.sigma_range_m, tx, rx, o.link)]
    if o.doppler_hz is not None:
        out.append(
            TrackMeasurement("doppler", float(o.doppler_hz), o.sigma_doppler_hz, tx, rx, o.link)
        )
    return out


def gate_statistic(
    x: np.ndarray,
    P: np.ndarray,
    o: Observation,
    nodes: Nodes,
    wavelength_m: float,
    components: Sequence[str],
) -> Optional[tuple[float, float]]:
    """(d^2, log N(nu; 0, S)) of ``o`` against the prediction (x, P) on the
    chosen innovation components (a measurement without Doppler uses its
    range alone): nu = z - h(x), S = H P H^T + diag(sigma^2). None when no
    component applies or S is singular."""
    tx, rx = nodes[o.tx_id], nodes[o.rx_id]
    nu: list[float] = []
    rows: list[np.ndarray] = []
    var: list[float] = []
    if "range" in components:
        h, H = range_model(x, tx[0], rx[0])
        nu.append(float(o.range_sum_m) - h)
        rows.append(H)
        var.append(o.sigma_range_m * o.sigma_range_m)
    if "doppler" in components and o.doppler_hz is not None:
        h, H = doppler_model(x, tx, rx, wavelength_m)
        nu.append(float(o.doppler_hz) - h)
        rows.append(H)
        var.append(o.sigma_doppler_hz * o.sigma_doppler_hz)
    if not nu:
        return None
    Hm = np.array(rows)
    S = Hm @ P @ Hm.T + np.diag(var)
    v = np.array(nu)
    try:
        d2 = float(v @ np.linalg.solve(S, v))
        sign, logdet = np.linalg.slogdet(S)
    except np.linalg.LinAlgError:
        return None
    if not (math.isfinite(d2) and sign > 0):
        return None
    return d2, -0.5 * (d2 + float(logdet) + len(nu) * math.log(2.0 * math.pi))


GateStats = dict[tuple[int, int], tuple[float, float]]


def row_dof(o: Observation, components: Sequence[str]) -> int:
    """Innovation components of ``o`` gate_statistic uses (a measurement
    without Doppler has no Doppler component)."""
    return int("range" in components) + int("doppler" in components and o.doppler_hz is not None)


@lru_cache(maxsize=256)
def gate_for_dof(gate_chi2: float, n_components: int, dof: int) -> float:
    """The d^2 gate of a row with ``dof`` components: the chi-square value
    of the same tail probability as ``gate_chi2`` at ``n_components`` dof
    (``gate_chi2`` itself when they agree, so full rows keep it exactly)."""
    if dof == n_components or dof < 1:
        return gate_chi2
    from scipy.stats import chi2

    return float(chi2.isf(chi2.sf(gate_chi2, n_components), dof))


def _equivalent_d2(d2: float, dof: int, to_dof: int) -> float:
    """d^2 of ``dof`` components mapped to ``to_dof`` at the same tail
    probability (nn / gnn compare rows of different dof on one scale)."""
    if dof == to_dof:
        return d2
    from scipy.stats import chi2

    return float(chi2.isf(chi2.sf(d2, dof), to_dof))


def nn_pairs(stats: GateStats) -> list[tuple[int, int]]:
    """Greedy nearest neighbour: gated (track, measurement) pairs in
    ascending d^2 (ties: track, then measurement order), each side once."""
    used_t: set[int] = set()
    used_o: set[int] = set()
    out = []
    for (t, o), _ in sorted(stats.items(), key=lambda kv: (kv[1][0], kv[0][0], kv[0][1])):
        if t not in used_t and o not in used_o:
            used_t.add(t)
            used_o.add(o)
            out.append((t, o))
    return sorted(out)


def gnn_pairs(stats: GateStats, n_tracks: int, n_obs: int) -> list[tuple[int, int]]:
    """Global nearest neighbour: the maximum-cardinality assignment within
    the gate with the least total d^2 (scipy linear_sum_assignment over the
    gated d^2, non-gated pairs priced above any feasible total)."""
    from scipy.optimize import linear_sum_assignment

    big = 1.0 + 2.0 * sum(s[0] for s in stats.values())
    cost = np.full((n_tracks, n_obs), big)
    for (t, o), (d2, _) in stats.items():
        cost[t, o] = d2
    rows, cols = linear_sum_assignment(cost)
    return sorted((int(t), int(o)) for t, o in zip(rows, cols) if (int(t), int(o)) in stats)


def gate_clusters(stats: GateStats) -> list[tuple[list[int], list[int]]]:
    """Connected components of the gate graph (tracks <-> measurements):
    (track indices, measurement indices), each sorted."""
    parent: dict[tuple[str, int], tuple[str, int]] = {}

    def find(a: tuple[str, int]) -> tuple[str, int]:
        while parent.setdefault(a, a) != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for t, o in stats:
        ra, rb = find(("t", t)), find(("o", o))
        if ra != rb:
            parent[rb] = ra
    groups: dict[tuple[str, int], tuple[set[int], set[int]]] = {}
    for t, o in stats:
        ts, os_ = groups.setdefault(find(("t", t)), (set(), set()))
        ts.add(t)
        os_.add(o)
    return sorted((sorted(ts), sorted(os_)) for ts, os_ in groups.values())


def jpda_betas(
    stats: GateStats, tracks: list[int]
) -> Optional[tuple[dict[tuple[int, int], float], dict[int, float]]]:
    """Single-scan JPDA weights of one gate cluster: joint events give each
    track at most one gated measurement and each measurement at most one
    track; only the events of maximum cardinality count (P_D = 1 inside the
    gate, so the clutter density cancels), weighted by the product of their
    Gaussian likelihoods. Returns beta per (track, measurement) and beta of
    "no measurement" per track; None past MAX_JPDA_EVENTS events."""
    gated: dict[int, list[int]] = defaultdict(list)
    for t, o in sorted(stats):
        gated[t].append(o)
    events: list[tuple[int, float, list[tuple[int, int]]]] = []

    def walk(i: int, used: frozenset, pairs: list, loglik: float) -> bool:
        if len(events) > MAX_JPDA_EVENTS:
            return False
        if i == len(tracks):
            events.append((len(pairs), loglik, list(pairs)))
            return True
        t = tracks[i]
        for o in gated[t]:
            if o not in used:
                pairs.append((t, o))
                if not walk(i + 1, used | {o}, pairs, loglik + stats[(t, o)][1]):
                    return False
                pairs.pop()
        return walk(i + 1, used, pairs, loglik)

    if not walk(0, frozenset(), [], 0.0):
        return None
    top = max(e[0] for e in events)
    best = [e for e in events if e[0] == top]
    peak = max(e[1] for e in best)
    weights = [math.exp(e[1] - peak) for e in best]
    total = sum(weights)
    beta: dict[tuple[int, int], float] = defaultdict(float)
    beta0: dict[int, float] = {t: 0.0 for t in tracks}
    for w, (_, _, pairs) in zip(weights, best):
        taken = {t for t, _ in pairs}
        for pair in pairs:
            beta[pair] += w / total
        for t in tracks:
            if t not in taken:
                beta0[t] += w / total
    return dict(beta), beta0


# Per track key: "tx>rx" -> [(beta, measurement index or None = no measurement)].
LinkHypotheses = dict[str, list[tuple[float, Optional[int]]]]


def _link_gate_stats(
    predictions: list[tuple[str, np.ndarray, np.ndarray]],
    obs: list[Observation],
    nodes: Nodes,
    wavelength_m: float,
    gate_chi2: float,
    components: Sequence[str],
) -> GateStats:
    """One link's gated (track, measurement) statistics. Each row is gated
    at gate_chi2's tail probability for its own dof. When the link mixes
    rows with and without Doppler, d^2 is mapped to the largest dof at the
    same tail probability (nn / gnn) and the likelihood is taken on the
    components every row carries (jpda), so no row is compared in another
    measurement space."""
    n_comp = len(components)
    dofs = [row_dof(o, components) for o in obs]
    raw: dict[tuple[int, int], tuple[float, float]] = {}
    for t, (_, x, P) in enumerate(predictions):
        for k, o in enumerate(obs):
            g = gate_statistic(x, P, o, nodes, wavelength_m, components)
            if g is not None and g[0] <= gate_for_dof(gate_chi2, n_comp, dofs[k]):
                raw[(t, k)] = g
    present = {dofs[k] for _, k in raw}
    if len(present) <= 1:
        return raw
    top = max(present)
    common = [c for c in components if c != "doppler"]
    stats: GateStats = {}
    for (t, k), (d2, _) in raw.items():
        _, x, P = predictions[t]
        marginal = gate_statistic(x, P, obs[k], nodes, wavelength_m, common)
        loglik = marginal[1] if marginal is not None else -math.inf
        stats[(t, k)] = (_equivalent_d2(d2, dofs[k], top), loglik)
    return stats


def associate(
    method: str,
    predictions: list[tuple[str, np.ndarray, np.ndarray]],
    observations: list[Observation],
    nodes: Nodes,
    wavelength_m: float,
    gate_chi2: float,
    components: Sequence[str],
) -> tuple[dict[str, LinkHypotheses], set[int], list[str]]:
    """Per link: gate every (track, measurement) pair on d^2 <= gate_chi2,
    then nn / gnn pairs (beta 1) or jpda weights per gate cluster.
    ``predictions``: (track key, x, P). Returns per key its link hypotheses,
    the indices of every measurement inside some track's gate, and warnings
    (a JPDA cluster past MAX_JPDA_EVENTS uses the gnn pairs)."""
    out: dict[str, LinkHypotheses] = {key: {} for key, _, _ in predictions}
    gated: set[int] = set()
    warnings: list[str] = []
    by_link: dict[tuple[str, str], list[Observation]] = defaultdict(list)
    for o in observations:
        by_link[(o.tx_id, o.rx_id)].append(o)
    for (tx_id, rx_id), obs in by_link.items():
        if tx_id not in nodes or rx_id not in nodes:
            continue
        name = f"{tx_id}>{rx_id}"
        stats = _link_gate_stats(predictions, obs, nodes, wavelength_m, gate_chi2, components)
        if not stats:
            continue
        gated |= {obs[k].index for _, k in stats}
        if method == "nn":
            pairs = nn_pairs(stats)
        elif method == "gnn":
            pairs = gnn_pairs(stats, len(predictions), len(obs))
        else:
            pairs = []
            for tracks, members in gate_clusters(stats):
                sub = {(t, k): stats[(t, k)] for t in tracks for k in members if (t, k) in stats}
                weights = jpda_betas(sub, tracks)
                if weights is None:
                    warnings.append(
                        f"association: a JPDA cluster on {name} exceeds {MAX_JPDA_EVENTS} "
                        "joint events; that cluster used the GNN assignment"
                    )
                    pairs += gnn_pairs(sub, len(predictions), len(obs))
                    continue
                beta, beta0 = weights
                for t in tracks:
                    hyps: list[tuple[float, Optional[int]]] = [
                        (beta[(t, k)], obs[k].index)
                        for k in members if beta.get((t, k), 0.0) > 0.0
                    ]
                    if beta0[t] > 0.0:
                        hyps.append((beta0[t], None))
                    if any(i is not None for _, i in hyps):
                        out[predictions[t][0]][name] = hyps
        for t, k in pairs:
            out[predictions[t][0]][name] = [(1.0, obs[k].index)]
    return out, gated, warnings


@dataclass(frozen=True)
class TruthTarget:
    """A target's truth in one frame (evaluation): the fields estimate_target
    reads from a ResolvedSensingTarget."""

    actor_id: str
    center: Sequence[float]
    velocity_m_s: Sequence[float]


def _with_truth(est: TargetEstimate, truth: Optional[Any]) -> TargetEstimate:
    """``est`` scored against ``truth`` (a started track's label is known
    only after its fusion)."""
    if truth is None:
        return est
    p_true = [float(c) for c in truth.center]
    v_true = [float(c) for c in truth.velocity_m_s]
    update: dict = {"position_true": p_true, "velocity_true": v_true}
    if est.position_est is not None:
        update["position_error_m"] = math.dist(est.position_est, p_true)
    if est.velocity_est is not None:
        update["velocity_error_m_s"] = math.dist(est.velocity_est, v_true)
    return est.model_copy(update=update)


def _track_number(key: str) -> int:
    """n of a non-oracle track key "track_<n>" (its start order)."""
    return int(key.rsplit("_", 1)[1])


def _strongest_first(o: Observation) -> tuple[float, int]:
    """Sort key: higher SNR first (None last), then the earlier index."""
    return (-(o.snr_db if o.snr_db is not None else -math.inf), o.index)


@dataclass(frozen=True)
class _NodeRef:
    """A TX / RX of a replay tracker (summary ids only)."""

    id: str


def _diagnostic_fields(
    track: TargetTrack, est: TargetEstimate, innovations: list[TrackInnovation]
) -> dict:
    """tracking.diagnostics fields of one frame's track (#27): covariance,
    the accepted innovations, NIS = sum beta nu^2 / s with dof = the
    distinct (kind, link) scalars, and NEES against the truth."""
    nis: Optional[float] = None
    dof: Optional[int] = None
    if innovations:
        nis = float(sum(
            (1.0 if i.beta is None else i.beta) * i.nu * i.nu / i.s for i in innovations
        ))
        dof = len({(i.kind, i.tx_id, i.rx_id) for i in innovations})
    nees6, nees3 = nees(track.x, track.P, est.position_true, est.velocity_true)
    return {
        "track_covariance": covariance_upper(track.P),
        "track_innovation": list(innovations),
        "track_nis": nis,
        "track_nis_dof": dof,
        "track_nees": nees6,
        "track_nees_pos": nees3,
    }


def _range_fit(
    position: Sequence[float], obs: Sequence[Observation], nodes: Nodes, floor_m: float = 0.0
) -> tuple[float, float, float]:
    """At ``position``: the sum of squared normalized range-sum residuals
    (sigmas floored at ``floor_m``), the largest leverage
    diag(J (J^T J)^-1 J^T) of the sigma-weighted measurements (1 when J is
    rank deficient) and the GDOP sqrt(trace((J^T J)^-1)) of the unweighted
    J (inf when singular)."""
    p = np.asarray(position, dtype=float)
    x = np.concatenate([p, np.zeros(3)])
    res = []
    rows = []
    for o in obs:
        h, H = range_model(x, nodes[o.tx_id][0], nodes[o.rx_id][0])
        res.append((o.range_sum_m - h) / max(o.sigma_range_m, floor_m))
        rows.append(H[:3])
    J = np.array(rows)
    W = J / np.array([max(o.sigma_range_m, floor_m) for o in obs])[:, None]
    try:
        leverage = float(np.max(np.diag(W @ np.linalg.solve(W.T @ W, W.T))))
        gdop = math.sqrt(max(float(np.trace(np.linalg.inv(J.T @ J))), 0.0))
    except np.linalg.LinAlgError:
        leverage, gdop = 1.0, math.inf
    if not math.isfinite(leverage):
        leverage = 1.0
    if not math.isfinite(gdop):
        gdop = math.inf
    return float(np.sum(np.square(res))), leverage, gdop


def _doppler_rows(
    position: Sequence[float], obs: Sequence[Observation], nodes: Nodes, wavelength_m: float
) -> tuple[np.ndarray, np.ndarray]:
    """solve_doppler_velocity's linear model of ``obs`` (each with a
    Doppler) at ``position``: rows B = k_sr - k_ts and y = lambda f_D -
    v_tx . k_ts + v_rx . k_sr (m/s), so B v = y for the true velocity."""
    p = np.asarray(position, dtype=float)
    rows: list[np.ndarray] = []
    rhs: list[float] = []
    for o in obs:
        (t, vt), (s, vs) = nodes[o.tx_id], nodes[o.rx_id]
        k_ts = _unit(p - np.asarray(t, dtype=float))
        k_sr = _unit(np.asarray(s, dtype=float) - p)
        y = wavelength_m * float(o.doppler_hz)  # type: ignore[arg-type]
        y -= float(np.dot(np.asarray(vt, dtype=float), k_ts))
        y += float(np.dot(np.asarray(vs, dtype=float), k_sr))
        rows.append(k_sr - k_ts)
        rhs.append(y)
    return np.array(rows).reshape(len(rows), 3), np.array(rhs)


def _doppler_residuals(
    position: Sequence[float],
    velocity: Sequence[float],
    obs: Sequence[Observation],
    nodes: Nodes,
    wavelength_m: float,
    floor_hz: float,
) -> np.ndarray:
    """Normalized Doppler residuals (y - B v) / (lambda max(sigma_f,
    floor_hz)) of ``obs`` at (``position``, ``velocity``)."""
    B, y = _doppler_rows(position, obs, nodes, wavelength_m)
    sigma = np.array([max(o.sigma_doppler_hz, floor_hz) for o in obs], dtype=float)
    return (y - B @ np.asarray(velocity, dtype=float)) / (wavelength_m * sigma)


def _doppler_outlier(
    position: Sequence[float],
    obs: Sequence[Observation],
    nodes: Nodes,
    wavelength_m: float,
    floor_hz: float,
) -> int:
    """Index of the row of ``obs`` whose removal leaves the smallest
    weighted least-squares Doppler chi-square (sigmas floored at
    ``floor_hz``): the start's most likely Doppler outlier."""
    B, y = _doppler_rows(position, obs, nodes, wavelength_m)
    w = 1.0 / (wavelength_m * np.array([max(o.sigma_doppler_hz, floor_hz) for o in obs]))
    best, best_cost = 0, math.inf
    for i in range(len(obs)):
        keep = np.arange(len(obs)) != i
        Bw, yw = B[keep] * w[keep, None], y[keep] * w[keep]
        v = np.linalg.lstsq(Bw, yw, rcond=None)[0]
        cost = float(np.sum(np.square(yw - Bw @ v)))
        if cost < best_cost:
            best, best_cost = i, cost
    return best


def _velocity_variances(
    position: Sequence[float], obs: Sequence[Observation], nodes: Nodes, wavelength_m: float
) -> Optional[list[float]]:
    """P0 velocity variances of a truth-free start: the diagonal of the
    Doppler least-squares covariance (B^T W B)^-1, W = 1 / (lambda
    sigma_f)^2 at the tracker's sigmas, each >= INIT_MIN_VEL_VAR; None when
    the rows do not span 3-D."""
    if len(obs) < 3:
        return None
    B, _ = _doppler_rows(position, obs, nodes, wavelength_m)
    sigma = wavelength_m * np.array([o.sigma_doppler_hz for o in obs], dtype=float)
    Bw = B / sigma[:, None]
    try:
        cov = np.linalg.inv(Bw.T @ Bw)
    except np.linalg.LinAlgError:
        return None
    diag = np.diag(cov)
    if not np.all(np.isfinite(diag)):
        return None
    return [max(float(v), INIT_MIN_VEL_VAR) for v in diag]


def _ellipsoids_can_meet(combo: Sequence[Observation], nodes: Nodes) -> bool:
    """Necessary condition for one point on every range-sum ellipsoid of
    ``combo`` (a cheap screen before Gauss-Newton): for each pair, by the
    triangle inequality |R_i - R_j| <= min(|t_i - t_j| + |s_i - s_j|,
    |t_i - s_j| + |s_i - t_j|), within 3 (sigma_i + sigma_j)."""
    pts = [
        (np.asarray(nodes[o.tx_id][0], dtype=float), np.asarray(nodes[o.rx_id][0], dtype=float))
        for o in combo
    ]
    for i in range(len(combo)):
        for j in range(i + 1, len(combo)):
            (ti, si), (tj, sj) = pts[i], pts[j]
            reach = min(
                float(np.linalg.norm(ti - tj) + np.linalg.norm(si - sj)),
                float(np.linalg.norm(ti - sj) + np.linalg.norm(si - tj)),
            )
            slack = 3.0 * (combo[i].sigma_range_m + combo[j].sigma_range_m)
            if abs(combo[i].range_sum_m - combo[j].range_sum_m) > reach + slack:
                return False
    return True


def _anchor_roots(combo: Sequence[Observation], nodes: Nodes) -> list[list[float]]:
    """Gauss-Newton roots of a track-start anchor set from the centroid of
    the link midpoints shifted up and down (solve_bistatic_position's first
    two starts: near-coplanar sites put the root and its mirror on either
    side), least cost first, distinct roots only."""
    tx = np.array([nodes[o.tx_id][0] for o in combo], dtype=float)
    rx = np.array([nodes[o.rx_id][0] for o in combo], dtype=float)
    ranges = np.array([o.range_sum_m for o in combo], dtype=float)
    model = _Ellipsoids(tx, rx, ranges)
    center = ((tx + rx) / 2.0).mean(axis=0)
    up = np.array([0.0, 0.0, max(float(np.median(ranges)) / 4.0, 1.0)])
    roots: list[tuple[float, np.ndarray]] = []
    for p0 in (center + up, center - up):
        p, f, _, converged = model.gauss_newton(p0)
        if converged and np.all(np.isfinite(p)) and math.isfinite(f):
            if all(float(np.linalg.norm(p - q)) > ROOT_SEPARATION_M for _, q in roots):
                roots.append((f, p))
    return [[float(c) for c in p] for _, p in sorted(roots, key=lambda r: r[0])]


def _chi2_quantile(prob: float, dof: int) -> float:
    from scipy.stats import chi2

    return float(chi2.ppf(prob, dof))


# ------------------------------------------------------------------ tracker


def _position_std(P: np.ndarray) -> float:
    """sqrt(trace(P_pos)): the 3-D RMS position error the filter expects."""
    return math.sqrt(max(float(np.trace(P[:3, :3])), 0.0))


def _median(values: list[float]) -> Optional[float]:
    return float(statistics.median(values)) if values else None


def _p90(values: list[float]) -> Optional[float]:
    return float(np.percentile(values, 90)) if values else None


def resolve_sensing_rxs(
    txs: list[Device], rxs: list[Device], sensing_rx_ids: Optional[list[str]]
) -> tuple[list[Device], str]:
    """The scenario's bistatic radar receivers among the selected ``rxs`` (scene
    order) and the rule that chose them: "explicit" (``sensing_rx_ids``),
    "colocated" (the rx within COLOCATED_SENSING_RX_M of a selected tx, as
    ISAC roles and coverage pair them) or "all_rx" (none co-located: every
    selected rx, the v0.1.13 behaviour)."""
    if sensing_rx_ids is not None:
        selected = [d.id for d in rxs]
        bad = [i for i in dict.fromkeys(sensing_rx_ids) if i not in selected]
        if bad:
            raise SensingRequestError(
                f"sensing.sensing_rx_ids: {bad} not among the selected rx devices {selected}"
            )
        wanted = set(sensing_rx_ids)
        return [d for d in rxs if d.id in wanted], "explicit"
    colocated = [
        d for d in rxs
        if any(math.dist(d.position, t.position) <= COLOCATED_SENSING_RX_M for t in txs)
    ]
    if colocated:
        return colocated, "colocated"
    return list(rxs), "all_rx"


class SensingTracker:
    """Runs the per-frame sensing solve of a scenario and keeps, per target,
    the last ok estimate (the next frame's Gauss-Newton start) and, with
    tracking enabled, the EKF track. ``rxs`` are the sensing receivers
    (resolve_sensing_rxs); the frame's comm links are not the tracker's."""

    def __init__(
        self,
        backend: RayTracingBackend,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        options: SensingTrackOptions,
        txs: list[Device],
        rxs: list[Device],
        target_ids: list[str],
        sensing_rx_rule: str = "all_rx",
    ):
        self.backend = backend
        self.project_dir = project_dir
        self.scene = scene
        self.library = library
        self.config = config
        self.options = options
        self.txs = txs
        self.rxs = rxs
        self.sensing_rx_rule = sensing_rx_rule
        self.target_ids = target_ids
        selected = [
            d.id for d in scene.devices
            if d.kind == "rx" and (config.rx_ids is None or d.id in config.rx_ids)
        ]
        # Only a narrower receiver set changes the sensing solve's config, so
        # an all-rx run makes exactly the v0.1.13 call.
        sensing_ids = [r.id for r in rxs]
        self._sensing_config = (
            config
            if sensing_ids == selected
            else config.model_copy(update={"rx_ids": sensing_ids})
        )
        # Numerology (#23): the effective cpi_pulses also drives the link Pd
        # Monte Carlo; metadata keeps the request's options as given.
        self.numerology: Optional[Numerology]
        cpi_pulses, self.warnings, self.numerology = effective_cpi_pulses(
            options.waveform, options.cpi_s, options.cpi_pulses,
            "cpi_pulses" in options.model_fields_set, "sensing",
        )
        self._pd_options = (
            options
            if cpi_pulses == options.cpi_pulses
            else options.model_copy(update={"cpi_pulses": cpi_pulses})
        )
        self.consts = detection_constants(config, options)
        self._background: Optional[BackgroundRunner] = (
            BackgroundRunner(
                backend, project_dir, scene, library, self._sensing_config,
                options.background, target_ids,
            )
            if options.background is not None and options.background_enabled()
            else None
        )
        # sensing.direct_path (#25): None while both modes are "keep" (v0.1.16).
        self._direct: Optional[DirectPathModel] = (
            DirectPathModel(
                options.direct_path, config.frequency_hz,
                {tx.id: float(tx.power_dbm) for tx in txs},
                devices={d.id: d for d in [*txs, *rxs]},
            )
            if options.direct_path.active()
            else None
        )
        self._detector = None
        if options.cfar_enabled():
            from seam_studio.services.sensing_detection import SignalDetector

            self._detector = SignalDetector(
                options=options, consts=self.consts, numerology=self.numerology,
                config=config, txs=txs, rxs=rxs, project_dir=project_dir, scene=scene,
                direct=self._direct,
            )
            self.warnings += [f"sensing: {w}" for w in self._detector.warnings]
        self._actor_by_id = {a.id: a for a in scene.actors}
        self._request = SensingSimulateRequest(
            # None for a background-only run (no echo solve is made).
            target_actor_ids=target_ids or None,
            include_comm_paths=False,
            samples_per_sp=options.samples_per_sp,
            max_depth=options.max_depth,
            rcs_solver=options.rcs_solver,
        )
        # Echo-solve seed (#17): None keeps the v0.1.16 call (config.seed).
        self._rcs_seed_base = (
            int(options.rcs_seed) if options.rcs_seed is not None else int(config.seed)
        )
        self._rcs_seed_set = options.rcs_seed_policy != "fixed" or options.rcs_seed is not None
        # metadata["solver_inputs"] of frame 0's solves (#34) and the target
        # states of the latest frame (run_scenario diffs them per frame).
        self._solver_inputs: Optional[dict] = None
        self.last_targets: list[dict] = []
        self._init_tracking(
            {a.id: a.kind for a in scene.actors},
            noisy=options.measurement_noise or self._detector is not None,
        )

    def _init_tracking(self, kinds: dict[str, str], *, noisy: bool) -> None:
        """Fusion / tracking state (track_frame's, shared by the live loop and
        the retrack replay). ``kinds``: actor id -> kind (fusion tie-break
        "ground"); ``noisy``: the measurements carry noise (measurement_noise
        or a CFAR map), which widens the fusion's root tie."""
        options = self.options
        self._kinds = dict(kinds)
        self._noisy = noisy
        self._prior: dict[str, Prior] = {}
        self._tracking: Optional[TrackingOptions] = (
            options.tracking if options.tracking_enabled() else None
        )
        self._tracks: dict[str, TargetTrack] = {}
        self._track_started: set[str] = set()
        # Frames whose track the max_position_std_m cap dropped, per target.
        self._lost_by_std: dict[str, int] = {}
        self._restart_gate = (
            chi2_3dof_gate(self._tracking.gate_chi2) if self._tracking is not None else math.inf
        )
        fusion = options.fusion
        self._tie_z: Optional[float] = (
            float(fusion.prior_z_m or 0.0) if fusion.tie_break == "prior" else None
        )
        # Truth-free association (#26): tracks keyed "track_<n>" with an
        # evaluation-only label (the target they report for, None = false).
        self._associated = self._tracking is not None and self._tracking.association != "oracle"
        self._labels: dict[str, Optional[str]] = {}
        self._track_seq = 0
        self._label_started: set[str] = set()
        self._assoc_warnings: list[str] = []

    @classmethod
    def for_replay(
        cls,
        options: SensingTrackOptions,
        consts: dict,
        tx_ids: list[str],
        rx_ids: list[str],
        target_ids: list[str],
        kinds: dict[str, str],
        *,
        noisy: bool,
        sensing_rx_rule: str = "all_rx",
    ) -> "SensingTracker":
        """A tracker without a backend for track_frame / summary only (POST
        .../retrack): no solve, no detector, no background."""
        self = cls.__new__(cls)
        self.backend = None  # type: ignore[assignment]
        self.project_dir = None  # type: ignore[assignment]
        self.scene = None  # type: ignore[assignment]
        self.library = None  # type: ignore[assignment]
        self.config = None  # type: ignore[assignment]
        self.options = options
        self.txs = [_NodeRef(i) for i in tx_ids]  # type: ignore[misc]
        self.rxs = [_NodeRef(i) for i in rx_ids]  # type: ignore[misc]
        self.sensing_rx_rule = sensing_rx_rule
        self.target_ids = list(target_ids)
        self.warnings = []
        self.numerology = None
        self._pd_options = options
        self.consts = dict(consts)
        self._background = None
        self._direct = None
        self._detector = None
        self._actor_by_id = {}
        self._request = None  # type: ignore[assignment]
        self._rcs_seed_base = 0
        self._rcs_seed_set = False
        self._solver_inputs = None
        self.last_targets = []
        self._init_tracking(kinds, noisy=noisy)
        return self

    def _ground_target(self, aid: Optional[str]) -> bool:
        """fusion.tie_break "ground": a car / human actor ties toward z = 0
        (v0.1.16; the actor kind is oracle knowledge). An unlabelled track
        (``aid`` None) does so when every target of the run is one."""
        if self.options.fusion.tie_break != "ground":
            return False
        if aid is not None:
            return self._kinds.get(aid) in GROUND_KINDS
        kinds = [self._kinds.get(t) for t in self.target_ids]
        return bool(kinds) and all(k in GROUND_KINDS for k in kinds)

    def rcs_seed(self, frame_index: int) -> Optional[int]:
        """Seed of frame ``frame_index``'s echo solve; None = config.seed
        (rcs_seed_policy "fixed" without rcs_seed: the v0.1.16 call)."""
        if not self._rcs_seed_set:
            return None
        if self.options.rcs_seed_policy == "fixed":
            return self._rcs_seed_base
        # per_cpi == per_frame: one CPI per frame.
        return rcs_frame_seed(self._rcs_seed_base, frame_index)

    def solver_inputs(self) -> Optional[dict]:
        """Frame 0's merged solver_inputs (echo, comm, background solves)."""
        return self._solver_inputs

    def _nodes(
        self,
        device_positions: dict[str, list[float]],
        device_velocities: dict[str, list[float]],
    ) -> Nodes:
        nodes: Nodes = {}
        for dev in [*self.txs, *self.rxs]:
            pos = device_positions.get(dev.id, dev.position)
            vel = device_velocities.get(dev.id, dev.velocity_m_s or [0.0, 0.0, 0.0])
            nodes[dev.id] = ([float(c) for c in pos], [float(c) for c in vel])
        return nodes

    def _frame_devices(
        self, device_orientations: Optional[dict[str, list[float]]]
    ) -> Optional[dict[str, Device]]:
        """The run's devices whose orientation this frame overrides."""
        if not device_orientations:
            return None
        return {
            d.id: d.model_copy(update={"orientation_deg": list(device_orientations[d.id])})
            for d in [*self.txs, *self.rxs]
            if d.id in device_orientations
        }

    def frame(
        self,
        frame_index: int,
        time_s: float,
        actor_states: list[ActorState],
        actor_velocities: dict[str, list[float]],
        device_positions: dict[str, list[float]],
        device_velocities: dict[str, list[float]],
        device_orientations: Optional[dict[str, list[float]]] = None,
    ) -> tuple[SensingFrame, list[str]]:
        frame_scene = _frame_scene(
            self.scene, actor_states, device_positions, device_velocities,
            move_actors=self.backend.name != "sionna",
            device_orientations=device_orientations,
        )
        state_by_id = {s.id: s for s in actor_states}
        targets = [
            resolve_target_state(
                self._actor_by_id[aid],
                state_by_id[aid],
                actor_velocities.get(aid, [0.0, 0.0, 0.0]),
            )
            for aid in self.target_ids
        ]
        echo_paths: list[RayPath] = []
        warnings: list[str] = []
        inputs: list[Optional[dict]] = []
        rcs_seed = self.rcs_seed(frame_index) if targets else None
        # A background-only run (no target) has no echo to solve.
        if targets:
            echo_config = (
                self._sensing_config
                if rcs_seed is None
                else self._sensing_config.model_copy(update={"seed": rcs_seed})
            )
            result = self.backend.simulate_sensing(
                self.project_dir, frame_scene, self.library, echo_config,
                self._request, targets,
                actor_states=actor_states, actor_velocities=actor_velocities,
            )
            warnings += result.warnings
            echo_paths = [p for p in result.paths if p.target_id is not None]
            inputs.append(result.metadata.get("solver_inputs"))
        comm_paths: list[RayPath] = []
        if self.options.include_comm_paths:
            comm = self.backend.simulate_paths_with_targets(
                self.project_dir, frame_scene, self.library, self._sensing_config, targets,
                actor_states=actor_states, actor_velocities=actor_velocities,
            )
            dop = comm.metadata.get("doppler_hz")
            aligned = isinstance(dop, list) and len(dop) == len(comm.paths)
            comm_paths = [
                p.model_copy(update={"doppler_hz": float(dop[i])}) if aligned else p
                for i, p in enumerate(comm.paths)
            ]
            warnings += [f"comm paths: {w}" for w in comm.warnings]
            inputs.append(comm.metadata.get("solver_inputs"))
        nodes = self._nodes(device_positions, device_velocities)
        bg = None
        if self._background is not None:
            bg = self._background.frame(
                frame_index, frame_scene, targets, actor_states, actor_velocities, nodes
            )
            warnings += [f"background: {w}" for w in bg.warnings]
            inputs += bg.solver_inputs
        if self._solver_inputs is None:
            self._solver_inputs = si.merge(inputs)
        self.last_targets = [si.target_entry(t) for t in targets]
        echoes = echo_paths + comm_paths

        links = [
            link_report(
                tx.id, rx.id, aid, echoes, self.consts, self.options, frame_index, nodes
            )
            for tx in self.txs
            for rx in self.rxs
            for aid in self.target_ids
        ]
        detections = None
        map_bg = bg.h1 if bg is not None and bg.h1 is not None else (
            bg.h0 if bg is not None else None
        )
        # The routed orientation (PR #4) also sets the synthesized direct
        # path's element gains (#25); None without a route (v0.1.17).
        frame_devices = self._frame_devices(device_orientations)
        if self._detector is not None:
            detections, links = self._detector.frame(
                frame_index, echo_paths, map_bg, links, nodes=nodes, devices=frame_devices
            )
        elif self._direct is not None:
            # No map: the direct path only feeds the summary (and the export).
            for tx in self.txs:
                for rx in self.rxs:
                    own = (
                        [p for p in map_bg if p.tx_id == tx.id and p.rx_id == rx.id]
                        if map_bg is not None
                        else None
                    )
                    self._direct.link(own, tx.id, rx.id, nodes[tx.id], nodes[rx.id],
                                      devices=frame_devices)
        if self.options.pfa is not None:
            links = [
                with_link_pd(r, self._pd_options, frame_index, k) for k, r in enumerate(links)
            ]
        estimates, association = self.track_frame(
            frame_index, time_s, targets, links, nodes, detections=detections
        )
        node_states = [
            SensingNodeState(id=dev_id, position=pos, velocity=vel)
            for dev_id, (pos, vel) in nodes.items()
        ]
        frame = SensingFrame(
            echoes=echoes,
            links=links,
            estimates=estimates,
            nodes=node_states,
            background_h0=bg.stored_h0 if bg is not None else None,
            background_h1=bg.stored_h1 if bg is not None else None,
            background_meta=bg.meta if bg is not None else None,
            detections=detections,
            rcs_seed=rcs_seed,
            association=association,
        )
        return frame, warnings

    def track_frame(
        self,
        frame_index: int,
        time_s: float,
        targets: Sequence[Any],
        links: list[SensingLinkReport],
        nodes: Nodes,
        *,
        detections: Optional[list[SensingDetection]] = None,
        observations: Optional[list[Observation]] = None,
        sigma_of: Optional[dict[str, dict[str, tuple[float, float]]]] = None,
    ) -> tuple[list[TargetEstimate], Optional[AssociationFrame]]:
        """Fusion + tracking of one frame, no solve: the live loop runs it on
        the frame's link reports / CFAR detections, POST .../retrack (#28)
        on external detections. ``targets``: each target's truth (actor_id,
        center, velocity_m_s), the estimates' order; with nn / gnn / jpda it
        only labels tracks and scores them. ``links``: the labelled link
        reports the oracle association fuses. ``observations``: the
        unlabelled measurements of nn / gnn / jpda (None: built from
        ``detections`` / ``links``, frame_observations). ``sigma_of``
        (oracle): target -> "tx>rx" -> explicit (range, Doppler) sigmas.
        Returns the estimates and, for nn / gnn / jpda, the association."""
        if not self._associated:
            return self._track_oracle(time_s, targets, links, nodes, sigma_of), None
        if observations is None:
            assert self._tracking is not None
            origins = peaks = None
            if self._detector is not None and detections is not None:
                origins = self._detector.gate_origins(links, detections)
                peaks = self._truth_blind_peaks(detections)
            observations = frame_observations(
                links, detections, self.consts, self._tracking, origins, peaks
            )
        return self._track_associated(time_s, targets, observations, nodes)

    def _truth_blind_peaks(self, detections: list[SensingDetection]) -> list[int]:
        """Indices (into ``detections``) of the nn / gnn / jpda measurements
        of a CFAR frame: the local peaks among the truth-blind subset only
        (per link the first max_detections_per_link stored detections). The
        cells stored past the cap because an oracle gate held them never
        reach the association. Equals peak_indices(detections) when no cap
        binds."""
        from seam_studio.services.sensing_detection import truth_blind_indices

        assert self._detector is not None
        blind = truth_blind_indices(detections, int(self._detector.det.max_detections_per_link))
        if len(blind) == len(detections):
            return self._detector.peak_indices(detections)
        subset = [detections[i] for i in blind]
        return [blind[k] for k in self._detector.peak_indices(subset)]

    def _track_oracle(
        self,
        time_s: float,
        targets: Sequence[Any],
        links: list[SensingLinkReport],
        nodes: Nodes,
        sigma_of: Optional[dict[str, dict[str, tuple[float, float]]]] = None,
    ) -> list[TargetEstimate]:
        """The v0.1.16 per-target loop: each target fuses / tracks the links
        labelled with its id."""
        estimates: list[TargetEstimate] = []
        for target in targets:
            aid = target.actor_id
            prior = self._prior.get(aid)
            predicted: Optional[tuple[np.ndarray, np.ndarray]] = None
            tracking = self._tracking
            if tracking is not None and aid in self._tracks:
                track = self._tracks[aid]
                predicted = predict_state(track.x, track.P, time_s - track.time_s, tracking)
                if tracking.use_as_prior:
                    # dt = 0: the Gauss-Newton start is exactly the prediction.
                    prior = ([float(c) for c in predicted[0][:3]], None, time_s)
            own = sigma_of.get(aid) if sigma_of else None
            est = estimate_target(
                target, links, nodes, self.consts, prior, time_s,
                measurement_noise=self._noisy,
                ground_target=self._ground_target(aid),
                tie_z_m=self._tie_z,
                range_sigma_of={k: v[0] for k, v in own.items()} if own else None,
            )
            if est.status == "ok" and est.position_est is not None:
                self._prior[aid] = (est.position_est, est.velocity_est, time_s)
            if tracking is not None:
                est = self._track_step(est, links, nodes, time_s, predicted, tracking, sigma_of=own)
            estimates.append(est)
        return estimates

    def _track_associated(
        self,
        time_s: float,
        targets: Sequence[Any],
        observations: list[Observation],
        nodes: Nodes,
    ) -> tuple[list[TargetEstimate], AssociationFrame]:
        """nn / gnn / jpda: predict every live track, associate per link,
        update every track (fusion of its assigned measurements -> the
        restart test -> filter update), start tracks from the unassociated
        measurements, report each target from the oldest track labelled
        with it."""
        tracking = self._tracking
        assert tracking is not None
        truth = {t.actor_id: t for t in targets}
        by_index = {o.index: o for o in observations}
        # Start order (a restarted track keeps its name and its place).
        predictions = [
            (key, *predict_state(tr.x, tr.P, time_s - tr.time_s, tracking))
            for key, tr in sorted(self._tracks.items(), key=lambda kv: _track_number(kv[0]))
        ]
        hyps_by_key, gated, warnings = associate(
            tracking.association, predictions, observations, nodes,  # type: ignore[arg-type]
            self.consts["wavelength_m"], tracking.association_gate_chi2,
            tracking.association_measurements,
        )
        for w in warnings:
            if w not in self._assoc_warnings:
                self._assoc_warnings.append(w)
        taken: set[int] = set()
        processed: list[tuple[str, TargetEstimate, list[int]]] = []
        records: list[AssociationTrack] = []
        for key, x_pred, P_pred in predictions:
            link_hyps = hyps_by_key.get(key, {})
            # Each link's most probable measurement: the fusion input and the
            # scored assignment (nn / gnn: the only one).
            chosen: list[Observation] = []
            weighted: dict[int, float] = {}
            groups: list[tuple[tuple, Hypotheses]] = []
            for hyps in link_hyps.values():
                cands = [(b, i) for b, i in hyps if i is not None]
                best = by_index[max(cands, key=lambda c: (c[0], -c[1]))[1]]
                chosen.append(best)
                group: Hypotheses = []
                for b, i in hyps:
                    if i is not None:
                        weighted[i] = b
                        taken.add(i)
                    group.append((b, [] if i is None else observation_measurements(by_index[i], nodes)))
                rank = (-(best.snr_db or 0.0), best.tx_id, best.rx_id)
                groups.append((rank, group))
            groups.sort(key=lambda g: g[0])
            label = self._labels.get(key)
            reports = [self._pseudo_report(key, o) for o in chosen]
            sigmas = {o.link: (o.sigma_range_m, o.sigma_doppler_hz) for o in chosen}
            prior = self._prior.get(key)
            if tracking.use_as_prior:
                prior = ([float(c) for c in x_pred[:3]], None, time_s)
            est = estimate_target(
                self._track_target(key, truth.get(label) if label else None),
                reports, nodes, self.consts, prior, time_s,
                measurement_noise=self._noisy,
                ground_target=self._ground_target(None),
                tie_z_m=self._tie_z,
            )
            if est.status == "ok" and est.position_est is not None:
                self._prior[key] = (est.position_est, est.velocity_est, time_s)
            est = self._track_step(
                est, reports, nodes, time_s, (x_pred, P_pred), tracking,
                groups=[g for _, g in groups], sigma_of=sigmas,
            )
            assigned = sorted(o.index for o in chosen)
            processed.append((key, est, assigned))
            jpda = tracking.association == "jpda"
            records.append(AssociationTrack(
                track_id=key, label=label, status=est.track_status or "none",
                assigned=sorted(weighted) if jpda else assigned,
                beta=[weighted[i] for i in sorted(weighted)] if jpda else None,
                predicted_state=[float(c) for c in x_pred] if tracking.diagnostics else None,
                predicted_covariance=covariance_upper(P_pred) if tracking.diagnostics else None,
            ))
        # Measurements inside a live track's gate (taken or not: another
        # cell of the same echo, a second hypothesis) never start a track.
        initiated = self._start_tracks(
            time_s, truth, observations, taken | gated, nodes, tracking, processed, records
        )
        used_by_new = {i for k, _, idx in processed if k in initiated for i in idx}
        unassigned = sorted(
            o.index for o in observations if o.index not in taken and o.index not in used_by_new
        )
        estimates = [self._report(t, processed, observations, by_index) for t in targets]
        association = AssociationFrame(
            method=tracking.association,  # type: ignore[arg-type]
            measurements=[
                AssociationMeasurement(
                    index=o.index, source_index=o.source_index, tx_id=o.tx_id, rx_id=o.rx_id,
                    range_sum_m=o.range_sum_m, doppler_hz=o.doppler_hz, snr_db=o.snr_db,
                    sigma_range_m=o.sigma_range_m, sigma_doppler_hz=o.sigma_doppler_hz,
                    origin=o.origin,
                )
                for o in observations
            ],
            tracks=records,
            unassigned=unassigned,
            initiated=initiated,
        )
        return estimates, association

    def _start_tracks(
        self,
        time_s: float,
        truth: dict[str, Any],
        observations: list[Observation],
        taken: set[int],
        nodes: Nodes,
        tracking: TrackingOptions,
        processed: list[tuple[str, TargetEstimate, list[int]]],
        records: list[AssociationTrack],
    ) -> list[str]:
        """Track initiation without labels, on the measurements no live track
        took (with static nodes, those inside the MTI notch |f_D| <
        mti_min_doppler_hz are skipped): _initiation finds a consistent
        set of >= 3 links and fuses it; an ok fusion starts a track, which
        also consumes every remaining measurement inside its gate (one
        echo's neighbouring CFAR cells, the second link of an ellipsoid);
        repeat on what is left (at most MAX_NEW_TRACKS_PER_FRAME). The label
        (evaluation) is the target whose echoes are more than half of the
        fused measurements, else None (a false track)."""
        f_min = float(self.consts.get("mti_min_doppler_hz", 0.0))
        wavelength = self.consts["wavelength_m"]

        def startable(o: Observation) -> bool:
            if o.index in taken or o.tx_id not in nodes or o.rx_id not in nodes:
                return False
            static = not any(nodes[o.tx_id][1]) and not any(nodes[o.rx_id][1])
            return not (static and o.doppler_hz is not None and abs(o.doppler_hz) < f_min)

        free = [o for o in observations if startable(o)]
        started: list[str] = []
        for _ in range(MAX_NEW_TRACKS_PER_FRAME):
            found = self._initiation(free, nodes, time_s)
            if found is None:
                break
            key, est, reports, used, vel_var = found
            self._track_seq += 1
            counts = Counter(o.origin for o in used if o.origin is not None)
            label = None
            if counts:
                top, n = max(counts.items(), key=lambda kv: (kv[1], kv[0]))
                if n * 2 > len(used) and top in truth:
                    label = top
            self._labels[key] = label
            if label is not None:
                self._label_started.add(label)
            est = _with_truth(est, truth.get(label) if label else None)
            self._prior[key] = (est.position_est, est.velocity_est, time_s)  # type: ignore[assignment]
            sigmas = {o.link: (o.sigma_range_m, o.sigma_doppler_hz) for o in used}
            est = self._track_step(
                est, reports, nodes, time_s, None, tracking, sigma_of=sigmas,
                init_vel_var=vel_var,
            )
            consumed = {o.index for o in used}
            track = self._tracks.get(key)
            if track is not None:
                for o in free:
                    if o.index in consumed:
                        continue
                    components = tracking.association_measurements
                    g = gate_statistic(track.x, track.P, o, nodes, wavelength, components)
                    gate = gate_for_dof(
                        tracking.association_gate_chi2, len(components), row_dof(o, components)
                    )
                    if g is not None and g[0] <= gate:
                        consumed.add(o.index)
            idx = sorted(consumed)
            processed.append((key, est, idx))
            records.append(AssociationTrack(
                track_id=key, label=label, status=est.track_status or "init", assigned=idx,
            ))
            started.append(key)
            free = [o for o in free if o.index not in consumed]
        return started

    def _initiation(
        self, free: list[Observation], nodes: Nodes, time_s: float
    ) -> Optional[tuple[
        str, TargetEstimate, list[SensingLinkReport], list[Observation], Optional[list[float]]
    ]]:
        """One track start from unassociated measurements, or None: (key,
        fusion, its pseudo reports, the measurements used, P0 velocity
        variances or None).

        With >= 4 geometrically distinct links (ellipsoids, G of them): anchor
        quadruples among the INIT_MAX_GROUPS ellipsoids with the most, then
        the strongest, candidates, whose range sums are independent sums of
        site distances (incidence rank 4; else an identity among them lets
        any mixture of targets fit), those whose every ellipsoid holds the most candidates
        first (each target can be on all four), their INIT_CANDIDATES
        strongest measurements combined, strongest combinations first, at
        most MAX_INIT_ATTEMPTS combinations in all (after a pairwise
        triangle-inequality screen, _ellipsoids_can_meet). A combination's
        Gauss-Newton roots (two starts) pass with GDOP <= INIT_MAX_GDOP and,
        when every anchor is checked by the others (largest leverage <=
        INIT_MAX_LEVERAGE), normalized range residuals passing chi2(1) at
        INIT_FIT_PROB; in tie-break order (mirror roots) each is extended by
        the closest measurement of every other link within
        3 sqrt(sigma^2 + (2 GDOP sigma-bar)^2) of its range sum, needs
        min(INIT_MIN_SUPPORT, G - 4) further ellipsoids so explained, is
        fused again (estimate_target, prior = the root) and accepted when
        that fusion's residuals pass chi2(n - 3) at INIT_FIT_PROB and its
        Doppler passes _start_doppler_fit. Range sigmas of these tests are
        floored at INIT_RANGE_FLOOR cells. With 3 ellipsoids (or no rank-4
        quadruple): the strongest measurement per link, same fit tests."""
        consts = self.consts
        # Started-track fit tests: range sigmas floored at INIT_RANGE_FLOOR
        # cells (a CFAR peak's interpolation bias exceeds cell / sqrt(2 SNR)
        # at high SNR).
        floor = INIT_RANGE_FLOOR * float(consts["bistatic_range_resolution_m"])
        key = f"track_{self._track_seq + 1}"
        by_link: dict[str, list[Observation]] = defaultdict(list)
        for o in sorted(free, key=_strongest_first):
            by_link[o.link].append(o)
        links = list(by_link)
        if len(links) < 3:
            return None
        site_pairs = [(nodes[by_link[n][0].tx_id][0], nodes[by_link[n][0].rx_id][0]) for n in links]
        group_of = dict(zip(links, geometry_groups(site_pairs)))
        points = list(dict.fromkeys(tuple(map(float, q)) for pair in site_pairs for q in pair))
        site_of = dict(zip(points, site_index(points)))
        pool: dict[int, list[Observation]] = defaultdict(list)
        # Per ellipsoid: its foci as sites (one site twice for a monostatic
        # link): range sum = d(p, site a) + d(p, site b).
        foci: dict[int, tuple[int, int]] = {}
        for name, (t, s) in zip(links, site_pairs):
            g = group_of[name]
            # One link per ellipsoid (A -> B and B -> A see the same
            # targets): the one holding more measurements, then the
            # stronger; the other joins through the extension.
            if g not in pool or len(by_link[name]) > len(pool[g]):
                pool[g] = by_link[name]
            foci[g] = (site_of[tuple(map(float, t))], site_of[tuple(map(float, s))])
        site_cols = sorted({k for pair in foci.values() for k in pair})
        for g in pool:
            pool[g] = pool[g][:INIT_CANDIDATES]
        target = self._track_target(key, None)

        def fuse(chosen: list[Observation], prior: Optional[Prior]) -> Optional[tuple]:
            def refit(reports: list[SensingLinkReport]) -> TargetEstimate:
                return estimate_target(
                    target, reports, nodes, consts, prior, time_s,
                    measurement_noise=self._noisy,
                    ground_target=self._ground_target(None),
                    tie_z_m=self._tie_z,
                )

            reports = [self._pseudo_report(key, o) for o in chosen]
            est = refit(reports)
            if est.status != "ok" or est.position_est is None:
                return None
            used_links = set(est.links_used)
            used = [o for o in chosen if o.link in used_links]
            if len(used) > 3:
                chi2_fit, _, _ = _range_fit(est.position_est, used, nodes, floor)
                if chi2_fit > _chi2_quantile(INIT_FIT_PROB, len(used) - 3):
                    return None
            screened = self._start_doppler_fit(est, reports, used, nodes, refit)
            if screened is None:
                return None
            est, reports, vel_var = screened
            return key, est, reports, used, vel_var

        def strongest_per_link() -> Optional[tuple]:
            return fuse([by_link[n][0] for n in links], None)

        if len(pool) < 4:
            return strongest_per_link()
        def incidence_rank(q: tuple[int, ...]) -> int:
            rows = np.zeros((len(q), len(site_cols)))
            for i, g in enumerate(q):
                for k in foci[g]:
                    rows[i, site_cols.index(k)] += 1.0
            return int(np.linalg.matrix_rank(rows))

        # Anchors come from the INIT_MAX_GROUPS ellipsoids with the most, then
        # the strongest, candidates (all of them up to that many): the search
        # stays C(INIT_MAX_GROUPS, 4) quadruples on a many-RX layout.
        ranked = sorted(pool, key=lambda g: (-len(pool[g]), _strongest_first(pool[g][0])[0], g))
        anchor_groups = sorted(ranked[:INIT_MAX_GROUPS])
        # Supporting ellipsoids a root must explain: at most those outside
        # the quadruple (4 ellipsoids: the anchors' own chi2(1) test only).
        need = min(INIT_MIN_SUPPORT, len(pool) - 4)
        # Four range sums check each other only when they are independent
        # sums of site distances (rank 4): A, B, A-B (co-located sites) or
        # A-B, B-C, C-D, D-A satisfy an identity and fit any mixture.
        quads = [
            q for q in itertools.combinations(anchor_groups, 4) if incidence_rank(q) == 4
        ]
        if not quads:
            # <= 3 sites: no four independent range sums (mirror roots tie,
            # as in the oracle fusion).
            return strongest_per_link()
        quads.sort(key=lambda q: (
            -min(len(pool[g]) for g in q),
            sum(_strongest_first(pool[g][0])[0] for g in q),
            q,
        ))
        chi2_anchor = _chi2_quantile(INIT_FIT_PROB, 1)
        ground = self._ground_target(None)

        def tie_rank(z: float) -> float:
            if ground:
                return abs(z)
            if self._tie_z is not None:
                return abs(z - self._tie_z)
            return -z

        attempts = 0
        for quad in quads:
            combos = sorted(
                itertools.product(*(pool[g] for g in quad)),
                key=lambda c: (sum(_strongest_first(o)[0] for o in c), [o.index for o in c]),
            )
            for combo in combos:
                if not _ellipsoids_can_meet(combo, nodes):
                    continue
                if attempts >= MAX_INIT_ATTEMPTS:
                    return None
                attempts += 1
                passing: list[tuple[list[float], float]] = []
                for p in _anchor_roots(combo, nodes):
                    chi2_fit, leverage, gdop = _range_fit(p, combo, nodes, floor)
                    # The anchors' own chi2(1) test only where it can see
                    # every anchor (leverage < INIT_MAX_LEVERAGE).
                    if gdop <= INIT_MAX_GDOP and (
                        leverage > INIT_MAX_LEVERAGE or chi2_fit <= chi2_anchor
                    ):
                        passing.append((p, gdop))
                # Mirror roots both pass with near-coplanar sites: the fusion's
                # tie-break picks (ground: nearest z = 0; prior: nearest
                # prior_z_m; else the highest).
                passing.sort(key=lambda r: tie_rank(r[0][2]))
                for p, gdop in passing:
                    sigma = math.sqrt(
                        sum(max(o.sigma_range_m, floor) ** 2 for o in combo) / len(combo)
                    )
                    spread = 2.0 * gdop * sigma
                    anchor_links = {o.link for o in combo}
                    chosen = list(combo)
                    for name in links:
                        if name in anchor_links:
                            continue
                        best: Optional[tuple[float, Observation]] = None
                        for o in by_link[name]:
                            t, s = nodes[o.tx_id][0], nodes[o.rx_id][0]
                            miss = abs(o.range_sum_m - (math.dist(p, t) + math.dist(p, s)))
                            if miss <= 3.0 * math.sqrt(
                                max(o.sigma_range_m, floor) ** 2 + spread**2
                            ) and (
                                best is None or miss < best[0]
                            ):
                                best = (miss, o)
                        if best is not None:
                            chosen.append(best[1])
                    # Support: other ellipsoids the root explains.
                    support = {group_of[o.link] for o in chosen[len(combo):]} - set(quad)
                    if len(support) < need:
                        continue
                    found = fuse(chosen, (list(p), None, time_s))
                    if found is not None:
                        return found
        return None

    def _start_doppler_fit(
        self,
        est: TargetEstimate,
        reports: list[SensingLinkReport],
        used: list[Observation],
        nodes: Nodes,
        refit: Callable[[list[SensingLinkReport]], TargetEstimate],
    ) -> Optional[tuple[TargetEstimate, list[SensingLinkReport], Optional[list[float]]]]:
        """A start's Doppler test: the normalized Doppler residuals of the
        used links at (position_est, velocity_est), sigmas floored at
        INIT_DOPPLER_FLOOR cells, must pass chi2(n - 3) at INIT_FIT_PROB;
        else the worst link's Doppler is dropped (its range stays) and the
        velocity refitted; the dropped link is the one whose removal fits
        the rest best (leave-one-out: one outlier smears the joint residuals
        over every row). A failing fit that would leave fewer than 4 Doppler
        rows (no test left) rejects the start. Returns the fusion, its
        reports and the P0 velocity variances (diag of the Doppler
        least-squares covariance at the tracker's sigmas, >=
        INIT_MIN_VEL_VAR; None without a velocity), or None (rejected)."""
        wavelength = float(self.consts["wavelength_m"])
        floor = INIT_DOPPLER_FLOOR * float(self.consts["doppler_resolution_hz"])
        dropped: set[str] = set()
        while est.velocity_est is not None and est.position_est is not None:
            rows = [o for o in used if o.doppler_hz is not None and o.link not in dropped]
            res = _doppler_residuals(
                est.position_est, est.velocity_est, rows, nodes, wavelength, floor
            )
            if len(rows) <= 3 or float(res @ res) <= _chi2_quantile(INIT_FIT_PROB, len(rows) - 3):
                return est, reports, _velocity_variances(est.position_est, rows, nodes, wavelength)
            if len(rows) - 1 < 4:
                return None
            worst = _doppler_outlier(est.position_est, rows, nodes, wavelength, floor)
            dropped.add(rows[worst].link)
            reports = [
                r.model_copy(update={"measured_doppler_hz": None})
                if f"{r.tx_id}>{r.rx_id}" in dropped else r
                for r in reports
            ]
            est = refit(reports)
            if est.status != "ok" or est.position_est is None:
                return None
        return est, reports, None

    def _report(
        self,
        target: Any,
        processed: list[tuple[str, TargetEstimate, list[int]]],
        observations: list[Observation],
        by_index: dict[int, Observation],
    ) -> TargetEstimate:
        """The target's estimate: of its live labelled tracks (else those
        dropped this frame) the one that took the most measurements this
        frame (ties: the smaller posterior position std, then the oldest), so
        a coasting duplicate never hides the track that follows the target;
        the assignment scored against the truth: misassociated = taken
        measurements of another origin, missed = links with a measurement of
        the target where the track took none of its own. No track: every
        such link is missed."""
        aid = target.actor_id

        def preference(m: tuple[str, TargetEstimate, list[int]]) -> tuple[int, float, int]:
            std = m[1].track_position_std_m
            return (-len(m[2]), math.inf if std is None else std, _track_number(m[0]))

        mine = sorted(
            ((k, est, idx) for k, est, idx in processed if self._labels.get(k) == aid),
            key=preference,
        )
        live = [m for m in mine if m[0] in self._tracks]
        true_links = {o.link for o in observations if o.origin == aid}
        pick = (live or mine or [None])[0]
        if pick is None:
            return TargetEstimate(
                target_id=aid,
                status="insufficient_links",
                position_true=[float(c) for c in target.center],
                velocity_true=[float(c) for c in target.velocity_m_s],
                track_status="lost" if aid in self._label_started else "none",
                assoc_measurements=[],
                assoc_assigned=0,
                assoc_misassociated=0,
                assoc_missed=len(true_links),
            )
        key, est, idx = pick
        hit_links = {by_index[i].link for i in idx if by_index[i].origin == aid}
        return est.model_copy(update={
            "target_id": aid,
            "track_id": key,
            "assoc_measurements": idx,
            "assoc_assigned": len(idx),
            "assoc_misassociated": sum(1 for i in idx if by_index[i].origin != aid),
            "assoc_missed": len(true_links - hit_links),
        })

    @staticmethod
    def _pseudo_report(key: str, o: Observation) -> SensingLinkReport:
        """An unlabelled measurement as a detected direct link report of the
        track ``key`` (the fusion / filter input format)."""
        return SensingLinkReport(
            tx_id=o.tx_id, rx_id=o.rx_id, target_id=key, detected=True, reason="detected",
            snr_db=o.snr_db, measured_range_m=o.range_sum_m, measured_doppler_hz=o.doppler_hz,
        )

    @staticmethod
    def _track_target(key: str, truth: Optional[Any]) -> TruthTarget:
        """estimate_target's target for the track ``key``: its label's truth
        (evaluation), or the origin for a false / not yet labelled track."""
        if truth is None:
            return TruthTarget(key, (0.0, 0.0, 0.0), (0.0, 0.0, 0.0))
        return TruthTarget(key, tuple(truth.center), tuple(truth.velocity_m_s))

    def _track_step(
        self,
        est: TargetEstimate,
        links: list[SensingLinkReport],
        nodes: Nodes,
        time_s: float,
        predicted: Optional[tuple[np.ndarray, np.ndarray]],
        tracking: TrackingOptions,
        *,
        groups: Optional[list[Hypotheses]] = None,
        sigma_of: Optional[dict[str, tuple[float, float]]] = None,
        init_vel_var: Optional[Sequence[float]] = None,
    ) -> TargetEstimate:
        """Update (or start, or drop) the target's track with this frame and
        return ``est`` carrying the track fields. Order: predict (done by the
        caller, before the fusion) -> fusion -> update / init. ``groups``:
        per link the association hypotheses (nn / gnn / jpda) instead of the
        target's labelled links; ``sigma_of``: "tx>rx" -> final sigmas;
        ``init_vel_var``: P0 velocity variances of a truth-free start
        (init_track's vel_var)."""
        aid = est.target_id
        track = self._tracks.get(aid)
        status = "lost" if aid in self._track_started else "none"
        updates: Optional[int] = None
        gated: Optional[int] = None
        fresh: Optional[TargetTrack] = None
        if est.status == "ok" and est.position_est is not None:
            fresh = init_track(
                est, links, self.consts, time_s,
                r_inflation=tracking.r_inflation, sigma_of=sigma_of, vel_var=init_vel_var,
            )
        update: Optional[tuple[np.ndarray, np.ndarray, int, int]] = None
        record: Optional[list[TrackInnovation]] = [] if tracking.diagnostics else None
        if track is not None and predicted is not None:
            wavelength = self.consts["wavelength_m"]
            if groups is None:
                update = ekf_update(
                    predicted[0], predicted[1],
                    track_measurements(
                        links, aid, nodes, self.consts,
                        r_inflation=tracking.r_inflation, sigma_of=sigma_of,
                    ),
                    wavelength, tracking.gate_chi2, tracking=tracking, record=record,
                )
            else:
                x, P = predicted
                accepted = rejected = 0
                for hyps in groups:
                    x, P, a, g = mixture_update(
                        x, P, hyps, wavelength, tracking.gate_chi2, tracking, record
                    )
                    accepted += a
                    rejected += g
                update = (x, P, accepted, rejected)
        if predicted is not None and update is not None and fresh is not None and update[3] > 0:
            # The target manoeuvred (a waypoint corner) when the gate rejects
            # some of the frame's scalars (the Doppler that would correct the
            # velocity) AND the ok fusion lies outside the predicted track's
            # 3-D gate (same tail as gate_chi2): restart from the fusion. The
            # fusion test alone also fires on the fusion's heavy-tailed
            # outliers while every raw scalar still agrees with the track.
            e = fresh.x[:3] - predicted[0][:3]
            cov = predicted[1][:3, :3] + fresh.P[:3, :3]
            try:
                d2 = float(e @ np.linalg.solve(cov, e))
            except np.linalg.LinAlgError:
                d2 = 0.0
            if d2 > self._restart_gate:
                del self._tracks[aid]
                track = None
        updated = False
        if track is not None and update is not None:
            x, P, updates, gated = update
            track.x, track.P, track.time_s = x, P, time_s
            track.coast = 0 if updates > 0 else track.coast + 1
            status = "tracking" if updates > 0 else "coasting"
            updated = True
            # A posterior wider than max_position_std_m (long stretches on one
            # or two links) no longer locates the target: drop it like a coast.
            too_wide = _position_std(P) > tracking.max_position_std_m
            if too_wide or track.coast > tracking.coast_max_frames:
                if too_wide:
                    self._lost_by_std[aid] = self._lost_by_std.get(aid, 0) + 1
                del self._tracks[aid]
                track = None
                status = "lost"
        if track is None and fresh is not None:
            # Started from this frame's fusion: no update with the same data.
            track = self._tracks[aid] = fresh
            self._track_started.add(aid)
            status, updates, gated = "init", 0, 0
            updated = False
        fields: dict = {"track_status": status, "track_updates": updates, "track_gated": gated}
        if track is not None:
            pos = [float(c) for c in track.x[:3]]
            vel = [float(c) for c in track.x[3:]]
            fields.update(
                track_position=pos,
                track_velocity=vel,
                track_position_error_m=math.dist(pos, est.position_true),
                track_velocity_error_m_s=math.dist(vel, est.velocity_true),
                track_position_std_m=_position_std(track.P),
            )
            if tracking.diagnostics:
                fields.update(_diagnostic_fields(
                    track, est, (record or []) if updated else []
                ))
        return est.model_copy(update=fields)

    def run_warnings(self) -> list[str]:
        """Run-wide "sensing: ..." notes known after the last frame."""
        notes = [f"sensing: {w}" for w in self._assoc_warnings]
        if self._background is None:
            return notes
        return [f"sensing: {w}" for w in self._background.run_warnings()] + notes

    def summary(self, frames: list[ScenarioFrame]) -> dict:
        """Run summary for metadata["sensing"]: constants, options, and per
        target detection / fusion statistics (plain floats, JSON-ready)."""
        num_links = len(self.txs) * len(self.rxs)
        n = len(frames)
        targets: dict[str, dict] = {}
        all_pos: list[float] = []
        all_vel: list[float] = []
        all_track_pos: list[float] = []
        for aid in self.target_ids:
            detected_frames = detected_links = ge3 = ok = 0
            pos_err: list[float] = []
            vel_err: list[float] = []
            gdops: list[float] = []
            for frame in frames:
                if frame.sensing is None:
                    continue
                hits = sum(
                    1 for r in frame.sensing.links if r.target_id == aid and r.detected
                )
                detected_links += hits
                detected_frames += hits > 0
                est = next((e for e in frame.sensing.estimates if e.target_id == aid), None)
                if est is None:
                    continue
                ge3 += est.n_links_used >= 3
                if est.status != "ok":
                    continue
                ok += 1
                if est.position_error_m is not None:
                    pos_err.append(est.position_error_m)
                if est.velocity_error_m_s is not None:
                    vel_err.append(est.velocity_error_m_s)
                if est.gdop is not None:
                    gdops.append(est.gdop)
            all_pos += pos_err
            all_vel += vel_err
            targets[aid] = {
                "frames": n,
                "detected_frames": detected_frames,
                "detection_rate": detected_frames / n if n else 0.0,
                "link_detection_rate": (
                    detected_links / (n * num_links) if n * num_links else 0.0
                ),
                "frames_ge3_links": ge3,
                "frames_ge3_links_rate": ge3 / n if n else 0.0,
                "ok_frames": ok,
                "median_position_error_m": _median(pos_err),
                "p90_position_error_m": (
                    float(np.percentile(pos_err, 90)) if pos_err else None
                ),
                "median_velocity_error_m_s": _median(vel_err),
                "median_gdop": _median(gdops),
            }
            # TR 38.901 targets of a solved run: the model's peak RCS (none
            # for constant targets; a retrack copies its source's value).
            actor = self._actor_by_id.get(aid)
            peak = model_peak_dbsm(resolve_target(actor)) if actor is not None else None
            if peak is not None:
                targets[aid]["rcs_model_peak_dbsm"] = peak
            if self._tracking is not None:
                lost_by_std = (
                    sum(n for k, n in self._lost_by_std.items() if self._labels.get(k) == aid)
                    if self._associated
                    else self._lost_by_std.get(aid, 0)
                )
                stats, track_pos_err = self._track_summary(
                    frames, aid, lost_by_std,
                    associated=self._associated, diagnostics=self._tracking.diagnostics,
                )
                all_track_pos += track_pos_err
                targets[aid].update(stats)
        per_target = list(targets.values())
        # tracking {enabled: false} is the same run as no tracking block.
        options = self.options
        if options.tracking is not None and not options.tracking_enabled():
            options = options.model_copy(update={"tracking": None})
        tracking_keys: dict = (
            {
                "median_track_position_error_m": _median(all_track_pos),
                "tracking_model": tracking_model(self._tracking),
            }
            if self._tracking is not None
            else {}
        )
        if self._associated:
            assert self._tracking is not None
            tracking_keys["association"] = {
                "method": self._tracking.association,
                "gate_chi2": self._tracking.association_gate_chi2,
                "measurements": list(self._tracking.association_measurements),
                "tracks_started": self._track_seq,
                "false_tracks": sum(1 for v in self._labels.values() if v is None),
                "note": ASSOCIATION_NOTE,
            }
        if self._tracking is not None and self._tracking.diagnostics:
            tracking_keys["diagnostics"] = DIAGNOSTICS_NOTE
        # v0.1.16 keys; none for a v0.1.15 request.
        trackb_keys: dict = {}
        if (
            options.waveform is not None
            or self._background is not None
            or self._detector is not None
        ):
            trackb_keys["sensing_tx_ids"] = [t.id for t in self.txs]
            if self._background is not None:
                trackb_keys["background"] = self._background.summary()
            if self._detector is not None:
                trackb_keys["detection"] = self._detector.summary()
        # v0.1.17: always (#32(c), #36); the seed policy only when it is not
        # the v0.1.16 one (#17).
        # A retrack replay (no backend) solved nothing: no echo model.
        p1_keys: dict = (
            {"echo_model": echo_model(self.backend.name), "link_rule": LINK_RULE}
            if self.backend is not None
            else {}
        )
        if self._direct is not None:
            p1_keys["direct_path"] = self._direct.summary()
        if self._rcs_seed_set:
            policy = self.options.rcs_seed_policy
            p1_keys["rcs_seed_policy"] = {
                "policy": policy,
                "base_seed": self._rcs_seed_base,
                "rule": "base_seed every frame" if policy == "fixed" else RCS_SEED_RULE,
                "note": (
                    "echo (RCSSolver) solve only; comm paths and the background keep "
                    "config.seed. per_cpi equals per_frame (one CPI per frame). The "
                    "seed of every frame is SensingFrame.rcs_seed."
                ),
            }
        return {
            "options": metadata_dump(options),
            **self.consts,
            "num_links": num_links,
            "sensing_rx_ids": [r.id for r in self.rxs],
            "sensing_rx_rule": self.sensing_rx_rule,
            "target_ids": list(self.target_ids),
            "targets": targets,
            "detection_rate": (
                float(np.mean([t["detection_rate"] for t in per_target])) if per_target else 0.0
            ),
            "frames_ge3_links_rate": (
                float(np.mean([t["frames_ge3_links_rate"] for t in per_target]))
                if per_target
                else 0.0
            ),
            "median_position_error_m": _median(all_pos),
            "median_velocity_error_m_s": _median(all_vel),
            **tracking_keys,
            **trackb_keys,
            **p1_keys,
        }

    @staticmethod
    def _track_summary(
        frames: list[ScenarioFrame],
        aid: str,
        lost_by_std: int,
        *,
        associated: bool = False,
        diagnostics: bool = False,
    ) -> tuple[dict, list[float]]:
        """Per-target EKF statistics, and the track position errors.
        ``lost_by_std``: frames whose track the max_position_std_m cap dropped
        (the frame does not record why its track was dropped). ``associated``
        adds the assoc_* totals (#26), ``diagnostics`` the NIS / NEES
        statistics (#27)."""
        tracked = coasting = lost = improved = without_fusion = 0
        pos_err: list[float] = []
        vel_err: list[float] = []
        ests: list[TargetEstimate] = []
        for frame in frames:
            if frame.sensing is None:
                continue
            est = next((e for e in frame.sensing.estimates if e.target_id == aid), None)
            if est is None:
                continue
            ests.append(est)
            tracked += est.track_status in TRACKED_STATUSES
            coasting += est.track_status == "coasting"
            lost += est.track_status == "lost"
            if est.track_position_error_m is not None:
                pos_err.append(est.track_position_error_m)
                if est.status != "ok":
                    without_fusion += 1
                elif (
                    est.position_error_m is not None
                    and est.track_position_error_m < est.position_error_m
                ):
                    improved += 1
            if est.track_velocity_error_m_s is not None:
                vel_err.append(est.track_velocity_error_m_s)
        stats: dict = {
            "tracked_frames": tracked,
            "coasting_frames": coasting,
            "lost_frames": lost,
            "lost_by_std_frames": lost_by_std,
            "median_track_position_error_m": _median(pos_err),
            "p90_track_position_error_m": _p90(pos_err),
            "median_track_velocity_error_m_s": _median(vel_err),
            "frames_improved_over_fusion": improved,
            "frames_track_without_fusion": without_fusion,
        }
        if associated:
            labelled, duplicates = _labelled_tracks(frames, aid)
            stats.update(
                assoc_assigned=sum(e.assoc_assigned or 0 for e in ests),
                assoc_misassociated=sum(e.assoc_misassociated or 0 for e in ests),
                assoc_missed=sum(e.assoc_missed or 0 for e in ests),
                track_ids=labelled,
                duplicate_track_frames=duplicates,
            )
        if diagnostics:
            stats.update(consistency_stats(ests))
        return stats, pos_err


def _labelled_tracks(frames: list[ScenarioFrame], aid: str) -> tuple[list[str], int]:
    """(every track labelled ``aid`` in start order, the frames where more
    than one of them is live: duplicates of one target), from the frames'
    association records (#26)."""
    keys: set[str] = set()
    duplicates = 0
    for frame in frames:
        assoc = frame.sensing.association if frame.sensing is not None else None
        if assoc is None:
            continue
        mine = [t for t in assoc.tracks if t.label == aid]
        keys |= {t.track_id for t in mine}
        duplicates += sum(t.status in TRACKED_STATUSES for t in mine) > 1
    return sorted(keys, key=_track_number), duplicates


@lru_cache(maxsize=4096)
def chi2_interval(dof: float, prob: float = 0.95) -> tuple[float, float]:
    """Two-sided ``prob`` interval of a chi-square with ``dof`` dof."""
    from scipy.stats import chi2

    tail = (1.0 - prob) / 2.0
    return float(chi2.ppf(tail, dof)), float(chi2.ppf(1.0 - tail, dof))


def consistency_stats(ests: list[TargetEstimate]) -> dict:
    """NIS / NEES run statistics of one target's frames (diagnostics, #27):
    means, the fraction of frames inside the two-sided 95 % chi-square
    interval at each frame's dof (NIS: track_nis_dof, NEES: 6, position 3),
    and the 95 % interval of the run's mean NEES, chi2(n N_eff) / N_eff:
    one run's NEES values are autocorrelated (the state error carries over
    between frames), so N frames count as N_eff = N (1 - rho) / (1 + rho)
    independent ones, rho = the series' lag-1 autocorrelation (AR(1)
    approximation, short-run corrected, effective_samples)."""
    nis = [(e.track_nis, e.track_nis_dof) for e in ests if e.track_nis is not None]
    nees6 = [e.track_nees for e in ests if e.track_nees is not None]
    nees3 = [e.track_nees_pos for e in ests if e.track_nees_pos is not None]

    def inside(values: list[float], dof: int) -> Optional[float]:
        if not values:
            return None
        lo, hi = chi2_interval(dof)
        return sum(lo <= v <= hi for v in values) / len(values)

    nis_in = None
    if nis:
        hits = 0
        for value, dof in nis:
            lo, hi = chi2_interval(dof or 1)
            hits += lo <= value <= hi
        nis_in = hits / len(nis)
    return {
        "nis_frames": len(nis),
        "mean_nis": float(np.mean([v for v, _ in nis])) if nis else None,
        "mean_nis_dof": float(np.mean([d or 0 for _, d in nis])) if nis else None,
        "nis_in_95": nis_in,
        "nees_frames": len(nees6),
        "anees": float(np.mean(nees6)) if nees6 else None,
        "nees_in_95": inside(nees6, 6),
        "nees_n_eff": effective_samples(nees6) if nees6 else None,
        "anees_interval_95": _mean_interval(nees6, 6),
        "anees_pos": float(np.mean(nees3)) if nees3 else None,
        "nees_pos_in_95": inside(nees3, 3),
        "nees_pos_n_eff": effective_samples(nees3) if nees3 else None,
        "anees_pos_interval_95": _mean_interval(nees3, 3),
    }


def effective_samples(values: Sequence[float]) -> float:
    """N (1 - rho) / (1 + rho) of a series; rho = its lag-1 sample
    autocorrelation r plus the short-run bias (1 + 4 r) / N plus
    NEES_RHO_SE_MARGIN standard errors sqrt((1 - r^2) / N), clipped to
    [0, NEES_RHO_MAX]; N below 3 values or for a constant series."""
    n = len(values)
    x = np.asarray(values, dtype=float)
    x = x - x.mean() if n else x
    denom = float(x @ x)
    if n < 3 or denom <= 0.0:
        return float(n)
    r = float(x[:-1] @ x[1:]) / denom
    rho = r + (1.0 + 4.0 * r) / n + NEES_RHO_SE_MARGIN * math.sqrt(max(1.0 - r * r, 0.0) / n)
    rho = min(max(rho, 0.0), NEES_RHO_MAX)
    return n * (1.0 - rho) / (1.0 + rho)


def _mean_interval(values: list[float], dof: int) -> Optional[list[float]]:
    """95 % interval of the mean of a run's chi2(dof) series:
    chi2(dof N_eff) / N_eff (consistency_stats)."""
    if not values:
        return None
    n_eff = effective_samples(values)
    return [v / n_eff for v in chi2_interval(dof * n_eff)]
