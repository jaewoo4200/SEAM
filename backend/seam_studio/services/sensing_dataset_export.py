"""Sensing dataset export (POST /projects/{id}/export/sensing-dataset).

Turns the per-frame sensing of stored scenario results into flat, ML-ready
tables: one ``links`` row per (result, frame, TX -> RX link, target) with the
link's features (node kinematics, range, Doppler, SNR, angles, Pd), its
detection labels, the target truth, the fusion estimate and the EKF track;
optionally one ``echoes`` row per echo path. Both go into one zip under
``export/sensing_dataset/`` with a manifest (column units and roles, the
run constants, split, label balance) and a README, in npz, csv and/or
parquet. Pure post-processing: no solve.

Every column is always present (a stable schema): a missing value is NaN in
float columns and "" in string columns.

Opt-in (v0.1.16, Track B): ``include_background_paths`` writes one
``background`` row per stored H0 / H1 background path (#21) and
``include_channel`` writes ``channel.npz``, the slow-time channel tensors
H[row, symbol, subcarrier] of every (frame, sensing link) synthesized from
the stored path rows (#22, services/channel_synthesis.py). Either one
appends the channel columns to the echo rows and raises the manifest
schema_version to 2; without them the export is the v0.1.15 one.

v0.1.17 (#29): ``split.unit`` "result" / "trajectory" keeps every frame of
a result (of every result flying one target trajectory) in one split;
``layout`` "separate" writes ``observations.*`` (what a receiver measures,
plus the CFAR detections) and ``truth.*`` (labels, solver truth, estimates)
instead of ``links.*``; the manifest records the sha256 of every entry
(``files``; manifest.json is written last). Column roles: meta,
observation, truth, label, estimate. #25: channel.npz synthesizes each
link's direct path per the run's sensing.direct_path (component "direct").
"""

import csv
import hashlib
import io
import json
import math
import time
import zipfile
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import numpy as np

from seam_studio.core.config import APP_VERSION
from seam_studio.schemas.actors import ScenarioFrame, ScenarioResultSet
from seam_studio.schemas.results import RayPath, SensingLinkReport, TargetEstimate
from seam_studio.schemas.scene import ResultSetRef, Scene
from seam_studio.schemas.sensing import (
    MAX_SENSING_DATASET_ROWS,
    ChannelExportOptions,
    DetectionOptions,
    SensingDatasetExportRequest,
    WaveformOptions,
)
from seam_studio.services.channel_synthesis import (
    AMPLITUDE_CONVENTION,
    NOISE_KEY,
    SYNTHESIS_FORMULA,
    noise_frame,
    path_gain,
    synthesize_cfr,
)
from seam_studio.schemas.sensing import DirectPathOptions
from seam_studio.services.direct_path import DIRECT_PATH_NOTE, transform_link
from seam_studio.services.scenario import _velocities_at, actor_position_at
from seam_studio.services.sensing_detection import (
    TRUTH_BLIND_HELPER,
    TRUTH_BLIND_RULE,
    truth_blind_indices,
)
from seam_studio.services.sensing_retrack import RETRACK_BACKEND
from seam_studio.services.sensing_track import LINK_RULE

EXPORT_DIR = "export/sensing_dataset"
SPEED_OF_LIGHT = 299_792_458.0
SCHEMA = "seam.sensing_dataset"
SCHEMA_VERSION = 1
# include_channel / include_background_paths: the echo rows gain the channel
# columns and background.* / channel.npz join the zip.
SCHEMA_VERSION_TRACK_B = 2
MAX_SENSING_BACKGROUND_ROWS = 500_000
CHANNEL_FILE = "channel.npz"
# layout "separate" (#29): rows of the two files join on these columns.
JOIN_KEYS = ["result_id", "frame_index", "tx_id", "rx_id", "row"]
# A target's stored position may differ from its scene trajectory by this
# much and still count as that trajectory (split.unit "trajectory").
TRAJECTORY_TOL_M = 1e-6
# layout "separate": the truth-scored summaries go to this entry (role truth).
TRUTH_SUMMARY_FILE = "truth_summary.json"
# metadata.sensing keys a receiver knows before it sees an echo (options and
# radar constants); every other key (detection rates, errors, target ids,
# achieved P_FA, the direct-path record, ...) is truth-scored and goes to
# TRUTH_SUMMARY_FILE in layout "separate".
OBSERVABLE_RUN_KEYS = frozenset({
    "options", "frequency_hz", "wavelength_m", "bandwidth_hz", "noise_figure_db",
    "noise_floor_dbm", "integration_gain_db", "threshold_db", "cpi_s", "mti_min_doppler_hz",
    "range_resolution_m", "bistatic_range_resolution_m", "doppler_resolution_hz",
    "velocity_resolution_m_s", "mti_blind_speed_m_s", "cpi_pulses", "b_occ_hz",
    "n_re_per_cpi", "symbols_per_cpi", "symbol_duration_s", "pilot_fraction", "grid_k",
    "grid_n", "n0_dbm_per_re", "numerology", "num_links", "sensing_rx_ids",
    "sensing_rx_rule", "sensing_tx_ids", "tracking_model", "echo_model", "link_rule",
})
# Measurement columns of the links rows that layout "separate" keeps in
# observations.* only where detected is true.
MEASUREMENT_COLUMNS = ("measured_range_m", "measured_doppler_hz", "range_bin", "doppler_bin")


class SensingDatasetError(ValueError):
    """The export cannot run as requested (API -> 400)."""


class SensingDatasetNotFound(LookupError):
    """A requested result does not exist or cannot be read (API -> 404)."""


@dataclass(frozen=True)
class Column:
    name: str
    dtype: str  # "float64" | "int64" | "bool" | "str"
    unit: str
    # meta | observation | truth | label | estimate (v0.1.17, #29; before:
    # meta | feature | label | estimate | track).
    role: str
    description: str


@dataclass(frozen=True)
class DatasetSource:
    result: ScenarioResultSet
    label: Optional[str] = None


def _xyz(prefix: str, dtype: str, unit: str, role: str, what: str) -> list[Column]:
    return [Column(f"{prefix}_{a}", dtype, unit, role, f"{what}, {a}") for a in "xyz"]


LINK_COLUMNS: list[Column] = [
    Column("result_id", "str", "", "meta", "Scenario result the row comes from"),
    Column("split", "str", "", "meta", "train / val / test (frame-level), or all"),
    Column("frame_index", "int64", "", "meta", "Index of the frame in the result's frames"),
    Column("time_s", "float64", "s", "meta", "Frame time"),
    Column("tx_id", "str", "", "meta", "Transmitter id"),
    Column("rx_id", "str", "", "meta", "Receiver id"),
    Column("target_id", "str", "", "label", "Target actor id"),
    *_xyz("tx_pos", "float64", "m", "observation", "TX position (world, Z-up)"),
    *_xyz("rx_pos", "float64", "m", "observation", "RX position (world, Z-up)"),
    *_xyz("tx_vel", "float64", "m/s", "observation", "TX velocity"),
    *_xyz("rx_vel", "float64", "m/s", "observation", "RX velocity"),
    Column("bistatic_range_m", "float64", "m", "truth",
           "c * delay of the reported echo (|TX - p| + |p - RX| for a direct echo)"),
    Column("doppler_hz", "float64", "Hz", "truth",
           "Doppler of the reported echo (positive = closing)"),
    Column("echo_power_dbm", "float64", "dBm", "truth", "Received power of the reported echo"),
    Column("snr_db", "float64", "dB", "truth",
           "Post-integration SNR: echo power - noise floor + 10 log10(cpi_pulses)"),
    Column("measured_range_m", "float64", "m", "observation",
           "Range sum the fusion used (bistatic_range_m + noise with measurement_noise)"),
    Column("measured_doppler_hz", "float64", "Hz", "observation",
           "Doppler the fusion used (doppler_hz + noise with measurement_noise)"),
    Column("range_bin", "float64", "cell", "observation",
           "floor(measured_range_m / (c / B)); NaN without an echo"),
    Column("doppler_bin", "float64", "cell", "observation",
           "round(measured_doppler_hz * cpi_s); NaN without an echo or Doppler"),
    Column("num_echoes", "int64", "", "truth", "Echoes of this target on this link"),
    Column("multipath", "bool", "", "truth",
           "The reported echo is not direct (no direct echo on the link)"),
    Column("aod_az_deg", "float64", "deg", "truth", "Departure azimuth of the reported echo"),
    Column("aod_el_deg", "float64", "deg", "truth", "Departure elevation of the reported echo"),
    Column("aoa_az_deg", "float64", "deg", "truth", "Arrival azimuth of the reported echo"),
    Column("aoa_el_deg", "float64", "deg", "truth", "Arrival elevation of the reported echo"),
    Column("pd", "float64", "", "truth",
           "Analytic Pd of snr_db at the run's pfa (NaN unless the run set sensing.pfa)"),
    Column("pd_mc", "float64", "", "truth",
           "Monte Carlo Pd (NaN unless sensing.detector.monte_carlo_trials > 0)"),
    Column("detected", "bool", "", "observation",
           "snr_db >= threshold_db and the echo passed the MTI notch"),
    Column("reason", "str", "", "label",
           "detected / no_echo / below_threshold / mti_rejected"),
    *_xyz("position_true", "float64", "m", "truth", "Target cuboid center (truth)"),
    *_xyz("velocity_true", "float64", "m/s", "truth", "Target velocity (truth)"),
    Column("est_status", "str", "", "estimate",
           "Fusion status of the target in this frame: ok / insufficient_links / diverged"),
    Column("n_links_detected", "int64", "", "estimate", "Detected links of the target"),
    Column("n_links_used", "int64", "", "estimate",
           "Geometrically distinct direct links the fusion used"),
    *_xyz("position_est", "float64", "m", "estimate", "Fused position"),
    *_xyz("velocity_est", "float64", "m/s", "estimate", "Fused velocity (Doppler least squares)"),
    Column("position_error_m", "float64", "m", "estimate", "|position_est - position_true|"),
    Column("velocity_error_m_s", "float64", "m/s", "estimate", "|velocity_est - velocity_true|"),
    Column("gdop", "float64", "", "estimate", "sqrt(trace((J^T J)^-1)) of the fusion"),
    Column("track_status", "str", "", "estimate",
           "EKF track: none / init / tracking / coasting / lost; \"\" when tracking was off"),
    *_xyz("track_position", "float64", "m", "estimate", "EKF posterior position"),
    *_xyz("track_velocity", "float64", "m/s", "estimate", "EKF posterior velocity"),
    Column("track_position_error_m", "float64", "m", "estimate",
           "|track_position - position_true|"),
    Column("track_velocity_error_m_s", "float64", "m/s", "estimate",
           "|track_velocity - velocity_true|"),
    Column("track_position_std_m", "float64", "m", "estimate", "sqrt(trace(P_pos)) of the EKF"),
    Column("track_updates", "float64", "", "estimate", "Scalar measurements accepted this frame"),
    Column("track_gated", "float64", "", "estimate", "Scalar measurements gated out this frame"),
]

# layout "separate" (#29): the links rows split by role. Both files keep
# the meta columns; "row" is the row's index in the combined links table.
ROW_COLUMN = Column(
    "row", "int64", "", "meta",
    "Index of the row in the combined links table (joins observations and truth)",
)
OBSERVATION_ROLES = ("meta", "observation")
TRUTH_ROLES = ("label", "truth", "estimate")

