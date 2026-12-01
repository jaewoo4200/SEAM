"""Track B P1 group S on the mock backend (v0.1.17): #32(a) solver
determinism plumbing, #32(c) echo-leg model, #17 RCS seed policy, #33 ITU
slab thickness in the compiler, #34 solver_inputs manifest, #36 link rule.

The live Sionna side (bit-identical deterministic solves, the slab
reflection, the hovering-target decorrelation and the solver_inputs
reproduction) is in test_trackb_p1_solvers_sionna.py."""

import hashlib
import json
from pathlib import Path

import numpy as np
import pytest
from pydantic import ValidationError

from seam_studio.api.simulate import _provenance_hashes, _sha256
from seam_studio.schemas.actors import ScenarioSimulateRequest
from seam_studio.schemas.sensing import (
    PHASE_C_FIELDS,
    ISACRequest,
    SensingCoverageRequest,
    SensingSimulateRequest,
    SensingTrackOptions,
    metadata_dump,
)
from seam_studio.schemas.simulation import SimulationConfig
from seam_studio.services import solver_inputs as si
from seam_studio.services.isac import plan_isac_roles, run_isac
from seam_studio.services.project_store import load_default_library
from seam_studio.services.scenario import run_scenario
from seam_studio.services.sensing import (
    ECHO_MODEL_MOCK,
    ECHO_MODEL_SIONNA,
    echo_model,
    run_sensing,
    select_targets,
)
from seam_studio.services.sensing_coverage import run_sensing_coverage
from seam_studio.services.sensing_track import (
    LINK_RULE,
    RCS_SEED_RULE,
    detection_constants,
    link_report,
    rcs_frame_seed,
)
from seam_studio.services.simulation_backends.mock_backend import MockBackend

from .test_isac import _mock_scene as _isac_scene
from .test_sensing_track import MOCK_CFG, _direct, _ego_radar_scene, _trp_scene, _uav, _via_wall
from .test_trackb_ensemble import CONFIG as ENS_CONFIG
from .test_trackb_ensemble import SENSING_RX
from .test_trackb_ensemble import _request as _ens_request
from .test_trackb_ensemble import _run as _ens_run
from .test_trackb_ensemble import _scene as _ens_scene
from .test_trackb_ensemble import _source as _ens_source

BLOCK_KEYS = {
    "version", "backend", "frequency_hz", "projection", "radio_materials", "solvers",
    "arrays", "devices", "targets", "actors", "units",
}
SOLVER_KEYS = {"name", "role", "kwargs", "deterministic", "seed", "tx_ids", "rx_ids",
               "hidden_actors"}
BOTH = {"mode": "both"}


def _config(**kw) -> SimulationConfig:
    return SimulationConfig(**{**MOCK_CFG, **kw})


def _untimed(result) -> dict:
    """model_dump without the wall-clock background timings."""
    d = result.model_dump(mode="json")
    for f in d["frames"]:
        meta = (f["sensing"] or {}).get("background_meta") or {}
        for hyp in ("h0", "h1"):
            if meta.get(hyp):
                meta[hyp].pop("solve_s")
    bg = (d["metadata"].get("sensing") or {}).get("background")
    if bg:
        bg.pop("solve_s_total")
    return d


def _scenario(scene=None, num_frames: int = 3, config=None, backend=None, **sensing):
    request = ScenarioSimulateRequest(
        num_frames=num_frames, dt_s=0.5, include_paths=False,
        sensing={"enabled": True, "cpi_pulses": 4096, **sensing},
    )
    return run_scenario(
        backend or MockBackend(), Path("."), scene or _trp_scene(), load_default_library(),
        config or _config(), request,
    )


class SpyBackend(MockBackend):
    """The mock, recording the seed / flags each solve kind is given."""

    def __init__(self):
        self.calls: list[tuple[str, int, bool]] = []

    def simulate_sensing(self, project_dir, scene, library, config, request, targets, **kw):
        self.calls.append(("echo", config.seed, request.rcs_solver.deterministic))
        return super().simulate_sensing(project_dir, scene, library, config, request, targets, **kw)

    def simulate_paths(self, project_dir, scene, library, config):
        self.calls.append(("paths", config.seed, config.deterministic))
        return super().simulate_paths(project_dir, scene, library, config)


