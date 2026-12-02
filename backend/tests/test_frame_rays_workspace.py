"""Where the frame-rays route and the engine drag preview solve (PR #4).

Both re-solve a Sionna scene without saving anything, so neither may write
into the real project. A solve writes only when the RF projection must be
(re)compiled (rf/ and mapping/); otherwise it only reads. The tests use a
stand-in that keeps SionnaBackend's on-disk contract (``_ensure_projection``)
and the mock's geometry, so they run without Sionna or a GPU, and they need
no symlink privilege (Windows answered 500 here before: WinError 1314).
"""

import hashlib
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from seam_studio.api import frame_rays as frame_rays_api
from seam_studio.api import simulate as simulate_api
from seam_studio.schemas.results import PathResultSet
from seam_studio.services.rf_compiler import MANIFEST_REL, SCENE_XML_REL, compile_project
from seam_studio.services.simulation_backends.mock_backend import MockBackend
from seam_studio.services.simulation_backends.sionna_backend import SionnaBackend

from .test_scenario import _build_glb, _scene_with_actor, _test_app

PID = "scenario_test"
BASE = f"/api/projects/{PID}"


class _SionnaStandIn(MockBackend):
    """SionnaBackend's file contract with the mock's rays.

    ``fail``: None, "warning" (the graceful failure Sionna returns) or
    "raise" (an unexpected exception)."""

    name = "sionna"

    def __init__(self, fail=None):
        self.fail = fail
        self.dirs: list[Path] = []
        self.baked: list[dict] = []

    def simulate_paths(self, project_dir, scene, library, config,
                       actor_states=None, actor_velocities=None, **_):
        project_dir = Path(project_dir)
        self.dirs.append(project_dir)
        warnings: list[str] = []
        SionnaBackend._ensure_projection(self, project_dir, scene, library, warnings)
        manifest = json.loads((project_dir / MANIFEST_REL).read_text(encoding="utf-8"))
        self.baked.append({a["actor_id"]: a["baked_position"] for a in manifest["actors"]})
        if self.fail == "raise":
            raise RuntimeError("stand-in solver crashed")
        if self.fail == "warning":
            return PathResultSet(result_id="unsaved", backend=self.name,
                                 simulation_config_id=config.id, paths=[],
                                 warnings=["sionna backend failed: boom; see logs"])
        result = MockBackend.simulate_paths(self, project_dir, scene, library, config)
        return result.model_copy(update={"warnings": [*result.warnings, *warnings]})


def _tree(root: Path) -> dict:
    """Every file under ``root`` with its size, mtime and content hash."""
    return {
        p.relative_to(root).as_posix(): (p.stat().st_size, p.stat().st_mtime_ns,
                                         hashlib.sha256(p.read_bytes()).hexdigest())
        for p in sorted(root.rglob("*")) if p.is_file()
    }


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("SEAM_PROJECT_ROOTS", str(tmp_path))
    from seam_studio.api.deps import get_store
    from seam_studio.core.config import get_settings

    get_settings.cache_clear()
    get_store.cache_clear()
    store = get_store()
    store.create_project("Scenario Test", project_id=PID)
    project_dir = store.resolve(PID)
    _build_glb(project_dir)
    store.save_scene(PID, _scene_with_actor())
    try:
        yield store, project_dir, monkeypatch
    finally:
        get_settings.cache_clear()
        get_store.cache_clear()


def _sionna_scenario_without_paths(store, project_dir) -> str:
    """A scenario result stored as a Sionna run saves it with include_paths
    off: frames without paths, so frame-rays must re-solve them."""
    client = TestClient(_test_app())
    run = client.post(f"{BASE}/simulate/scenario", json={
        "config": {"backend": "mock"}, "num_frames": 3, "dt_s": 0.5, "include_paths": False,
    })
    assert run.status_code == 200, run.text
    result_id = run.json()["result_id"]
    ref = next(r for r in store.load_scene(PID).result_sets if r.result_id == result_id)
    path = project_dir / ref.uri
    raw = json.loads(path.read_text(encoding="utf-8"))
    raw["backend"] = "sionna"
    raw["metadata"]["config_snapshot"]["backend"] = "sionna"
    path.write_text(json.dumps(raw), encoding="utf-8")
    return result_id


