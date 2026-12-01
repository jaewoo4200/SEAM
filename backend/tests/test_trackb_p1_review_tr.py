"""v0.1.17 review fixes of the retrack route (#28), mock backend.

TR-01 unlabelled rows get evaluation labels from the source truth (truth
gate), so an unlabelled nn retrack reports the same tracks as the labelled
replay; TR-02 retracks never take a slot of the auto-prune window; TR-03 the
row caps; TR-04 identical external rows fuse the same on a noisy and on a
noise-free source; TR-05 channel export and the background ensemble refuse a
retrack result with a 400 naming its source; TR-08 the detection statistics
of a retrack count the request rows; TR-09 schema-valid extremes are 422s.
"""

import pytest

from seam_studio.core import config
from seam_studio.schemas.sensing import (
    MAX_RETRACK_DETECTIONS,
    RetrackDetection,
    TrackingOptions,
)
from seam_studio.services.sensing_retrack import MAX_RETRACK_ROWS_PER_LINK

from .test_sensing_track import PID, _api_scene
from .test_trackb_detection_scenario import GRID_S
from .test_trackb_p1_tracking import (
    CFAR_RUN,
    THRESHOLD,
    _retrack,
    _rows_from_association,
    _rows_from_links,
    _run,
    _uav2,
)

LABELS = ("target_id", "multipath")


@pytest.fixture()
def client(api_client):
    """The two-UAV project of test_trackb_p1_tracking."""
    resp = api_client.post("/api/projects", json={"name": "Retrack", "project_id": PID})
    assert resp.status_code == 201, resp.text
    scene = _api_scene()
    scene["actors"].append(_uav2().model_dump(mode="json"))
    put = api_client.put(f"/api/projects/{PID}/scene", json=scene)
    assert put.status_code == 200, put.text
    return api_client


def _unlabelled(rows):
    return [{k: v for k, v in r.items() if k not in LABELS} for r in rows]


def _track_view(body):
    return [
        [(e["target_id"], e["track_status"], e["track_position"], e["position_est"])
         for e in f["sensing"]["estimates"]]
        for f in body["frames"]
    ]


def _refs(client):
    return [r["result_id"] for r in client.get(f"/api/projects/{PID}/scene").json()["result_sets"]]


# ------------------------------------------------------------------ TR-01


@pytest.mark.parametrize("knobs", [THRESHOLD, CFAR_RUN], ids=["threshold", "cfar"])
def test_unlabelled_nn_retrack_reports_the_tracks_of_the_labelled_replay(client, knobs):
    # Arrange
    tracking = {"enabled": True, "association": "nn", "diagnostics": True}
    if knobs is CFAR_RUN:
        tracking["r_inflation"] = 25.0
    run = _run(client, {**knobs, "tracking": tracking})
    labelled = _rows_from_association(run)

    # Act
    a = _retrack(client, run["result_id"], detections=labelled)
    b = _retrack(client, run["result_id"], detections=_unlabelled(labelled))

    # Assert
    assert a.status_code == 200 and b.status_code == 200, b.text
    a, b = a.json(), b.json()
    assert _track_view(b) == _track_view(a)
    assert sum(e["track_status"] == "tracking" for f in b["frames"]
               for e in f["sensing"]["estimates"]) >= 5
    assert b["metadata"]["sensing"]["association"]["false_tracks"] == 0
    assert b["metadata"]["retrack"]["labels"] == "truth_gate"
    assert a["metadata"]["retrack"]["labels"] == "request"


def test_truth_gate_leaves_a_row_far_from_every_target_unlabelled(client):
    # Arrange: one row 5 km off every target's bistatic range sum.
    run = _run(client, {**THRESHOLD, "tracking": {"enabled": True, "association": "nn"}},
               num_frames=2)
    rows = _unlabelled(_rows_from_association(run))
    far = {**rows[0], "range_sum_m": rows[0]["range_sum_m"] + 5000.0}

    # Act
    body = _retrack(client, run["result_id"], detections=[far, *rows[1:]]).json()

    # Assert
    meas = body["frames"][far["frame_index"]]["sensing"]["association"]["measurements"]
    assert meas[0]["origin"] is None
    assert all(m["origin"] is not None for m in meas[1:] if m["source_index"] < len(rows))