DETECTION_COLUMNS: list[Column] = [
    Column("result_id", "str", "", "meta", "Scenario result the row comes from"),
    Column("split", "str", "", "meta", "Split of the detection's frame"),
    Column("frame_index", "int64", "", "meta", "Index of the frame in the result's frames"),
    Column("time_s", "float64", "s", "meta", "Frame time"),
    Column("detection_index", "int64", "", "meta",
           "Rank of the detection in the frame's truth-blind subset of "
           "SensingFrame.detections (0, 1, ... per frame)"),
    Column("tx_id", "str", "", "meta", "Transmitter id"),
    Column("rx_id", "str", "", "meta", "Receiver id"),
    Column("cell_tau", "int64", "cell", "observation", "Delay cell u of the zero-padded map"),
    Column("cell_nu", "int64", "cell", "observation", "Signed Doppler cell v of the map"),
    Column("delay_ns", "float64", "ns", "observation", "Interpolated delay of the peak"),
    Column("range_sum_m", "float64", "m", "observation", "c * delay_ns"),
    Column("doppler_hz", "float64", "Hz", "observation", "Interpolated Doppler of the peak"),
    Column("statistic", "float64", "", "observation", "CFAR statistic of the cell"),
    Column("threshold", "float64", "", "observation", "CFAR threshold the statistic exceeded"),
    Column("power_db", "float64", "dB", "observation",
           "10log10 of the cell power over the map's noise scale"),
    Column("snr_est_db", "float64", "dB", "observation",
           "10log10(P / noise mean - 1); NaN when <= 0"),
]

ECHO_COLUMNS: list[Column] = [
    Column("result_id", "str", "", "meta", "Scenario result the row comes from"),
    Column("split", "str", "", "meta", "Split of the echo's frame"),
    Column("frame_index", "int64", "", "meta", "Index of the frame in the result's frames"),
    Column("time_s", "float64", "s", "meta", "Frame time"),
    Column("path_id", "str", "", "meta", "Path id within the frame"),
    Column("tx_id", "str", "", "meta", "Transmitter id"),
    Column("rx_id", "str", "", "meta", "Receiver id"),
    Column("target_id", "str", "", "label",
           "Target the echo scatters off (\"\" = a comm path, include_comm_paths)"),
    Column("path_type", "str", "", "label", "Path type (sensing for echoes)"),
    Column("delay_ns", "float64", "ns", "truth", "Propagation delay"),
    Column("bistatic_range_m", "float64", "m", "truth", "c * delay"),
    Column("power_dbm", "float64", "dBm", "truth", "Received power"),
    Column("path_gain_db", "float64", "dB", "truth", "Path gain (power - TX power)"),
    Column("phase_rad", "float64", "rad", "truth", "Total passband phase at the carrier"),
    Column("doppler_hz", "float64", "Hz", "truth", "Doppler (positive = closing)"),
    Column("aod_az_deg", "float64", "deg", "truth", "Departure azimuth"),
    Column("aod_el_deg", "float64", "deg", "truth", "Departure elevation"),
    Column("aoa_az_deg", "float64", "deg", "truth", "Arrival azimuth"),
    Column("aoa_el_deg", "float64", "deg", "truth", "Arrival elevation"),
    Column("num_interactions", "int64", "", "truth", "Interactions along the path"),
    Column("direct", "bool", "", "label",
           "TX -> scattering point -> RX with no other interaction"),
    Column("reported", "bool", "", "meta", "The echo its link report was built from"),
]

# Link column descriptions when an exported run used sensing.detection.mode
# "cfar" (#24); every other export keeps the v0.1.15 text.
CFAR_LINK_DESCRIPTIONS = {
    "measured_range_m": (
        "Range sum the fusion used: the gated CFAR detection's (cfar runs), else "
        "bistatic_range_m (+ noise with measurement_noise)"
    ),
    "measured_doppler_hz": (
        "Doppler the fusion used: the gated CFAR detection's (cfar runs), else "
        "doppler_hz (+ noise with measurement_noise)"
    ),
    "detected": (
        "threshold runs: snr_db >= threshold_db and the echo passed the MTI notch; cfar "
        "runs: a CFAR detection inside the oracle gate around the echo"
    ),
    "reason": "detected / no_echo / below_threshold / mti_rejected / cfar_miss",
}
CFAR_CONVENTION = (
    "cfar runs (metadata.sensing.detection): detected / measured_* come from the "
    "strongest CFAR detection within the oracle gate of the true echo; snr_db, "
    "bistatic_range_m and doppler_hz stay the solver's values"
)


SPLIT_DESCRIPTIONS = {
    "result": "train / val / test (result-level: every frame of a result in one split), or all",
    "trajectory": (
        "train / val / test (trajectory-level: every result flying one target trajectory in "
        "one split), or all"
    ),
}


def _link_columns(cfar: bool, unit: str = "frame") -> list[Column]:
    descriptions = dict(CFAR_LINK_DESCRIPTIONS) if cfar else {}
    if unit in SPLIT_DESCRIPTIONS:
        descriptions["split"] = SPLIT_DESCRIPTIONS[unit]
    if not descriptions:
        return LINK_COLUMNS
    return [
        replace(c, description=descriptions[c.name]) if c.name in descriptions else c
        for c in LINK_COLUMNS
    ]


def separate_columns(columns: list[Column]) -> tuple[list[Column], list[Column]]:
    """(observations, truth) columns of layout "separate": "row", then the
    meta columns, then the observation (resp. label / truth / estimate)
    columns, each in the links order."""
    meta = [c for c in columns if c.role == "meta"]
    return (
        [ROW_COLUMN, *meta, *(c for c in columns if c.role == "observation")],
        [ROW_COLUMN, *meta, *(c for c in columns if c.role in TRUTH_ROLES)],
    )


ECHO_CHANNEL_COLUMNS: list[Column] = [
    Column("a_re", "float64", "", "truth",
           "Re of the dimensionless path gain 10^(path_gain_db/20) e^(j phase_rad)"),
    Column("a_im", "float64", "", "truth",
           "Im of the same gain (the carrier phase -2 pi f_c tau is in it)"),
    Column("tx_power_dbm", "float64", "dBm", "meta", "TX power of the path's transmitter"),
    Column("interaction_types", "str", "", "label",
           "Interaction types along the path, ';'-joined (\"\" = LoS)"),
    Column("rf_material_ids", "str", "", "label",
           "RF material id per interaction, ';'-joined (\"\" entry = none)"),
    Column("prim_ids", "str", "", "label",
           "Prim id per interaction (the target actor id on a sensing interaction), ';'-joined"),
]

BACKGROUND_COLUMNS: list[Column] = [
    Column("result_id", "str", "", "meta", "Scenario result the row comes from"),
    Column("split", "str", "", "meta", "Split of the path's frame"),
    Column("frame_index", "int64", "", "meta", "Frame whose background solve produced the path"),
    Column("time_s", "float64", "s", "meta", "Frame time"),
    Column("hypothesis", "str", "", "meta",
           "h0: target actors removed; h1: targets as absorbers (sensing.background)"),
    Column("path_id", "str", "", "meta", "Path id within the frame's background"),
    Column("tx_id", "str", "", "meta", "Transmitter id"),
    Column("rx_id", "str", "", "meta", "Sensing receiver id"),
    Column("path_type", "str", "", "label", "Path type"),
    Column("delay_ns", "float64", "ns", "truth", "Propagation delay"),
    Column("bistatic_range_m", "float64", "m", "truth", "c * delay"),
    Column("power_dbm", "float64", "dBm", "truth", "Received power"),
    Column("path_gain_db", "float64", "dB", "truth", "Path gain (power - TX power)"),
    Column("phase_rad", "float64", "rad", "truth", "Total passband phase at the carrier"),
    Column("doppler_hz", "float64", "Hz", "truth",
           "Doppler from the node motion (positive = closing; 0 for static nodes)"),
    Column("aod_az_deg", "float64", "deg", "truth", "Departure azimuth"),
    Column("aod_el_deg", "float64", "deg", "truth", "Departure elevation"),
    Column("aoa_az_deg", "float64", "deg", "truth", "Arrival azimuth"),
    Column("aoa_el_deg", "float64", "deg", "truth", "Arrival elevation"),
    Column("num_interactions", "int64", "", "truth", "Interactions along the path"),
    *ECHO_CHANNEL_COLUMNS,
]

CONVENTIONS = {
    "frame": "world coordinates, Z-up, metres",
    "angles": "degrees",
    "azimuth": "atan2(y, x) about +Z",
    "elevation": "up from the XY plane",
    "arrival": "aoa points from the RX toward the incoming ray (where it came from)",
    "doppler": "positive = closing (Sionna convention)",
    "snr_db": "post-integration: echo power - noise floor + 10 log10(cpi_pulses)",
    "missing": "NaN in float columns and \"\" in string columns mean None",
    "association": (
        "oracle: the ray tracer labels each echo with its target and as direct or "
        "multipath; a real receiver would have to infer both"
    ),
    # v0.1.17 (#36): which echo a links row describes.
    "link_rule": LINK_RULE,
}