def _use(monkeypatch, backend, module=frame_rays_api):
    monkeypatch.setattr(module, "resolve_backend", lambda config: backend)


def _frame_rays(client, result_id, limit=2):
    return client.post(f"{BASE}/results/scenario/{result_id}/frame-rays",
                       json={"max_returned_paths_per_tx": limit})


def _make_stale(store):
    # Rebinding the wall changes the RF fingerprint: the projection on disk
    # no longer matches the scene and a solve would recompile it.
    scene = store.load_scene(PID)
    wall = next(p for p in scene.prims if p.id.endswith("wall"))
    wall.rf.material_id = "itu_brick"
    store.save_scene(PID, scene)


def test_current_projection_is_solved_in_place_without_writing(env):
    store, project_dir, monkeypatch = env
    result_id = _sionna_scenario_without_paths(store, project_dir)
    assert compile_project(project_dir, store.load_scene(PID), store.load_materials(PID)).ok
    before = _tree(project_dir)
    backend = _SionnaStandIn()
    _use(monkeypatch, backend)

    resp = _frame_rays(TestClient(_test_app()), result_id)

    assert resp.status_code == 200, resp.text
    paths = resp.json()["paths"]
    assert len(paths) == 3 and all(paths)
    assert backend.dirs == [project_dir] * 3
    assert _tree(project_dir) == before
    assert frame_rays_api.SCRATCH_COMPILE_NOTE not in resp.json()["warnings"]


def test_stale_projection_compiles_in_a_scratch_copy_that_is_removed(env):
    store, project_dir, monkeypatch = env
    result_id = _sionna_scenario_without_paths(store, project_dir)
    assert compile_project(project_dir, store.load_scene(PID), store.load_materials(PID)).ok
    _make_stale(store)
    before = _tree(project_dir)
    backend = _SionnaStandIn()
    _use(monkeypatch, backend)

    resp = _frame_rays(TestClient(_test_app()), result_id)

    assert resp.status_code == 200, resp.text
    assert all(resp.json()["paths"])
    scratch = {d for d in backend.dirs}
    assert len(scratch) == 1 and project_dir not in scratch
    assert not next(iter(scratch)).exists()
    # The recompile went to the scratch copy of rf/, never through to the
    # real projection (rf/ is copied, not linked).
    assert _tree(project_dir) == before
    warnings = resp.json()["warnings"]
    assert any("recompiled" in w for w in warnings)
    # The recompile happened in the scratch copy; say that the project's own
    # projection is still out of date.
    assert frame_rays_api.SCRATCH_COMPILE_NOTE in warnings


def test_missing_projection_compiles_in_a_scratch_copy(env):
    store, project_dir, monkeypatch = env
    result_id = _sionna_scenario_without_paths(store, project_dir)
    before = _tree(project_dir)
    backend = _SionnaStandIn()
    _use(monkeypatch, backend)

    resp = _frame_rays(TestClient(_test_app()), result_id)

    assert resp.status_code == 200, resp.text
    assert not (project_dir / SCENE_XML_REL).exists()
    assert _tree(project_dir) == before
    assert not backend.dirs[0].exists()
    assert frame_rays_api.SCRATCH_COMPILE_NOTE in resp.json()["warnings"]


@pytest.mark.parametrize("fail, status", [("warning", 409), ("raise", 500)])
def test_a_failing_solve_leaves_no_scratch_folder(env, fail, status):
    store, project_dir, monkeypatch = env
    result_id = _sionna_scenario_without_paths(store, project_dir)
    before = _tree(project_dir)
    backend = _SionnaStandIn(fail=fail)
    _use(monkeypatch, backend)

    resp = _frame_rays(TestClient(_test_app(), raise_server_exceptions=False), result_id)

    assert resp.status_code == status, resp.text
    assert backend.dirs and project_dir not in backend.dirs
    assert not any(d.exists() for d in backend.dirs)
    assert _tree(project_dir) == before


