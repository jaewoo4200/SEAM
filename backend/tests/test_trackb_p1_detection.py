"""Track B P1 group D on the mock backend (v0.1.17): #25 direct-path /
self-interference residual (sensing.direct_path) in the CFAR map, the H0
calibration, the ensemble h0_frame and the channel export; #29 leak-proof
dataset split units, the observation / truth layout and the manifest's
file hashes, with an offline replay of the fusion + EKF that reads the
observation files only.

The reference side rebuilds maps and channels with numpy
(test_trackb_cfar.ref_*); the live Sionna checks are in
test_trackb_p1_detection_sionna.py."""

import csv
import hashlib
import io
import json
import math
import types
import zipfile
from pathlib import Path

import numpy as np
import pytest
from pydantic import ValidationError

from seam_studio.schemas.actors import ScenarioSimulateRequest
from seam_studio.schemas.devices import Device
from seam_studio.schemas.results import PathInteraction, RayPath, SensingLinkReport
from seam_studio.schemas.scene import ActorTrajectory, Scene
from seam_studio.schemas.sensing import (
    PHASE_C_FIELDS,
    DirectPathOptions,
    SensingDatasetExportRequest,
    SensingDatasetSplit,
    SensingTrackOptions,
    WaveformOptions,
    metadata_dump,
)
from seam_studio.schemas.simulation import SimulationConfig
from seam_studio.services import sensing_detection
from seam_studio.services.channel_synthesis import analytic_alpha, dd_map
from seam_studio.services.channel_synthesis import cfar as cs_cfar
from seam_studio.services.direct_path import (
    COUPLING_DB,
    DIRECT_PATH_ID,
    synthesized_direct_path,
    transform_link,
)
from seam_studio.services.numerology import resolve_numerology
from seam_studio.services.project_store import load_default_library
from seam_studio.services.scenario import run_scenario
from seam_studio.services.sensing_dataset_export import (
    LINK_COLUMNS,
    OBSERVATION_ROLES,
    TRUTH_ROLES,
)
from seam_studio.services.sensing_detection import (
    H0Group,
    H0Link,
    H0Source,
    SignalDetector,
)
from seam_studio.services.sensing_ensemble import h0_frame
from seam_studio.services.sensing_track import (
    SensingTracker,
    chi2_3dof_gate,
    cv_predict,
    detection_constants,
    estimate_target,
)
from seam_studio.services.simulation_backends.mock_backend import MockBackend

from .test_sensing_track import MOCK_CFG, _trp_scene, _uav
from .test_trackb_cfar import ref_noise, ref_synth
from .test_trackb_ensemble import SENSING_RX as ENS_RX
from .test_trackb_ensemble import _request as _ens_request
from .test_trackb_ensemble import _run as _ens_run
from .test_trackb_ensemble import _scene as _ens_scene
from .test_trackb_ensemble import _source as _ens_source
from .test_trackb_ensemble_api import ENSEMBLE as ENS_ENSEMBLE
from .test_trackb_ensemble_api import MOCK_CFG as ENS_MOCK_CFG
from .test_trackb_ensemble_api import PID as ENS_PID
from .test_trackb_ensemble_api import _body as _ens_body
from .test_trackb_ensemble_api import _scenario as _ens_api_scenario
from .test_trackb_p1_solvers import _untimed

C = 299_792_458.0
F1 = 3.5e9
GRID_S = {
    "scs_hz": 15_625.0, "n_fft": 2048, "n_active_sc": 1280, "cp": "normal",
    "symbol_duration_s": 1.0 / 14_400,
    "pilot": {"pattern": "comb", "subcarrier_step": 5, "symbol_step": 9},
}
K, N = 256, 16
DFP, TP = 5 * 15_625.0, 9 / 14_400
F = (np.arange(K) * 5 - 640) * 15_625.0
T = np.arange(N) * TP
# One delay cell of the Grid S map: c / (K * pilot spacing) = c * 50 ns.
CELL_M = C / (K * DFP)
# Bin-centred cell power of a unit path over sigma_h2: periodic Hann on both
# axes keeps (sum w)^2 / sum w^2 = 2L/3 of L samples.
HANN_GAIN_DB = 10 * math.log10((2 * N / 3) * (2 * K / 3))
TX = [0.0, 0.0, 20.0]
BI_CELLS = 10
CFAR = {"mode": "cfar"}
LEAKY = {
    "colocated": {"mode": "residual", "residual_db": -60.0},
    "bistatic": {"mode": "reference_cancel", "residual_db": -40.0},
}


def _sigma2_db(p_tx: float = 43.0, nf: float = 7.0) -> float:
    return -174 + 10 * math.log10(15_625.0) + nf - (p_tx - 10 * math.log10(1280))


def _bg_scene(co_offset_m: float = 0.0) -> Scene:
    """A TX, a bistatic RX exactly BI_CELLS delay cells away (bin-centred
    direct path) and a co-located RX co_offset_m from the TX; no target."""
    return Scene(scene_id="dp", devices=[
        Device(id="tx_a", kind="tx", position=list(TX), power_dbm=43.0),
        Device(id="rx_bi", kind="rx", position=[TX[0] + BI_CELLS * CELL_M, TX[1], TX[2]]),
        Device(id="rx_co", kind="rx", position=[TX[0] + co_offset_m, TX[1], TX[2]]),
    ], actors=[])


def _bg_run(scene: Scene, num_frames: int = 2, **sensing):
    """Background-only cfar run; background max_depth 0: H0 = the LoS."""
    sensing = {
        "enabled": True, "waveform": GRID_S, "detection": CFAR,
        "background": {"mode": "h0_removed", "max_depth": 0},
        "sensing_rx_ids": ["rx_bi", "rx_co"], **sensing,
    }
    request = ScenarioSimulateRequest(num_frames=num_frames, dt_s=0.5, include_paths=False,
                                      sensing=sensing)
    return run_scenario(MockBackend(), Path("."), scene, load_default_library(),
                        SimulationConfig(**MOCK_CFG), request)


def _cell_db(frame, tx: str, rx: str, u: int, v: int = 0):
    """power_db of the stored detection at map cell (u, v), None without one."""
    for d in frame.sensing.detections:
        if (d.tx_id, d.rx_id, d.cell_tau, d.cell_nu) == (tx, rx, u, v):
            return d.power_db
    return None


@pytest.fixture()
def noiseless(monkeypatch):
    """In-run maps without thermal noise (the direct cell's power exactly)."""
    monkeypatch.setattr(
        sensing_detection, "noise_frame",
        lambda seed, frame, tx, rx, shape, sigma2, **kw: np.zeros(shape, dtype=complex),
    )


# ------------------------------------------------------------ #25 options


