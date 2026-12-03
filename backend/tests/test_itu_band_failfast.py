"""G1, fail fast: a multi-frame or multi-run Sionna route whose scene holds an
ITU material undefined at the carrier (or at Sionna's 3.5 GHz load frequency)
answers 422 before the first solve, with a message naming the material, its
band, the carrier and the fix, instead of solving every frame and answering
200 with every frame failed (the gNB demo's run 1: 130 failed frames, 48.8 s).

Runs without sionna-rt: the routes get a stand-in backend named "sionna" (a
MockBackend whose solves either always raise, so a 422 proves nothing was
solved, or fail one frame for a frame-specific reason, which keeps today's
200). The live counterpart is tests/test_itu_band_failfast_sionna.py.
"""

import pytest

from seam_studio.schemas.results import PathResultSet
from seam_studio.services.simulation_backends.mock_backend import MockBackend

from .itu_band_helpers import PID, make_project


# ------------------------------------------------------------- fail fast


class _NeverSolves(MockBackend):
    """Named "sionna"; any solve is a test failure (the 422 must come first)."""

    name = "sionna"

    def simulate_paths(self, *a, **k):  # noqa: D401
        raise AssertionError("solved although the scene cannot be solved")

    simulate_radio_map = simulate_paths
    simulate_sensing = simulate_paths
    simulate_beamforming = simulate_paths
    segment_los = simulate_paths


class _FailsSecondFrame(MockBackend):
    """Named "sionna"; the second paths solve fails for a frame-specific
    reason (as a transient CUDA error would), the rest solve as the mock."""

    name = "sionna"

    def __init__(self):
        self.calls = 0

    def simulate_paths(self, project_dir, scene, library, config, *a, **k):
        self.calls += 1
        if self.calls == 2:
            return PathResultSet(
                result_id="unsaved", backend=self.name, simulation_config_id=config.id,
                paths=[], warnings=["sionna backend failed: CUDA error: launch timeout; see logs"],
            )
        return super().simulate_paths(project_dir, scene, library, config)


def _use_backend(monkeypatch, backend) -> None:
    from seam_studio.api import datasets, scenario, simulate

    for module in (scenario, simulate, datasets):
        monkeypatch.setattr(module, "resolve_backend", lambda config: backend)


SIONNA_28 = {"backend": "sionna", "frequency_hz": 28e9}


@pytest.mark.parametrize("material", ["itu_floorboard", "ground"])
def test_scenario_fails_fast_with_422(api_client, monkeypatch, material):
    make_project(api_client, material)
    _use_backend(monkeypatch, _NeverSolves())
    resp = api_client.post(
        f"/api/projects/{PID}/simulate/scenario",
        json={"num_frames": 4, "dt_s": 0.5, "config": SIONNA_28},
    )
    assert resp.status_code == 422, resp.text
    detail = resp.json()["detail"]
    assert f"'{material}'" in detail and "28 GHz" in detail and "pick another material" in detail
    # Nothing was stored.
    assert api_client.get(f"/api/projects/{PID}/results/scenario").status_code == 404


def test_scenario_with_sensing_fails_fast(api_client, monkeypatch):
    make_project(api_client, "itu_floorboard", with_target=True)
    _use_backend(monkeypatch, _NeverSolves())
    resp = api_client.post(
        f"/api/projects/{PID}/simulate/scenario",
        json={"num_frames": 4, "dt_s": 0.5, "config": SIONNA_28,
              "sensing": {"enabled": True, "background": {"mode": "h0_removed"}}},
    )
    assert resp.status_code == 422, resp.text
    assert "itu_floorboard" in resp.json()["detail"]


def test_scenario_frame_specific_failure_keeps_200(api_client, monkeypatch):
    make_project(api_client, "itu_concrete")
    _use_backend(monkeypatch, _FailsSecondFrame())
    resp = api_client.post(
        f"/api/projects/{PID}/simulate/scenario",
        json={"num_frames": 3, "dt_s": 0.5, "config": SIONNA_28},
    )
    assert resp.status_code == 200, resp.text
    assert len(resp.json()["frames"]) == 3


def test_mock_backend_keeps_solving_out_of_band_materials(api_client):
    """Decision: the mock does not evaluate ITU models, so it keeps solving
    such a scene exactly as before (no 422, no new warning in its result)."""
    make_project(api_client, "itu_floorboard")
    resp = api_client.post(
        f"/api/projects/{PID}/simulate/scenario",
        json={"num_frames": 2, "dt_s": 0.5, "config": {**SIONNA_28, "backend": "mock"}},
    )
    assert resp.status_code == 200, resp.text
    assert not any("floorboard" in w for w in resp.json()["warnings"])
    paths = api_client.post(
        f"/api/projects/{PID}/simulate/paths", json={"config": {**SIONNA_28, "backend": "mock"}}
    )
    assert paths.status_code == 200
    assert not any("floorboard" in w for w in paths.json()["warnings"])


def test_trajectory_fails_fast_with_422(api_client, monkeypatch):
    make_project(api_client, "itu_floorboard")
    _use_backend(monkeypatch, _NeverSolves())
    resp = api_client.post(
        f"/api/projects/{PID}/simulate/trajectory",
        json={"config": SIONNA_28, "start_m": [5.0, 0.0, 1.5], "end_m": [15.0, 0.0, 1.5],
              "num_points": 5},
    )
    assert resp.status_code == 422, resp.text
    assert "itu_floorboard" in resp.json()["detail"]


def test_radio_map_sweep_fails_fast_with_422(api_client, monkeypatch):
    make_project(api_client, "ground")
    _use_backend(monkeypatch, _NeverSolves())
    resp = api_client.post(
        f"/api/projects/{PID}/simulate/radio-map-sweep",
        json={"config": SIONNA_28, "heights_m": [1.5, 3.0]},
    )
    assert resp.status_code == 422, resp.text
    assert "'ground'" in resp.json()["detail"]