# ------------------------------------------------------------ #32(a)


def test_simulation_config_deterministic_stays_out_of_dumps_while_false():
    plain = SimulationConfig()
    assert "deterministic" not in plain.model_dump(mode="json")
    assert "deterministic" in SimulationConfig.model_json_schema()["properties"]
    explicit_false = SimulationConfig(deterministic=False)
    on = SimulationConfig(deterministic=True)
    assert on.model_dump(mode="json")["deterministic"] is True
    assert SimulationConfig.model_validate(on.model_dump(mode="json")) == on
    scene = _trp_scene()
    h_plain = _provenance_hashes(scene, plain)["sim_config_hash"]
    assert h_plain == _provenance_hashes(scene, explicit_false)["sim_config_hash"]
    assert h_plain != _provenance_hashes(scene, on)["sim_config_hash"]
    # The v0.1.16 hash: the same dump without the field.
    assert h_plain == _sha256(json.loads(plain.model_dump_json()))


def test_p1_options_are_phase_c_fields():
    assert {"rcs_solver", "rcs_seed_policy", "rcs_seed"} <= set(
        PHASE_C_FIELDS["SensingTrackOptions"]
    )
    assert PHASE_C_FIELDS["SensingSimulateRequest"] == ("rcs_solver",)
    base = SensingTrackOptions(enabled=True)
    explicit = SensingTrackOptions(
        enabled=True, rcs_solver={"deterministic": False}, rcs_seed_policy="fixed", rcs_seed=None,
    )
    assert metadata_dump(explicit) == metadata_dump(base)
    assert "rcs_solver" not in metadata_dump(base)
    on = SensingTrackOptions(enabled=True, rcs_solver={"deterministic": True},
                             rcs_seed_policy="per_cpi", rcs_seed=9)
    dumped = metadata_dump(on)
    assert dumped["rcs_solver"] == {"deterministic": True}
    assert (dumped["rcs_seed_policy"], dumped["rcs_seed"]) == ("per_cpi", 9)
    for bad in (-1, 2**32):
        with pytest.raises(ValidationError):
            SensingTrackOptions(rcs_seed=bad)
    with pytest.raises(ValidationError):
        SensingTrackOptions(rcs_seed_policy="per_pulse")
    req = SensingSimulateRequest()
    assert metadata_dump(req) == {
        k: v for k, v in req.model_dump(mode="json").items() if k != "rcs_solver"
    }


def test_rcs_solver_flag_is_plumbed_and_recorded():
    scene = _trp_scene()
    targets = select_targets(scene, None)
    lib = load_default_library()
    default = run_sensing(MockBackend(), Path("."), scene, lib, _config(),
                          SensingSimulateRequest(), targets)
    on = run_sensing(MockBackend(), Path("."), scene, lib, _config(deterministic=True),
                     SensingSimulateRequest(rcs_solver={"deterministic": True}), targets)
    assert default.metadata["rcs_solver"] == {"deterministic": False}
    assert default.metadata["path_solver"] == {"deterministic": False}
    assert on.metadata["rcs_solver"] == {"deterministic": True}
    assert on.metadata["path_solver"] == {"deterministic": True}
    # The mock is deterministic anyway: the same paths.
    assert on.paths == default.paths
    # v0.1.16 sensing_request (and request_hash) without the option.
    v0116 = SensingSimulateRequest().model_dump(mode="json", exclude={"config", "rcs_solver"})
    assert default.metadata["sensing_request"] == v0116
    assert on.metadata["sensing_request"]["rcs_solver"] == {"deterministic": True}
    echo = on.metadata["solver_inputs"]["solvers"][0]
    assert echo["role"] == "echo" and echo["requested_deterministic"] is True

    spy = SpyBackend()
    _scenario(backend=spy, rcs_solver={"deterministic": True}, num_frames=2)
    assert [d for kind, _s, d in spy.calls if kind == "echo"] == [True, True]


# ------------------------------------------------------------ #17