# README.txt: the default text is README; the separate layout and the
# result / trajectory split units swap the blocks below (readme_text).
README_INTRO = """SEAM sensing dataset
====================

Exported from the per-frame sensing of stored SEAM scenario results
(Scenario playback with Sensing (ISAC) on). manifest.json lists every column
with its dtype, unit and role, the run constants of each result, the split
and the label balance.

Files
-----
"""
README_FILES_LINKS = """links.<fmt>   one row per (result, frame, TX -> RX link, target): node
              kinematics, the reported echo (range, Doppler, SNR, angles,
              Pd), detection labels, target truth, fusion estimate, EKF track
"""
README_FILES_ECHOES = """echoes.<fmt>  one row per echo path of each frame (include_echo_paths)

Loading
-------
    import numpy as np
"""
README_LOADING_LINKS = """    links = np.load("links.npz", allow_pickle=False)   # one 1-D array per column
    X = np.stack([links["measured_range_m"], links["measured_doppler_hz"]], axis=1)
    y = links["detected"]

    import pandas as pd
    df = pd.read_csv("links.csv")          # empty field = missing (NaN)
    df = pd.read_parquet("links.parquet")  # needs pyarrow
"""
README_ROLES = """
Column roles
------------
meta         ids, split, frame index and time
observation  what a receiver measures or knows: node kinematics, the
             measured range sum / Doppler, their bins, the detection flag
truth        the solver's ground truth: the reported echo's true range,
             Doppler, power, SNR, angles and Pd, the path rows, the target
             position and velocity
label        outcomes drawn with the truth: the detection reason, the
             target id, path types
estimate     the multistatic fusion of that frame and the EKF track (one
             value per target, repeated on each of its link rows; the track
             is NaN / "" when the run had tracking off); their error
             columns use the truth

Caveats
-------
- Association is an oracle: the ray tracer labels each echo with its target
  and as direct or multipath.
- One echo per links row: link SNR, range-sum and Doppler come from the
  single strongest direct echo; if there is no direct echo, from the
  strongest multipath echo (multipath=true). Other echoes of the link are
  only in echoes.<fmt> (manifest conventions.link_rule).
- velocity_true is the trajectory velocity; at a trajectory end (mode
  "once") it can be non-zero while the actor already stands still.
"""
README_SPLIT_FRAME = """- Split is by frame (split.unit "frame", the default): every row of one
  (result, frame) lands in one split, so links of a frame never leak across
  splits. Consecutive frames are still
  correlated; for strict evaluation hold out whole results (split.unit
  "result", or "trajectory" to keep copies of one flight together).
"""
README_CAVEATS_TAIL = """- Results solved before v0.1.13 did not store per-frame TX/RX kinematics:
  those are rebuilt from the current scene (see the export warnings and
  "kinematics_source" in manifest.json).
"""
README = (
    README_INTRO + README_FILES_LINKS + README_FILES_ECHOES + README_LOADING_LINKS
    + README_ROLES + README_SPLIT_FRAME + README_CAVEATS_TAIL
)
README_FILES_SEPARATE = """observations.<fmt>            one row per (result, frame, TX -> RX link,
                              target): ids, node kinematics, the detection
                              flag and the measured range sum / Doppler of
                              a detected echo
observations_detections.<fmt> one row per truth-blind CFAR detection
truth.<fmt>                   the same rows' labels, solver truth,
                              fusion estimate and EKF track
truth_summary.json            the truth-scored run summaries and the
                              label balance
"""
README_LOADING_SEPARATE = """    obs = np.load("observations.npz", allow_pickle=False)  # one 1-D array per column
    X = np.stack([obs["measured_range_m"], obs["measured_doppler_hz"]], axis=1)
    y = np.load("truth.npz", allow_pickle=False)["reason"]   # same rows (join on row)

    import pandas as pd
    df = pd.read_csv("observations.csv").merge(
        pd.read_csv("truth.csv"), on=["result_id", "split", "frame_index", "time_s",
                                      "tx_id", "rx_id", "row"])
"""
SEPARATE_INTRO_END = "the split\n(the label balance is in truth_summary.json)."
README_SPLIT_UNIT = {
    "result": """- Split is by result (split.unit "result"): every frame of one result
  lands in one split, and a retrack result in the split of the run it was
  derived from. Copies of one flight in different results can still land
  in different splits; split.unit "trajectory" keeps them together.
""",
    "trajectory": """- Split is by trajectory (split.unit "trajectory"): every result flying
  one set of target trajectories lands in one split (manifest split.units:
  each result's key and its source: trajectory, flown_path when the scene
  changed since the run, result when no target moves, retrack).
""",
}

README_TRACK_B = """
Track B (schema_version 2)
--------------------------
echoes.<fmt>     also a_re, a_im (dimensionless complex path gain, carrier
                 phase included), tx_power_dbm, interaction_types,
                 rf_material_ids, prim_ids
background.<fmt> one row per H0 / H1 background path of each frame that
                 solved it (include_background_paths); manifest
                 "background_index" maps a cache-hit frame to the frame
                 holding its paths
channel.npz      H_<component>[row, symbol, subcarrier] complex64 per
                 (frame, sensing link) row (include_channel), noiseless; the
                 noise realisation as "noise", H_ls = H_total + noise.
                 manifest "channel": grid, amplitude convention, synthesis
                 formula, noise seed and key

    ch = np.load("channel.npz", allow_pickle=False)
    H = ch["H_total"][0]                       # [symbol, subcarrier]
    f, t = ch["f_hz"], ch["t_s"]               # baseband Hz, s

channel.npz also holds "split" per row (the split of the row's frame) and,
with component "direct", H_direct: the link's direct path after the run's
sensing.direct_path (#25); H_total = echo + background with that direct
path in place of the solved one.
"""

README_SEPARATE = """
Separate layout (layout "separate")
-----------------------------------
observations.<fmt>            the links rows' meta and observation columns;
                              measured_range_m, measured_doppler_hz,
                              range_bin and doppler_bin only where detected
                              is true (NaN elsewhere: a receiver measures no
                              echo it did not detect)
observations_detections.<fmt> one row per truth-blind stored CFAR detection
                              (cfar runs; no row otherwise): cell, range
                              sum, Doppler, statistic, threshold, power,
                              estimated SNR; detection_index is the
                              rank in the frame's truth-blind subset
                              (0, 1, ... per frame, no gaps)
truth.<fmt>                   the links rows' meta, label, truth and
                              estimate columns
truth_summary.json            truth-scored run summaries (detection rates,
                              position errors, target ids, achieved P_FA,
                              the direct-path record), the label balance
                              and the gate-forced detection counts; the
                              manifest keeps only the run constants
Selection of observations_detections (manifest "detections"):
  """ + TRUTH_BLIND_RULE + """.
  The stored detections after them were kept only because they lie inside
  a truth-built oracle gate; they are not exported.
Join observations and truth on (result_id, frame_index, tx_id, rx_id, row);
"row" is the row's index in the combined links table (the links table of
layout "combined"). Limits: observations rows keep the links layout of
one row per (link, target), so their count and order follow the targets;
the detection flag and a detected row's measured value come from the
run's oracle measurement model (threshold runs: the true SNR test and the
true range sum / Doppler, + noise with measurement_noise; cfar runs: the
detection the oracle gate gave that target). A truth-free consumer starts
from observations_detections and the node kinematics. echoes.<fmt>,
background.<fmt> and the noiseless components of channel.npz are solver
truth (manifest "files" roles); only H_ls of channel.npz is observable.
"""


# ------------------------------------------------------------------ sources


def _has_sensing(result: ScenarioResultSet) -> bool:
    return any(f.sensing is not None for f in result.frames)


def _load(store, project_id: str, ref: ResultSetRef) -> ScenarioResultSet:
    try:
        return ScenarioResultSet.model_validate(store.load_json(project_id, ref.uri))
    except (OSError, ValueError) as exc:  # pydantic's ValidationError is a ValueError
        raise SensingDatasetNotFound(
            f"result file missing or unreadable: {ref.uri}"
        ) from exc


def load_sources(
    store,
    project_id: str,
    scene: Scene,
    result_ids: Optional[list[str]],
    *,
    skip_without_sensing: bool = False,
) -> tuple[list[DatasetSource], list[str]]:
    """(sources, warnings): the scenario results to export, ``result_ids``
    in order (404 unknown or unreadable; 400 without sensing frames, or
    skipped with a warning under ``skip_without_sensing``), else every stored
    scenario result that has sensing frames, in ref order (unreadable ones
    skipped with a warning). 400 when nothing is left."""
    refs = [r for r in scene.result_sets if r.kind == "scenario"]
    out: list[DatasetSource] = []
    warnings: list[str] = []
    if result_ids is not None:
        by_id = {r.result_id: r for r in refs}
        for rid in result_ids:
            ref = by_id.get(rid)
            if ref is None:
                raise SensingDatasetNotFound(f"unknown scenario result: {rid}")
            result = _load(store, project_id, ref)
            if _has_sensing(result):
                out.append(DatasetSource(result, ref.label))
            elif skip_without_sensing:
                warnings.append(f"scenario result {rid} has no sensing frames; skipped")
            else:
                raise SensingDatasetError(
                    f"scenario result {rid} has no sensing frames; run the scenario "
                    "with sensing enabled"
                )
        if not out:
            raise SensingDatasetError(
                "none of the listed scenario results has sensing frames; run a "
                "scenario with sensing enabled"
            )
        return out, warnings
    for ref in refs:
        try:
            result = _load(store, project_id, ref)
        except SensingDatasetNotFound as exc:
            warnings.append(f"{exc}; skipped")
            continue
        if _has_sensing(result):
            out.append(DatasetSource(result, ref.label))
    if not out:
        raise SensingDatasetError(
            "no stored scenario result has sensing frames; run a scenario with "
            "sensing enabled"
        )
    return out, warnings


def _require_pyarrow() -> None:
    try:
        import pyarrow  # noqa: F401
        import pyarrow.parquet  # noqa: F401
    except ImportError as exc:
        raise SensingDatasetError(
            "parquet needs pyarrow (pip install \"seam-studio[parquet]\"); "
            "export npz or csv instead"
        ) from exc


# ------------------------------------------------------------------ rows


class _Table:
    def __init__(self, columns: list[Column]):
        self.columns = columns
        self.data: dict[str, list] = {c.name: [] for c in columns}

    def add(self, row: dict[str, Any]) -> None:
        for c in self.columns:
            self.data[c.name].append(_cell(c.dtype, row.get(c.name)))

    def __len__(self) -> int:
        return len(self.data[self.columns[0].name])

    def arrays(self) -> dict[str, np.ndarray]:
        out: dict[str, np.ndarray] = {}
        for c in self.columns:
            values = self.data[c.name]
            if c.dtype == "str":
                out[c.name] = np.array(values, dtype=np.str_)
            elif c.dtype == "bool":
                out[c.name] = np.array(values, dtype=np.bool_)
            elif c.dtype == "int64":
                out[c.name] = np.array(values, dtype=np.int64)
            else:
                out[c.name] = np.array(values, dtype=np.float64)
        return out


def _cell(dtype: str, value: Any) -> Any:
    if dtype == "float64":
        return math.nan if value is None else float(value)
    if dtype == "int64":
        return 0 if value is None else int(value)
    if dtype == "bool":
        return bool(value)
    return "" if value is None else str(value)


def _vec(prefix: str, v: Optional[list[float]]) -> dict[str, Optional[float]]:
    if v is None:
        return {f"{prefix}_{a}": None for a in "xyz"}
    return {f"{prefix}_{a}": float(v[i]) for i, a in enumerate("xyz")}


def _angles(prefix: str, v: Optional[list[float]]) -> dict[str, Optional[float]]:
    if v is None or len(v) < 2:
        return {f"{prefix}_az_deg": None, f"{prefix}_el_deg": None}
    return {f"{prefix}_az_deg": float(v[0]), f"{prefix}_el_deg": float(v[1])}


Kinematics = dict[str, tuple[list[float], list[float]]]


def _frame_kinematics(frame: ScenarioFrame, scene: Scene) -> tuple[Kinematics, bool]:
    """(device id -> (position, velocity), stored) of one frame: the frame's
    own nodes (v0.1.13+), else rebuilt from the current scene the way the
    tracker built them (attached-device positions from device_states,
    velocities from the trajectories)."""
    sensing = frame.sensing
    if sensing is not None and sensing.nodes is not None:
        return {n.id: (list(n.position), list(n.velocity)) for n in sensing.nodes}, True
    positions = {d.id: list(d.position) for d in frame.device_states}
    _, device_velocities = _velocities_at(scene, frame.time_s)
    out: Kinematics = {}
    for dev in scene.devices:
        pos = positions.get(dev.id, list(dev.position))
        vel = device_velocities.get(dev.id, dev.velocity_m_s or [0.0, 0.0, 0.0])
        out[dev.id] = ([float(c) for c in pos], [float(c) for c in vel])
    return out, False


def _estimate_row(est: Optional[TargetEstimate]) -> dict[str, Any]:
    if est is None:
        return {}
    row: dict[str, Any] = {
        "est_status": est.status,
        "n_links_detected": est.n_links_detected,
        "n_links_used": est.n_links_used,
        "position_error_m": est.position_error_m,
        "velocity_error_m_s": est.velocity_error_m_s,
        "gdop": est.gdop,
        "track_status": est.track_status,
        "track_position_error_m": est.track_position_error_m,
        "track_velocity_error_m_s": est.track_velocity_error_m_s,
        "track_position_std_m": est.track_position_std_m,
        "track_updates": est.track_updates,
        "track_gated": est.track_gated,
    }
    row.update(_vec("position_true", est.position_true))
    row.update(_vec("velocity_true", est.velocity_true))
    row.update(_vec("position_est", est.position_est))
    row.update(_vec("velocity_est", est.velocity_est))
    row.update(_vec("track_position", est.track_position))
    row.update(_vec("track_velocity", est.track_velocity))
    return row


