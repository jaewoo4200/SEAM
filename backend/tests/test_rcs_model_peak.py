"""rcs_model_peak_dbsm: the largest monostatic RCS the TR 38.901 model in use
can return, reported next to rcs_dbsm (sigma_M, the model-1 mean).

* The value per object type and model type, against Sionna's own tables.
* Where it appears: SensingTargetSummary (single sensing solve, its stored
  result and the RFData sensing.json) and metadata.sensing.targets of a
  scenario (a retrack copies its source); never for a constant target or a
  coverage map.
* What it must not change: request dumps, the result hashes, the solver-inputs
  record and the background cache keys. The PINNED digests were taken on
  master 03e1dc0, before the field existed.
"""

from __future__ import annotations

import hashlib
import json

import pytest

from seam_studio.schemas.devices import Device
from seam_studio.schemas.results import SensingResultSet, SensingTargetSummary
from seam_studio.schemas.scene import Actor, ActorTrajectory, Scene
from seam_studio.schemas.sensing import (
    TR38901_MODEL_TYPES,
    TR38901_NOMINAL_RCS_DBSM,
    TR38901_OBJECT_TYPES,
    tr38901_model_peak_dbsm,
)

F = 28e9
MOCK_CFG = {"id": "default", "backend": "mock", "frequency_hz": F}
PID = "rcs_peak"

# Largest monostatic RCS [dBsm] per (object type, model type): sigma_M for
# model 1, the largest lobe G_max of TR 38.901 Tables 7.9.2.1-1 to -7 for
# model 2 (the values test_tr38901_rcs_reference.py pins per lobe).
EXPECTED_PEAK = {
    ("uav-small-size", 1): -12.81,
    ("uav-large-size", 2): 13.55,
    ("human", 1): -1.37,
    ("human", 2): 2.14,
    ("vehicle-single-sp", 2): 21.26,
    ("vehicle-multi-sp", 2): 21.12,
    ("agv-single-sp", 2): 13.02,
    ("agv-multi-sp", 2): 13.00,
}


# ------------------------------------------------------------------ values


def test_every_object_and_model_type_is_covered():
    pairs = {(o, m) for o in TR38901_OBJECT_TYPES for m in TR38901_MODEL_TYPES[o]}
    assert pairs == set(EXPECTED_PEAK)


@pytest.mark.parametrize(("object_type", "model_type"), sorted(EXPECTED_PEAK))
def test_peak_per_object_and_model_type(object_type, model_type):
    peak = tr38901_model_peak_dbsm(object_type, model_type)
    assert peak == EXPECTED_PEAK[(object_type, model_type)]
    if model_type == 1:
        assert peak == TR38901_NOMINAL_RCS_DBSM[object_type]


def test_peak_matches_sionna_tables():
    params = pytest.importorskip("sionna.rt.rcs.tr38901.parameters")
    for (object_type, model_type), expected in EXPECTED_PEAK.items():
        p = params.get_target_parameters(object_type, model_type)
        table = p.sigma_m_db if model_type == 1 else max(lobe.g_max for lobe in p.lobes)
        assert table == expected, (object_type, model_type)


@pytest.mark.parametrize(
    ("object_type", "model_type"),
    [(None, None), ("human", None), (None, 2), ("uav-small-size", 2), ("human", 3)],
)
def test_peak_unknown_is_none(object_type, model_type):
    assert tr38901_model_peak_dbsm(object_type, model_type) is None


# ------------------------------------------------------------------ scenes


def _device_pair() -> list[Device]:
    return [
        Device(id="tx_001", kind="tx", position=[0.0, 0.0, 10.0], power_dbm=30.0),
        Device(id="rx_001", kind="rx", position=[0.0, 0.0, 10.0]),
    ]


def _actors() -> list[Actor]:
    return [
        # kind human: object type human, model type 2 by default.
        Actor(id="person", kind="human", position=[20.0, 0.0, 0.0],
              sensing={"model": "tr38901"}),
        Actor(id="person_m1", kind="human", position=[22.0, 6.0, 0.0],
              sensing={"model": "tr38901", "model_type": 1}),
        Actor(id="car", kind="car", position=[30.0, -8.0, 0.0],
              sensing={"model": "tr38901", "object_type": "vehicle-single-sp"}),
        Actor(id="drone", kind="uav", position=[25.0, 4.0, 30.0],
              sensing={"model": "tr38901"}),
        Actor(id="box", kind="custom", position=[35.0, 10.0, 0.0],
              sensing={"model": "constant", "rcs_dbsm": 5.0}),
    ]


PEAK_BY_ACTOR = {"person": 2.14, "person_m1": -1.37, "car": 21.26, "drone": -12.81}


def _scene(scene_id: str = PID) -> Scene:
    return Scene(scene_id=scene_id, devices=_device_pair(), actors=_actors())


def _moving_scene(scene_id: str = PID) -> Scene:
    actors = _actors()
    actors[0] = actors[0].model_copy(update={
        "trajectory": ActorTrajectory(waypoints=[[20, 0, 0], [20, 6, 0]], dt_s=1.0),
    })
    return Scene(scene_id=scene_id, devices=_device_pair(), actors=actors)