def test_rcs_frame_seed_is_the_documented_seedsequence_draw():
    assert RCS_SEED_RULE == (
        "int(numpy.random.SeedSequence([base_seed, frame_index]).generate_state(1)[0])"
    )
    seeds = [rcs_frame_seed(42, f) for f in range(200)]
    ref = [int(np.random.SeedSequence([42, f]).generate_state(1, dtype=np.uint32)[0])
           for f in range(200)]
    assert seeds == ref and len(set(seeds)) == 200
    assert all(0 <= s < 2**32 for s in seeds)
    assert rcs_frame_seed(43, 0) != rcs_frame_seed(42, 0)


def test_rcs_seed_policy_seeds_the_echo_solve_only():
    fixed_spy, per_spy = SpyBackend(), SpyBackend()
    fixed = _scenario(backend=fixed_spy, background=BOTH)
    per = _scenario(backend=per_spy, background=BOTH, rcs_seed_policy="per_frame")
    seeds = [rcs_frame_seed(42, i) for i in range(3)]
    assert [s for k, s, _ in per_spy.calls if k == "echo"] == seeds
    assert [s for k, s, _ in fixed_spy.calls if k == "echo"] == [42, 42, 42]
    # Comm frame paths and the background keep config.seed.
    assert {s for k, s, _ in per_spy.calls if k == "paths"} == {42}
    assert [f.sensing.rcs_seed for f in per.frames] == seeds
    assert all(f.sensing.rcs_seed is None for f in fixed.frames)
    for a, b in zip(fixed.frames, per.frames):
        assert a.sensing.background_meta.h0.cache_key == b.sensing.background_meta.h0.cache_key
        # The mock ignores the seed: the same echoes.
        assert a.sensing.echoes == b.sensing.echoes
    meta = per.metadata["sensing"]["rcs_seed_policy"]
    assert meta["policy"] == "per_frame" and meta["base_seed"] == 42
    assert meta["rule"] == RCS_SEED_RULE and "per_cpi equals per_frame" in meta["note"]
    assert "rcs_seed_policy" not in fixed.metadata["sensing"]
    assert per.metadata["solver_inputs"]["solvers"][1]["seed"] == seeds[0]

    # per_cpi is per_frame today (one CPI per frame).
    cpi = _scenario(background=BOTH, rcs_seed_policy="per_cpi")
    assert _untimed(cpi)["frames"] == _untimed(per)["frames"]
    # A base seed: per_frame draws from it, fixed solves every frame with it.
    based = _scenario(rcs_seed_policy="per_frame", rcs_seed=5)
    assert [f.sensing.rcs_seed for f in based.frames] == [rcs_frame_seed(5, i) for i in range(3)]
    pinned_spy = SpyBackend()
    pinned = _scenario(backend=pinned_spy, rcs_seed=5)
    assert [s for k, s, _ in pinned_spy.calls if k == "echo"] == [5, 5, 5]
    assert [f.sensing.rcs_seed for f in pinned.frames] == [5, 5, 5]
    assert pinned.metadata["sensing"]["rcs_seed_policy"]["rule"] == "base_seed every frame"


def test_explicit_solver_defaults_equal_implicit_apart_from_the_provenance_keys():
    """Explicit P1 defaults are the default run bit for bit; the only new
    keys of a default run are the always-on provenance keys."""
    default = _scenario(background=BOTH, include_comm_paths=True)
    explicit = _scenario(
        background=BOTH, include_comm_paths=True,
        rcs_solver={"deterministic": False}, rcs_seed_policy="fixed",
    )
    assert _untimed(explicit) == _untimed(default)
    v0116_frame = {"echoes", "links", "estimates", "nodes", "background_h0", "background_h1",
                   "background_meta"}
    for i, frame in enumerate(default.model_dump(mode="json")["frames"]):
        keys = set(frame["sensing"])
        assert "rcs_seed" not in keys
        assert keys <= v0116_frame
    v0116_top = {"frequency_hz", "num_frames", "dt_s", "num_actors", "engine", "sensing"}
    assert set(default.metadata) == v0116_top | {"solver_inputs"}
    sensing = default.metadata["sensing"]
    assert sensing["echo_model"] == ECHO_MODEL_MOCK and sensing["link_rule"] == LINK_RULE
    assert "rcs_seed_policy" not in sensing
    assert "rcs_solver" not in sensing["options"] and "rcs_seed_policy" not in sensing["options"]


# ------------------------------------------------------------ #32(c)


