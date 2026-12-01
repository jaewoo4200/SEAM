"""Track B P1 tracking (#26-#28) on the real sionna-rt RCSSolver.

A three-TRP scenario with a moving constant-RCS target (the
test_sensing_track_sionna scene): the truth-free association with
diagnostics tracks it from Sionna's echoes, and a retrack of the run's own
detections (POST .../retrack's service: prepare_retrack / run_retrack)
reproduces the stored estimates bit for bit, for the nn run and for the
oracle run (hidden target_id labels). Solves run serially (one scenario at
a time).
"""

from pathlib import Path

import pytest

from seam_studio.schemas.actors import ScenarioSimulateRequest
from seam_studio.schemas.sensing import RetrackRequest
from seam_studio.services.project_store import load_default_library
from seam_studio.services.scenario import run_scenario
from seam_studio.services.sensing_retrack import prepare_retrack, run_retrack
from seam_studio.services.simulation_backends.sionna_backend import SionnaBackend

from .conftest import requires_sionna_rcs
from .test_sensing_sionna import _write_ground
from .test_sensing_track_sionna import SENSING, _config, _scene

pytestmark = requires_sionna_rcs


@pytest.fixture()
def project(tmp_path: Path) -> Path:
    proj = tmp_path / "trackb_p1_it.seam"
    _write_ground(proj)
    return proj


def _run(project: Path, tracking: dict):
    sensing = {**SENSING, "include_comm_paths": False, "measurement_noise": True,
               "tracking": tracking}
    request = ScenarioSimulateRequest(num_frames=4, dt_s=0.5, include_paths=False,
                                      sensing=sensing)
    return run_scenario(SionnaBackend(), project, _scene(), load_default_library(),
                        _config("sionna"), request)


def test_sionna_association_and_retrack_replay(project: Path):
    scene = _scene()
    nn = _run(project, {"enabled": True, "association": "nn", "diagnostics": True})
    assert not [w for w in nn.warnings if "failed" in w], nn.warnings
    ests = [f.sensing.estimates[0] for f in nn.frames]
    assert [e.track_status for e in ests] == ["init", "tracking", "tracking", "tracking"]
    assert all(e.track_id == "track_1" for e in ests)
    assert all(e.assoc_misassociated == 0 and e.assoc_missed == 0 for e in ests)
    assert all(e.track_position_error_m < 0.5 for e in ests)
    assert all(e.track_nees is not None and len(e.track_covariance) == 21 for e in ests)

    rows = []
    for i, frame in enumerate(nn.frames):
        for m in frame.sensing.association.measurements:
            origin = m.origin or ""
            rows.append({"frame_index": i, "tx_id": m.tx_id, "rx_id": m.rx_id,
                         "range_sum_m": m.range_sum_m, "doppler_hz": m.doppler_hz,
                         "snr_db": m.snr_db,
                         "target_id": origin.removeprefix("multipath:") or None,
                         "multipath": origin.startswith("multipath:")})
    replay = run_retrack(prepare_retrack(scene, nn, RetrackRequest(detections=rows)))
    for src, new in zip(nn.frames, replay.frames):
        assert new.sensing.estimates == src.sensing.estimates
        assert [t.model_dump() for t in new.sensing.association.tracks] == [
            t.model_dump() for t in src.sensing.association.tracks
        ]

    oracle = _run(project, {"enabled": True, "diagnostics": True})
    rows = [
        {"frame_index": i, "tx_id": r.tx_id, "rx_id": r.rx_id,
         "range_sum_m": r.measured_range_m, "doppler_hz": r.measured_doppler_hz,
         "snr_db": r.snr_db, "target_id": r.target_id, "multipath": r.multipath}
        for i, frame in enumerate(oracle.frames)
        for r in frame.sensing.links if r.detected
    ]
    replay = run_retrack(prepare_retrack(scene, oracle, RetrackRequest(detections=rows)))
    for src, new in zip(oracle.frames, replay.frames):
        assert new.sensing.estimates == src.sensing.estimates
    assert replay.metadata["retrack"]["source_backend"] == "sionna"