def _link_row(
    r: SensingLinkReport, kin: Kinematics, echo: Optional[RayPath]
) -> dict[str, Any]:
    tx = kin.get(r.tx_id)
    rx = kin.get(r.rx_id)
    row: dict[str, Any] = {
        "tx_id": r.tx_id,
        "rx_id": r.rx_id,
        "target_id": r.target_id,
        "bistatic_range_m": r.bistatic_range_m,
        "doppler_hz": r.doppler_hz,
        "echo_power_dbm": r.echo_power_dbm,
        "snr_db": r.snr_db,
        "measured_range_m": r.measured_range_m,
        "measured_doppler_hz": r.measured_doppler_hz,
        "range_bin": r.range_bin,
        "doppler_bin": r.doppler_bin,
        "num_echoes": r.num_echoes,
        "multipath": r.multipath,
        "pd": r.pd,
        "pd_mc": r.pd_mc,
        "detected": r.detected,
        "reason": r.reason,
    }
    row.update(_vec("tx_pos", tx[0] if tx else None))
    row.update(_vec("tx_vel", tx[1] if tx else None))
    row.update(_vec("rx_pos", rx[0] if rx else None))
    row.update(_vec("rx_vel", rx[1] if rx else None))
    row.update(_angles("aod", echo.aod_deg if echo else None))
    row.update(_angles("aoa", echo.aoa_deg if echo else None))
    return row


def _echo_row(p: RayPath, reported: bool) -> dict[str, Any]:
    row: dict[str, Any] = {
        "path_id": p.path_id,
        "tx_id": p.tx_id,
        "rx_id": p.rx_id,
        "target_id": p.target_id,
        "path_type": p.path_type,
        "delay_ns": p.delay_ns,
        "bistatic_range_m": SPEED_OF_LIGHT * p.delay_ns * 1e-9,
        "power_dbm": p.power_dbm,
        "path_gain_db": p.path_gain_db,
        "phase_rad": p.phase_rad,
        "doppler_hz": p.doppler_hz,
        "num_interactions": len(p.interactions),
        "direct": [i.type for i in p.interactions] == ["sensing"],
        "reported": reported,
    }
    row.update(_angles("aod", p.aod_deg))
    row.update(_angles("aoa", p.aoa_deg))
    return row


def _channel_cells(p: RayPath, tx_power_dbm: float) -> dict[str, Any]:
    a = path_gain(p, tx_power_dbm)
    return {
        "a_re": a.real,
        "a_im": a.imag,
        "tx_power_dbm": None if math.isnan(tx_power_dbm) else tx_power_dbm,
        "interaction_types": ";".join(i.type for i in p.interactions),
        "rf_material_ids": ";".join(i.rf_material_id or "" for i in p.interactions),
        "prim_ids": ";".join(i.prim_id or "" for i in p.interactions),
    }


def _background_row(p: RayPath, hypothesis: str, tx_power_dbm: float) -> dict[str, Any]:
    row: dict[str, Any] = {
        "hypothesis": hypothesis,
        "path_id": p.path_id,
        "tx_id": p.tx_id,
        "rx_id": p.rx_id,
        "path_type": p.path_type,
        "delay_ns": p.delay_ns,
        "bistatic_range_m": SPEED_OF_LIGHT * p.delay_ns * 1e-9,
        "power_dbm": p.power_dbm,
        "path_gain_db": p.path_gain_db,
        "phase_rad": p.phase_rad,
        "doppler_hz": p.doppler_hz,
        "num_interactions": len(p.interactions),
        **_channel_cells(p, tx_power_dbm),
    }
    row.update(_angles("aod", p.aod_deg))
    row.update(_angles("aoa", p.aoa_deg))
    return row


def tx_powers(result: ScenarioResultSet, scene: Scene) -> dict[str, float]:
    """TX id -> power [dBm]: power_dbm - path_gain_db of the first stored row
    of that TX (echo or background); the current scene device's power when
    it agrees within 1e-6 dB or no row has a gain; NaN when neither exists."""
    derived: dict[str, float] = {}
    for frame in result.frames:
        s = frame.sensing
        if s is None:
            continue
        for paths in (s.echoes, s.background_h0 or [], s.background_h1 or []):
            for p in paths:
                if p.tx_id not in derived and p.path_gain_db is not None:
                    derived[p.tx_id] = float(p.power_dbm - p.path_gain_db)
    devices = {d.id: float(d.power_dbm) for d in scene.devices if d.kind == "tx"}
    out: dict[str, float] = {}
    for tx in {*derived, *devices}:
        d, dev = derived.get(tx), devices.get(tx)
        if dev is not None and (d is None or abs(d - dev) <= 1e-6):
            out[tx] = dev
        else:
            out[tx] = d if d is not None else math.nan
    return out


def _tx_power(powers: dict[str, float], tx_id: str) -> float:
    return powers.get(tx_id, math.nan)


def _background_index(result: ScenarioResultSet) -> list[list[Optional[int]]]:
    """[frame_index, h0 source frame | None, h1 source frame | None] per
    sensing frame; None also where the hypothesis was not stored
    (sensing.background.store) or its solve failed."""

    def source(meta) -> Optional[int]:
        if meta is None or not meta.stored or meta.error is not None:
            return None
        return meta.source_frame

    out: list[list[Optional[int]]] = []
    for i, frame in enumerate(result.frames):
        s = frame.sensing
        if s is None:
            continue
        meta = s.background_meta
        out.append([
            i,
            source(meta.h0) if meta is not None else None,
            source(meta.h1) if meta is not None else None,
        ])
    return out


def unstored_backgrounds(result: ScenarioResultSet) -> set[str]:
    """Hypotheses ("h0" / "h1") the run solved but did not keep
    (sensing.background.store), so no export can rebuild them."""
    out: set[str] = set()
    for frame in result.frames:
        meta = frame.sensing.background_meta if frame.sensing is not None else None
        if meta is None:
            continue
        for name, hyp in (("h0", meta.h0), ("h1", meta.h1)):
            if hyp is not None and not hyp.stored and hyp.error is None:
                out.add(name)
    return out


def _solved_backgrounds(result: ScenarioResultSet) -> set[str]:
    out: set[str] = set()
    for frame in result.frames:
        meta = frame.sensing.background_meta if frame.sensing is not None else None
        if meta is not None:
            out |= {name for name, hyp in (("h0", meta.h0), ("h1", meta.h1)) if hyp is not None}
    return out


# ------------------------------------------------------------------ channel


@dataclass
class ChannelPlan:
    """What channel.npz will hold; built (and checked) before any write."""

    options: ChannelExportOptions
    num: Any  # Numerology of the first result (every result shares the grid)
    f_hz: np.ndarray
    t_s: np.ndarray
    # (source index, frame index, tx_id, rx_id) per row, export order.
    rows: list[tuple[int, int, str, str]]
    waveforms: dict[str, dict]
    waveform_sources: dict[str, str]
    seeds: dict[str, int]
    noise_figure_db: dict[str, float]
    n0_dbm_per_re: dict[str, float]
    powers: dict[str, dict[str, float]]
    nums: dict[str, Any]
    elements: int
    warnings: list[str] = field(default_factory=list)
    # result id -> the run's sensing.direct_path when not all "keep" (#25),
    # and the carrier a synthesized direct path needs.
    direct: dict[str, DirectPathOptions] = field(default_factory=dict)
    frequencies: dict[str, float] = field(default_factory=dict)

    def array_names(self) -> list[str]:
        names = [f"H_{c}" for c in self.options.components]
        if self.options.noise.enabled:
            names.append("noise")
        if self.options.pilot_ls:
            names.append("H_ls")
        return names


def _result_waveform(
    result: ScenarioResultSet, opts: ChannelExportOptions
) -> tuple[WaveformOptions, str, float]:
    from seam_studio.services.numerology import GRID_S

    meta = result.metadata.get("sensing") or {}
    run_options = meta.get("options") or {}
    cpi_s = float(run_options.get("cpi_s", meta.get("cpi_s", 0.01)))
    if opts.waveform is not None:
        return opts.waveform, "request", cpi_s
    if run_options.get("waveform") is not None:
        return WaveformOptions.model_validate(run_options["waveform"]), "run", cpi_s
    return GRID_S, "grid_s_default", cpi_s


def run_direct_path(result: ScenarioResultSet) -> Optional[DirectPathOptions]:
    """The run's sensing.direct_path when any mode is not "keep" (#25)."""
    raw = ((result.metadata.get("sensing") or {}).get("options") or {}).get("direct_path")
    if not isinstance(raw, dict):
        return None
    options = DirectPathOptions.model_validate(raw)
    return options if options.active() else None


def _result_frequency(result: ScenarioResultSet) -> Optional[float]:
    for value in (
        result.metadata.get("frequency_hz"),
        (result.metadata.get("sensing") or {}).get("frequency_hz"),
        (result.metadata.get("config_snapshot") or {}).get("frequency_hz"),
    ):
        if value is not None:
            return float(value)
    return None


def _reject_retrack_channel(result: ScenarioResultSet) -> None:
    """400 for a retrack result (#28) under include_channel: its frames carry
    no echoes and no background, so every channel tensor would be zero next
    to rows that read detected. Name the source run to export instead."""
    if result.backend != RETRACK_BACKEND:
        return
    origin = (result.metadata.get("retrack") or {}).get("source_result_id", "unknown")
    raise SensingDatasetError(
        f"include_channel: {result.result_id} is a retrack of {origin} (fusion + tracking "
        f"only, no echoes or background, so its channel would be all zero); export {origin} "
        "instead, or list result_ids without retrack results"
    )