def test_frames_with_stored_paths_need_no_solve(env):
    store, project_dir, monkeypatch = env
    client = TestClient(_test_app())
    run = client.post(f"{BASE}/simulate/scenario", json={
        "config": {"backend": "mock"}, "num_frames": 2, "dt_s": 0.5, "include_paths": True,
    }).json()

    def no_backend(config):
        raise AssertionError("frames that store paths must not be re-solved")

    monkeypatch.setattr(frame_rays_api, "resolve_backend", no_backend)
    resp = _frame_rays(client, run["result_id"], limit=1)

    assert resp.status_code == 200, resp.text
    assert resp.json()["warnings"] == []
    assert [len(f) for f in resp.json()["paths"]] == [1, 1]


def test_engine_drag_preview_bakes_the_pose_in_a_scratch_copy(env):
    store, project_dir, monkeypatch = env
    assert compile_project(project_dir, store.load_scene(PID), store.load_materials(PID)).ok
    before = _tree(project_dir)
    backend = _SionnaStandIn()
    _use(monkeypatch, backend, module=simulate_api)

    resp = TestClient(_test_app()).post(f"{BASE}/simulate/paths", json={
        "config": {"backend": "sionna", "engine": "external_test"},
        "preview_move": {"kind": "actor", "id": "car_001", "position": [5.0, 1.0, 0.0]},
    })

    assert resp.status_code == 200, resp.text
    assert backend.baked == [{"car_001": [5.0, 1.0, 0.0]}]
    assert project_dir not in backend.dirs and not backend.dirs[0].exists()
    assert _tree(project_dir) == before


@pytest.mark.parametrize("blocked", [("symlink",), ("link", "symlink"), ("link",)],
                         ids=["hardlink", "copy", "symlink-or-copy"])
def test_scratch_shares_files_without_symlink_privilege(env, blocked):
    # A plain Windows account cannot create symlinks; hard links and, across
    # volumes, copies need no privilege. Whatever the link kind, a write in
    # the scratch rf/ must not reach the project.
    store, project_dir, monkeypatch = env
    assert compile_project(project_dir, store.load_scene(PID), store.load_materials(PID)).ok
    (project_dir / "results").mkdir(exist_ok=True)
    (project_dir / "results" / "big.json").write_text("{}", encoding="utf-8")

    def refuse(*args, **kwargs):
        raise OSError(1314, "A required privilege is not held by the client")

    monkeypatch.setattr(Path, "symlink_to", refuse)
    for name in blocked:
        monkeypatch.setattr(f"os.{name}", refuse)
    before = _tree(project_dir)
    with frame_rays_api._preview_workspace(project_dir) as scratch:
        assert (scratch / "visual" / "scene.glb").read_bytes() == (
            project_dir / "visual" / "scene.glb").read_bytes()
        assert not (scratch / "results").exists()
        (scratch / SCENE_XML_REL).write_text("<scene/>", encoding="utf-8")
    assert not scratch.exists()
    assert _tree(project_dir) == before


def test_engine_result_with_a_missing_engine_is_a_clear_409(env):
    # An engine-worker run stores backend "sionna" and its engine id. Without
    # that engine (or without Sionna at all, as on CI) the route says so.
    store, project_dir, _monkeypatch = env
    result_id = _sionna_scenario_without_paths(store, project_dir)
    ref = next(r for r in store.load_scene(PID).result_sets if r.result_id == result_id)
    raw = json.loads((project_dir / ref.uri).read_text(encoding="utf-8"))
    raw["metadata"]["config_snapshot"]["engine"] = "no_such_engine"
    (project_dir / ref.uri).write_text(json.dumps(raw), encoding="utf-8")
    before = _tree(project_dir)

    resp = _frame_rays(TestClient(_test_app()), result_id)

    assert resp.status_code == 409, resp.text
    assert "no_such_engine" in resp.text or "not available" in resp.text
    assert _tree(project_dir) == before