def test_echo_model_is_recorded_on_every_sensing_run_type():
    assert ECHO_MODEL_SIONNA == {
        "legs": ["los", "specular", "refraction"],
        "rotational_doppler": False,
        "note": "RCSSolver traces LoS, specular reflection and refraction legs only; the "
                "target is a rigid translating body (no rotational / micro-Doppler).",
    }
    assert echo_model("sionna") == ECHO_MODEL_SIONNA and echo_model("mock") == ECHO_MODEL_MOCK
    scene = _trp_scene()
    single = run_sensing(MockBackend(), Path("."), scene, load_default_library(), _config(),
                         SensingSimulateRequest(), select_targets(scene, None))
    assert single.metadata["echo_model"] == ECHO_MODEL_MOCK
    isac_scene = _isac_scene()
    req = ISACRequest()
    plan = plan_isac_roles(isac_scene, req.tx_ids, req.ue_rx_ids, req.sensing_rx_ids)
    isac = run_isac(MockBackend(), Path("."), isac_scene, load_default_library(), _config(),
                    req, plan, select_targets(isac_scene, None))
    assert isac.metadata["echo_model"] == ECHO_MODEL_MOCK
    scenario = _scenario(num_frames=1)
    assert scenario.metadata["sensing"]["echo_model"] == ECHO_MODEL_MOCK
    # A background-only run (no echo solve) still states the echo model.
    bg_only = _scenario(scene=_trp_scene(actors=[]), num_frames=1,
                        background={"mode": "h0_removed"})
    assert bg_only.metadata["sensing"]["echo_model"] == ECHO_MODEL_MOCK


# ------------------------------------------------------------ #34


def _check_block(blk: dict, *, roles: list[str]) -> None:
    assert BLOCK_KEYS <= set(blk), BLOCK_KEYS - set(blk)
    assert blk["version"] == si.SOLVER_INPUTS_VERSION
    assert set(blk["projection"]) == {"xml_path", "xml_sha256", "manifest_path",
                                      "manifest_sha256"}
    assert [s["role"] for s in blk["solvers"]] == roles
    for s in blk["solvers"]:
        assert SOLVER_KEYS <= set(s), SOLVER_KEYS - set(s)
    assert set(blk["arrays"]) >= {"tx", "rx"}
    for d in blk["devices"]:
        assert {"id", "kind", "position", "velocity", "orientation"} <= set(d)
    json.dumps(blk)  # JSON-ready


def test_solver_inputs_on_every_run_type():
    lib = load_default_library()
    scene = _trp_scene()
    paths = MockBackend().simulate_paths(Path("."), scene, lib, _config())
    _check_block(paths.metadata["solver_inputs"], roles=["paths"])
    assert paths.metadata["solver_inputs"]["targets"] == []

    single = run_sensing(MockBackend(), Path("."), scene, lib, _config(),
                         SensingSimulateRequest(include_comm_paths=True),
                         select_targets(scene, None))
    blk = single.metadata["solver_inputs"]
    _check_block(blk, roles=["echo", "comm_with_targets"])
    target = blk["targets"][0]
    assert {"id", "center", "orientation", "velocity", "size", "random_components",
            "rcs_model"} <= set(target)
    assert target["rcs_model"]["object_type"] == "uav-small-size"

    scenario = _scenario(background=BOTH, include_comm_paths=True)
    blk = scenario.metadata["solver_inputs"]
    _check_block(blk, roles=["paths", "echo", "comm_with_targets", "background_h0",
                             "background_h1"])
    assert blk["frames"][0]["frame_index"] == 0

    isac_scene = _isac_scene()
    req = ISACRequest()
    plan = plan_isac_roles(isac_scene, req.tx_ids, req.ue_rx_ids, req.sensing_rx_ids)
    isac = run_isac(MockBackend(), Path("."), isac_scene, lib, _config(), req, plan,
                    select_targets(isac_scene, None))
    _check_block(isac.metadata["solver_inputs"], roles=["echo", "comm_with_targets"])

    cov = run_sensing_coverage(
        MockBackend(), Path("."), scene, lib, _config(),
        SensingCoverageRequest(center_xy=[0.0, 0.0], size_xy=[100.0, 100.0], cell_size_m=25.0),
    )
    blk = cov.metadata["solver_inputs"]
    _check_block(blk, roles=[])  # the mock has no occlusion query
    assert blk["targets"][0]["rcs_model"]["rcs_dbsm"] == pytest.approx(-12.81)

    ens_scene = _ens_scene()
    source = _ens_source(ens_scene)
    ens = _ens_run(ens_scene, source, _ens_request(
        perturb={"material": {"eps_r_pct": 20.0}, "node_pos_sigma_m": 0.3}
    ))
    blk = ens.metadata["solver_inputs"]
    _check_block(blk, roles=["background_h0"])
    assert [r["index"] for r in blk["realizations"]] == [1, 2, 3]
    lib = load_default_library()
    for r in blk["realizations"]:
        real = ens.realizations[r["index"]]
        assert {d["id"] for d in r["devices"]} == set(real.node_offsets_m)
        # The mock scales constant materials only (as applied = scaled).
        scaled = {n for n in real.material_draws if lib.get(n) and lib.get(n).model == "constant"}
        assert set(r["radio_materials"]) == scaled and scaled
        for name in scaled:
            nominal = blk["radio_materials"][name]["eps_r"]
            assert r["radio_materials"][name]["eps_r"] == pytest.approx(
                max(1.0, nominal * real.material_draws[name].eps_r_scale), rel=1e-8
            )