def test_dataset_generation_fails_fast_with_422(api_client, monkeypatch):
    make_project(api_client, "itu_floorboard")
    _use_backend(monkeypatch, _NeverSolves())
    resp = api_client.post(
        f"/api/projects/{PID}/datasets/generate",
        json={"config": SIONNA_28, "sampling": {"num_samples": 3}},
    )
    assert resp.status_code == 422, resp.text
    assert "itu_floorboard" in resp.json()["detail"]


def test_sensing_coverage_fails_fast_only_when_the_scene_cannot_load(api_client, monkeypatch):
    """Coverage loads the scene for its LOS rays but never sets the carrier:
    an ITU ground at 28 GHz keeps working as today, floorboard cannot load."""
    make_project(api_client, "ground")
    _use_backend(monkeypatch, _CoverageOnly())
    body = {"config": SIONNA_28, "center_xy": [10.0, 0.0], "size_xy": [10.0, 10.0],
            "cell_size_m": 5.0, "sensing_rx_ids": ["rx_001"]}
    ok = api_client.post(f"/api/projects/{PID}/simulate/sensing-coverage", json=body)
    assert ok.status_code == 200, ok.text

    make_project(api_client, "itu_floorboard", project_id="itu_band_fb")
    resp = api_client.post("/api/projects/itu_band_fb/simulate/sensing-coverage", json=body)
    assert resp.status_code == 422, resp.text
    assert "itu_floorboard" in resp.json()["detail"] and "3.5 GHz" in resp.json()["detail"]


class _CoverageOnly(MockBackend):
    name = "sionna"


class _SionnaNamedMock(MockBackend):
    """Named "sionna"; solves as the mock (proves a route did not 422). The
    Sionna-only keywords the scenario passes are dropped."""

    name = "sionna"

    def simulate_paths(self, project_dir, scene, library, config, **_sionna_only):
        return super().simulate_paths(project_dir, scene, library, config)


def test_scenario_with_sensing_ignores_an_alternate_engine(api_client, monkeypatch):
    """Echo and background solves always run on the builtin engine, so an
    alternate config.engine must not skip the check when sensing is on."""
    make_project(api_client, "itu_floorboard", with_target=True)
    _use_backend(monkeypatch, _NeverSolves())
    resp = api_client.post(
        f"/api/projects/{PID}/simulate/scenario",
        json={"num_frames": 2, "dt_s": 0.5,
              "config": {**SIONNA_28, "engine": "sionna_rt_0_19"},
              "sensing": {"enabled": True}},
    )
    assert resp.status_code == 422, resp.text
    assert "itu_floorboard" in resp.json()["detail"]


def test_scenario_without_sensing_trusts_an_alternate_engine(api_client, monkeypatch):
    """Comm-only frames of an alternate engine venv run another Sionna version,
    whose bands the table does not describe: no 422."""
    make_project(api_client, "itu_floorboard")
    _use_backend(monkeypatch, _SionnaNamedMock())
    resp = api_client.post(
        f"/api/projects/{PID}/simulate/scenario",
        json={"num_frames": 2, "dt_s": 0.5,
              "config": {**SIONNA_28, "engine": "sionna_rt_0_19"}},
    )
    assert resp.status_code == 200, resp.text


def test_playback_build_fails_fast_with_422(api_client, monkeypatch):
    """The check comes before the sensor manifest is read (no manifest here,
    which would otherwise answer 404)."""
    make_project(api_client, "itu_floorboard")
    _use_backend(monkeypatch, _NeverSolves())
    resp = api_client.post(
        f"/api/projects/{PID}/simulate/playback", json={"config": SIONNA_28}
    )
    assert resp.status_code == 422, resp.text
    assert "itu_floorboard" in resp.json()["detail"]


def _ensemble_body(result_id: str) -> dict:
    return {"source": {"result_id": result_id, "frame_index": 1},
            "n_realizations": 2, "noise_frames_per_realization": 10, "seed": 7}


def _sensing_scenario(client, config: dict) -> str:
    resp = client.post(
        f"/api/projects/{PID}/simulate/scenario",
        json={"num_frames": 2, "dt_s": 0.5, "config": config, "include_paths": False,
              "sensing": {"enabled": True}},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["result_id"]


def test_background_ensemble_fails_fast_with_422(api_client, monkeypatch):
    """Before: 400 at realization 0 (EnsembleError, background solve failed);
    now 422 before the solve guard, with the band message."""
    from seam_studio.api import simulate

    make_project(api_client, "itu_floorboard", with_target=True)
    # A stored Sionna scenario of this scene (made by skipping the check once).
    _use_backend(monkeypatch, _SionnaNamedMock())
    with monkeypatch.context() as m:
        m.setattr(simulate, "_reject_unsolvable_materials", lambda *a, **k: None)
        source_id = _sensing_scenario(api_client, SIONNA_28)
    monkeypatch.setattr(simulate, "get_backend", lambda name: _NeverSolves())
    resp = api_client.post(
        f"/api/projects/{PID}/simulate/sensing-background-ensemble",
        json=_ensemble_body(source_id),
    )
    assert resp.status_code == 422, resp.text
    assert "itu_floorboard" in resp.json()["detail"]


def test_background_ensemble_on_the_mock_keeps_solving(api_client):
    make_project(api_client, "itu_floorboard", with_target=True)
    source_id = _sensing_scenario(api_client, {**SIONNA_28, "backend": "mock"})
    resp = api_client.post(
        f"/api/projects/{PID}/simulate/sensing-background-ensemble",
        json=_ensemble_body(source_id),
    )
    assert resp.status_code == 200, resp.text