@pytest.fixture()
def client(api_client):
    resp = api_client.post("/api/projects", json={"name": "RCS peak", "project_id": PID})
    assert resp.status_code == 201, resp.text
    put = api_client.put(f"/api/projects/{PID}/scene",
                         json=_moving_scene().model_dump(mode="json"))
    assert put.status_code == 200, put.text
    return api_client


def _sensing(client) -> dict:
    resp = client.post(f"/api/projects/{PID}/simulate/sensing", json={"config": MOCK_CFG})
    assert resp.status_code == 200, resp.text
    return resp.json()


def _scenario(client) -> dict:
    body = {
        "config": MOCK_CFG, "num_frames": 3, "dt_s": 0.5, "include_paths": False,
        "sensing": {"enabled": True, "cpi_pulses": 4096,
                    "background": {"mode": "both", "store": "both"}},
    }
    resp = client.post(f"/api/projects/{PID}/simulate/scenario", json=body)
    assert resp.status_code == 200, resp.text
    return resp.json()


# ------------------------------------------------------------------ fields


def test_sensing_targets_carry_the_peak_for_tr38901_only(client):
    body = _sensing(client)
    by_id = {t["actor_id"]: t for t in body["targets"]}
    for aid, peak in PEAK_BY_ACTOR.items():
        assert by_id[aid]["rcs_model_peak_dbsm"] == peak, aid
    # Constant target: left out, not null.
    assert "rcs_model_peak_dbsm" not in by_id["box"]
    # rcs_dbsm stays sigma_M (or the bound value).
    assert by_id["person"]["rcs_dbsm"] == -1.37
    assert by_id["box"]["rcs_dbsm"] == 5.0
    # The stored result reads back the same.
    again = client.get(f"/api/projects/{PID}/results/sensing").json()
    assert again == body


def test_scenario_target_summary_carries_the_peak(client):
    meta = _scenario(client)["metadata"]["sensing"]["targets"]
    for aid, peak in PEAK_BY_ACTOR.items():
        assert meta[aid]["rcs_model_peak_dbsm"] == peak, aid
    assert "rcs_model_peak_dbsm" not in meta["box"]


def test_rfdata_sensing_json_carries_the_peak(client):
    _sensing(client)
    resp = client.post(f"/api/projects/{PID}/export/rfdata", json={})
    assert resp.status_code == 200, resp.text
    from seam_studio.api import deps

    out = deps.get_store().resolve(PID) / "export" / "rfdata" / "sensing.json"
    targets = {t["actor_id"]: t for t in json.loads(out.read_text("utf-8"))["targets"]}
    assert targets["person"]["rcs_model_peak_dbsm"] == 2.14
    assert "rcs_model_peak_dbsm" not in targets["box"]


def test_coverage_result_has_no_peak(client):
    resp = client.post(f"/api/projects/{PID}/simulate/sensing-coverage", json={
        "config": MOCK_CFG, "object_type": "human", "height_m": 1.0, "cell_size_m": 10.0,
        "center_xy": [0.0, 0.0], "size_xy": [40.0, 40.0]})
    assert resp.status_code == 200, resp.text
    assert "rcs_model_peak_dbsm" not in json.dumps(resp.json())


def test_retrack_copies_the_source_peak_or_has_none():
    # A replay has no actors: it carries the source run's value per target
    # (test_trackb_p1_tracking's oracle retrack checks the full summary).
    from types import SimpleNamespace

    from seam_studio.services.sensing_retrack import _carry_rcs_model_peak

    summary = {"targets": {"person": {"frames": 3}, "box": {"frames": 3}}}
    source = SimpleNamespace(metadata={"sensing": {"targets": {
        "person": {"rcs_model_peak_dbsm": 2.14}, "box": {"frames": 3}}}})
    _carry_rcs_model_peak(summary, source)
    assert summary["targets"]["person"]["rcs_model_peak_dbsm"] == 2.14
    assert "rcs_model_peak_dbsm" not in summary["targets"]["box"]
    # A source stored before the field existed.
    old = {"targets": {"person": {"frames": 3}}}
    _carry_rcs_model_peak(old, SimpleNamespace(metadata={"sensing": {"targets": {
        "person": {"frames": 3}}}}))
    _carry_rcs_model_peak(old, SimpleNamespace(metadata={}))
    assert old == {"targets": {"person": {"frames": 3}}}


def test_stored_result_without_the_field_still_reads():
    old = {
        "actor_id": "person", "model": "tr38901", "object_type": "human", "model_type": 2,
        "position": [0.0, 0.0, 0.875], "size_m": [0.5, 0.5, 1.75], "rcs_dbsm": -1.37,
    }
    summary = SensingTargetSummary.model_validate(old)
    assert summary.rcs_model_peak_dbsm is None
    assert "rcs_model_peak_dbsm" not in summary.model_dump(mode="json")
    result = SensingResultSet.model_validate({
        "result_id": "old", "backend": "mock", "simulation_config_id": "default",
        "targets": [old],
    })
    assert "rcs_model_peak_dbsm" not in json.dumps(result.model_dump(mode="json"))