def test_solver_inputs_frames_keep_only_what_changed():
    # A moving drone over static TRPs: later frames carry only the target.
    moving = _scenario(num_frames=4).metadata["solver_inputs"]["frames"]
    assert [f["frame_index"] for f in moving] == [0, 1, 2, 3]
    assert len(moving[0]["devices"]) == 8 and len(moving[0]["targets"]) == 1
    assert all("devices" not in f and len(f["targets"]) == 1 for f in moving[1:])
    # A hovering drone: nothing changes after frame 0.
    hover = _uav().model_copy(update={"trajectory": None})
    still = _scenario(scene=_trp_scene(actors=[hover]), num_frames=4)
    assert [f["frame_index"] for f in still.metadata["solver_inputs"]["frames"]] == [0]
    # A radar riding a car: its devices move every frame.
    ego = _scenario(scene=_ego_radar_scene(_uav()), num_frames=3).metadata["solver_inputs"]
    assert {d["id"] for d in ego["frames"][1]["devices"]} == {"ego_tx", "ego_rx"}
    assert ego["frames"][1]["devices"][0]["velocity"] == [15.0, 0.0, 0.0]

    states = [(i, 0.1 * i, [{"id": "d", "position": [float(i), 0.0, 0.0]}], [])
              for i in range(1500)]
    frames, cut = si.frame_diffs(states)
    assert len(frames) == si.MAX_FRAME_ENTRIES == 1000 and cut == 500
    assert frames[1] == {"frame_index": 1, "time_s": 0.1,
                         "devices": [{"id": "d", "position": [1.0, 0.0, 0.0]}]}


def test_solver_inputs_merge_and_rounding():
    assert si.r6(1.23456789) == 1.234568 and si.r6(-1e-9) == 0.0
    assert si.sig9(0.0001234567891) == 0.000123456789
    a = si.block(backend="mock", frequency_hz=1.0, projection=None,
                 radio_materials={"m": {"eps_r": 2.0}},
                 solvers=[si.solver_entry("A", "paths", {}, deterministic=True, seed=1,
                                          tx_ids=["t"], rx_ids=["r"])],
                 arrays={"tx": {"pattern": "iso"}, "rx": {"pattern": "iso"}},
                 devices=[{"id": "t"}, {"id": "r"}])
    b = si.block(backend="mock", frequency_hz=1.0, projection=None,
                 radio_materials={"n": {"eps_r": 3.0}},
                 solvers=[si.solver_entry("B", "echo", {}, deterministic=False, seed=2,
                                          tx_ids=["t"], rx_ids=["s"])],
                 arrays={"tx": {"pattern": "iso"}, "rx": {"pattern": "dipole"}},
                 devices=[{"id": "t"}, {"id": "s"}], targets=[{"id": "x"}])
    merged = si.merge([None, a, b, a])
    assert [s["name"] for s in merged["solvers"]] == ["A", "B"]
    assert "arrays" not in merged["solvers"][0]
    assert merged["solvers"][1]["arrays"]["rx"] == {"pattern": "dipole"}
    assert [d["id"] for d in merged["devices"]] == ["t", "r", "s"]
    assert set(merged["radio_materials"]) == {"m", "n"} and merged["targets"] == [{"id": "x"}]
    assert si.merge([None, None]) is None