def plan_channel(
    sources: list[DatasetSource], scene: Scene, opts: ChannelExportOptions
) -> ChannelPlan:
    """Resolve every result's grid (one shared grid, else 400), the rows,
    seeds, noise levels and the element count (400 beyond max_elements)."""
    from seam_studio.services.numerology import resolve_numerology
    from seam_studio.services.sensing import SensingRequestError
    from seam_studio.services.sensing_detection import sensing_link_pairs

    rows: list[tuple[int, int, str, str]] = []
    warnings: list[str] = []
    waveforms: dict[str, dict] = {}
    sources_of: dict[str, str] = {}
    seeds: dict[str, int] = {}
    nfs: dict[str, float] = {}
    n0s: dict[str, float] = {}
    powers: dict[str, dict[str, float]] = {}
    nums: dict[str, Any] = {}
    direct: dict[str, DirectPathOptions] = {}
    frequencies: dict[str, float] = {}
    first: Optional[tuple[str, Any, np.ndarray, np.ndarray]] = None
    for k, src in enumerate(sources):
        result = src.result
        rid = result.result_id
        _reject_retrack_channel(result)
        waveform, how, cpi_s = _result_waveform(result, opts)
        try:
            num = resolve_numerology(waveform, cpi_s)
        except SensingRequestError as exc:
            raise SensingDatasetError(f"include_channel: result {rid}: {exc}") from exc
        f, t = num.axes(opts.subcarriers)
        if first is None:
            first = (rid, num, f, t)
        elif not (
            np.array_equal(f, first[2])
            and np.array_equal(t, first[3])
            and num.n_active_sc == first[1].n_active_sc
            and num.scs_hz == first[1].scs_hz
        ):
            raise SensingDatasetError(
                f"include_channel: results {first[0]} and {rid} resolve to different "
                f"channel grids ({len(first[2])} x {len(first[3])} vs {len(f)} x {len(t)} "
                "subcarriers x symbols, or other frequencies / symbol times); export them "
                "separately or set include_channel.waveform"
            )
        unstored = unstored_backgrounds(result)
        if unstored:
            # total follows the CFAR map: H1 when the run solved it, else H0.
            needed = {c[len("background_"):] for c in opts.components if c.startswith("background_")}
            if "total" in opts.components or "direct" in opts.components or opts.pilot_ls:
                needed.add("h1" if "h1" in _solved_backgrounds(result) else "h0")
            lost = sorted(needed & unstored)
            if lost:
                store = ((result.metadata.get("sensing") or {}).get("options") or {}).get(
                    "background", {}
                ).get("store", "h0")
                raise SensingDatasetError(
                    f"include_channel: result {rid} solved {' and '.join(h.upper() for h in lost)} "
                    f"but did not store it (sensing.background.store '{store}'), so the "
                    "requested components cannot be rebuilt; components 'background_h1', "
                    "'total' and pilot_ls with an H1 run need store 'both' (or export "
                    "'echo' / 'background_h0' only)"
                )
        meta = result.metadata.get("sensing") or {}
        run_options = meta.get("options") or {}
        snapshot = result.metadata.get("config_snapshot") or {}
        nf = float(snapshot.get("noise_figure_db", meta.get("noise_figure_db", 7.0)))
        waveforms[rid] = waveform.model_dump(mode="json")
        sources_of[rid] = how
        seeds[rid] = int(
            opts.noise.seed if opts.noise.seed is not None else run_options.get("noise_seed", 0)
        )
        nfs[rid] = nf
        n0s[rid] = (
            float(opts.noise.n0_dbm_per_re)
            if opts.noise.n0_dbm_per_re is not None
            else num.n0_dbm_per_re(nf)
        )
        nums[rid] = num
        powers[rid] = tx_powers(result, scene)
        dp = run_direct_path(result)
        if dp is not None:
            freq = _result_frequency(result)
            if freq is None:
                raise SensingDatasetError(
                    f"include_channel: result {rid} records no carrier frequency; its "
                    "sensing.direct_path cannot be synthesized"
                )
            direct[rid] = dp
            frequencies[rid] = freq
        skipped: set[str] = set()
        for i, frame in enumerate(result.frames):
            if frame.sensing is None:
                continue
            for tx, rx in sensing_link_pairs(result, frame):
                if math.isnan(_tx_power(powers[rid], tx)):
                    skipped.add(tx)
                    continue
                rows.append((k, i, tx, rx))
        if skipped:
            warnings.append(
                f"result {rid}: TX power of {', '.join(sorted(skipped))} unknown (no stored "
                "path gain, not in the current scene); its links are not in channel.npz"
            )
    if opts.noise.enabled:
        by_seed: dict[int, list[str]] = {}
        for rid, seed in seeds.items():
            by_seed.setdefault(seed, []).append(rid)
        for seed, rids in by_seed.items():
            if len(rids) > 1:
                warnings.append(
                    f"results {', '.join(rids)} share noise seed {seed}: their noise is "
                    "identical on equal (frame, tx, rx) keys"
                )
    assert first is not None
    _, num0, f0, t0 = first
    n_arrays = len(opts.components) + int(opts.noise.enabled) + int(opts.pilot_ls)
    elements = len(rows) * len(t0) * len(f0) * n_arrays
    if elements > opts.max_elements:
        raise SensingDatasetError(
            f"include_channel: {len(rows)} rows x {len(t0)} symbols x {len(f0)} subcarriers x "
            f"{n_arrays} arrays = {elements} complex64 elements; at most "
            f"include_channel.max_elements = {opts.max_elements} (export fewer results, use "
            "subcarriers 'pilot' or fewer components)"
        )
    return ChannelPlan(
        options=opts, num=num0, f_hz=f0, t_s=t0, rows=rows, waveforms=waveforms,
        waveform_sources=sources_of, seeds=seeds, noise_figure_db=nfs, n0_dbm_per_re=n0s,
        powers=powers, nums=nums, elements=elements, warnings=warnings,
        direct=direct, frequencies=frequencies,
    )


def build_channel_arrays(
    sources: list[DatasetSource],
    plan: ChannelPlan,
    split_of: Optional[dict[tuple[int, int], str]] = None,
    scene: Optional[Scene] = None,
) -> tuple[dict[str, np.ndarray], list[str]]:
    """channel.npz arrays: row metadata (with each row's split when
    ``split_of`` maps (source index, frame index) -> split), the grid axes,
    sigma_h2 / es_dbm_per_re per row, H_<component> (noiseless), noise,
    H_ls. A run with an active sensing.direct_path (#25) gets its direct
    path treated in total / H_ls (and the "direct" component); ``scene``
    rebuilds node kinematics a pre-v0.1.13 frame did not store."""
    from seam_studio.services.sensing_background import resolve_background

    opts = plan.options
    comps = opts.components
    n_rows, n_sym, n_sc = len(plan.rows), len(plan.t_s), len(plan.f_hz)
    shape = (n_rows, n_sym, n_sc)
    out: dict[str, np.ndarray] = {
        "row": np.arange(n_rows, dtype=np.int64),
        "result_id": np.array(
            [sources[k].result.result_id for k, _, _, _ in plan.rows], dtype=np.str_
        ).reshape(n_rows),
        **(
            {"split": np.array(
                [split_of[(k, i)] for k, i, _, _ in plan.rows], dtype=np.str_
            ).reshape(n_rows)}
            if split_of is not None
            else {}
        ),
        "frame_index": np.array([i for _, i, _, _ in plan.rows], dtype=np.int64).reshape(n_rows),
        "time_s": np.array(
            [sources[k].result.frames[i].time_s for k, i, _, _ in plan.rows], dtype=np.float64
        ).reshape(n_rows),
        "tx_id": np.array([tx for _, _, tx, _ in plan.rows], dtype=np.str_).reshape(n_rows),
        "rx_id": np.array([rx for _, _, _, rx in plan.rows], dtype=np.str_).reshape(n_rows),
        "f_hz": plan.f_hz.copy(),
        "t_s": plan.t_s.copy(),
        "sigma_h2": np.empty(n_rows, dtype=np.float64),
        "es_dbm_per_re": np.empty(n_rows, dtype=np.float64),
    }
    tensors = {c: np.zeros(shape, dtype=np.complex64) for c in comps}
    noise = np.empty(shape, dtype=np.complex64) if opts.noise.enabled else None
    h_ls = np.empty(shape, dtype=np.complex64) if opts.pilot_ls else None
    need_bg = opts.pilot_ls or any(c != "echo" for c in comps)
    need_echo = opts.pilot_ls or "echo" in comps or "total" in comps
    missing: dict[tuple[str, str], int] = {}
    # Per hypothesis the current path list and its per-link grids. Rows are
    # frame-major and a cache-hit frame resolves to its source frame's very
    # list, so a static H0 is synthesized once per link while a per-frame H1
    # is dropped as soon as the next frame's list arrives.
    bg_cache: dict[str, tuple[list[RayPath], dict[tuple[str, str], np.ndarray]]] = {}
    zeros = np.zeros((n_sym, n_sc), dtype=np.complex128)
    # Direct-path grids per (source index, link): (map path list, node
    # signature, treated background grid, direct grid), recomputed when
    # either changes. The source index is part of the key: without a solved
    # background every result's map list is None, and the grids depend on
    # the result's direct_path options, carrier and TX power.
    dp_cache: dict[tuple[int, str, str], tuple] = {}
    # keep runs' solved LoS grids per link of the current map path list.
    los_cache: dict[str, tuple[list[RayPath], dict[tuple[str, str], np.ndarray]]] = {}
    kin_cache: dict[tuple[int, int], Kinematics] = {}
    scene_devices = {d.id: d for d in scene.devices} if scene is not None else {}

    def kinematics(k: int, i: int) -> Kinematics:
        if (k, i) not in kin_cache:
            frame = sources[k].result.frames[i]
            if frame.sensing is not None and frame.sensing.nodes is not None:
                kin_cache[(k, i)] = {
                    n.id: (list(n.position), list(n.velocity)) for n in frame.sensing.nodes
                }
            elif scene is not None:
                kin_cache[(k, i)] = _frame_kinematics(frame, scene)[0]
            else:
                kin_cache[(k, i)] = {}
            if len(kin_cache) > 4:
                kin_cache.pop(next(iter(kin_cache)))
        return kin_cache[(k, i)]

    def direct_grids(
        rid: str, k: int, i: int, map_paths: Optional[list[RayPath]], tx: str, rx: str,
        p_tx: float,
    ) -> tuple[np.ndarray, np.ndarray]:
        """(the map background with its direct path treated, the direct path
        alone) of an active run (#25)."""
        kin = kinematics(k, i)
        if tx not in kin or rx not in kin:
            raise SensingDatasetError(
                f"include_channel: result {rid} frame {i} has no kinematics for {tx} / {rx}; "
                "its sensing.direct_path cannot be placed"
            )
        sig = (repr(kin[tx]), repr(kin[rx]))
        cached = dp_cache.get((k, tx, rx))
        if cached is not None and cached[0] is map_paths and cached[1] == sig:
            return cached[2], cached[3]
        own = (
            [p for p in map_paths if p.tx_id == tx and p.rx_id == rx]
            if map_paths is not None
            else None
        )
        pair = (
            (scene_devices[tx], scene_devices[rx])
            if tx in scene_devices and rx in scene_devices
            else None
        )
        treated, direct, _ = transform_link(
            own, tx, rx, kin[tx], kin[rx], plan.direct[rid], plan.frequencies[rid], p_tx,
            devices=pair,
        )
        grids = (
            synthesize_cfr(treated, plan.f_hz, plan.t_s, p_tx),
            synthesize_cfr(direct, plan.f_hz, plan.t_s, p_tx),
        )
        dp_cache[(k, tx, rx)] = (map_paths, sig, *grids)
        return grids

    def keep_direct(paths: Optional[list[RayPath]], tx: str, rx: str, p_tx: float):
        """The solved LoS of a keep run's link (v0.1.16 maps), once per link
        of each distinct map path list."""
        if paths is None:
            return zeros
        current = los_cache.get("map")
        if current is None or current[0] is not paths:
            current = los_cache["map"] = (paths, {})
        grids = current[1]
        if (tx, rx) not in grids:
            los = [p for p in paths if p.tx_id == tx and p.rx_id == rx and p.path_type == "los"]
            grids[(tx, rx)] = synthesize_cfr(los, plan.f_hz, plan.t_s, p_tx)
        return grids[(tx, rx)]

    def background(
        which: str, paths: Optional[list[RayPath]], tx: str, rx: str, p_tx: float
    ):
        if paths is None:
            return None
        current = bg_cache.get(which)
        if current is None or current[0] is not paths:
            current = bg_cache[which] = (paths, {})
        grids = current[1]
        if (tx, rx) not in grids:
            mine = [p for p in paths if p.tx_id == tx and p.rx_id == rx]
            grids[(tx, rx)] = synthesize_cfr(mine, plan.f_hz, plan.t_s, p_tx)
        return grids[(tx, rx)]

    last_source = None
    for row, (k, i, tx, rx) in enumerate(plan.rows):
        if k != last_source:
            # Rows are source-major: an earlier result's direct-path and LoS
            # grids cannot be hit again, so they are freed (one entry per link).
            dp_cache.clear()
            los_cache.clear()
            last_source = k
        result = sources[k].result
        rid = result.result_id
        sensing = result.frames[i].sensing
        assert sensing is not None
        num = plan.nums[rid]
        p_tx = _tx_power(plan.powers[rid], tx)
        sigma2 = float(num.sigma_h2(p_tx, plan.noise_figure_db[rid], opts.noise.n0_dbm_per_re))
        out["sigma_h2"][row] = sigma2
        out["es_dbm_per_re"][row] = num.es_dbm_per_re(p_tx)
        h_echo = zeros
        if need_echo:
            echoes = [
                p for p in sensing.echoes
                if p.target_id is not None and p.tx_id == tx and p.rx_id == rx
            ]
            h_echo = synthesize_cfr(echoes, plan.f_hz, plan.t_s, p_tx)
        h0 = h1 = None
        h0_paths = h1_paths = None
        if need_bg:
            h0_paths = resolve_background(result.frames, i, "h0")
            h1_paths = resolve_background(result.frames, i, "h1")
            h0 = background("h0", h0_paths, tx, rx, p_tx)
            h1 = background("h1", h1_paths, tx, rx, p_tx)
        bg = h1 if h1 is not None else h0
        map_paths = h1_paths if h1_paths is not None else h0_paths
        h_direct = None
        if rid in plan.direct and need_bg:
            bg, h_direct = direct_grids(rid, k, i, map_paths, tx, rx, p_tx)
        elif "direct" in comps:
            # keep: the solved LoS as it is (v0.1.16 maps).
            h_direct = keep_direct(map_paths, tx, rx, p_tx)
        total = h_echo + bg if bg is not None else h_echo
        for c in comps:
            if c == "echo":
                tensors[c][row] = h_echo
            elif c == "total":
                tensors[c][row] = total
            elif c == "direct":
                tensors[c][row] = h_direct
            else:
                h = h0 if c == "background_h0" else h1
                if h is None:
                    missing[(rid, c)] = missing.get((rid, c), 0) + 1
                else:
                    tensors[c][row] = h
        if noise is not None:
            w = noise_frame(plan.seeds[rid], i, tx, rx, (n_sym, n_sc), sigma2)
            noise[row] = w
            if h_ls is not None:
                h_ls[row] = total + w
    for c in comps:
        out[f"H_{c}"] = tensors[c]
    if noise is not None:
        out["noise"] = noise
    if h_ls is not None:
        out["H_ls"] = h_ls
    warnings = [
        f"result {rid}: {n} channel rows have no {c[len('background_'):].upper()} background "
        f"(not solved in that run); H_{c} is zero there"
        for (rid, c), n in missing.items()
    ]
    return out, warnings