# ------------------------------------------------------------------ TR-02


@pytest.fixture()
def keep_one(monkeypatch):
    monkeypatch.setenv("SEAM_AUTO_PRUNE_KEEP", "1")
    config.get_settings.cache_clear()
    yield
    monkeypatch.delenv("SEAM_AUTO_PRUNE_KEEP", raising=False)
    config.get_settings.cache_clear()


def test_retrack_never_prunes_its_source_nor_is_pruned_by_a_solve(client, keep_one):
    # Arrange
    run = _run(client, {**THRESHOLD, "tracking": {"enabled": True}}, num_frames=3)
    rows = _rows_from_links(run)

    # Act
    first = _retrack(client, run["result_id"], detections=rows)
    second = _retrack(client, run["result_id"], detections=rows)

    # Assert: the source and both retracks survive keep = 1.
    assert first.status_code == 200 and second.status_code == 200, second.text
    retracks = [first.json()["result_id"], second.json()["result_id"]]
    assert _refs(client) == [run["result_id"], *retracks]
    got = client.get(f"/api/projects/{PID}/results/scenario",
                     params={"result_id": run["result_id"]})
    assert got.status_code == 200
    # A later solve prunes the older solve, never the retracks.
    later = _run(client, {**THRESHOLD, "tracking": {"enabled": True}}, num_frames=2)
    assert _refs(client) == [*retracks, later["result_id"]]


# ------------------------------------------------------------------ TR-03


def test_retrack_row_caps(client):
    # Arrange
    run = _run(client, {**THRESHOLD, "tracking": {"enabled": True}}, num_frames=2)
    row = {"frame_index": 0, "tx_id": "trp1", "rx_id": "trp1_rx", "range_sum_m": 100.0,
           "snr_db": 20.0}
    dense = [{**row, "range_sum_m": 100.0 + k} for k in range(MAX_RETRACK_ROWS_PER_LINK + 1)]

    # Act
    resp = _retrack(client, run["result_id"], detections=dense, association="nn")
    ok = _retrack(client, run["result_id"], detections=dense[:-1], association="nn")

    # Assert
    assert MAX_RETRACK_DETECTIONS <= 100_000
    assert resp.status_code == 400
    assert str(MAX_RETRACK_ROWS_PER_LINK) in resp.json()["detail"]
    assert "trp1 -> trp1_rx" in resp.json()["detail"]
    assert ok.status_code == 200, ok.text


# ------------------------------------------------------------------ TR-04


def test_identical_rows_fuse_the_same_on_a_noisy_and_a_noise_free_source(client):
    # Arrange: the same scenario run with and without measurement noise; the
    # rows are the noisy run's detections (external, noisy measurements).
    base = {"cpi_pulses": 256, "noise_seed": 0, "tracking": {"enabled": True}}
    noisy = _run(client, {**base, "measurement_noise": True}, num_frames=12)
    clean = _run(client, {**base, "measurement_noise": False}, num_frames=12)
    rows = _rows_from_links(noisy)

    # Act
    a = _retrack(client, noisy["result_id"], detections=rows).json()
    b = _retrack(client, clean["result_id"], detections=rows).json()

    # Assert
    assert _track_view(b) == _track_view(a)
    assert b["metadata"]["retrack"]["measurement_noise"] is True


def test_a_noise_free_runs_own_detections_still_replay_bit_for_bit(client):
    # Arrange
    run = _run(client, {"cpi_pulses": 256, "tracking": {"enabled": True, "association": "nn"}},
               num_frames=6)

    # Act
    body = _retrack(client, run["result_id"], detections=_rows_from_association(run)).json()

    # Assert
    assert [f["sensing"]["estimates"] for f in body["frames"]] == [
        f["sensing"]["estimates"] for f in run["frames"]]
    assert body["metadata"]["retrack"]["measurement_noise"] is False


# ------------------------------------------------------------------ TR-05


@pytest.fixture()
def cfar_retrack(client):
    run = _run(client, {**CFAR_RUN, "waveform": GRID_S,
                        "tracking": {"enabled": True}}, num_frames=1)
    body = _retrack(client, run["result_id"], detections=_rows_from_links(run)).json()
    return run["result_id"], body["result_id"]