def test_projection_hashes_name_the_compiled_files(tmp_path: Path):
    (tmp_path / "rf").mkdir()
    xml = tmp_path / "rf" / "generated_scene.xml"
    xml.write_bytes(b"<scene/>")
    blk = si.projection_block(tmp_path)
    assert blk["xml_path"] == "rf/generated_scene.xml"
    assert blk["xml_sha256"] == "sha256:" + hashlib.sha256(b"<scene/>").hexdigest()
    assert blk["manifest_sha256"] is None
    xml.write_bytes(b"<scene version='2'/>")
    assert si.projection_block(tmp_path)["xml_sha256"] == (
        "sha256:" + hashlib.sha256(b"<scene version='2'/>").hexdigest()
    )


@pytest.fixture()
def client(api_client):
    pid = "p1_api"
    assert api_client.post("/api/projects", json={"name": "P1", "project_id": pid}).status_code == 201
    scene = _trp_scene(scene_id=pid).model_dump(mode="json")
    assert api_client.put(f"/api/projects/{pid}/scene", json=scene).status_code == 200
    return api_client, pid


def test_api_results_store_solver_inputs_and_keep_their_hashes(client):
    api, pid = client
    paths = api.post(f"/api/projects/{pid}/simulate/paths", json={"config": MOCK_CFG}).json()
    assert set(paths["metadata"]["solver_inputs"]) >= BLOCK_KEYS
    assert "deterministic" not in paths["metadata"]["config_snapshot"]
    assert paths["metadata"]["sim_config_hash"] == _sha256(_config().model_dump(mode="json"))
    stored = api.get(f"/api/projects/{pid}/results/paths").json()
    assert stored["metadata"]["solver_inputs"] == paths["metadata"]["solver_inputs"]

    sensing = api.post(f"/api/projects/{pid}/simulate/sensing", json={"config": MOCK_CFG})
    assert sensing.status_code == 200, sensing.text
    meta = sensing.json()["metadata"]
    v0116 = SensingSimulateRequest(config=_config()).model_dump(
        mode="json", exclude={"config", "rcs_solver"}
    )
    assert meta["sensing_request"] == v0116
    assert meta["request_hash"] == _sha256(v0116)
    assert meta["echo_model"] == ECHO_MODEL_MOCK and set(meta["solver_inputs"]) >= BLOCK_KEYS

    det = api.post(f"/api/projects/{pid}/simulate/paths",
                   json={"config": {**MOCK_CFG, "deterministic": True}}).json()
    assert det["metadata"]["config_snapshot"]["deterministic"] is True
    assert det["metadata"]["sim_config_hash"] != paths["metadata"]["sim_config_hash"]

    scen = api.post(f"/api/projects/{pid}/simulate/scenario", json={
        "config": MOCK_CFG, "num_frames": 2, "dt_s": 0.5, "include_paths": False,
        "sensing": {"enabled": True, "rcs_seed_policy": "per_frame"},
    })
    assert scen.status_code == 200, scen.text
    body = scen.json()
    assert [f["sensing"]["rcs_seed"] for f in body["frames"]] == [
        rcs_frame_seed(42, 0), rcs_frame_seed(42, 1)
    ]
    assert body["metadata"]["solver_inputs"]["frames"][0]["frame_index"] == 0
    assert api.get(f"/api/projects/{pid}/results/scenario").json() == body


# ------------------------------------------------------------ #36