def test_direct_path_options_default_to_keep_and_stay_out_of_metadata():
    opts = DirectPathOptions()
    assert (opts.colocated.mode, opts.colocated.residual_db) == ("keep", -60.0)
    assert (opts.bistatic.mode, opts.bistatic.residual_db) == ("keep", -40.0)
    assert not opts.active()
    assert "direct_path" in PHASE_C_FIELDS["SensingTrackOptions"]
    base = SensingTrackOptions(enabled=True)
    explicit = SensingTrackOptions(enabled=True, direct_path={
        "colocated": {"mode": "keep"}, "bistatic": {"mode": "keep", "residual_db": -40.0}})
    assert metadata_dump(explicit) == metadata_dump(base)
    assert "direct_path" not in metadata_dump(base)
    on = SensingTrackOptions(enabled=True, direct_path=LEAKY)
    assert on.direct_path.active() and metadata_dump(on)["direct_path"]["bistatic"] == {
        "mode": "reference_cancel", "residual_db": -40.0}
    with pytest.raises(ValidationError):
        DirectPathOptions(bistatic={"mode": "ideal_cancel"})
    with pytest.raises(ValidationError):
        DirectPathOptions(colocated={"mode": "residual", "residual_db": 3.0})
    assert PHASE_C_FIELDS["SensingDatasetExportRequest"] == ("layout",)
    assert PHASE_C_FIELDS["SensingDatasetSplit"] == ("unit",)
    assert SensingDatasetExportRequest().layout == "combined"
    assert SensingDatasetSplit().unit == "frame"


def _los(tx="t", rx="r", gain_db=-80.0, delay_ns=500.0, phase=0.7, fd=0.0) -> RayPath:
    return RayPath(path_id="path_0001", tx_id=tx, rx_id=rx, path_type="los",
                   vertices=[[0, 0, 0], [1, 0, 0]], power_dbm=43.0 + gain_db,
                   path_gain_db=gain_db, delay_ns=delay_ns, phase_rad=phase, doppler_hz=fd)


def _bounce(tx="t", rx="r") -> RayPath:
    return RayPath(path_id="path_0002", tx_id=tx, rx_id=rx, path_type="reflection",
                   vertices=[[0, 0, 0], [1, 1, 0], [2, 0, 0]], power_dbm=-60.0,
                   path_gain_db=-103.0, delay_ns=900.0, phase_rad=-1.0, doppler_hz=0.0,
                   interactions=[PathInteraction(type="reflection", prim_id="/w",
                                                 point=[1, 1, 0])])


def test_transform_link_modes():
    still = [0.0, 0.0, 0.0]
    tx = ([0.0, 0.0, 10.0], still)
    co = ([0.5, 0.0, 10.0], still)
    bi = ([150.0, 0.0, 10.0], still)
    paths = [_los(), _bounce()]
    keep = DirectPathOptions()
    out, direct, rec = transform_link(paths, "t", "r", tx, bi, keep, F1, 43.0)
    assert out is paths and direct == [paths[0]] and rec.source == "background"
    assert rec.before_db == rec.after_db == -80.0
    opts = DirectPathOptions.model_validate(LEAKY)
    out, direct, rec = transform_link(paths, "t", "r", tx, bi, opts, F1, 43.0)
    assert [p.path_type for p in out] == ["los", "reflection"] and out[1] is paths[1]
    assert direct[0].path_gain_db == -120.0 and direct[0].power_dbm == 43.0 - 120.0
    assert (direct[0].delay_ns, direct[0].phase_rad, direct[0].doppler_hz) == (500.0, 0.7, 0.0)
    assert (rec.mode, rec.colocated, rec.before_db, rec.after_db) == (
        "reference_cancel", False, -80.0, pytest.approx(-120.0, abs=1e-12))
    out, direct, rec = transform_link(paths, "t", "r", tx, co, opts, F1, 43.0)
    assert rec.colocated and rec.after_db == pytest.approx(-140.0, abs=1e-12)
    cancel = DirectPathOptions(colocated={"mode": "ideal_cancel"})
    out, direct, rec = transform_link(paths, "t", "r", tx, co, cancel, F1, 43.0)
    assert out == [paths[1]] and direct == [] and rec.after_db is None
    # A bistatic link whose solved background has no LoS (blocked): none.
    out, direct, rec = transform_link([paths[1]], "t", "r", tx, bi, opts, F1, 43.0)
    assert out == [paths[1]] and direct == [] and rec.source == "none"
    # No background solved: the bistatic LoS is synthesized in free space.
    out, direct, rec = transform_link(None, "t", "r", tx, bi, opts, F1, 43.0)
    assert rec.source == "synthesized" and out == direct
    d = 150.0
    assert direct[0].path_gain_db == pytest.approx(
        -20 * math.log10(4 * math.pi * d * F1 / C) - 40.0, abs=1e-12)
    assert direct[0].delay_ns == pytest.approx(d / C * 1e9, rel=1e-15)
    assert direct[0].path_id == DIRECT_PATH_ID and direct[0].path_type == "los"
    # A co-located RX always leaks: synthesized at COUPLING_DB when no LoS was solved.
    out, direct, rec = transform_link([paths[1]], "t", "r", tx, co, opts, F1, 43.0)
    assert rec.source == "synthesized" and rec.before_db == COUPLING_DB
    assert out[1:] == [paths[1]] and out[0].path_gain_db == COUPLING_DB - 60.0


def test_synthesized_direct_path_geometry_and_doppler():
    lam = C / F1
    tx = ([0.0, 0.0, 0.0], [3.0, 0.0, 0.0])
    rx = ([300.0, 0.0, 0.0], [0.0, 0.0, 0.0])
    p = synthesized_direct_path("t", "r", tx, rx, F1, 40.0)
    # The TX closing on the RX: positive Doppler v / lambda.
    assert p.doppler_hz == pytest.approx(3.0 / lam, rel=1e-12)
    assert p.phase_rad == pytest.approx(
        math.remainder(-2 * math.pi * F1 * 300.0 / C, 2 * math.pi), abs=1e-9)
    assert p.power_dbm == pytest.approx(40.0 + p.path_gain_db, abs=1e-12)
    same = synthesized_direct_path("t", "r", ([1, 2, 3], [1, 1, 1]), ([1, 2, 3], [1, 1, 1]),
                                   F1, 40.0)
    assert (same.delay_ns, same.doppler_hz, same.path_gain_db) == (0.0, 0.0, COUPLING_DB)


# ------------------------------------------------------------ #25 in-run map


