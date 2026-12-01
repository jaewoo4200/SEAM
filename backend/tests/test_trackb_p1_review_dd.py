"""v0.1.17 review fixes of owner DD (detection, direct path, ensemble).

- DD-03: the truth-blind subset of a frame's stored detections
  (``truth_blind_detections`` / ``truth_blind_indices``) and the selection
  rule of SignalDetector.stored_selection(), which stays out of the run's
  metadata (v0.1.16 parity of metadata.sensing.detection).
- DD-01 + DD-04: ``local_peak_indices`` (vectorised SignalDetector.peak_indices)
  equals the old all-pairs loop on random maps with ties and duplicates.
- DD-02: a synthesized bistatic direct path carries both element gains and
  the LoS polarization factor of the link's devices.
- DD-05: ``h0_frame(direct_path=)`` needs a carrier only when it has to
  synthesize a direct path.
"""

import math
import types
from pathlib import Path

import numpy as np
import pytest

from seam_studio.schemas.actors import ScenarioSimulateRequest
from seam_studio.schemas.devices import Device
from seam_studio.schemas.results import SensingLinkReport
from seam_studio.schemas.scene import Scene
from seam_studio.schemas.sensing import (
    DirectPathOptions,
    SensingTrackOptions,
    WaveformOptions,
)
from seam_studio.schemas.simulation import SimulationConfig
from seam_studio.services.direct_path import (
    SPEED_OF_LIGHT,
    synthesized_direct_path,
    transform_link,
)
from seam_studio.services.numerology import resolve_numerology
from seam_studio.services.project_store import load_default_library
from seam_studio.services.scenario import run_scenario
from seam_studio.services.sensing_coverage import element_gain_db, polarization_loss_db
from seam_studio.services.sensing_detection import (
    SignalDetector,
    local_peak_indices,
    truth_blind_detections,
    truth_blind_indices,
)
from seam_studio.services.sensing_ensemble import EnsembleError, h0_frame
from seam_studio.services.sensing_track import detection_constants
from seam_studio.services.simulation_backends.mock_backend import MockBackend

from .test_sensing_track import MOCK_CFG, _uav
from .test_trackb_ensemble import _request as _ens_request
from .test_trackb_ensemble import _run as _ens_run
from .test_trackb_ensemble import _scene as _ens_scene
from .test_trackb_ensemble import _source as _ens_source
from .test_trackb_p1_detection import GRID_S

F1 = 3.5e9
CAP = 3


# ------------------------------------------------------------ DD-03 truth-blind subset


def _noisy_detector(cap: int = CAP) -> SignalDetector:
    """An analytic-threshold cfar detector on a small map whose pfa_cell
    (0.05) puts far more noise cells above threshold than ``cap``."""
    waveform = WaveformOptions(scs_hz=30e3, n_fft=64, n_active_sc=64, symbols_per_cpi=8)
    options = SensingTrackOptions(
        enabled=True, waveform=waveform,
        detection={"mode": "cfar", "cfar": {"guard": [1, 1], "train": [4, 2], "pfa_cell": 0.05},
                   "oracle_gate_cells": 4, "max_detections_per_link": cap},
    )
    config = SimulationConfig(id="c", backend="mock", frequency_hz=F1, bandwidth_hz=2e7,
                              noise_figure_db=7.0)
    txs = [Device(id="t1", kind="tx", position=[0, 0, 10], power_dbm=40.0)]
    rxs = [Device(id="r1", kind="rx", position=[60, 0, 10]),
           Device(id="r2", kind="rx", position=[150, 0, 10])]
    num = resolve_numerology(waveform, options.cpi_s)
    return SignalDetector(
        options=options, consts=detection_constants(config, options), numerology=num,
        config=config, txs=txs, rxs=rxs, project_dir=Path("."), scene=Scene(scene_id="x"),
    )


def _gate_reports(range_m: float) -> list[SensingLinkReport]:
    """One oracle report per link whose gate sits at bistatic range ``range_m``."""
    return [
        SensingLinkReport(tx_id="t1", rx_id=rx, target_id="uav", path_id="p",
                          num_echoes=1, bistatic_range_m=range_m, doppler_hz=0.0)
        for rx in ("r1", "r2")
    ]


def _per_link(dets) -> dict[tuple[str, str], list]:
    out: dict[tuple[str, str], list] = {}
    for d in dets:
        out.setdefault((d.tx_id, d.rx_id), []).append(d)
    return out