class _BudgetSpy(MockBackend):
    """Records the candidate budget each re-solve runs with."""

    name = "mock"

    def __init__(self):
        self.budgets: list[int] = []

    def simulate_paths(self, project_dir, scene, library, config, *args, **kwargs):
        self.budgets.append(config.max_num_paths_per_src)
        return MockBackend.simulate_paths(self, project_dir, scene, library, config)


@pytest.mark.parametrize("limit", [None, 1])
def test_frame_rays_re_solve_with_the_stored_candidate_budget(env, limit):
    # The stored max_num_paths_per_src is the budget the run used (it bounds
    # GPU memory); a result without a returned-path limit (every v0.1.16 /
    # v0.1.17 result and every GUI run without one) must not get 1e6 instead.
    store, project_dir, monkeypatch = env
    client = TestClient(_test_app())
    run = client.post(f"{BASE}/simulate/scenario", json={
        "config": {"backend": "mock", "max_num_paths_per_src": 5000},
        "num_frames": 2, "dt_s": 0.5, "include_paths": False,
    })
    assert run.status_code == 200, run.text
    spy = _BudgetSpy()
    _use(monkeypatch, spy)
    body = {} if limit is None else {"max_returned_paths_per_tx": limit}

    resp = client.post(f"{BASE}/results/scenario/{run.json()['result_id']}/frame-rays",
                       json=body)

    assert resp.status_code == 200, resp.text
    assert spy.budgets == [5000, 5000]


def test_scratch_leaves_out_exports_no_solve_reads(env):
    # export/ (datasets, renders, rfdata, ...) can hold thousands of files;
    # linking or, across volumes, copying them on every call is wasted work.
    store, project_dir, _monkeypatch = env
    exported = project_dir / "export" / "datasets" / "ds1"
    exported.mkdir(parents=True)
    (exported / "sample_0000.npz").write_bytes(b"\0" * 1024)

    with frame_rays_api._preview_workspace(project_dir) as scratch:
        assert (scratch / "visual" / "scene.glb").is_file()
        assert not (scratch / "export").exists()
    assert (exported / "sample_0000.npz").is_file()


def test_scratch_leaves_out_undo_redo_and_recovery_folders(env):
    # history/ (undo ring), redo/ and recovery/ (v0.1.18) are scene-edit
    # bookkeeping that no solve reads; every save rewrites recovery/.
    store, project_dir, _monkeypatch = env
    scene = store.load_scene(PID)
    store.save_scene(PID, scene.model_copy(update={"name": "renamed"}), record_history=True)
    for name in ("history", "redo", "recovery"):
        folder = project_dir / name
        folder.mkdir(exist_ok=True)
        (folder / "marker.json").write_text("{}", encoding="utf-8")

    with frame_rays_api._preview_workspace(project_dir) as scratch:
        assert (scratch / "visual" / "scene.glb").is_file()
        for name in ("history", "redo", "recovery"):
            assert not (scratch / name).exists(), name


def test_scratch_skips_a_temp_file_a_concurrent_save_renames_away(env, monkeypatch):
    # PUT /scene takes only the scene lock, so a save's atomic write
    # (<name>.<pid>.<tid>.<uuid>.tmp, then os.replace) can run while the
    # scratch copy is built. A .tmp listed and then renamed away must not
    # fail the copy (it answered 500 on Windows without symlink privilege).
    _store, project_dir, _ = env
    tmp_name = "scene.seam.json.1.2.abc.tmp"
    for folder in (project_dir, project_dir / "visual"):
        (folder / tmp_name).write_text("x", encoding="utf-8")
    real_link = frame_rays_api.os.link

    def link_after_rename(src, dst, *args, **kwargs):
        if str(src).endswith(".tmp") and Path(src).exists():
            Path(src).unlink()
        return real_link(src, dst, *args, **kwargs)

    def refuse(*args, **kwargs):
        raise OSError(1314, "A required privilege is not held by the client")

    monkeypatch.setattr(frame_rays_api.os, "link", link_after_rename)
    monkeypatch.setattr(frame_rays_api.os, "symlink", refuse)
    with frame_rays_api._preview_workspace(project_dir) as scratch:
        assert (scratch / "visual" / "scene.glb").is_file()
        assert not list(scratch.rglob("*.tmp"))