def test_residual_scales_the_bin_centred_direct_cell(noiseless):
    """Noiseless in-run maps, bin-centred geometry: the bistatic LoS cell
    (u = 10, v = 0) is the analytic |a|^2 / sigma_h2 x Hann gain, and
    reference_cancel / residual move it by residual_db +- 0.1 dB; the
    co-located RX (0 m: no LoS solved) gets the -30 dB coupling."""
    keep = _bg_run(_bg_scene())
    leaky = _bg_run(_bg_scene(), direct_path=LEAKY)
    zero = _bg_run(_bg_scene(), direct_path={"colocated": {"mode": "residual",
                                                           "residual_db": 0.0}})
    s2 = _sigma2_db()
    los = next(p for p in keep.frames[0].sensing.background_h0
               if (p.tx_id, p.rx_id) == ("tx_a", "rx_bi"))
    assert los.path_type == "los"
    assert los.delay_ns * 1e-9 * K * DFP == pytest.approx(BI_CELLS, abs=1e-9)
    for i in range(2):
        k_bi = _cell_db(keep.frames[i], "tx_a", "rx_bi", BI_CELLS)
        assert k_bi == pytest.approx(los.path_gain_db - s2 + HANN_GAIN_DB, abs=0.1)
        assert _cell_db(leaky.frames[i], "tx_a", "rx_bi", BI_CELLS) == pytest.approx(
            k_bi - 40.0, abs=0.1)
        # keep: no LoS between coincident nodes, nothing at the zero cell.
        assert _cell_db(keep.frames[i], "tx_a", "rx_co", 0) is None
        assert _cell_db(zero.frames[i], "tx_a", "rx_co", 0) == pytest.approx(
            COUPLING_DB - s2 + HANN_GAIN_DB, abs=0.1)
        assert _cell_db(leaky.frames[i], "tx_a", "rx_co", 0) == pytest.approx(
            COUPLING_DB - 60.0 - s2 + HANN_GAIN_DB, abs=0.1)
    summary = leaky.metadata["sensing"]["direct_path"]
    assert summary["colocated"] == LEAKY["colocated"] and summary["coupling_db"] == COUPLING_DB
    bi = summary["links"]["tx_a>rx_bi"]
    assert (bi["mode"], bi["source"], bi["colocated"], bi["frames"]) == (
        "reference_cancel", "background", False, 2)
    assert bi["direct_power_db_before"] == pytest.approx(los.path_gain_db, abs=1e-9)
    assert bi["direct_power_db_after"] == pytest.approx(los.path_gain_db - 40.0, abs=1e-9)
    co = summary["links"]["tx_a>rx_co"]
    assert (co["source"], co["direct_power_db_before"], co["direct_power_db_after"]) == (
        "synthesized", COUPLING_DB, COUPLING_DB - 60.0)
    assert "direct_path" not in keep.metadata["sensing"]


def test_residual_cell_with_thermal_noise():
    """The same check on the in-run noisy map (cell SNR ~ 60 dB at -20 dB)."""
    keep = _bg_run(_bg_scene())
    res = _bg_run(_bg_scene(), direct_path={"bistatic": {"mode": "reference_cancel",
                                                         "residual_db": -20.0}})
    for a, b in zip(keep.frames, res.frames):
        before = _cell_db(a, "tx_a", "rx_bi", BI_CELLS)
        assert _cell_db(b, "tx_a", "rx_bi", BI_CELLS) == pytest.approx(before - 20.0, abs=0.1)


def _co_scene(offset_m: float) -> Scene:
    return Scene(scene_id="dp", devices=[
        Device(id="tx_a", kind="tx", position=list(TX), power_dbm=43.0),
        Device(id="rx_co", kind="rx", position=[TX[0] + offset_m, TX[1], TX[2]]),
    ], actors=[])


def _pfa_run(scene: Scene, **sensing):
    return _bg_run(
        scene, num_frames=25, sensing_rx_ids=None,
        detection={"mode": "cfar", "cfar": {"pfa_cell": 1e-3}}, **sensing,
    ).metadata["sensing"]["detection"]["achieved"]["cell"]


def test_ideal_cancel_restores_the_noise_only_pfa():
    """A static co-located RX 0.5 m from its TX (the mock solves the LoS):
    with ideal_cancel the achieved cell P_FA equals the noise-only run's
    (the RX at 0 m: no LoS; same noise keys) and lies in its Clopper-Pearson
    interval; keep leaks the TX into the map."""
    noise_only = _pfa_run(_co_scene(0.0))
    cancel = _pfa_run(_co_scene(0.5), direct_path={"colocated": {"mode": "ideal_cancel"}})
    keep = _pfa_run(_co_scene(0.5))
    lo, hi = noise_only["ci95"]
    assert noise_only["trials"] == 25 * N * K
    assert (cancel["false_alarms"], cancel["trials"]) == (
        noise_only["false_alarms"], noise_only["trials"])
    assert lo <= cancel["pfa"] <= hi
    assert keep["pfa"] > hi


def test_explicit_keep_direct_path_equals_the_default_and_adds_no_metadata():
    """Explicit keep / keep is the default run bit for bit (background both
    and background off) and records no direct_path key; a non-keep mode with
    background off synthesizes the direct path into the map. This compares
    two runs of this tree: the pin against v0.1.16 output itself is
    test_trackb_p1_v0116_golden.py."""
    common = dict(waveform=GRID_S, detection=CFAR, cpi_pulses=4096)
    for background in ({"mode": "both", "store": "both"}, None):
        extra = {"background": background} if background else {}
        default = _scenario_run(**common, **extra)
        explicit = _scenario_run(
            **common, **extra,
            direct_path={"colocated": {"mode": "keep"}, "bistatic": {"mode": "keep"}},
        )
        assert _untimed(explicit) == _untimed(default)
        assert "direct_path" not in default.metadata["sensing"]
        assert "direct_path" not in default.metadata["sensing"]["options"]
    off = _scenario_run(**common)
    synth = _scenario_run(**common, direct_path=LEAKY)
    dets = [len(f.sensing.detections) for f in off.frames]
    assert [len(f.sensing.detections) for f in synth.frames] != dets
    sources = {v["source"] for v in synth.metadata["sensing"]["direct_path"]["links"].values()}
    # trp scene: every RX co-located with one TX, bistatic to the others.
    assert sources == {"synthesized"}


def _scenario_run(scene=None, num_frames: int = 3, **sensing):
    request = ScenarioSimulateRequest(num_frames=num_frames, dt_s=0.5, include_paths=False,
                                      sensing={"enabled": True, **sensing})
    return run_scenario(MockBackend(), Path("."), scene or _trp_scene(),
                        load_default_library(), SimulationConfig(**MOCK_CFG), request)


def test_threshold_mode_records_the_direct_path():
    run = _scenario_run(background={"mode": "h0_removed"}, direct_path=LEAKY, cpi_pulses=4096)
    links = run.metadata["sensing"]["direct_path"]["links"]
    assert len(links) == 16 and all(v["frames"] == 3 for v in links.values())
    plain = _scenario_run(background={"mode": "h0_removed"}, cpi_pulses=4096)
    for a, b in zip(plain.frames, run.frames):
        assert a.sensing.links == b.sensing.links  # threshold mode: no map


# ------------------------------------------------------------ #25 H0 calibration