def test_truth_blind_subset_is_the_first_cap_detections_per_link_and_ignores_the_gate():
    # Arrange: the same noise frame, two oracle gates far apart.
    near = _noisy_detector()
    far = _noisy_detector()
    # Act
    stored_near, _ = near.frame(0, [], None, _gate_reports(700.0))
    stored_far, _ = far.frame(0, [], None, _gate_reports(2500.0))
    blind_near = truth_blind_detections(stored_near, CAP)
    blind_far = truth_blind_detections(stored_far, CAP)
    # Assert: the cap binds and the gate forced extra (different) rows in.
    assert all(len(v) > CAP for v in _per_link(stored_near).values())
    assert stored_near != stored_far
    assert blind_near == blind_far
    assert len(blind_near) == 2 * CAP
    for link, dets in _per_link(stored_near).items():
        assert _per_link(blind_near)[link] == dets[:CAP]
    assert truth_blind_indices(stored_near, CAP) == [
        i for i, d in enumerate(stored_near)
        if _per_link(stored_near)[(d.tx_id, d.rx_id)].index(d) < CAP
    ]


def test_truth_blind_indices_count_per_link_in_stored_order():
    # Arrange: interleaved links, cap 2.
    ns = types.SimpleNamespace
    dets = [ns(tx_id="a", rx_id="x"), ns(tx_id="a", rx_id="y"), ns(tx_id="a", rx_id="x"),
            ns(tx_id="a", rx_id="x"), ns(tx_id="a", rx_id="y"), ns(tx_id="a", rx_id="y")]
    # Act / Assert
    assert truth_blind_indices(dets, 2) == [0, 1, 2, 4]
    assert truth_blind_indices([], 2) == []
    with pytest.raises(ValueError):
        truth_blind_indices(dets, 0)


def test_stored_selection_states_the_rule_and_the_gate_forced_count():
    # Arrange
    det = _noisy_detector()
    stored, _ = det.frame(0, [], None, _gate_reports(700.0))
    # Act
    meta = det.stored_selection()
    # Assert
    forced = len(stored) - len(truth_blind_detections(stored, CAP))
    assert forced > 0
    assert meta["max_detections_per_link"] == CAP
    assert meta["gate_forced_stored"] == forced
    assert meta["helper"] == "seam_studio.services.sensing_detection.truth_blind_detections"
    assert "first max_detections_per_link" in meta["truth_blind"]


def test_summary_keeps_the_v0116_detection_keys():
    # Arrange
    det = _noisy_detector()
    det.frame(0, [], None, _gate_reports(700.0))
    # Act
    summary = det.summary()
    # Assert: the selection rule is not a default-visible metadata key.
    assert "stored_selection" not in summary


# ------------------------------------------------------------ DD-01 + DD-04 peaks


def _old_peak_indices(detections, radius: int, k_pad: int, n_pad: int) -> list[int]:
    """SignalDetector.peak_indices as shipped before the review (verbatim loop)."""
    by_link: dict = {}
    for i, d in enumerate(detections):
        by_link.setdefault((d.tx_id, d.rx_id), []).append(i)
    keep = []
    for idx in by_link.values():
        for i in idx:
            di = detections[i]
            peak = True
            for j in idx:
                if j == i:
                    continue
                dj = detections[j]
                du = abs(dj.cell_tau - di.cell_tau) % k_pad
                dv = abs(dj.cell_nu - di.cell_nu) % n_pad
                if (
                    min(du, k_pad - du) <= radius
                    and min(dv, n_pad - dv) <= radius
                    and (dj.statistic, -j) > (di.statistic, -i)
                ):
                    peak = False
                    break
            if peak:
                keep.append(i)
    return sorted(keep)


def _random_detections(rng, per_link: int, links: int, k_pad: int, n_pad: int, levels: int):
    """Interleaved links, cells drawn with repeats, statistics on ``levels``
    values (ties)."""
    out = []
    for _ in range(per_link * links):
        link = int(rng.integers(links))
        out.append(types.SimpleNamespace(
            tx_id="t", rx_id=f"r{link}",
            cell_tau=int(rng.integers(k_pad)),
            cell_nu=int(rng.integers(n_pad)) - n_pad // 2,
            statistic=float(rng.integers(levels)),
        ))
    return out


@pytest.mark.parametrize("seed", range(6))
@pytest.mark.parametrize("radius", [0, 1, 2, 3])
def test_local_peak_indices_equal_the_old_loop_on_random_maps_with_ties(seed, radius):
    # Arrange: dense small maps (many neighbours, ties and repeated cells).
    rng = np.random.default_rng(seed)
    k_pad, n_pad = 16, 8
    dets = _random_detections(rng, 40, 3, k_pad, n_pad, levels=4)
    # Act / Assert
    assert local_peak_indices(dets, radius, k_pad, n_pad) == _old_peak_indices(
        dets, radius, k_pad, n_pad)