def test_link_rule_text_and_pick():
    assert LINK_RULE == (
        "link SNR, range-sum and Doppler come from the single strongest direct echo; "
        "if there is no direct echo, from the strongest multipath echo (multipath=true)"
    )
    opts = SensingTrackOptions(threshold_db=-30.0, mti_min_doppler_hz=0.0)
    consts = detection_constants(_config(), opts)
    weak_direct = _direct(-90.0, 50.0, path_id="d", delay_ns=1000.0)
    strong_wall = _via_wall(-80.0, 40.0, path_id="w", delay_ns=1500.0)
    weaker_wall = _via_wall(-85.0, 30.0, path_id="w2", delay_ns=1700.0)
    r = link_report("a", "b", "uav_01", [strong_wall, weak_direct], consts, opts, 0)
    assert (r.path_id, r.multipath, r.echo_power_dbm) == ("d", False, -90.0)
    r = link_report("a", "b", "uav_01", [weaker_wall, strong_wall], consts, opts, 0)
    assert (r.path_id, r.multipath, r.echo_power_dbm) == ("w", True, -80.0)
    assert r.num_echoes == 2
    scenario = _scenario(num_frames=1)
    assert scenario.metadata["sensing"]["link_rule"] == LINK_RULE


# ------------------------------------------------------------ #33 compiler


def _compile(tmp_path: Path, prims: list, overrides: dict | None = None):
    import trimesh

    from seam_studio.schemas.scene import MeshRef, Prim, RFBinding, Scene
    from seam_studio.services import rf_compiler

    (tmp_path / "visual").mkdir(parents=True, exist_ok=True)
    tm = trimesh.Scene()
    for i, (mesh, _mat) in enumerate(prims):
        box = trimesh.creation.box(extents=(1.0, 1.0, 1.0))
        box.apply_translation((3.0 * i, 0.0, 0.0))
        tm.add_geometry(box, geom_name=mesh, node_name=mesh)
    (tmp_path / "visual" / "scene.glb").write_bytes(tm.export(file_type="glb"))
    scene = Scene(scene_id="p1_c", prims=[
        Prim(id=f"/{mesh}", name=mesh, mesh_ref=MeshRef(mesh_name=mesh),
             rf=RFBinding(material_id=mat, assignment_status="user_confirmed",
                          assignment_sources=["user"], **(overrides or {}).get(mesh, {})))
        for mesh, mat in prims
    ])
    lib = load_default_library()
    assert rf_compiler.compile_project(tmp_path, scene, lib).ok
    return scene, lib


def test_compiler_writes_itu_thickness_and_recompiles_old_projections(tmp_path: Path):
    import xml.etree.ElementTree as ET

    from seam_studio.services import rf_compiler

    scene, lib = _compile(
        tmp_path,
        [("wall", "itu_concrete"), ("pane", "itu_glass"), ("roof", "metal"),
         ("thin", "itu_concrete")],
        overrides={"thin": {"thickness_m": 0.05}},
    )
    root = ET.parse(tmp_path / "rf" / "generated_scene.xml").getroot()

    def floats(bsdf_id):
        b = next(b for b in root.findall("bsdf") if b.get("id") == bsdf_id)
        return {f.get("name"): float(f.get("value")) for f in b.findall("float")}

    assert floats("mat-itu_concrete") == {"thickness": 0.3}
    assert floats("mat-itu_glass") == {"thickness": 0.012}
    assert floats("mat-itu_metal") == {}  # null thickness: Sionna's default
    manifest = json.loads((tmp_path / "rf" / "compile_manifest.json").read_text("utf-8"))
    assert manifest["compiler_version"] == rf_compiler.COMPILER_VERSION == 2
    groups = {g["group_id"]: g for g in manifest["groups"]}
    assert groups["itu_concrete"]["itu_solver_params"]["thickness_m"] == 0.30
    assert "thickness_m" not in groups["metal"]["itu_solver_params"]
    variant = next(g for gid, g in groups.items() if gid.startswith("itu_concrete__"))
    assert variant["itu_solver_params"]["thickness_m"] == 0.05
    assert not rf_compiler.projection_is_stale(tmp_path, scene, lib)
    # A projection from before v0.1.17 (no stamp) recompiles once.
    manifest.pop("compiler_version")
    (tmp_path / "rf" / "compile_manifest.json").write_text(json.dumps(manifest), "utf-8")
    assert rf_compiler.projection_is_stale(tmp_path, scene, lib)


# ------------------------------------------------------------ export (#36)