def _calibrated_detector(monkeypatch, direct_path=None, *, pretreat=False):
    """An h0_calibrated SignalDetector on a synthetic H0 source: a co-located
    (0.5 m) and a bistatic RX, each H0 link a LoS plus a wall bounce.
    pretreat: the H0 LoS already as ideal_cancel / reference_cancel -40 dB
    would leave it."""
    waveform = WaveformOptions(scs_hz=30e3, n_fft=64, n_active_sc=64, symbols_per_cpi=8)
    options = SensingTrackOptions(
        enabled=True, waveform=waveform,
        detection={"mode": "cfar", "map": {"window": "hann"},
                   "cfar": {"guard": [1, 1], "train": [4, 2], "pfa_cell": 1e-3},
                   "threshold": "h0_calibrated", "h0_result_id": "h0_src"},
        **({"direct_path": direct_path} if direct_path else {}),
    )
    config = SimulationConfig(id="c", backend="mock", frequency_hz=F1, bandwidth_hz=2e7,
                              noise_figure_db=7.0)
    txs = [Device(id="t1", kind="tx", position=[0, 0, 10], power_dbm=40.0)]
    rxs = [Device(id="r1", kind="rx", position=[0.5, 0, 10]),
           Device(id="r2", kind="rx", position=[150, 0, 10])]
    co = [_los("t1", "r1", -40.0, 1.67), _bounce("t1", "r1")]
    bi = [_los("t1", "r2", -80.0, 500.0), _bounce("t1", "r2")]
    if pretreat:
        co = co[1:]
        bi = [bi[0].model_copy(update={"path_gain_db": -80.0 - 40.0,
                                       "power_dbm": bi[0].power_dbm - 40.0}), bi[1]]
    source = H0Source(result_id="h0_src", kind="scenario", groups=[
        H0Group(seed=5, realization=0, frame_indices=range(100),
                links=[H0Link("t1", "r1", co), H0Link("t1", "r2", bi)],
                nodes={"t1": ([0, 0, 10], [0, 0, 0]), "r1": ([0.5, 0, 10], [0, 0, 0]),
                       "r2": ([150, 0, 10], [0, 0, 0])}),
    ])
    monkeypatch.setattr(sensing_detection, "load_h0_source", lambda *a: source)
    num = resolve_numerology(waveform, options.cpi_s)
    return SignalDetector(
        options=options, consts=detection_constants(config, options), numerology=num,
        config=config, txs=txs, rxs=rxs, project_dir=Path("."), scene=Scene(scene_id="x"),
    )


def test_h0_calibration_treats_the_direct_path_like_the_run(monkeypatch):
    """The calibration's H0 maps carry the run's direct-path treatment: the
    threshold equals, bit for bit, a keep calibration on H0 lists whose LoS
    is already cancelled / scaled."""
    treat = {"colocated": {"mode": "ideal_cancel"},
             "bistatic": {"mode": "reference_cancel", "residual_db": -40.0}}
    treated = _calibrated_detector(monkeypatch, treat)
    pre = _calibrated_detector(monkeypatch, pretreat=True)
    keep = _calibrated_detector(monkeypatch)
    assert treated.threshold == pre.threshold
    assert keep.threshold != treated.threshold
    assert treated.source_meta["direct_path"].startswith("the H0 maps")
    assert "direct_path" not in keep.source_meta


# ------------------------------------------------------------ #25 ensemble h0_frame


def test_ensemble_h0_frame_applies_the_direct_path():
    scene = _ens_scene()
    ens = _ens_run(scene, _ens_source(scene), _ens_request())
    num = resolve_numerology(WaveformOptions.model_validate(GRID_S), 0.01)
    opts = DirectPathOptions.model_validate(LEAKY)
    nodes = {n.id: n for n in ens.nodes}
    for r in (0, 2):
        rz = ens.realizations[r]
        for tx, rx in (("trp1", "trp1_rx"), ("trp1", "far_rx")):
            base = h0_frame(ens, r, 3, tx, rx, num, 43.0, 7.0)
            y = h0_frame(ens, r, 3, tx, rx, num, 43.0, 7.0, direct_path=opts, frequency_hz=F1)
            assert np.array_equal(base, h0_frame(ens, r, 3, tx, rx, num, 43.0, 7.0,
                                                 direct_path=DirectPathOptions()))
            src = ens.realizations[rz.source_realization].background_h0
            mine = [p for p in src if (p.tx_id, p.rx_id) == (tx, rx)]
            off_t = rz.node_offsets_m.get(tx, [0, 0, 0])
            off_r = rz.node_offsets_m.get(rx, [0, 0, 0])
            d = math.dist([a + b for a, b in zip(nodes[tx].position, off_t)],
                          [a + b for a, b in zip(nodes[rx].position, off_r)])
            residual = -60.0 if d <= 1.0 else -40.0
            rows = [(p.path_gain_db + (residual if p.path_type == "los" else 0.0),
                     p.phase_rad, p.delay_ns, p.doppler_hz) for p in mine]
            assert any(p.path_type == "los" for p in mine)
            f, t = num.axes("pilot")
            cfo = rz.cfo_hz.get(rx, 0.0)
            ref = ref_synth([(g, ph, dl, fd + cfo) for g, ph, dl, fd in rows], f, t)
            ref = ref + ref_noise(ens.seed, 3, tx, rx, ref.shape,
                                  num.sigma_h2(43.0, 7.0), realization=r, stream=0x5EA031)
            assert np.max(np.abs(y - ref)) / np.max(np.abs(ref)) < 1e-9


@pytest.fixture()
def ens_client(api_client):
    resp = api_client.post("/api/projects", json={"name": "Ensemble", "project_id": ENS_PID})
    assert resp.status_code == 201, resp.text
    scene = _ens_scene().model_copy(update={"scene_id": ENS_PID})
    put = api_client.put(f"/api/projects/{ENS_PID}/scene", json=scene.model_dump(mode="json"))
    assert put.status_code == 200, put.text
    return api_client


