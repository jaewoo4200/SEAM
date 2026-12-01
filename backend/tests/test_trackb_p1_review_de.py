"""v0.1.17 review fixes of the sensing dataset / channel export (owner DE).

Mock backend and numpy only. Each test names the review entry it covers:
DE-01..03 the channel export direct-path cache across results, DE-14 the
exported synthesized direct path against numpy (moving nodes, element
gains), DE-04..06 / DE-08 what observations.* and manifest.json of the
separate layout may hold, the truth-blind observations_detections, DE-07
split.unit trajectory with a static co-target, DE-10 retrack results under
split.unit result, DE-09 the README per layout and split unit, DE-11 the
cached keep-run direct component."""

import io
import json
import math
import weakref
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pytest

from seam_studio.schemas.actors import ScenarioSimulateRequest
from seam_studio.schemas.devices import Device
from seam_studio.schemas.scene import Scene
from seam_studio.schemas.sensing import (
    ChannelExportOptions,
    RetrackRequest,
    SensingDatasetExportRequest,
)
from seam_studio.schemas.simulation import SimulationConfig
from seam_studio.services import sensing_dataset_export as sde
from seam_studio.services.direct_path import COUPLING_DB
from seam_studio.services.project_store import load_default_library
from seam_studio.services.scenario import run_scenario
from seam_studio.services.sensing_coverage import element_gain_db, polarization_loss_db
from seam_studio.services.sensing_dataset_export import (
    DatasetSource,
    build_channel_arrays,
    export_sensing_dataset,
    plan_channel,
    split_unit_keys,
)
from seam_studio.services.sensing_detection import truth_blind_indices
from seam_studio.services.sensing_retrack import prepare_retrack, run_retrack
from seam_studio.services.simulation_backends.mock_backend import MockBackend

from .test_sensing_track import MOCK_CFG, _trp_scene, _uav
from .test_trackb_cfar import ref_synth
from .test_trackb_p1_detection import (
    BI_CELLS,
    CELL_M,
    GRID_S,
    LEAKY,
    TX,
    _bg_run,
    _bg_scene,
    observation_leaks,
)

C = 299_792_458.0
F1 = MOCK_CFG["frequency_hz"]
NOW = datetime(2026, 12, 1, tzinfo=timezone.utc)
MEASUREMENT_NAMES = ("measured_range_m", "measured_doppler_hz", "range_bin", "doppler_bin")
DIRECT_LEAKY_B = {
    "colocated": {"mode": "residual", "residual_db": -20.0},
    "bistatic": {"mode": "reference_cancel", "residual_db": -10.0},
}


def _named(result, rid: str):
    return result.model_copy(update={"result_id": rid})


def _friis_db(d: float) -> float:
    return -20.0 * math.log10(4.0 * math.pi * d * F1 / C)


def _channel(sources, scene, components):
    opts = ChannelExportOptions(components=components)
    plan = plan_channel(sources, scene, opts)
    arrays, _ = build_channel_arrays(sources, plan, scene=scene)
    return arrays


def _rows_of(arrays, rid: str) -> np.ndarray:
    return np.flatnonzero(arrays["result_id"] == rid)


def _rel(a, b) -> float:
    return float(np.linalg.norm(a - b) / np.linalg.norm(b))


def _export(tmp_path: Path, scene: Scene, results, **body) -> tuple[dict, dict[str, bytes]]:
    request = SensingDatasetExportRequest(**body)
    sources = [DatasetSource(r) for r in results]
    out = export_sensing_dataset(tmp_path, "p", scene, sources, request, now=NOW)
    with zipfile.ZipFile(tmp_path / out["export_dir"] / out["zip_name"]) as zf:
        entries = {name: zf.read(name) for name in zf.namelist()}
    return out, entries


def _npz(data: bytes) -> dict[str, np.ndarray]:
    with np.load(io.BytesIO(data), allow_pickle=False) as z:
        return {k: z[k] for k in z.files}