# ------------------------------------------------------------------ unchanged


def _digest(value) -> str:
    data = json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(data).hexdigest()[:16]


def _strip_peak(targets: list[dict]) -> list[dict]:
    return [{k: v for k, v in t.items() if k != "rcs_model_peak_dbsm"} for t in targets]


def _without_timings(value):
    """``value`` without the wall-clock ``solve_s`` of background_meta."""
    if isinstance(value, dict):
        return {k: _without_timings(v) for k, v in value.items() if k != "solve_s"}
    if isinstance(value, list):
        return [_without_timings(v) for v in value]
    return value


def _fingerprints(client) -> dict:
    sensing = _sensing(client)
    scenario = _scenario(client)
    smeta, cmeta = sensing["metadata"], scenario["metadata"]
    keys = [
        frame["sensing"]["background_meta"][hyp]["cache_key"]
        for frame in scenario["frames"]
        for hyp in ("h0", "h1")
    ]
    return {
        "sensing.request_hash": smeta["request_hash"],
        "sensing.scene_hash": smeta["scene_hash"],
        "sensing.sim_config_hash": smeta["sim_config_hash"],
        "sensing.rf_assignment_hash": smeta["rf_assignment_hash"],
        "sensing.sensing_request": _digest(smeta["sensing_request"]),
        "sensing.solver_inputs": _digest(smeta["solver_inputs"]),
        "sensing.targets": _digest(_strip_peak(sensing["targets"])),
        "sensing.paths": _digest(sensing["paths"]),
        "scenario.scene_hash": cmeta["scene_hash"],
        "scenario.rf_assignment_hash": cmeta["rf_assignment_hash"],
        "scenario.sim_config_hash": cmeta["sim_config_hash"],
        "scenario.solver_inputs": _digest(cmeta["solver_inputs"]),
        "scenario.options": _digest(cmeta["sensing"]["options"]),
        "scenario.cache_keys": _digest(keys),
        "scenario.frames": _digest(_without_timings(scenario["frames"])),
    }


_SCENE_HASH = "sha256:55b213715b00e2452842589356bdd86089b66997025d82d16ed3852d17eb0cfb"
_RF_HASH = "sha256:4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945"
_CFG_HASH = "sha256:a8f60113056502b021bd96f2d0fa442265b6b49cdbe94b9bdb1e3054294f216d"
# Taken on master 03e1dc0 (the tree before rcs_model_peak_dbsm), twice, equal.
PINNED: dict = {
    "sensing.request_hash":
        "sha256:f8436b6ac032c30a95a7fb3bc8f0a276515cc7d4f7bbc3bce3dd500aeb5eb07b",
    "sensing.scene_hash": _SCENE_HASH,
    "sensing.sim_config_hash": _CFG_HASH,
    "sensing.rf_assignment_hash": _RF_HASH,
    "sensing.sensing_request": "f8436b6ac032c30a",
    "sensing.solver_inputs": "377f2b1c3a5071d0",
    "sensing.targets": "d5b04938efb86310",
    "sensing.paths": "53d87c37221379e3",
    "scenario.scene_hash": _SCENE_HASH,
    "scenario.rf_assignment_hash": _RF_HASH,
    "scenario.sim_config_hash": _CFG_HASH,
    "scenario.solver_inputs": "f8ab143bdbe00b21",
    "scenario.options": "7f592f1330589f17",
    "scenario.cache_keys": "b37f43941e9f2c51",
    "scenario.frames": "bd06c7d52c35b13d",
}


def test_dumps_hashes_and_cache_keys_match_master(client):
    assert _fingerprints(client) == PINNED


# ------------------------------------------------------------------ random sigma_S


def test_peak_is_the_sigma_s_1_level_and_random_targets_say_so():
    # rcs_model_peak_dbsm is the deterministic peak (sigma_S = 1). With
    # random_components the Sionna backend draws sigma_S per direction pair
    # (log-normal, capped 3 std above its mean: +10.03 dB for a human), so an
    # echo can exceed the peak; the summary flags such a target.
    from seam_studio.services.sensing import resolve_target, target_summary

    rand = Actor(id="person_r", kind="human", position=[20.0, 0.0, 0.0],
                 sensing={"model": "tr38901", "random_components": True})
    s = target_summary(resolve_target(rand), [], 0)
    assert s.rcs_model_peak_dbsm == 2.14
    assert s.random_components is True
    assert s.model_dump(mode="json")["random_components"] is True
    # Without random components (and for constant targets) the key is left
    # out, so existing dumps keep their bytes.
    for actor in _actors():
        dumped = target_summary(resolve_target(actor), [], 0).model_dump(mode="json")
        assert "random_components" not in dumped, actor.id
    # A result stored without the flag reads as False.
    assert SensingTargetSummary.model_validate({
        "actor_id": "p", "model": "tr38901", "position": [0, 0, 0], "size_m": [1, 1, 1],
    }).random_components is False