def test_local_peak_indices_wrap_when_the_window_exceeds_the_map():
    rng = np.random.default_rng(7)
    dets = _random_detections(rng, 30, 2, 4, 2, levels=3)
    assert local_peak_indices(dets, 3, 4, 2) == _old_peak_indices(dets, 3, 4, 2)


def test_local_peak_indices_equal_the_old_loop_at_the_1024_cap():
    # Arrange: two links of 1024 detections each on a 512 x 32 map.
    rng = np.random.default_rng(11)
    k_pad, n_pad = 512, 32
    dets = _random_detections(rng, 1024, 2, k_pad, n_pad, levels=50)
    # Act / Assert
    assert local_peak_indices(dets, 2, k_pad, n_pad) == _old_peak_indices(
        dets, 2, k_pad, n_pad)


def test_signal_detector_peak_indices_delegates_on_a_real_frame():
    det = _noisy_detector(cap=200)
    stored, _ = det.frame(0, [], None, _gate_reports(700.0))
    expected = _old_peak_indices(stored, det.det.map.zero_pad, det.k_pad, det.n_pad)
    assert len(stored) > 30 and len(expected) < len(stored)
    assert det.peak_indices(stored) == expected


# ------------------------------------------------------------ DD-02 element gains


def _panel(dev_id: str, kind: str, x: float, yaw: float) -> Device:
    return Device(id=dev_id, kind=kind, position=[x, 0.0, 20.0], orientation_deg=[yaw, 0, 0],
                  power_dbm=43.0, antenna={"pattern": "tr38901"})


def _expected_antenna_db(tx: Device, rx: Device) -> float:
    k = np.asarray(rx.position, dtype=float) - np.asarray(tx.position, dtype=float)
    mid = (np.asarray(rx.position) + np.asarray(tx.position)) / 2.0
    return float(element_gain_db(tx, k[None])[0] + element_gain_db(rx, -k[None])[0]
                 + polarization_loss_db(tx, rx, mid[None])[0])


def test_synthesized_bistatic_direct_path_carries_the_element_gains():
    # Arrange: two tr38901 panels facing each other, 300 m apart.
    tx, rx = _panel("t", "tx", 0.0, 0.0), _panel("r", "rx", 300.0, 180.0)
    still = [0.0, 0.0, 0.0]
    t_node, r_node = (tx.position, still), (rx.position, still)
    opts = DirectPathOptions(bistatic={"mode": "reference_cancel", "residual_db": -40.0})
    iso = synthesized_direct_path("t", "r", t_node, r_node, F1, 43.0).path_gain_db
    antenna_db = _expected_antenna_db(tx, rx)
    # Act
    _, direct, rec = transform_link(None, "t", "r", t_node, r_node, opts, F1, 43.0,
                                    devices=(tx, rx))
    # Assert
    assert antenna_db > 10.0  # mutual boresight: about +16 dBi
    assert rec.source == "synthesized"
    assert rec.before_db == pytest.approx(iso + antenna_db, abs=1e-9)
    assert direct[0].path_gain_db == pytest.approx(iso + antenna_db - 40.0, abs=1e-9)


def test_synthesized_direct_path_without_devices_stays_isotropic():
    still = [0.0, 0.0, 0.0]
    p = synthesized_direct_path("t", "r", ([0, 0, 0], still), ([300, 0, 0], still), F1, 43.0)
    assert p.path_gain_db == pytest.approx(
        -20 * math.log10(4 * math.pi * 300.0 * F1 / SPEED_OF_LIGHT), abs=1e-12)


def test_in_run_cfar_map_synthesizes_the_direct_path_with_element_gains():
    # Arrange: background off, so the bistatic LoS is synthesized.
    tx, rx = _panel("tx_a", "tx", 0.0, 0.0), _panel("rx_bi", "rx", 300.0, 180.0)
    scene = Scene(scene_id="dp", devices=[tx, rx], actors=[_uav()])
    request = ScenarioSimulateRequest(num_frames=1, dt_s=0.5, include_paths=False, sensing={
        "enabled": True, "waveform": GRID_S, "detection": {"mode": "cfar"},
        "sensing_rx_ids": ["rx_bi"],
        "direct_path": {"bistatic": {"mode": "reference_cancel", "residual_db": -40.0}},
    })
    # Act
    run = run_scenario(MockBackend(), Path("."), scene, load_default_library(),
                       SimulationConfig(**MOCK_CFG), request)
    # Assert
    link = run.metadata["sensing"]["direct_path"]["links"]["tx_a>rx_bi"]
    iso = -20 * math.log10(4 * math.pi * 300.0 * MOCK_CFG["frequency_hz"] / SPEED_OF_LIGHT)
    assert link["source"] == "synthesized"
    assert link["direct_power_db_before"] == pytest.approx(
        iso + _expected_antenna_db(tx, rx), abs=1e-6)