def test_ensemble_calibration_carries_the_direct_path(ens_client):
    """An H0-calibrated cfar run with sensing.direct_path over a perturbed
    ensemble (node offsets, CFO): its threshold is the quantile of the maps
    h0_frame rebuilds with the same direct_path, bit for bit, and differs
    from the keep calibration."""
    from seam_studio.schemas.results import SensingBackgroundEnsembleResultSet
    from seam_studio.schemas.sensing import CfarOptions, DetectionMapOptions
    from seam_studio.services.channel_synthesis import cfar_statistic
    from seam_studio.services.numerology import GRID_S as GRID_S_OPTS

    source_id = _ens_api_scenario(ens_client)
    ens = ens_client.post(
        ENS_ENSEMBLE, json=_ens_body(source_id, n_realizations=2, noise_frames_per_realization=10)
    ).json()
    stored = SensingBackgroundEnsembleResultSet.model_validate(ens)
    assert any(r.node_offsets_m for r in stored.realizations)
    grid_s = GRID_S_OPTS.model_dump(mode="json", exclude_defaults=True)

    def calibrated(**sensing):
        resp = ens_client.post(f"/api/projects/{ENS_PID}/simulate/scenario", json={
            "config": ENS_MOCK_CFG, "num_frames": 1, "dt_s": 0.5, "include_paths": False,
            "sensing": {"enabled": True, "sensing_rx_ids": ENS_RX, "waveform": grid_s,
                        "detection": {"mode": "cfar", "threshold": "h0_calibrated",
                                      "h0_result_id": ens["result_id"]}, **sensing},
        })
        assert resp.status_code == 200, resp.text
        return resp.json()["metadata"]["sensing"]["detection"]["threshold"]

    leaky = calibrated(direct_path=LEAKY)
    keep = calibrated()
    assert leaky["source"]["direct_path"].startswith("the H0 maps")
    num = resolve_numerology(GRID_S_OPTS, 0.01)
    power = {"trp1": 43.0, "trp2": 40.0}
    opts = DirectPathOptions.model_validate(LEAKY)
    values = []
    for r in range(2):
        for m in range(10):
            for link in stored.links:
                y = h0_frame(stored, r, m, link.tx_id, link.rx_id, num, power[link.tx_id], 7.0,
                             direct_path=opts, frequency_hz=F1)
                sigma2 = num.sigma_h2(power[link.tx_id], 7.0)
                stat, _ = cfar_statistic(dd_map(y, num, DetectionMapOptions(), sigma2).P,
                                         CfarOptions())
                values.append(stat.ravel())
    values = np.concatenate(values)
    n = values.size
    assert leaky["value"] == np.sort(values)[n - math.floor(n * 1e-4)]
    assert keep["value"] != leaky["value"]


# ------------------------------------------------------------ API helpers

PID = "trackb_p1d"


@pytest.fixture()
def client(api_client):
    resp = api_client.post("/api/projects", json={"name": "Track B P1 D", "project_id": PID})
    assert resp.status_code == 201, resp.text
    _put_scene(api_client, _trp_scene(scene_id=PID))
    return api_client


def _put_scene(client, scene: Scene) -> None:
    put = client.put(f"/api/projects/{PID}/scene", json=scene.model_dump(mode="json"))
    assert put.status_code == 200, put.text


def _set_actors(client, actors) -> None:
    """Swap the scene's actors, keeping its stored result refs."""
    scene = client.get(f"/api/projects/{PID}/scene").json()
    scene["actors"] = [a.model_dump(mode="json") for a in actors]
    put = client.put(f"/api/projects/{PID}/scene", json=scene)
    assert put.status_code == 200, put.text


def _post_run(client, num_frames: int = 3, **sensing) -> dict:
    payload = {"config": MOCK_CFG, "num_frames": num_frames, "dt_s": 0.5,
               "include_paths": False, "sensing": {"enabled": True, **sensing}}
    resp = client.post(f"/api/projects/{PID}/simulate/scenario", json=payload)
    assert resp.status_code == 200, resp.text
    return resp.json()


def _export(client, **body) -> dict:
    resp = client.post(f"/api/projects/{PID}/export/sensing-dataset", json=body)
    assert resp.status_code == 200, resp.text
    return resp.json()


def _zip(client, body) -> zipfile.ZipFile:
    resp = client.get(body["download_url"])
    assert resp.status_code == 200, resp.text
    return zipfile.ZipFile(io.BytesIO(resp.content))


def _npz(zf, name):
    return np.load(io.BytesIO(zf.read(name)), allow_pickle=False)


def _rel(a, b) -> float:
    den = np.linalg.norm(b)
    return float(np.linalg.norm(a - b) / den) if den > 0 else float(np.linalg.norm(a))


# ------------------------------------------------------------ #25 channel export


def test_channel_export_direct_component(client):
    """H_direct is the treated direct path alone (rel 1e-6 against numpy
    synthesis of the background LoS row + residual_db, and of the -30 dB
    coupling the co-located RX gets); H_total carries it in place of the
    solved LoS; background_h0 stays as solved. A keep run's H_direct is the
    solved LoS."""
    _put_scene(client, _bg_scene().model_copy(update={"scene_id": PID}))
    common = {"waveform": GRID_S, "detection": CFAR, "sensing_rx_ids": ["rx_bi", "rx_co"],
              "background": {"mode": "h0_removed", "max_depth": 0}}
    leaky = _post_run(client, num_frames=2, direct_path=LEAKY, **common)
    keep = _post_run(client, num_frames=2, **common)
    body = _export(client, result_ids=[leaky["result_id"], keep["result_id"]],
                   include_background_paths=True,
                   include_channel={"components": ["echo", "background_h0", "direct", "total"]})
    zf = _zip(client, body)
    ch = _npz(zf, "channel.npz")
    bg = _npz(zf, "background.npz")
    manifest = json.loads(zf.read("manifest.json"))
    meta = manifest["channel"]
    assert meta["arrays"] == ["H_echo", "H_background_h0", "H_direct", "H_total"]
    assert meta["direct_path"] == {leaky["result_id"]: DirectPathOptions.model_validate(
        LEAKY).model_dump(mode="json")}
    assert "direct (LoS) path" in meta["total"] and "H_direct" in meta["direct"]
    f, t = ch["f_hz"], ch["t_s"]
    checked = 0
    for row in range(len(ch["row"])):
        rid, rx = str(ch["result_id"][row]), str(ch["rx_id"][row])
        assert np.all(ch["H_echo"][row] == 0)  # no target
        b = (bg["result_id"] == rid) & (bg["rx_id"] == rx) & (bg["hypothesis"] == "h0")
        b &= bg["frame_index"] == 0  # static nodes: frame 0 holds the H0 paths
        solved = ref_synth(
            list(zip(bg["path_gain_db"][b], bg["phase_rad"][b], bg["delay_ns"][b],
                     bg["doppler_hz"][b])), f, t)
        if b.sum():
            assert _rel(ch["H_background_h0"][row], solved) < 1e-6
        else:
            assert np.all(ch["H_background_h0"][row] == 0)
        if rid == keep["result_id"]:
            assert _rel(ch["H_direct"][row], solved) < 1e-6 or not b.sum()
            assert _rel(ch["H_total"][row], solved) < 1e-6 or not b.sum()
            continue
        if rx == "rx_bi":
            assert b.sum() == 1 and bg["path_type"][b][0] == "los"
            ref = ref_synth([(bg["path_gain_db"][b][0] - 40.0, bg["phase_rad"][b][0],
                              bg["delay_ns"][b][0], bg["doppler_hz"][b][0])], f, t)
        else:
            assert b.sum() == 0  # coincident nodes: no LoS solved
            ref = ref_synth([(COUPLING_DB - 60.0, 0.0, 0.0, 0.0)], f, t)
        assert _rel(ch["H_direct"][row], ref) < 1e-6
        assert _rel(ch["H_total"][row], ref) < 1e-6
        checked += 1
    assert checked == 4


# ------------------------------------------------------------ #29 split units