def _channel_manifest(plan: ChannelPlan) -> dict:
    opts = plan.options
    return {
        "file": CHANNEL_FILE,
        "kind": opts.kind,
        "subcarriers": opts.subcarriers,
        "components": list(opts.components),
        "arrays": plan.array_names(),
        "rows": len(plan.rows),
        "elements": plan.elements,
        "tensor_layout": "H[row, symbol, subcarrier]",
        "waveform": plan.waveforms,
        "waveform_source": plan.waveform_sources,
        "numerology": plan.num.as_dict(),
        "noise": {
            "enabled": opts.noise.enabled,
            "n0_dbm_per_re": plan.n0_dbm_per_re,
            "seed": plan.seeds,
            "key": NOISE_KEY,
        },
        "pilot_ls": opts.pilot_ls,
        "total": (
            "echo + background H1 when solved, else H0 when solved, else echo alone"
            if not plan.direct
            else "echo + background H1 when solved, else H0 when solved, its direct (LoS) "
            "path treated per the run's sensing.direct_path (direct_path below; a "
            "synthesized one when none was solved)"
        ),
        "amplitude_convention": AMPLITUDE_CONVENTION,
        "synthesis": SYNTHESIS_FORMULA,
        **(
            {
                "direct_path": {
                    rid: options.model_dump(mode="json") for rid, options in plan.direct.items()
                },
                "direct_path_note": DIRECT_PATH_NOTE,
            }
            if plan.direct
            else {}
        ),
        **(
            {"direct": (
                "H_direct: the direct (LoS) path of the map's background alone after the "
                "run's sensing.direct_path (keep: as solved; zero when none)"
            )}
            if "direct" in opts.components
            else {}
        ),
    }


def _write_npz_entry(
    zf: zipfile.ZipFile, name: str, arrays: dict[str, np.ndarray], when: tuple
) -> tuple[str, int]:
    """Uncompressed npz streamed into the zip entry (never whole in memory);
    (sha256, bytes) of the entry."""
    info = zipfile.ZipInfo(name, date_time=when)
    info.compress_type = zipfile.ZIP_STORED
    with _HashingWriter(zf.open(info, "w", force_zip64=True)) as fh:
        np.savez(fh, **arrays)  # type: ignore[arg-type]
    return fh.sha256.hexdigest(), fh.size


def _reproduces(actor, result: ScenarioResultSet) -> bool:
    """The actor's current scene motion (its trajectory, or its authored
    position without one) gives its stored position in every frame."""
    return all(
        math.dist(actor_position_at(actor, frame.time_s), st.position) <= TRAJECTORY_TOL_M
        for frame in result.frames
        for st in frame.actor_states
        if st.id == actor.id
    )


def _trajectory_key(result: ScenarioResultSet, scene: Scene) -> tuple[str, str, Optional[str]]:
    """(unit key, source, warning) of one result under split.unit
    "trajectory". trajectory: the current scene reproduces every target
    actor's (metadata.sensing.target_ids) stored position in every frame
    (TRAJECTORY_TOL_M) and at least one target has a trajectory -> sha256
    of {target_ids, the trajectories' JSON; a target without trajectory as
    {"static": its position}}; flown_path: otherwise (the scene changed
    since the run) when a target moves -> sha256 of the stored target
    states (time, position, orientation, 1e-6); result: no target or none
    moves."""
    rid = result.result_id
    target_ids = sorted((result.metadata.get("sensing") or {}).get("target_ids") or [])
    if not target_ids:
        return f"result:{rid}", "result", None
    actors = {a.id: a for a in scene.actors}
    states: dict[str, list[list[float]]] = {aid: [] for aid in target_ids}
    complete = True
    for frame in result.frames:
        by_id = {st.id: st for st in frame.actor_states}
        for aid in target_ids:
            st = by_id.get(aid)
            if st is None:
                complete = False
                continue
            states[aid].append([
                round(float(frame.time_s), 6),
                *(round(float(c), 6) for c in st.position),
                *(round(float(c), 6) for c in st.orientation_deg),
            ])
    definitions: dict[str, Any] = {}
    flying = False
    for aid in target_ids:
        actor = actors.get(aid)
        if actor is None or not complete or not _reproduces(actor, result):
            break
        if actor.trajectory is not None and actor.trajectory.waypoints:
            definitions[aid] = actor.trajectory.model_dump(mode="json")
            flying = True
        else:
            # A parked co-target: its authored position (the frames agree).
            definitions[aid] = {"static": [round(float(c), 6) for c in actor.position]}
    else:
        if flying:
            blob = json.dumps(
                {"target_ids": target_ids, "trajectories": definitions},
                sort_keys=True, separators=(",", ":"),
            )
            key = "trajectory:" + hashlib.sha256(blob.encode("utf-8")).hexdigest()
            return key, "trajectory", None
        return f"result:{rid}", "result", None
    moving = any(len({tuple(row[1:]) for row in rows}) > 1 for rows in states.values())
    if complete and moving:
        blob = json.dumps({"target_ids": target_ids, "states": states}, separators=(",", ":"))
        return (
            "flown_path:" + hashlib.sha256(blob.encode("utf-8")).hexdigest(),
            "flown_path",
            f"split.unit trajectory: the current scene's trajectory of {', '.join(target_ids)} "
            f"does not reproduce result {rid}'s frames (the scene changed since the run); its "
            "unit is the flown path stored in the result",
        )
    return f"result:{rid}", "result", None


def _retrack_root(result: ScenarioResultSet, by_id: dict[str, ScenarioResultSet]) -> Optional[str]:
    """Result id a retrack result (#28) was derived from, followed through
    the retracks of this export (and, where the chain leaves the export,
    metadata.retrack.root_result_id when recorded); None for a solved run."""
    if result.backend != RETRACK_BACKEND:
        return None
    seen = {result.result_id}
    current = result
    while True:
        info = current.metadata.get("retrack")
        source = info.get("source_result_id") if isinstance(info, dict) else None
        if not isinstance(source, str) or source in seen:
            return None  # no readable source (or a cycle): a unit of its own
        parent = by_id.get(source)
        if parent is None:
            # The chain leaves the export: key on the solved run it records.
            root = info.get("root_result_id")
            return root if isinstance(root, str) else source
        if parent.backend != RETRACK_BACKEND:
            return source
        seen.add(source)
        current = parent


def split_unit_keys(
    sources: list["DatasetSource"], scene: Scene, unit: str
) -> tuple[list[str], list[str], list[str]]:
    """(unit key, unit source, warnings) per source for split.unit "result"
    (key = the source index) or "trajectory" (_trajectory_key). A retrack
    result (source "retrack") takes the key of the solved run it was derived
    from when that run is exported too; else, under "result", the key
    "retrack_of:<source id>" (so retracks of one run stay together)."""
    by_id = {src.result.result_id: src.result for src in sources}
    index = {src.result.result_id: k for k, src in enumerate(sources)}
    roots = [_retrack_root(src.result, by_id) for src in sources]
    keys: list[str] = []
    kinds: list[str] = []
    warnings: list[str] = []
    for k, src in enumerate(sources):
        root = roots[k]
        if root is not None and (root in index or unit == "result"):
            keys.append("")  # filled below from the root's key
            kinds.append("retrack")
            continue
        if unit == "result":
            keys.append(f"result:{k}")
            kinds.append("result")
            continue
        key, kind, warning = _trajectory_key(src.result, scene)
        keys.append(key)
        kinds.append(kind)
        if warning is not None:
            warnings.append(warning)
    for k, root in enumerate(roots):
        if kinds[k] == "retrack":
            assert root is not None
            keys[k] = keys[index[root]] if root in index else f"retrack_of:{root}"
    return keys, kinds, warnings


def split_counts(num_frames: int, split) -> list[int]:
    """[train, val, test] frame counts: the fractions x F by largest
    remainder (ties to the smaller fraction, then train, val, test), so they
    sum to F and a fraction of 0 never gets a frame."""
    fractions = (split.train, split.val, split.test)
    exact = [f * num_frames for f in fractions]
    counts = [math.floor(e) for e in exact]
    order = sorted(
        (i for i in range(3) if fractions[i] > 0.0),
        key=lambda i: (-(exact[i] - counts[i]), fractions[i], i),
    )
    for k in range(max(0, num_frames - sum(counts))):
        counts[order[k % len(order)]] += 1
    return counts