def test_channel_export_refuses_a_retrack_result_and_names_its_source(client, cfar_retrack):
    # Arrange
    source_id, retrack_id = cfar_retrack

    # Act
    listed = client.post(f"/api/projects/{PID}/export/sensing-dataset", json={
        "result_ids": [retrack_id], "include_channel": {"components": ["echo"]}})
    every = client.post(f"/api/projects/{PID}/export/sensing-dataset", json={
        "include_channel": {"components": ["echo"]}})
    plain = client.post(f"/api/projects/{PID}/export/sensing-dataset", json={
        "result_ids": [retrack_id]})

    # Assert
    for resp in (listed, every):
        assert resp.status_code == 400, resp.text
        assert retrack_id in resp.json()["detail"] and source_id in resp.json()["detail"]
    assert plain.status_code == 200, plain.text


def test_background_ensemble_refuses_a_retrack_source_and_names_its_source(
    client, cfar_retrack
):
    # Arrange
    source_id, retrack_id = cfar_retrack

    # Act
    resp = client.post(f"/api/projects/{PID}/simulate/sensing-background-ensemble", json={
        "source": {"result_id": retrack_id, "frame_index": 0},
        "n_realizations": 1, "noise_frames_per_realization": 1})

    # Assert
    assert resp.status_code == 400, resp.text
    assert retrack_id in resp.json()["detail"] and source_id in resp.json()["detail"]


# ------------------------------------------------------------------ TR-08


def test_retrack_detection_statistics_count_the_request_rows(client):
    # Arrange
    run = _run(client, {**THRESHOLD, "tracking": {"enabled": True}}, num_frames=4)
    mono = _rows_from_links(run, lambda tx, rx: rx == f"{tx}_rx")
    n_links = len({(r["tx_id"], r["rx_id"]) for r in run["frames"][0]["sensing"]["links"]})

    # Act
    empty = _retrack(client, run["result_id"], detections=[], association="nn").json()
    subset = _retrack(client, run["result_id"], detections=mono).json()

    # Assert
    for stats in empty["metadata"]["sensing"]["targets"].values():
        assert (stats["detected_frames"], stats["detection_rate"],
                stats["link_detection_rate"]) == (0, 0.0, 0.0)
    for aid, stats in subset["metadata"]["sensing"]["targets"].items():
        mine = [r for r in mono if r["target_id"] == aid]
        frames = {r["frame_index"] for r in mine}
        assert stats["detected_frames"] == len(frames)
        assert stats["link_detection_rate"] == pytest.approx(len(mine) / (4 * n_links))


# ------------------------------------------------------------------ TR-09


@pytest.mark.parametrize("field,value", [
    ("snr_db", 3100.0), ("snr_db", -3100.0), ("sigma_range_m", 1e300),
    ("sigma_doppler_hz", 1e300), ("range_sum_m", 1e300), ("doppler_hz", 1e300),
])
def test_retrack_row_extremes_are_rejected_by_the_schema(field, value):
    row = {"frame_index": 0, "tx_id": "a", "rx_id": "b", "range_sum_m": 100.0}
    with pytest.raises(ValueError):
        RetrackDetection.model_validate({**row, field: value})


def test_singer_tau_below_the_floor_is_rejected_by_the_schema():
    with pytest.raises(ValueError):
        TrackingOptions(enabled=True, process_model="singer", singer_tau_s=1e-300)


@pytest.mark.parametrize("association", ["oracle", "nn"])
def test_retrack_with_bounded_extremes_answers_without_a_server_error(client, association):
    # Arrange: the largest values the schema accepts.
    run = _run(client, {**THRESHOLD, "tracking": {"enabled": True}}, num_frames=3)
    rows = [{**r, "snr_db": 300.0, "sigma_range_m": 1e6, "sigma_doppler_hz": 1e6}
            for r in _rows_from_links(run)]

    # Act
    resp = _retrack(client, run["result_id"], detections=rows, association=association)

    # Assert
    assert resp.status_code == 200, resp.text