def _scenario(scene: Scene, num_frames: int = 3, **sensing):
    request = ScenarioSimulateRequest(num_frames=num_frames, dt_s=0.5, include_paths=False,
                                      sensing={"enabled": True, **sensing})
    return run_scenario(MockBackend(), Path("."), scene, load_default_library(),
                        SimulationConfig(**MOCK_CFG), request)


# ------------------------------------------------------------ DE-01..03 cache


def test_two_background_off_runs_each_get_their_own_direct_path_in_one_export():
    # Arrange: one static scene with a target, background off, two residuals.
    scene = _bg_scene().model_copy(update={"actors": [_uav()]})
    common = {"background": None, "detection": {"mode": "threshold"}}
    run_a = _named(_bg_run(scene, direct_path=LEAKY, **common), "run_a")
    run_b = _named(_bg_run(scene, direct_path=DIRECT_LEAKY_B, **common), "run_b")
    comps = ["direct", "total"]
    # Act
    joint = _channel([DatasetSource(run_a), DatasetSource(run_b)], scene, comps)
    alone_b = _channel([DatasetSource(run_b)], scene, comps)
    # Assert: run_b's rows equal run_b exported alone, and numpy.
    rows = _rows_of(joint, "run_b")
    assert len(rows) == len(alone_b["row"]) == 4
    for name in ("H_direct", "H_total"):
        assert np.array_equal(joint[name][rows], alone_b[name])
    f, t = joint["f_hz"], joint["t_s"]
    for row in rows:
        rx = str(joint["rx_id"][row])
        if rx == "rx_co":
            ref = ref_synth([(COUPLING_DB - 20.0, 0.0, 0.0, 0.0)], f, t)
        else:
            d = BI_CELLS * CELL_M
            ref = ref_synth([(_friis_db(d) - 10.0, math.remainder(-2 * math.pi * d * F1 / C,
                                                                  2 * math.pi),
                              d / C * 1e9, 0.0)], f, t)
        assert _rel(joint["H_direct"][row], ref) < 1e-6


# ------------------------------------------------------------ DE-14 numpy


def _moving_nodes(result, v_tx, v_rx):
    """The result with every frame's TX / RX node velocities replaced."""
    frames = []
    for frame in result.frames:
        nodes = [
            n.model_copy(update={"velocity": list(v_tx if n.id == "tx_a" else v_rx)})
            for n in frame.sensing.nodes
        ]
        sensing = frame.sensing.model_copy(update={"nodes": nodes})
        frames.append(frame.model_copy(update={"sensing": sensing}))
    return result.model_copy(update={"frames": frames})


def test_exported_synthesized_direct_path_of_moving_nodes_matches_numpy():
    # Arrange: background off, bistatic RX off the cell grid, moving TX and RX.
    scene = Scene(scene_id="dp", actors=[_uav()], devices=[
        Device(id="tx_a", kind="tx", position=list(TX), power_dbm=43.0),
        Device(id="rx_bi", kind="rx", position=[TX[0] + 177.7, TX[1] + 12.3, TX[2] + 4.0]),
    ])
    v_tx, v_rx = [6.0, -2.0, 0.5], [-3.0, 4.0, 0.0]
    run = _bg_run(scene, background=None, detection={"mode": "threshold"},
                  sensing_rx_ids=["rx_bi"], direct_path=LEAKY)
    run = _named(_moving_nodes(run, v_tx, v_rx), "moving")
    # Act
    ch = _channel([DatasetSource(run)], scene, ["echo", "direct", "total"])
    # Assert
    t_pos = np.asarray(TX, dtype=float)
    r_pos = np.asarray(scene.devices[1].position, dtype=float)
    d = float(np.linalg.norm(r_pos - t_pos))
    k = (r_pos - t_pos) / d
    doppler = (np.dot(v_tx, k) - np.dot(v_rx, k)) / (C / F1)
    ref = ref_synth([(_friis_db(d) - 40.0, math.remainder(-2 * math.pi * d * F1 / C, 2 * math.pi),
                      d / C * 1e9, doppler)], ch["f_hz"], ch["t_s"])
    assert abs(doppler) > 10.0
    for row in range(len(ch["row"])):
        assert _rel(ch["H_direct"][row], ref) < 1e-6
        assert _rel(ch["H_total"][row] - ch["H_echo"][row], ref) < 1e-6