def assign_splits(num_frames: int, split) -> list[str]:
    """Split label per frame unit (export order). None: "all". Else the units
    are permuted with default_rng(seed); the first split_counts train are
    train, the next val, the rest test."""
    if split is None:
        return ["all"] * num_frames
    perm = np.random.default_rng(split.seed).permutation(num_frames)
    n_train, n_val, _ = split_counts(num_frames, split)
    labels = [""] * num_frames
    for k, unit in enumerate(perm):
        labels[int(unit)] = (
            "train" if k < n_train else ("val" if k < n_train + n_val else "test")
        )
    return labels


# ------------------------------------------------------------------ writers


class _HashingWriter(io.BufferedIOBase):
    """Write-through wrapper of a zip entry stream that keeps the sha256 and
    byte count of what passes (the manifest's "files", #29)."""

    def __init__(self, inner):
        self._inner = inner
        self.sha256 = hashlib.sha256()
        self.size = 0

    def writable(self) -> bool:
        return True

    def write(self, b) -> int:  # type: ignore[override]
        view = memoryview(b).cast("B")
        self.sha256.update(view)
        self.size += view.nbytes
        self._inner.write(view)
        return view.nbytes

    def flush(self) -> None:
        if not self._inner.closed:
            self._inner.flush()

    def close(self) -> None:
        if self.closed:
            return
        try:
            super().close()
        finally:
            self._inner.close()


def _file_entry(data_sha: str, size: int, role: str) -> dict:
    return {"sha256": data_sha, "bytes": size, "role": role}


def _npz_bytes(arrays: dict[str, np.ndarray]) -> bytes:
    buf = io.BytesIO()
    np.savez_compressed(buf, **arrays)  # type: ignore[arg-type]
    return buf.getvalue()


def _write_csv(fh, table: _Table) -> None:
    """Row by row into ``fh`` (the zip entry), never the whole text in memory."""
    writer = csv.writer(fh, lineterminator="\n")
    writer.writerow([c.name for c in table.columns])
    fmt = {
        "float64": lambda v: "" if math.isnan(v) else repr(float(v)),
        "int64": lambda v: str(int(v)),
        "bool": lambda v: "true" if v else "false",
        "str": lambda v: v,
    }
    cols = [(table.data[c.name], fmt[c.dtype]) for c in table.columns]
    for i in range(len(table)):
        writer.writerow([f(values[i]) for values, f in cols])


def _parquet_bytes(table: _Table, arrays: dict[str, np.ndarray]) -> bytes:
    import pyarrow as pa
    import pyarrow.parquet as pq

    types = {"float64": pa.float64(), "int64": pa.int64(), "bool": pa.bool_(), "str": pa.string()}
    pa_table = pa.table(
        {
            c.name: pa.array(
                arrays[c.name].tolist() if c.dtype == "str" else arrays[c.name],
                type=types[c.dtype],
            )
            for c in table.columns
        }
    )
    sink = pa.BufferOutputStream()
    pq.write_table(pa_table, sink)
    return sink.getvalue().to_pybytes()


def _open_zip(out_dir: Path, stamp: str) -> tuple[zipfile.ZipFile, Path]:
    """A new zip named sensing_dataset_<stamp>[_n].zip (exclusive create)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    n = 1
    while True:
        name = f"sensing_dataset_{stamp}" + (f"_{n}" if n > 1 else "") + ".zip"
        path = out_dir / name
        try:
            return zipfile.ZipFile(path, "x", compression=zipfile.ZIP_DEFLATED), path
        except FileExistsError:
            n += 1


def _column_specs(columns: list[Column]) -> list[dict]:
    return [
        {"name": c.name, "dtype": c.dtype, "unit": c.unit, "role": c.role,
         "description": c.description}
        for c in columns
    ]


# ------------------------------------------------------------------ export


def count_rows(sources: list[DatasetSource], include_echo_paths: bool) -> tuple[int, int]:
    """(link rows, echo rows) the export would write."""
    links = echoes = 0
    for src in sources:
        for frame in src.result.frames:
            if frame.sensing is None:
                continue
            links += len(frame.sensing.links)
            if include_echo_paths:
                echoes += len(frame.sensing.echoes)
    return links, echoes


def count_background_rows(sources: list[DatasetSource]) -> int:
    """Background rows include_background_paths would write (solved frames)."""
    n = 0
    for src in sources:
        for frame in src.result.frames:
            s = frame.sensing
            if s is not None:
                n += len(s.background_h0 or []) + len(s.background_h1 or [])
    return n


def stored_detection_cap(result: ScenarioResultSet) -> int:
    """max_detections_per_link the run stored its detections with:
    metadata.sensing.detection.stored_selection (results of unreleased
    pre-review builds), else the run's options, else the schema default
    (metadata_dump drops a default)."""
    meta = result.metadata.get("sensing") or {}
    selection = (meta.get("detection") or {}).get("stored_selection") or {}
    cap = selection.get("max_detections_per_link")
    if cap is None:
        cap = ((meta.get("options") or {}).get("detection") or {}).get("max_detections_per_link")
    return int(cap) if cap is not None else DetectionOptions().max_detections_per_link


def count_detection_rows(sources: list[DatasetSource]) -> int:
    """Truth-blind stored CFAR detections (observations_detections rows,
    layout separate)."""
    total = 0
    for src in sources:
        cap = stored_detection_cap(src.result)
        for frame in src.result.frames:
            if frame.sensing is not None and frame.sensing.detections:
                total += len(truth_blind_indices(frame.sensing.detections, cap))
    return total


def _detection_row(d, index: int) -> dict[str, Any]:
    return {
        "detection_index": index,
        "tx_id": d.tx_id,
        "rx_id": d.rx_id,
        "cell_tau": d.cell_tau,
        "cell_nu": d.cell_nu,
        "delay_ns": d.delay_ns,
        "range_sum_m": d.range_sum_m,
        "doppler_hz": d.doppler_hz,
        "statistic": d.statistic,
        "threshold": d.threshold,
        "power_db": d.power_db,
        "snr_est_db": d.snr_est_db,
    }


def _observed_measurements(links: _Table) -> dict[str, list]:
    """MEASUREMENT_COLUMNS of the links rows, NaN where detected is false."""
    detected = links.data["detected"]
    return {
        name: [v if d else math.nan for v, d in zip(links.data[name], detected)]
        for name in MEASUREMENT_COLUMNS
    }


def _split_run_summaries(result_entries: list[dict]) -> tuple[list[dict], dict[str, dict]]:
    """(manifest result entries with only OBSERVABLE_RUN_KEYS in "sensing",
    result id -> the truth-scored rest) for layout "separate"."""
    kept: list[dict] = []
    moved: dict[str, dict] = {}
    for entry in result_entries:
        sensing = entry["sensing"]
        kept.append({
            **entry, "sensing": {k: v for k, v in sensing.items() if k in OBSERVABLE_RUN_KEYS},
        })
        moved[entry["result_id"]] = {
            "sensing": {k: v for k, v in sensing.items() if k not in OBSERVABLE_RUN_KEYS},
        }
    return kept, moved


def readme_text(separate: bool, unit: Optional[str], track_b: bool) -> str:
    """README.txt for the layout and split unit (README for the defaults)."""
    intro, files, loading = README_INTRO, README_FILES_LINKS, README_LOADING_LINKS
    if separate:
        intro = README_INTRO.replace("the split\nand the label balance.", SEPARATE_INTRO_END)
        files, loading = README_FILES_SEPARATE, README_LOADING_SEPARATE
    split = README_SPLIT_UNIT.get(unit or "frame", README_SPLIT_FRAME)
    text = (
        intro + files + README_FILES_ECHOES + loading + README_ROLES + split
        + README_CAVEATS_TAIL
    )
    return text + (README_TRACK_B if track_b else "") + (README_SEPARATE if separate else "")


def _projected(table: _Table, columns: list[Column], extra: dict[str, list]) -> _Table:
    """A table of ``columns`` sharing ``table``'s column lists (plus ``extra``)."""
    out = _Table(columns)
    out.data = {c.name: extra[c.name] if c.name in extra else table.data[c.name] for c in columns}
    return out


def _assign_split_units(
    sources: list[DatasetSource], scene: Scene, split, units: list[tuple[int, int]]
) -> tuple[dict[tuple[int, int], str], Optional[dict], list[str]]:
    """(split per (source, frame), the manifest's unit block or None,
    warnings). frame units (or no split): the v0.1.16 assignment."""
    if split is None or split.unit == "frame":
        return dict(zip(units, assign_splits(len(units), split))), None, []
    keys, kinds, warnings = split_unit_keys(sources, scene, split.unit)
    order = list(dict.fromkeys(keys[k] for k, _ in units))
    labels = dict(zip(order, assign_splits(len(order), split)))
    split_of = {(k, i): labels[keys[k]] for k, i in units}
    counts = dict.fromkeys(("train", "val", "test"), 0)
    for label in labels.values():
        counts[label] += 1
    empty = [
        name for name, frac in (("train", split.train), ("val", split.val), ("test", split.test))
        if frac > 0.0 and counts[name] == 0
    ]
    if empty:
        warnings.append(
            f"split.unit {split.unit}: {len(order)} unit(s) leave {', '.join(empty)} empty "
            "(export more results, or split by frame)"
        )
    block = {
        "num_units": len(order),
        "units_per_split": counts,
        "units": {
            src.result.result_id: {
                "key": keys[k], "source": kinds[k], "split": labels[keys[k]],
            }
            for k, src in enumerate(sources)
            if keys[k] in labels
        },
    }
    return split_of, block, warnings