def test_dataset_manifest_and_readme_state_the_link_rule(api_client):
    pid = "p1_ds"
    assert api_client.post("/api/projects", json={"name": "DS", "project_id": pid}).status_code == 201
    scene = _ens_scene().model_copy(update={"scene_id": pid}).model_dump(mode="json")
    assert api_client.put(f"/api/projects/{pid}/scene", json=scene).status_code == 200
    run = api_client.post(f"/api/projects/{pid}/simulate/scenario", json={
        "config": ENS_CONFIG.model_dump(mode="json"), "num_frames": 2, "dt_s": 0.5,
        "include_paths": False, "sensing": {"enabled": True, "sensing_rx_ids": SENSING_RX},
    })
    assert run.status_code == 200, run.text
    body = api_client.post(f"/api/projects/{pid}/export/sensing-dataset", json={}).json()
    import io
    import zipfile

    zf = zipfile.ZipFile(io.BytesIO(api_client.get(body["download_url"]).content))
    manifest = json.loads(zf.read("manifest.json"))
    assert manifest["conventions"]["link_rule"] == LINK_RULE
    assert manifest["results"][0]["sensing"]["link_rule"] == LINK_RULE
    assert "strongest multipath echo (multipath=true)" in zf.read("README.txt").decode()


def test_deterministic_echo_order_is_canonical():
    """#32(a) integration: RCSSolver(deterministic=True) can list the same
    echoes in another order run to run; the backend sorts each (rx, tx)
    block by the path values and renumbers sensing_NNNN, so any permutation
    within a link gives the same list (block order kept)."""
    import random

    from seam_studio.schemas.results import PathInteraction, RayPath
    from seam_studio.services.simulation_backends.sionna_backend import _canonical_echo_order

    def echo(rx, delay, gain, kinds):
        pts = [[float(i), 1.0, 2.0] for i in range(len(kinds))]
        return RayPath(
            path_id="x", tx_id="tx", rx_id=rx, path_type="sensing",
            vertices=[[0.0, 0.0, 0.0], *pts, [9.0, 0.0, 0.0]],
            power_dbm=gain + 40.0, path_gain_db=gain, delay_ns=delay, phase_rad=0.5,
            aod_deg=[0.0, 0.0], aoa_deg=[0.0, 0.0], doppler_hz=3.0, target_id="uav",
            interactions=[PathInteraction(type=k, prim_id="uav" if k == "sensing" else "/w",
                                          point=p) for k, p in zip(kinds, pts)],
        )

    rx_b = [echo("rx_b", 900.0, -120.0, ["sensing"]), echo("rx_b", 900.0, -125.0, ["reflection", "sensing"]),
            echo("rx_b", 950.0, -130.0, ["sensing", "reflection"])]
    rx_a = [echo("rx_a", 500.0, -110.0, ["sensing"]), echo("rx_a", 400.0, -115.0, ["reflection", "sensing"])]
    ref = _canonical_echo_order([p.model_copy(deep=True) for p in rx_b + rx_a])
    assert [p.rx_id for p in ref] == ["rx_b"] * 3 + ["rx_a"] * 2
    assert [p.path_id for p in ref] == [f"sensing_{n:04d}" for n in range(1, 6)]
    assert [p.delay_ns for p in ref] == [900.0, 900.0, 950.0, 400.0, 500.0]
    assert [p.path_gain_db for p in ref[:2]] == [-125.0, -120.0]
    rng = random.Random(7)
    for _ in range(20):
        b, a = rx_b[:], rx_a[:]
        rng.shuffle(b)
        rng.shuffle(a)
        got = _canonical_echo_order([p.model_copy(deep=True) for p in b + a])
        assert [p.model_dump() for p in got] == [p.model_dump() for p in ref]


def test_null_thickness_note_once_per_run():
    """#33 integration: the null-thickness note names materials, so the echo,
    background and comm solves of one scenario report it once (the first
    solve's wording); other sensing warnings are merged as before."""
    from seam_studio.services.scenario import _merge_sensing_warnings

    note = "rf: material ground, metal has no thickness; solver default 0.1 m used"
    warnings = [note]
    _merge_sensing_warnings(warnings, [note, "background: " + note, "other"], 0, set())
    assert warnings == [note, "sensing: other"]
    warnings = []
    _merge_sensing_warnings(warnings, [note, "background: " + note], 0, set())
    assert warnings == ["sensing: " + note]
    warnings = []
    _merge_sensing_warnings(warnings, ["background: other"], 0, set())
    assert warnings == ["sensing: background: other"]