def _panel(dev_id: str, kind: str, x: float, yaw: float) -> Device:
    return Device(id=dev_id, kind=kind, position=[x, 0.0, 20.0], orientation_deg=[yaw, 0, 0],
                  power_dbm=43.0, antenna={"pattern": "tr38901"})


def test_exported_synthesized_direct_path_carries_the_element_gains_like_the_run():
    # Arrange: two tr38901 panels at mutual boresight, background off.
    tx, rx = _panel("tx_a", "tx", 0.0, 0.0), _panel("rx_bi", "rx", 300.0, 180.0)
    scene = Scene(scene_id="dp", devices=[tx, rx], actors=[_uav()])
    # cfar: the in-run SignalDetector applies the device gains (DD-02).
    run = _named(_bg_run(scene, background=None, sensing_rx_ids=["rx_bi"],
                         direct_path=LEAKY), "panels")
    k = np.asarray(rx.position, dtype=float) - np.asarray(tx.position, dtype=float)
    mid = ((np.asarray(rx.position) + np.asarray(tx.position)) / 2.0)[None]
    antenna_db = float(element_gain_db(tx, k[None])[0] + element_gain_db(rx, -k[None])[0]
                       + polarization_loss_db(tx, rx, mid)[0])
    # Act
    ch = _channel([DatasetSource(run)], scene, ["direct"])
    # Assert: the in-run record and the export agree on the gain.
    in_run = run.metadata["sensing"]["direct_path"]["links"]["tx_a>rx_bi"]
    ref = ref_synth([(_friis_db(300.0) + antenna_db - 40.0,
                      math.remainder(-2 * math.pi * 300.0 * F1 / C, 2 * math.pi),
                      300.0 / C * 1e9, 0.0)], ch["f_hz"], ch["t_s"])
    assert antenna_db > 10.0
    assert in_run["direct_power_db_before"] == pytest.approx(_friis_db(300.0) + antenna_db,
                                                             abs=1e-6)
    assert _rel(ch["H_direct"][0], ref) < 1e-6


# ------------------------------------------------------------ DE-11 keep cache


def test_keep_run_direct_component_synthesizes_each_link_once(monkeypatch):
    # Arrange: a keep run with a static H0 shared by every frame.
    scene = _bg_scene(co_offset_m=0.5)
    run = _named(_bg_run(scene, num_frames=4, detection={"mode": "threshold"}), "keep")
    calls = []
    real = sde.synthesize_cfr

    def counting(paths, f, t, p_tx):
        calls.append(len(paths))
        return real(paths, f, t, p_tx)

    expected = _channel([DatasetSource(run)], scene, ["direct"])
    monkeypatch.setattr(sde, "synthesize_cfr", counting)
    # Act
    got = _channel([DatasetSource(run)], scene, ["direct"])
    # Assert: one H0 grid and one LoS grid per link, not one per row.
    assert len(got["row"]) == 8
    assert len(calls) == 2 * 2
    assert np.array_equal(got["H_direct"], expected["H_direct"])
    assert np.any(got["H_direct"] != 0)


def test_direct_path_cache_frees_the_grids_of_an_earlier_result(monkeypatch):
    # Arrange: three background-off runs; record every synthesized grid by
    # the result whose direct path was being transformed.
    scene = _bg_scene().model_copy(update={"actors": [_uav()]})
    common = {"background": None, "detection": {"mode": "threshold"}}
    runs = [_named(_bg_run(scene, direct_path=LEAKY, **common), f"run_{n}") for n in range(3)]
    grids: list[tuple[int, weakref.ref]] = []
    state = {"source": -1, "alive": {}}
    real = sde.synthesize_cfr

    class Rows(list):
        """plan.rows that notes, on entering source k, how many grids of a
        source before k - 1 are still alive (k - 1's may sit in loop locals)."""

        def __iter__(self):
            for row in super().__iter__():
                if row[0] != state["source"]:
                    state["source"] = row[0]
                    state["alive"][row[0]] = sum(
                        1 for k, ref in grids if k < row[0] - 1 and ref() is not None)
                yield row

    def synth(paths, f, t, p_tx):
        out = real(paths, f, t, p_tx)
        grids.append((state["source"], weakref.ref(out)))
        return out

    sources = [DatasetSource(r) for r in runs]
    plan = plan_channel(sources, scene, ChannelExportOptions(components=["direct"]))
    plan.rows = Rows(plan.rows)
    monkeypatch.setattr(sde, "synthesize_cfr", synth)
    # Act
    build_channel_arrays(sources, plan, scene=scene)
    # Assert: run_0's grids were made, and freed before run_2 started.
    assert any(k == 0 for k, _ in grids)
    assert state["alive"][2] == 0