def _rows_by_result(links) -> dict[str, set]:
    out: dict[str, set] = {}
    for rid, s in zip(links["result_id"].tolist(), links["split"].tolist()):
        out.setdefault(rid, set()).add(s)
    return out


def test_split_unit_result_keeps_each_result_in_one_split(client):
    runs = [_post_run(client, num_frames=3, cpi_pulses=4096, noise_seed=n) for n in range(5)]
    ids = [r["result_id"] for r in runs]
    seen_splits = set()
    for seed in range(6):
        split = {"train": 0.6, "val": 0.2, "test": 0.2, "seed": seed, "unit": "result"}
        body = _export(client, split=split, include_channel={"components": ["echo"]})
        zf = _zip(client, body)
        links = _npz(zf, "links.npz")
        by_result = _rows_by_result(links)
        assert set(by_result) == set(ids)
        assert all(len(v) == 1 for v in by_result.values())  # no result spans two splits
        seen_splits |= {next(iter(v)) for v in by_result.values()}
        manifest = json.loads(zf.read("manifest.json"))
        assert manifest["split"]["unit"] == "result" and manifest["split"]["num_units"] == 5
        assert manifest["split"]["units_per_split"] == {"train": 3, "val": 1, "test": 1}
        assert {u["split"] for u in manifest["split"]["units"].values()} == {
            "train", "val", "test"}
        split_col = next(c for c in manifest["columns"]["links"] if c["name"] == "split")
        assert "result-level" in split_col["description"]
        # channel.npz split = the links table's split of the same (result, frame).
        ch = _npz(zf, "channel.npz")
        of = {(r, int(i)): s for r, i, s in zip(
            links["result_id"].tolist(), links["frame_index"], links["split"].tolist())}
        assert ch["split"].tolist() == [
            of[(r, int(i))] for r, i in zip(ch["result_id"].tolist(), ch["frame_index"])]
        assert body["warnings"] == []
    assert seen_splits == {"train", "val", "test"}
    few = _export(client, result_ids=ids[:2], split={"unit": "result"})
    assert any("leave" in w and "empty" in w for w in few["warnings"])


def test_split_unit_trajectory_keeps_copies_of_one_flight_together(client):
    flight_a = _uav()
    flight_b = flight_a.model_copy(update={"trajectory": ActorTrajectory(
        waypoints=[[-30.0, 0.0, 60.0], [90.0, 0.0, 60.0]], speed_m_s=20.0, mode="once")})
    hover = flight_a.model_copy(update={"trajectory": None, "position": [10.0, 10.0, 60.0]})
    a1 = _post_run(client, cpi_pulses=4096)["result_id"]
    a2 = _post_run(client, cpi_pulses=4096, noise_seed=3)["result_id"]
    _set_actors(client, [flight_b])
    b = _post_run(client, cpi_pulses=4096)["result_id"]
    _set_actors(client, [hover])
    s = _post_run(client, cpi_pulses=4096)["result_id"]

    def units(seed):
        body = _export(client, split={"seed": seed, "unit": "trajectory", "train": 0.5,
                                      "val": 0.25, "test": 0.25})
        zf = _zip(client, body)
        by_result = _rows_by_result(_npz(zf, "links.npz"))
        assert all(len(v) == 1 for v in by_result.values())
        return json.loads(zf.read("manifest.json"))["split"]["units"], body["warnings"]

    # The scene now hovers: A and B are known by their stored flown paths.
    found, warnings = units(0)
    assert found[a1]["key"] == found[a2]["key"] != found[b]["key"]
    assert {found[x]["source"] for x in (a1, a2, b)} == {"flown_path"}
    assert found[s]["source"] == "result" and len(warnings) == 3
    for seed in range(8):
        found, _ = units(seed)
        assert found[a1]["split"] == found[a2]["split"]
    # The scene back on flight A: A1 / A2 by the trajectory definition.
    _set_actors(client, [flight_a])
    found, warnings = units(1)
    assert {found[a1]["source"], found[a2]["source"]} == {"trajectory"}
    assert found[a1]["key"] == found[a2]["key"]
    assert found[b]["source"] == "flown_path" and found[s]["source"] == "result"
    blob = json.dumps({"target_ids": ["uav_01"], "trajectories": {
        "uav_01": flight_a.trajectory.model_dump(mode="json")}},
        sort_keys=True, separators=(",", ":"))
    assert found[a1]["key"] == "trajectory:" + hashlib.sha256(blob.encode()).hexdigest()


# ------------------------------------------------------------ #29 layout + hashes


TRUTH_NAMES = {
    "target_id", "bistatic_range_m", "doppler_hz", "echo_power_dbm", "snr_db", "num_echoes",
    "multipath", "aod_az_deg", "aod_el_deg", "aoa_az_deg", "aoa_el_deg", "pd", "pd_mc",
    "reason", *(f"{v}_{a}" for v in ("position_true", "velocity_true", "position_est",
                                     "velocity_est", "track_position", "track_velocity")
                for a in "xyz"),
    "est_status", "position_error_m", "track_position_error_m", "track_status",
}


def _cfar_track_run(client, **extra) -> dict:
    return _post_run(
        client, num_frames=6, waveform=GRID_S,
        detection={"mode": "cfar", "map": {"window": "hann", "clutter_removal": "mean_subtract"}},
        background={"mode": "both", "store": "both"}, tracking={"enabled": True}, pfa=1e-6,
        **extra,
    )


def test_separate_layout_splits_the_links_by_role(client):
    run = _cfar_track_run(client)
    combined = _export(client, formats=["npz"])
    body = _export(client, formats=["npz", "csv"], layout="separate", include_echo_paths=True)
    assert body["files"] == [
        "manifest.json", "README.txt", "observations.npz", "observations.csv",
        "observations_detections.npz", "observations_detections.csv", "truth.npz", "truth.csv",
        "echoes.npz", "echoes.csv", "truth_summary.json",
    ]
    zf = _zip(client, body)
    manifest = json.loads(zf.read("manifest.json"))
    assert manifest["layout"] == "separate"
    assert manifest["join_keys"] == ["result_id", "frame_index", "tx_id", "rx_id", "row"]
    obs, truth = _npz(zf, "observations.npz"), _npz(zf, "truth.npz")
    links = _npz(_zip(client, combined), "links.npz")
    roles = {c.name: c.role for c in LINK_COLUMNS}
    meta = [c.name for c in LINK_COLUMNS if c.role == "meta"]
    assert list(obs.files) == ["row", *meta, *(
        c.name for c in LINK_COLUMNS if c.role == "observation")]
    assert list(truth.files) == ["row", *meta, *(
        c.name for c in LINK_COLUMNS if c.role in TRUTH_ROLES)]
    assert not TRUTH_NAMES & set(obs.files) and TRUTH_NAMES <= set(truth.files)
    assert {roles[n] for n in obs.files if n != "row"} == set(OBSERVATION_ROLES)
    assert [c["name"] for c in manifest["columns"]["truth"]] == list(truth.files)
    # Joined on row they are the combined table, column for column, except
    # that observations hold no measured value of an undetected row.
    assert np.array_equal(obs["row"], truth["row"])
    assert np.array_equal(obs["row"], np.arange(len(links["result_id"])))
    detected = links["detected"]
    for name in links.files:
        part = obs if name in obs.files else truth
        want = links[name]
        if name in MEASUREMENT_NAMES:
            want = np.where(detected, want, np.nan)
        assert np.array_equal(part[name], want, equal_nan=want.dtype.kind == "f"), name
    for key in ("result_id", "frame_index", "tx_id", "rx_id"):
        assert np.array_equal(obs[key], truth[key])
    # CFAR detections: one row per truth-blind stored detection (the cap is
    # the default 256 here, so every stored one), no truth field.
    dets = _npz(zf, "observations_detections.npz")
    stored = [(i, n, d) for i, f in enumerate(run["frames"])
              for n, d in enumerate(f["sensing"]["detections"])]
    assert len(dets["frame_index"]) == len(stored) > 0
    assert "target_id" not in dets.files
    for k, (i, n, d) in enumerate(stored):
        assert (int(dets["frame_index"][k]), int(dets["detection_index"][k])) == (i, n)
        for key in ("cell_tau", "cell_nu", "range_sum_m", "doppler_hz", "statistic",
                    "power_db"):
            assert dets[key][k] == d[key]
    assert "observations_detections" in zf.read("README.txt").decode()
    with io.TextIOWrapper(zf.open("truth.csv"), encoding="utf-8") as fh:
        header = next(csv.reader(fh))
    assert header == list(truth.files)