def export_sensing_dataset(
    project_dir: Path,
    project_id: str,
    scene: Scene,
    sources: list[DatasetSource],
    request: SensingDatasetExportRequest,
    *,
    current_scene_hash: Optional[str] = None,
    now: Optional[datetime] = None,
) -> dict:
    """Write the dataset zip; returns SensingDatasetExportResult fields.
    Validation (pyarrow for parquet, the row caps, the channel grid and
    element count) happens before anything is written."""
    started = time.perf_counter()
    if "parquet" in request.formats:
        _require_pyarrow()
    separate = request.layout == "separate"
    n_links, n_echoes = count_rows(sources, request.include_echo_paths)
    n_detections = count_detection_rows(sources) if separate else 0
    if n_links + n_echoes + n_detections > MAX_SENSING_DATASET_ROWS:
        raise SensingDatasetError(
            f"{n_links} link rows + {n_echoes} echo rows"
            + (f" + {n_detections} detection rows" if n_detections else "")
            + f" = {n_links + n_echoes + n_detections} rows; "
            f"at most {MAX_SENSING_DATASET_ROWS} per export (export fewer results)"
        )
    track_b = request.include_channel is not None or request.include_background_paths
    n_background = 0
    if request.include_background_paths:
        n_background = count_background_rows(sources)
        if n_background > MAX_SENSING_BACKGROUND_ROWS:
            raise SensingDatasetError(
                f"{n_background} background rows; at most {MAX_SENSING_BACKGROUND_ROWS} per "
                "export (export fewer results, or lower sensing.background.max_paths_per_link)"
            )
    plan = (
        plan_channel(sources, scene, request.include_channel)
        if request.include_channel is not None
        else None
    )

    units = [
        (k, i)
        for k, src in enumerate(sources)
        for i, frame in enumerate(src.result.frames)
        if frame.sensing is not None
    ]
    split = request.split
    split_of, unit_block, split_warnings = _assign_split_units(sources, scene, split, units)
    unit = split.unit if split is not None else "frame"

    cfar_runs = any(
        "detection" in (src.result.metadata.get("sensing") or {}) for src in sources
    )
    links = _Table(_link_columns(cfar_runs, unit))
    echoes = _Table(ECHO_COLUMNS + ECHO_CHANNEL_COLUMNS if track_b else ECHO_COLUMNS)
    background = _Table(BACKGROUND_COLUMNS)
    detections = _Table(DETECTION_COLUMNS)
    warnings: list[str] = list(plan.warnings) if plan is not None else []
    warnings += split_warnings
    rows_per_result: dict[str, int] = {}
    result_entries: list[dict] = []
    detection_caps: dict[str, int] = {}
    gate_forced: dict[str, int] = {}
    for k, src in enumerate(sources):
        result = src.result
        rid = result.result_id
        rows_before = len(links)
        if separate:
            detection_caps[rid] = stored_detection_cap(result)
            gate_forced[rid] = 0
        stored_kinematics = True
        missing: set[str] = set()
        powers: dict[str, float] = {}
        if track_b:
            powers = plan.powers[rid] if plan is not None else tx_powers(result, scene)
        for i, frame in enumerate(result.frames):
            sensing = frame.sensing
            if sensing is None:
                continue
            kin, stored = _frame_kinematics(frame, scene)
            stored_kinematics &= stored
            echo_by_id: dict[str, RayPath] = {}
            for p in sensing.echoes:
                echo_by_id.setdefault(p.path_id, p)
            est_by_target = {e.target_id: e for e in sensing.estimates}
            meta = {
                "result_id": rid,
                "split": split_of[(k, i)],
                "frame_index": i,
                "time_s": frame.time_s,
            }
            for r in sensing.links:
                missing.update(d for d in (r.tx_id, r.rx_id) if d not in kin)
                echo = echo_by_id.get(r.path_id) if r.path_id is not None else None
                links.add({
                    **meta,
                    **_estimate_row(est_by_target.get(r.target_id)),
                    **_link_row(r, kin, echo),
                })
            if separate and sensing.detections:
                stored = sensing.detections
                blind = truth_blind_indices(stored, detection_caps[rid])
                gate_forced[rid] += len(stored) - len(blind)
                # detection_index is the rank in the truth-blind subset: the
                # stored position would show the gate-forced cells as gaps.
                for rank, n in enumerate(blind):
                    detections.add({**meta, **_detection_row(stored[n], rank)})
            if request.include_echo_paths:
                reported = {
                    (r.tx_id, r.rx_id, r.target_id, r.path_id)
                    for r in sensing.links if r.path_id is not None
                }
                for p in sensing.echoes:
                    echoes.add({
                        **meta,
                        **_echo_row(p, (p.tx_id, p.rx_id, p.target_id, p.path_id) in reported),
                        **(_channel_cells(p, _tx_power(powers, p.tx_id)) if track_b else {}),
                    })
            if request.include_background_paths:
                for hypothesis, paths in (
                    ("h0", sensing.background_h0), ("h1", sensing.background_h1)
                ):
                    for p in paths or []:
                        background.add({
                            **meta,
                            **_background_row(p, hypothesis, _tx_power(powers, p.tx_id)),
                        })
        rows_per_result[rid] = len(links) - rows_before
        scene_hash = result.metadata.get("scene_hash")
        if not stored_kinematics:
            msg = (
                f"result {rid} predates v0.1.13: tx/rx kinematics reconstructed from "
                "the current scene"
            )
            if scene_hash is not None and current_scene_hash is not None and (
                scene_hash != current_scene_hash
            ):
                msg += " (scene changed since the run)"
            warnings.append(msg)
        if missing:
            warnings.append(
                f"result {rid}: device(s) {', '.join(sorted(missing))} not in the current "
                "scene; their kinematics are NaN"
            )
        sensing_meta = result.metadata.get("sensing") or {}
        result_entries.append({
            "result_id": rid,
            "label": src.label,
            "backend": result.backend,
            "created_at": result.created_at,
            "frequency_hz": result.metadata.get("frequency_hz", sensing_meta.get("frequency_hz")),
            "num_frames": len(result.frames),
            "dt_s": result.metadata.get("dt_s"),
            "num_rows": rows_per_result[rid],
            "scene_hash": scene_hash,
            "current_scene_hash": current_scene_hash,
            "kinematics_source": "frames" if stored_kinematics else "current_scene",
            "sensing": {key: v for key, v in sensing_meta.items() if key != "targets"},
        })

    split_names = ["all"] if request.split is None else ["train", "val", "test"]
    split_col = links.data["split"]
    rows_per_split = {s: sum(1 for v in split_col if v == s) for s in split_names}
    detected = links.data["detected"]
    detected_fraction = (sum(detected) / len(detected)) if detected else None
    reason_counts: dict[str, int] = {}
    for reason in links.data["reason"]:
        reason_counts[reason] = reason_counts.get(reason, 0) + 1

    # (table name, table, file role)
    tables: list[tuple[str, _Table, str]]
    if separate:
        obs_cols, truth_cols = separate_columns(links.columns)
        row_index = {"row": list(range(len(links)))}
        observed = {**row_index, **_observed_measurements(links)}
        tables = [
            ("observations", _projected(links, obs_cols, observed), "observation"),
            ("observations_detections", detections, "observation"),
            ("truth", _projected(links, truth_cols, row_index), "truth"),
        ]
    else:
        tables = [("links", links, "combined")]
    if request.include_echo_paths:
        tables.append(("echoes", echoes, "truth"))
    if request.include_background_paths:
        tables.append(("background", background, "truth"))
    files = ["manifest.json", "README.txt"] + [
        f"{name}.{fmt}" for name, _, _ in tables for fmt in request.formats
    ]
    if separate:
        files.append(TRUTH_SUMMARY_FILE)
    if plan is not None:
        files.append(CHANNEL_FILE)
    created = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    manifest = {
        "schema": SCHEMA,
        "schema_version": SCHEMA_VERSION_TRACK_B if track_b else SCHEMA_VERSION,
        "created_at": created.isoformat(),
        "seam_version": APP_VERSION,
        "project_id": project_id,
        "formats": list(request.formats),
        "tables": {
            name: {"rows": len(table), "files": [f"{name}.{fmt}" for fmt in request.formats]}
            for name, table, _ in tables
        },
        "split": None if split is None else {
            "train": split.train, "val": split.val, "test": split.test,
            "seed": split.seed, "unit": unit, **(unit_block or {}),
        },
        "rows_per_split": rows_per_split,
        "label_balance": {"detected_fraction": detected_fraction, "reason_counts": reason_counts},
        "results": result_entries,
        "columns": {name: _column_specs(table.columns) for name, table, _ in tables},
        "conventions": CONVENTIONS,
    }
    if track_b or cfar_runs:
        manifest["conventions"] = {
            **CONVENTIONS,
            **({"amplitude": AMPLITUDE_CONVENTION, "channel": SYNTHESIS_FORMULA} if track_b else {}),
            **({"detection": CFAR_CONVENTION} if cfar_runs else {}),
        }
    if request.include_background_paths:
        manifest["background_index"] = {
            src.result.result_id: _background_index(src.result) for src in sources
        }
    if plan is not None:
        manifest["channel"] = _channel_manifest(plan)
    truth_summary: Optional[dict] = None
    if separate:
        manifest["layout"] = "separate"
        manifest["join_keys"] = JOIN_KEYS
        manifest["results"], moved = _split_run_summaries(result_entries)
        truth_summary = {
            "schema": SCHEMA + ".truth_summary",
            "label_balance": manifest.pop("label_balance"),
            "results": moved,
            "detections_gate_forced": gate_forced,
        }
        manifest["detections"] = {
            "selection": TRUTH_BLIND_RULE,
            "max_detections_per_link": detection_caps,
            "helper": TRUTH_BLIND_HELPER,
        }
        manifest["truth_summary"] = TRUTH_SUMMARY_FILE

    readme = readme_text(separate, unit if split is not None else None, track_b)
    entries: dict[str, dict] = {}
    out_dir = project_dir / EXPORT_DIR
    zf, zip_path = _open_zip(out_dir, created.strftime("%Y%m%dT%H%M%SZ"))

    def put(entry: str, data: bytes, role: str, compress: Optional[int] = None) -> None:
        if compress is None:
            zf.writestr(entry, data)
        else:
            zf.writestr(entry, data, compress)
        entries[entry] = _file_entry(hashlib.sha256(data).hexdigest(), len(data), role)

    try:
        with zf:
            put("README.txt", readme.encode("utf-8"), "meta")
            for name, table, role in tables:
                # Column arrays once per table, shared by npz and parquet.
                arrays = (
                    table.arrays() if {"npz", "parquet"} & set(request.formats) else {}
                )
                for fmt in request.formats:
                    entry = f"{name}.{fmt}"
                    if fmt == "npz":
                        put(entry, _npz_bytes(arrays), role, zipfile.ZIP_STORED)
                    elif fmt == "csv":
                        raw = _HashingWriter(zf.open(entry, "w", force_zip64=True))
                        with io.TextIOWrapper(raw, encoding="utf-8", newline="") as fh:
                            _write_csv(fh, table)
                        entries[entry] = _file_entry(raw.sha256.hexdigest(), raw.size, role)
                    else:
                        put(entry, _parquet_bytes(table, arrays), role, zipfile.ZIP_STORED)
                del arrays
            if truth_summary is not None:
                put(TRUTH_SUMMARY_FILE, json.dumps(truth_summary, indent=2).encode("utf-8"),
                    "truth")
            if plan is not None:
                channel, channel_warnings = build_channel_arrays(
                    sources, plan, split_of=split_of, scene=scene
                )
                warnings += channel_warnings
                sha, size = _write_npz_entry(zf, CHANNEL_FILE, channel, created.timetuple()[:6])
                # H_ls is observable; the noiseless components are solver truth.
                entries[CHANNEL_FILE] = _file_entry(sha, size, "combined")
                del channel
            # Last: it holds the sha256 of every other entry (#29).
            manifest["files"] = {name: entries[name] for name in files if name in entries}
            zf.writestr("manifest.json", json.dumps(manifest, indent=2))
    except BaseException:
        zip_path.unlink(missing_ok=True)
        raise

    return {
        "export_dir": EXPORT_DIR,
        "zip_name": zip_path.name,
        "download_url": f"/api/projects/{project_id}/assets/{EXPORT_DIR}/{zip_path.name}",
        "files": files,
        "result_ids": [src.result.result_id for src in sources],
        "num_rows": len(links),
        "rows_per_result": rows_per_result,
        "rows_per_split": rows_per_split,
        "num_echo_rows": len(echoes),
        "num_background_rows": len(background),
        "num_channel_rows": len(plan.rows) if plan is not None else 0,
        "channel_elements": plan.elements if plan is not None else 0,
        "detected_fraction": detected_fraction,
        "size_bytes": zip_path.stat().st_size,
        "elapsed_s": time.perf_counter() - started,
        "warnings": warnings,
    }