# ------------------------------------------------------------ DE-04..06/08 layout


def _threshold_run():
    """Threshold run with detected, below_threshold and no_echo rows."""
    scene = _trp_scene()
    return scene, _named(_scenario(scene, num_frames=4, cpi_pulses=16), "thr")


def test_threshold_run_observations_carry_no_measurement_of_an_undetected_row(tmp_path):
    # Arrange
    scene, run = _threshold_run()
    reasons = {r.reason for f in run.frames for r in f.sensing.links}
    assert {"detected", "below_threshold"} <= reasons
    # Act
    _, entries = _export(tmp_path, scene, [run], layout="separate")
    obs, truth = _npz(entries["observations.npz"]), _npz(entries["truth.npz"])
    # Assert
    assert observation_leaks(obs, truth) == []
    undetected = ~obs["detected"]
    for name in MEASUREMENT_NAMES:
        assert np.all(np.isnan(obs[name][undetected])), name
        assert np.all(np.isfinite(obs[name][~undetected])), name


def test_leak_check_flags_the_combined_rows_of_a_threshold_run(tmp_path):
    # Arrange: the combined links table still carries every measured value.
    scene, run = _threshold_run()
    _, entries = _export(tmp_path, scene, [run])
    links = _npz(entries["links.npz"])
    links["row"] = np.arange(len(links["result_id"]))
    # Act
    leaks = observation_leaks(links, links)
    # Assert: the check can fail.
    assert any(leak.startswith("measured_range_m") for leak in leaks)
    assert any("truth" in leak for leak in leaks)


def test_separate_manifest_keeps_truth_scored_summaries_out(tmp_path):
    # Arrange
    scene = _trp_scene()
    run = _named(_scenario(scene, waveform=GRID_S, detection={"mode": "cfar"},
                           tracking={"enabled": True}, pfa=1e-6), "cfar")
    # Act
    out, entries = _export(tmp_path, scene, [run], layout="separate")
    manifest = json.loads(entries["manifest.json"])
    summary = json.loads(entries["truth_summary.json"])
    # Assert
    sensing = manifest["results"][0]["sensing"]
    moved = summary["results"]["cfar"]["sensing"]
    for key in ("target_ids", "detection_rate", "median_position_error_m", "detection"):
        assert key in moved and key not in sensing, key
    assert {"options", "cpi_s", "wavelength_m", "bistatic_range_resolution_m"} <= set(sensing)
    assert "label_balance" not in manifest and "reason_counts" in summary["label_balance"]
    assert manifest["files"]["truth_summary.json"]["role"] == "truth"
    assert "truth_summary.json" in out["files"]