def test_separate_layout_of_a_threshold_run(client):
    """A threshold run has no CFAR detections: observations_detections is
    written with its header and no row (stable file set)."""
    _post_run(client, cpi_pulses=4096, measurement_noise=True)
    body = _export(client, formats=["npz", "csv", "parquet"], layout="separate")
    zf = _zip(client, body)
    dets = _npz(zf, "observations_detections.npz")
    assert list(dets.files)[:3] == ["result_id", "split", "frame_index"]
    assert all(len(dets[k]) == 0 for k in dets.files)
    header = zf.read("observations_detections.csv").decode().splitlines()
    assert len(header) == 1 and header[0].startswith("result_id,split,frame_index")
    manifest = json.loads(zf.read("manifest.json"))
    assert manifest["tables"]["observations_detections"]["rows"] == 0
    assert manifest["tables"]["observations"]["rows"] == body["num_rows"] == 48


def test_manifest_hashes_every_entry(client):
    _cfar_track_run(client)
    for body in (
        _export(client, formats=["npz", "csv", "parquet"], include_echo_paths=True),
        _export(client, formats=["csv"], layout="separate", include_background_paths=True,
                include_channel={"components": ["echo", "total"],
                                 "noise": {"enabled": True}, "pilot_ls": True},
                split={"unit": "result"}),
    ):
        zf = _zip(client, body)
        manifest = json.loads(zf.read("manifest.json"))
        assert zf.namelist()[-1] == "manifest.json"
        files = manifest["files"]
        assert list(files) == body["files"][1:]
        for name, entry in files.items():
            data = zf.read(name)
            assert entry["sha256"] == hashlib.sha256(data).hexdigest(), name
            assert entry["bytes"] == len(data) == zf.getinfo(name).file_size
        expected = {"links": "combined", "observations": "observation",
                    "observations_detections": "observation", "truth": "truth",
                    "echoes": "truth", "background": "truth", "channel": "combined",
                    "README": "meta", "truth_summary": "truth"}
        for name, entry in files.items():
            assert entry["role"] == expected[name.split(".")[0]], name


def test_explicit_frame_unit_and_combined_layout_equal_the_default_export(client):
    """The defaults (split unit frame, layout combined) equal the explicit
    ones and add no layout / join_keys key. This compares two exports of
    this tree: the pin against v0.1.16 output itself is
    test_trackb_p1_v0116_golden.py."""
    _cfar_track_run(client)
    split = {"train": 0.8, "val": 0.1, "test": 0.1, "seed": 4}
    plain = _zip(client, _export(client, split=split, include_echo_paths=True))
    explicit = _zip(client, _export(client, split={**split, "unit": "frame"},
                                    layout="combined", include_echo_paths=True))
    for name in ("links.npz", "echoes.npz"):
        a, b = _npz(plain, name), _npz(explicit, name)
        assert list(a.files) == list(b.files)
        for key in a.files:
            assert np.array_equal(a[key], b[key], equal_nan=a[key].dtype.kind == "f")
    ma = json.loads(plain.read("manifest.json"))
    mb = json.loads(explicit.read("manifest.json"))
    for m in (ma, mb):
        m.pop("created_at")
        m.pop("files")
    assert ma == mb and ma["split"] == {**split, "unit": "frame"}
    assert "layout" not in ma and "join_keys" not in ma
    assert [c["name"] for c in ma["columns"]["links"]] == [c.name for c in LINK_COLUMNS]


# ------------------------------------------------------------ #29 leak test