@pytest.mark.parametrize("detection", [{"mode": "cfar"}, None], ids=["cfar", "no-map"])
def test_synthesized_direct_path_uses_the_routed_receiver_orientation(detection):
    # PR #4 x #25: a routed RX turns to the route's orientation in the echo
    # solves; the synthesized direct path must use the same pose. Authored
    # facing away (yaw 0), the route turns it to face the TX (yaw 180).
    from seam_studio.schemas.results import TrajectorySample
    from seam_studio.services.scenario import ReceiverTrack

    tx, rx = _panel("tx_a", "tx", 0.0, 0.0), _panel("rx_bi", "rx", 300.0, 0.0)
    routed = rx.model_copy(update={"orientation_deg": [180.0, 0.0, 0.0]})
    scene = Scene(scene_id="dp", devices=[tx, rx], actors=[_uav()])
    sensing = {
        "enabled": True, "waveform": GRID_S, "sensing_rx_ids": ["rx_bi"],
        "direct_path": {"bistatic": {"mode": "reference_cancel", "residual_db": -40.0}},
    }
    if detection is not None:
        sensing["detection"] = detection
    request = ScenarioSimulateRequest(num_frames=1, dt_s=0.5, include_paths=False,
                                      trajectory_result_id="route", sensing=sensing)
    track = ReceiverTrack(samples=[TrajectorySample(
        time_s=0.0, ue_id="rx_bi", position=rx.position, orientation_deg=[180.0, 0.0, 0.0],
    )], times=[0.0])
    # Act
    run = run_scenario(MockBackend(), Path("."), scene, load_default_library(),
                       SimulationConfig(**MOCK_CFG), request, rx_tracks={"rx_bi": track})
    # Assert
    link = run.metadata["sensing"]["direct_path"]["links"]["tx_a>rx_bi"]
    iso = -20 * math.log10(4 * math.pi * 300.0 * MOCK_CFG["frequency_hz"] / SPEED_OF_LIGHT)
    assert _expected_antenna_db(tx, routed) - _expected_antenna_db(tx, rx) > 10.0
    assert link["direct_power_db_before"] == pytest.approx(
        iso + _expected_antenna_db(tx, routed), abs=1e-6)


# ------------------------------------------------------------ DD-05 h0_frame carrier


def _legacy_ensemble():
    """The test ensemble as v0.1.16 stored it: no metadata.solver_inputs."""
    scene = _ens_scene()
    ens = _ens_run(scene, _ens_source(scene), _ens_request())
    meta = {k: v for k, v in ens.metadata.items() if k != "solver_inputs"}
    return ens, ens.model_copy(update={"metadata": meta})


def test_h0_frame_scales_a_solved_los_without_any_recorded_carrier():
    # Arrange
    ens, legacy = _legacy_ensemble()
    num = resolve_numerology(WaveformOptions(scs_hz=30e3, n_fft=64, n_active_sc=64,
                                             symbols_per_cpi=8), 0.01)
    opts = DirectPathOptions(bistatic={"mode": "reference_cancel", "residual_db": -40.0},
                             colocated={"mode": "residual", "residual_db": -60.0})
    for tx, rx in (("trp1", "far_rx"), ("trp1", "trp1_rx")):
        # Act
        y = h0_frame(legacy, 0, 1, tx, rx, num, 43.0, 7.0, direct_path=opts)
        # Assert: the solved LoS is only scaled, so any carrier gives the same.
        ref = h0_frame(ens, 0, 1, tx, rx, num, 43.0, 7.0, direct_path=opts, frequency_hz=F1)
        assert np.array_equal(y, ref)


def test_h0_frame_still_needs_a_carrier_to_synthesize_a_colocated_leak():
    # Arrange: the co-located link without its solved LoS.
    _, legacy = _legacy_ensemble()
    realizations = [
        rz.model_copy(update={"background_h0": [
            p for p in (rz.background_h0 or [])
            if not (p.rx_id == "trp1_rx" and p.path_type == "los")
        ]})
        for rz in legacy.realizations
    ]
    no_los = legacy.model_copy(update={"realizations": realizations})
    num = resolve_numerology(WaveformOptions(scs_hz=30e3, n_fft=64, n_active_sc=64,
                                             symbols_per_cpi=8), 0.01)
    opts = DirectPathOptions(colocated={"mode": "residual", "residual_db": -60.0})
    # Act / Assert
    with pytest.raises(EnsembleError, match="frequency_hz"):
        h0_frame(no_los, 0, 1, "trp1", "trp1_rx", num, 43.0, 7.0, direct_path=opts)
    y = h0_frame(no_los, 0, 1, "trp1", "trp1_rx", num, 43.0, 7.0, direct_path=opts,
                 frequency_hz=F1)
    assert np.all(np.isfinite(y))