def test_observations_detections_hold_only_the_truth_blind_subset(tmp_path):
    # Arrange: a cap of 3 makes the oracle gate force extra detections in.
    scene = _trp_scene()
    run = _named(_scenario(scene, waveform=GRID_S, detection={
        "mode": "cfar", "max_detections_per_link": 3, "cfar": {"pfa_cell": 0.05}}), "cap")
    stored = [(i, n, d) for i, f in enumerate(run.frames)
              for n, d in enumerate(f.sensing.detections)]
    blind = [(i, n) for i, f in enumerate(run.frames)
             for n in truth_blind_indices(f.sensing.detections, 3)]
    assert len(blind) < len(stored)
    # Act
    _, entries = _export(tmp_path, scene, [run], layout="separate")
    dets = _npz(entries["observations_detections.npz"])
    manifest = json.loads(entries["manifest.json"])
    readme = entries["README.txt"].decode()
    # Assert: the rows are the truth-blind subset in stored order; their
    # detection_index is the rank in that subset, so it has no gaps.
    picked = [(int(i), run.frames[int(i)].sensing.detections[n])
              for i, n in blind]
    assert [(int(i), float(s)) for i, s in zip(dets["frame_index"], dets["statistic"])] == [
        (i, d.statistic) for i, d in picked]
    for i in {i for i, _ in blind}:
        index = dets["detection_index"][dets["frame_index"] == i]
        assert index.tolist() == list(range(len(index)))
    rule = manifest["detections"]
    assert rule["max_detections_per_link"] == {"cap": 3}
    assert "first max_detections_per_link" in rule["selection"]
    assert "first max_detections_per_link" in readme


def _cap_run(scene: Scene, gate_cells: int):
    return _named(_scenario(scene, waveform=GRID_S, detection={
        "mode": "cfar", "max_detections_per_link": 3, "oracle_gate_cells": gate_cells,
        "cfar": {"pfa_cell": 0.05}}), "cap")


def test_observations_detections_do_not_change_when_only_the_oracle_gate_moves(tmp_path):
    # Arrange: the same run with a narrow and a wide truth-built gate; the
    # wide gate stores more gate-forced cells, the truth-blind subset is equal.
    scene = _trp_scene()
    narrow, wide = _cap_run(scene, 1), _cap_run(scene, 3)
    forced = [sum(len(f.sensing.detections) - len(truth_blind_indices(f.sensing.detections, 3))
                  for f in r.frames) for r in (narrow, wide)]
    assert forced[0] != forced[1] and min(forced) > 0
    # Act
    _, a = _export(tmp_path / "narrow", scene, [narrow], layout="separate")
    _, b = _export(tmp_path / "wide", scene, [wide], layout="separate")
    # Assert
    det_a = _npz(a["observations_detections.npz"])
    det_b = _npz(b["observations_detections.npz"])
    assert sorted(det_a) == sorted(det_b) and len(det_a["statistic"]) > 0
    for name in det_a:
        assert np.array_equal(det_a[name], det_b[name]), name


def test_detection_row_count_is_the_truth_blind_count_the_export_writes(tmp_path):
    # Arrange
    scene = _trp_scene()
    run = _cap_run(scene, 3)
    stored = sum(len(f.sensing.detections) for f in run.frames)
    # Act
    counted = sde.count_detection_rows([DatasetSource(run)])
    _, entries = _export(tmp_path, scene, [run], layout="separate")
    # Assert
    written = len(_npz(entries["observations_detections.npz"])["statistic"])
    assert counted == written < stored


# ------------------------------------------------------------ DE-07 trajectory


def _flight_scene(parked_at=(10.0, 10.0, 60.0)) -> Scene:
    parked = _uav().model_copy(update={"id": "uav_02", "trajectory": None,
                                       "position": list(parked_at)})
    return _trp_scene(actors=[_uav(), parked])


def test_static_co_target_keeps_copies_of_one_flight_in_one_trajectory_unit():
    # Arrange: one flying and one parked target; runs of 3 and 6 frames.
    scene = _flight_scene()
    short = _named(_scenario(scene, num_frames=3, cpi_pulses=4096), "short")
    long = _named(_scenario(scene, num_frames=6, cpi_pulses=4096), "long")
    # Act
    keys, kinds, warnings = split_unit_keys(
        [DatasetSource(short), DatasetSource(long)], scene, "trajectory")
    # Assert
    assert kinds == ["trajectory", "trajectory"] and warnings == []
    assert keys[0] == keys[1]