def _read_zip(data: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        return {name: zf.read(name) for name in zf.namelist()}


def _npz_from(data: bytes) -> dict[str, np.ndarray]:
    with np.load(io.BytesIO(data), allow_pickle=False) as z:
        return {k: z[k] for k in z.files}


KEY_COLUMNS = {"row", "result_id", "split", "frame_index", "time_s", "tx_id", "rx_id"}
# Observation columns a receiver only has for an echo it detected.
MEASUREMENT_NAMES = ("measured_range_m", "measured_doppler_hz", "range_bin", "doppler_bin")
# (observation column, truth column) pairs a leak would copy.
TRUTH_TWINS = (("measured_range_m", "bistatic_range_m"), ("measured_doppler_hz", "doppler_hz"))


def observation_leaks(obs: dict, truth: dict) -> list[str]:
    """What observations.* reveal of truth.* (joined on row), [] when
    nothing: a measured value on an undetected row, an exact truth copy
    there, or a NaN pattern among undetected rows that follows a truth
    label (e.g. no_echo vs below_threshold) instead of the detection flag."""
    assert np.array_equal(obs["row"], truth["row"])
    undetected = ~np.asarray(obs["detected"], dtype=bool)
    reasons = np.asarray(truth["reason"])[undetected]
    leaks = []
    for name, values in obs.items():
        if name in KEY_COLUMNS or values.dtype.kind != "f":
            continue
        rows = values[undetected]
        finite = np.isfinite(rows)
        if name in MEASUREMENT_NAMES and finite.any():
            leaks.append(f"{name}: {int(finite.sum())} undetected rows carry a value")
        if finite.any() and not finite.all():
            by_reason = sorted({str(r) for r in reasons[~finite]})
            leaks.append(f"{name}: NaN only on undetected rows of reason {by_reason}")
    for name, twin in TRUTH_TWINS:
        same = undetected & (obs[name] == truth[twin])
        if same.any():
            leaks.append(f"{name}: {int(same.sum())} undetected rows equal truth {twin}")
    return leaks


def _replay(entries: dict[str, bytes]) -> dict:
    """Offline replay that reads only manifest.json and the observation
    files: CFAR on channel.npz H_ls (the observable channel), and the
    fusion + EKF of the tracker (estimate_target, cv_predict and
    SensingTracker._track_step, the order SensingTracker.frame runs them)
    on the observations rows. No truth: one unnamed target, every detected
    row taken as a direct echo, its SNR the matching CFAR detection's
    snr_est_db (observations_detections)."""
    manifest = json.loads(entries["manifest.json"])
    obs = _npz_from(entries["observations.npz"])
    dets = _npz_from(entries["observations_detections.npz"])
    sensing = manifest["results"][0]["sensing"]
    options = SensingTrackOptions.model_validate(sensing["options"])
    consts = {k: sensing[k] for k in ("bistatic_range_resolution_m", "doppler_resolution_hz",
                                      "wavelength_m", "cpi_s")}
    # Detector replay on the observable channel.
    ch = _npz_from(entries["channel.npz"])
    num = resolve_numerology(options.waveform, options.cpi_s)
    det_opts = options.detection
    alpha = analytic_alpha(det_opts.cfar)
    cells = []
    for row in range(len(ch["row"])):
        ddm = dd_map(ch["H_ls"][row].astype(np.complex128), num, det_opts.map,
                     float(ch["sigma_h2"][row]))
        res = cs_cfar(ddm.P, ddm.notch, det_opts.cfar, alpha, ddm.train_rows)
        r_idx, u_idx = np.nonzero(res.detected)
        cells.append(sorted(zip(u_idx.tolist(), (r_idx - ddm.n_pad // 2).tolist())))
    # Tracker replay on the observation rows.
    snr_of = {}
    for k in range(len(dets["frame_index"])):
        key = (int(dets["frame_index"][k]), str(dets["tx_id"][k]), str(dets["rx_id"][k]),
               float(dets["range_sum_m"][k]), float(dets["doppler_hz"][k]))
        value = float(dets["snr_est_db"][k])
        snr_of[key] = None if math.isnan(value) else value
    tracking = options.tracking
    tracker = SensingTracker.__new__(SensingTracker)
    tracker.consts = consts
    tracker._tracks, tracker._track_started, tracker._lost_by_std = {}, set(), {}
    tracker._restart_gate = chi2_3dof_gate(tracking.gate_chi2)
    target = types.SimpleNamespace(actor_id="target", center=[0.0] * 3, velocity_m_s=[0.0] * 3)
    prior = None
    out = []

    def val(name, k):
        v = float(obs[name][k])
        return None if math.isnan(v) else v

    for frame in sorted(set(obs["frame_index"].tolist())):
        rows = np.flatnonzero(obs["frame_index"] == frame)
        time_s = float(obs["time_s"][rows[0]])
        nodes = {}
        links = []
        for k in rows:
            tx, rx = str(obs["tx_id"][k]), str(obs["rx_id"][k])
            nodes[tx] = ([float(obs[f"tx_pos_{a}"][k]) for a in "xyz"],
                         [float(obs[f"tx_vel_{a}"][k]) for a in "xyz"])
            nodes[rx] = ([float(obs[f"rx_pos_{a}"][k]) for a in "xyz"],
                         [float(obs[f"rx_vel_{a}"][k]) for a in "xyz"])
            rng, dop = val("measured_range_m", k), val("measured_doppler_hz", k)
            links.append(SensingLinkReport(
                tx_id=tx, rx_id=rx, target_id="target", detected=bool(obs["detected"][k]),
                measured_range_m=rng, measured_doppler_hz=dop,
                snr_db=snr_of.get((frame, tx, rx, rng, dop)),
            ))
        predicted = None
        if "target" in tracker._tracks:
            track = tracker._tracks["target"]
            predicted = cv_predict(track.x, track.P, time_s - track.time_s,
                                   tracking.process_accel_sigma_m_s2)
            if tracking.use_as_prior:
                prior = ([float(c) for c in predicted[0][:3]], None, time_s)
        est = estimate_target(target, links, nodes, consts, prior, time_s,
                              measurement_noise=True)
        if est.status == "ok" and est.position_est is not None:
            prior = (est.position_est, est.velocity_est, time_s)
        est = tracker._track_step(est, links, nodes, time_s, predicted, tracking)
        out.append(est.model_dump(mode="json"))
    return {"cells": cells, "estimates": out}


def test_truth_cannot_leak_into_the_observations_of_a_cfar_run(client):
    """layout separate: observations.* checked against truth.* hold no
    measured value, truth copy or truth-shaped NaN pattern on an undetected
    row (observation_leaks), and the same check flags a leak injected from
    truth.*. observations_detections is the truth-blind stored subset, and
    the replay of detector (CFAR on H_ls) and tracker (fusion + EKF) that
    reads only observation files tracks the target and finds the in-run
    cells."""
    run = _cfar_track_run(client)
    body = _export(client, layout="separate", formats=["npz"],
                   include_channel={"components": ["echo", "total"],
                                    "noise": {"enabled": True}, "pilot_ls": True})
    entries = _read_zip(client.get(body["download_url"]).content)
    obs = _npz_from(entries["observations.npz"])
    truth = _npz_from(entries["truth.npz"])

    assert observation_leaks(obs, truth) == []
    undetected = ~obs["detected"]
    echoed = undetected & np.isfinite(truth["bistatic_range_m"])
    assert echoed.any()  # cfar_miss rows: a true echo the detector missed
    leaked = dict(obs, measured_range_m=np.where(
        echoed, truth["bistatic_range_m"], obs["measured_range_m"]))
    assert any("equal truth bistatic_range_m" in x for x in observation_leaks(leaked, truth))

    k = 0
    for frame in run["frames"]:
        for r in frame["sensing"]["links"]:
            for key in ("measured_range_m", "measured_doppler_hz"):
                v = float(obs[key][k])
                want = r[key] if r["detected"] else None
                assert (math.isnan(v) and want is None) or v == want
            assert bool(obs["detected"][k]) == r["detected"]
            k += 1

    base = _replay(entries)
    assert sum(e["status"] == "ok" for e in base["estimates"]) >= 4
    assert any(e["track_status"] == "tracking" for e in base["estimates"])
    stored = []
    for frame in run["frames"]:
        for tx in ("trp1", "trp3", "trp4", "trp6"):
            for rx in ("trp1_rx", "trp3_rx", "trp4_rx", "trp6_rx"):
                stored.append(sorted((d["cell_tau"], d["cell_nu"])
                                     for d in frame["sensing"]["detections"]
                                     if (d["tx_id"], d["rx_id"]) == (tx, rx)))
    same = sum(a == b for a, b in zip(base["cells"], stored))
    assert same >= 0.95 * len(stored)