def test_moved_static_co_target_falls_back_to_the_flown_path_with_a_warning():
    # Arrange: the parked target moved in the scene after the run.
    run = _named(_scenario(_flight_scene(), num_frames=3, cpi_pulses=4096), "run")
    # Act
    _, kinds, warnings = split_unit_keys(
        [DatasetSource(run)], _flight_scene(parked_at=(40.0, 10.0, 60.0)), "trajectory")
    # Assert
    assert kinds == ["flown_path"] and len(warnings) == 1


# ------------------------------------------------------------ DE-10 retrack


def _retrack_of(source, rid: str, scene: Scene):
    rows = [
        {"frame_index": i, "tx_id": r.tx_id, "rx_id": r.rx_id, "target_id": r.target_id,
         "range_sum_m": r.measured_range_m, "doppler_hz": r.measured_doppler_hz,
         "snr_db": r.snr_db}
        for i, f in enumerate(source.frames) for r in f.sensing.links if r.detected
    ]
    setup = prepare_retrack(scene, source, RetrackRequest(detections=rows,
                                                          association="oracle"))
    return _named(run_retrack(setup), rid)


def test_retrack_result_shares_the_split_unit_of_its_source():
    # Arrange
    scene = _trp_scene()
    runs = [_named(_scenario(scene, cpi_pulses=4096, noise_seed=n), f"run_{n}")
            for n in range(3)]
    retrack = _retrack_of(runs[1], "retrack_scenario_001", scene)
    again = _retrack_of(retrack, "retrack_scenario_002", scene)
    sources = [DatasetSource(r) for r in [*runs, retrack, again]]
    # Act
    keys, kinds, _ = split_unit_keys(sources, scene, "result")
    # Assert
    assert keys[3] == keys[4] == keys[1]
    assert len(set(keys)) == 3
    assert kinds == ["result", "result", "result", "retrack", "retrack"]


def test_retrack_without_its_source_in_the_export_keys_on_the_source_id():
    scene = _trp_scene()
    source = _named(_scenario(scene, cpi_pulses=4096), "run_0")
    retrack = _retrack_of(source, "retrack_scenario_001", scene)
    keys, kinds, _ = split_unit_keys([DatasetSource(retrack)], scene, "result")
    assert keys == ["retrack_of:run_0"] and kinds == ["retrack"]


def test_retracks_of_one_run_share_a_unit_when_an_intermediate_retrack_is_missing():
    # Arrange: run_1 -> r_001 -> r_002 and run_1 -> r_003; only r_002 and
    # r_003 are exported. Each retrack records its solved root run itself
    # (metadata.retrack.root_result_id), so nothing is patched in by hand.
    scene = _trp_scene()
    run = _named(_scenario(scene, cpi_pulses=4096), "run_1")
    first = _retrack_of(run, "retrack_scenario_001", scene)
    second = _retrack_of(first, "retrack_scenario_002", scene)
    third = _retrack_of(run, "retrack_scenario_003", scene)
    assert second.metadata["retrack"]["source_result_id"] == "retrack_scenario_001"
    assert second.metadata["retrack"]["root_result_id"] == "run_1"
    assert third.metadata["retrack"]["root_result_id"] == "run_1"
    # Act
    keys, kinds, _ = split_unit_keys([DatasetSource(second), DatasetSource(third)],
                                     scene, "result")
    # Assert
    assert keys == ["retrack_of:run_1", "retrack_of:run_1"]
    assert kinds == ["retrack", "retrack"]


# ------------------------------------------------------------ DE-09 README


def test_readme_follows_the_layout_and_the_split_unit(tmp_path):
    # Arrange
    scene, run = _threshold_run()
    # Act
    _, separate = _export(tmp_path, scene, [run], layout="separate",
                          split={"unit": "result"})
    _, default = _export(tmp_path, scene, [run], split={"seed": 1})
    sep, plain = separate["README.txt"].decode(), default["README.txt"].decode()
    # Assert
    assert "links.<fmt>" not in sep and 'np.load("links.npz"' not in sep
    assert 'np.load("observations.npz"' in sep and "truth.<fmt>" in sep
    assert "Split is by result" in sep and "Split is by frame" not in sep
    assert "links.<fmt>" in plain and "Split is by frame" in plain
    assert "observations" not in plain
