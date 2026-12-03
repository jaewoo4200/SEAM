"""Simulation and result endpoints.

POST /projects/{project_id}/simulate/paths      -> PathResultSet
POST /projects/{project_id}/simulate/radio-map  -> RadioMapResultSet
POST /projects/{project_id}/simulate/sensing    -> SensingResultSet
POST /projects/{project_id}/simulate/isac       -> ISACResultSet
POST /projects/{project_id}/simulate/sensing-coverage -> SensingCoverageResultSet
POST /projects/{project_id}/simulate/sensing-background-ensemble
                                                -> SensingBackgroundEnsembleResultSet
POST /projects/{project_id}/analysis/pd-curve   -> PdCurveResult (not stored)
GET  /projects/{project_id}/results/paths       -> stored PathResultSet
GET  /projects/{project_id}/results/radio-map   -> stored RadioMapResultSet
GET  /projects/{project_id}/results/sensing     -> stored SensingResultSet
GET  /projects/{project_id}/results/isac        -> stored ISACResultSet
GET  /projects/{project_id}/results/sensing-coverage -> stored SensingCoverageResultSet
GET  /projects/{project_id}/results/sensing-background-ensemble
                                                -> stored SensingBackgroundEnsembleResultSet

Storage convention: results/<result_id>.json inside the project folder, with
result_id = "<backend>_<kind>_<nnn>" (nnn = highest existing suffix + 1,
bumped past id/file collisions so pruned refs never cause an overwrite).
A ResultSetRef is appended to scene.result_sets; "latest" is the last ref of
the requested kind. Backends never persist anything - this layer owns ids,
files, and provenance.
"""

import hashlib
import json
import logging
import math
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Iterator, Literal, Optional, Union

from fastapi import APIRouter, HTTPException, Query
from pydantic import Field, model_validator

from seam_studio.api.deps import get_store, load_scene_live, load_scene_or_404
from seam_studio.services.project_store import ProjectNotFoundError
from seam_studio.core.config import get_settings
from seam_studio.schemas.actors import ActorState, ScenarioResultSet
from seam_studio.schemas.channel import ChannelAnalysisResult
from seam_studio.schemas.common import StrictModel, Vec3
from seam_studio.schemas.results import (
    BeamformingResult,
    ISACResultSet,
    MeshRadioMapResultSet,
    PathResultSet,
    PdCurveResult,
    PlaybackResultSet,
    RadioMapResultSet,
    SensingBackgroundEnsembleResultSet,
    SensingCoverageResultSet,
    SensingResultSet,
    TrajectoryResultSet,
)
from seam_studio.schemas.scene import ResultSetRef, Scene
from seam_studio.schemas.sensing import (
    MAX_MC_TOTAL_TRIALS,
    BackgroundEnsembleRequest,
    ISACRequest,
    PdCurveRequest,
    SensingCoverageRequest,
    SensingSimulateRequest,
)
from seam_studio.schemas.simulation import (
    BeamformingRequest,
    MeshRadioMapRequest,
    PlaybackBuildRequest,
    SimulateRequest,
    SimulationConfig,
    TrajectorySimulateRequest,
)
from seam_studio.services import availability, solve_ctx
from seam_studio.services.simulation_backends import (
    BackendUnavailableError,
    RayTracingBackend,
    get_backend,
    resolve_backend,
)

router = APIRouter(tags=["simulate"])

logger = logging.getLogger(__name__)

# Solves mutate the (cached, shared) compiled scene in place — concurrent
# solves on one project would interleave device setup and corrupt results, so
# each project gets one solve at a time. The read-modify-write of
# scene.result_sets goes through ProjectStore.update_result_sets (see
# _update_refs), which holds the store's per-project scene lock.
_project_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def _update_refs(store, project_id: str, change):
    """``store.update_result_sets`` with an unknown project mapped to 404;
    returns what ``change`` returned."""
    try:
        _saved, value = store.update_result_sets(project_id, change)
    except ProjectNotFoundError:
        raise HTTPException(status_code=404, detail=f"project not found: {project_id}")
    return value


def _project_lock(project_id: str) -> threading.Lock:
    with _locks_guard:
        return _project_locks.setdefault(project_id, threading.Lock())


@contextmanager
def _solve_guard(project_id: str, kind: str) -> Iterator[None]:
    """Serialize per project, arm cancel/progress, and always emit a terminal
    event (finished comes from _persist_result; failure/cancel from here)."""
    from seam_studio.services.events import publish_event

    publish_event(project_id, {"type": "simulation_started", "kind": kind})
    with _project_lock(project_id):
        with solve_ctx.solve_context(project_id, kind):
            try:
                yield
            except solve_ctx.SolveCancelled as exc:
                publish_event(
                    project_id,
                    {"type": "simulation_failed", "kind": kind, "cancelled": True},
                )
                raise HTTPException(status_code=409, detail="solve cancelled") from exc
            except HTTPException as exc:
                # A mid-solve 404/409 must still emit the terminal event, or
                # the client's progress card (armed by started above) sticks.
                publish_event(
                    project_id,
                    {
                        "type": "simulation_failed",
                        "kind": kind,
                        "error": str(exc.detail),
                    },
                )
                raise
            except Exception as exc:
                publish_event(
                    project_id,
                    {"type": "simulation_failed", "kind": kind, "error": str(exc)},
                )
                raise

@contextmanager
def _readout_guard(project_id: str, kind: str, backend_name: str) -> Iterator[None]:
    """_solve_guard for a solve that stores no result set: on success it
    publishes the finished event _persist_result would otherwise send."""
    from seam_studio.services.events import publish_event

    with _solve_guard(project_id, kind):
        yield
        publish_event(
            project_id,
            {"type": "simulation_finished", "kind": kind, "backend": backend_name},
        )


ResultKind = Literal[
    "paths", "radio_map", "mesh_radio_map", "trajectory", "scenario",
    "channel", "playback", "sensing", "isac", "sensing_coverage",
    "sensing_background_ensemble",
]
RESULT_KINDS: tuple[str, ...] = (
    "paths",
    "radio_map",
    "mesh_radio_map",
    "trajectory",
    "scenario",
    "channel",
    "playback",
    "sensing",
    "isac",
    "sensing_coverage",
    "sensing_background_ensemble",
)
AnyResult = Union[
    PathResultSet,
    RadioMapResultSet,
    MeshRadioMapResultSet,
    TrajectoryResultSet,
    ScenarioResultSet,
    ChannelAnalysisResult,
    PlaybackResultSet,
    SensingResultSet,
    ISACResultSet,
    SensingCoverageResultSet,
    SensingBackgroundEnsembleResultSet,
]


class ResultsPruneRequest(StrictModel):
    """Body for POST /projects/{id}/results/prune.

    ``keep_latest`` newest refs per kind survive (0 = drop every ref of the
    kind); ``kinds`` restricts the operation to the named result kinds, or
    None to sweep every kind.
    """

    keep_latest: int = Field(default=0, ge=0)
    kinds: Optional[list[ResultKind]] = None


def _sha256(payload) -> str:
    """Stable content hash of a JSON-serializable payload."""
    blob = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return "sha256:" + hashlib.sha256(blob.encode("utf-8")).hexdigest()


def _provenance_hashes(scene: Scene, config: Optional[SimulationConfig]) -> dict:
    """Reproducibility hashes stamped into every persisted result's metadata.

    scene_hash covers the canonical scene MINUS result_sets AND revision:
    both are bookkeeping the *act of solving* mutates (persisting a result
    appends a ref and bumps the save counter), so leaving either in would make
    two identical solves record different hashes and break the provenance
    claim "same scene_hash => same input scene". rf_assignment_hash covers just
    (prim id, material, status) so a pure material edit is detectable on its
    own; sim_config_hash pins the exact solver knobs.
    """
    scene_payload = scene.model_dump(mode="json")
    scene_payload.pop("result_sets", None)
    scene_payload.pop("revision", None)
    # An unbound actor (and a dt-paced trajectory) hashes exactly as it did
    # before Actor.sensing / ActorTrajectory.speed_m_s existed, so results
    # solved before those fields landed stay comparable.
    for actor in scene_payload.get("actors", []):
        if actor.get("sensing") is None:
            actor.pop("sensing", None)
        traj = actor.get("trajectory")
        if traj is not None and traj.get("speed_m_s") is None:
            traj.pop("speed_m_s", None)
    assignment = sorted(
        (p.id, p.rf.material_id or "", p.rf.assignment_status) for p in scene.prims
    )
    hashes = {
        "scene_hash": _sha256(scene_payload),
        "rf_assignment_hash": _sha256(assignment),
    }
    if config is not None:
        hashes["sim_config_hash"] = _sha256(config.model_dump(mode="json"))
    return hashes


def _persist_result(
    project_id: str,
    scene: Scene,
    project_dir,
    kind: ResultKind,
    backend_name: str,
    config_id: str,
    result: AnyResult,
    config: Optional[SimulationConfig] = None,
    label: Optional[str] = None,
    auto_prune: bool = True,
) -> AnyResult:
    """Allocate a collision-free result id, save it, append a ResultSetRef,
    and log provenance. Shared by every simulate endpoint. ``auto_prune``
    False (imports) skips the SEAM_AUTO_PRUNE_KEEP sweep."""
    prefix = f"{backend_name}_{kind}_"
    existing_ids = {ref.result_id for ref in scene.result_sets}
    n = 1 + max(
        (
            int(ref.result_id[len(prefix):])
            for ref in scene.result_sets
            if ref.kind == kind
            and ref.result_id.startswith(prefix)
            and ref.result_id[len(prefix):].isdigit()
        ),
        default=0,
    )
    store = get_store()
    while (
        f"{prefix}{n:03d}" in existing_ids
        or (project_dir / "results" / f"{prefix}{n:03d}.json").exists()
    ):
        n += 1
    result.result_id = f"{prefix}{n:03d}"
    result.backend = backend_name
    result.created_at = datetime.now(timezone.utc).isoformat()
    # Reproducibility stamp: content hashes + the exact solver knobs used.
    result.metadata.update(_provenance_hashes(scene, config))
    # Sensing-only knobs (targets, max_depth, samples_per_sp, comm paths,
    # codebook, slot ratios, grid) live in the request, not the config:
    # without this two different runs would share every hash.
    req = result.metadata.get("sensing_request" if kind == "sensing" else "request")
    if (
        kind in ("sensing", "isac", "sensing_coverage", "sensing_background_ensemble")
        and req is not None
    ):
        result.metadata["request_hash"] = _sha256(req)
    # A retrack (#28) hashes its source, detections and options.
    retrack = result.metadata.get("retrack") if kind == "scenario" else None
    if isinstance(retrack, dict):
        result.metadata["request_hash"] = _sha256(retrack)
    if config is not None:
        result.metadata.setdefault("config_snapshot", config.model_dump(mode="json"))
    availability.note_auto_fallback(result.warnings, config, backend_name)

    uri = f"results/{result.result_id}.json"
    saved_path = store.save_json(
        project_id, uri, result.model_dump(mode="json"), compact=True
    )
    ref = ResultSetRef(
        result_id=result.result_id,
        kind=kind,
        backend=backend_name,
        simulation_config_id=config_id,
        uri=uri,
        created_at=result.created_at,
        label=label,
        size_bytes=saved_path.stat().st_size,
    )
    # The solved `scene` may carry an ephemeral live-state overlay (this solve
    # loaded it via load_scene_live so the ray tracing followed external
    # positions). Persisting the result ref must NOT write those overlaid
    # positions to disk, so append the ref onto a freshly-loaded CLEAN scene
    # and save that — and keep the overlay (clear_live_overlay=False) so a
    # periodic/live re-solve keeps following the live feed.
    scene.result_sets.append(ref)  # keep the in-memory scene consistent
    keep = get_settings().auto_prune_keep if auto_prune else None

    def append_ref(clean: Scene) -> list[str]:
        clean.result_sets.append(ref)
        if keep is None:
            return []
        # The new ref is the newest of its kind, so it always survives.
        removed, _kept, _freed = _prune_refs(
            store, project_id, clean, [kind], keep, keep_imported=True
        )
        return removed

    # A result-reference write is no undo step (services/scene_history.py);
    # it reads and writes under the scene lock so no edit lands in between.
    pruned = _update_refs(store, project_id, append_ref)
    if pruned:
        gone = set(pruned)
        scene.result_sets = [r for r in scene.result_sets if r.result_id not in gone]
    store.append_provenance(
        project_id,
        {
            "type": "simulate",
            "kind": kind,
            "backend": backend_name,
            "result_id": result.result_id,
            "simulation_config_id": config_id,
            "uri": uri,
        },
    )
    if pruned:
        store.append_provenance(
            project_id,
            {"type": "results_pruned", "removed_count": len(pruned), "auto": True, "kind": kind},
        )
    # Lazy import to avoid an import cycle (events -> nothing here, but keep the
    # hook self-contained and never fatal to a solve).
    from seam_studio.services.events import publish_event

    publish_event(
        project_id,
        {
            "type": "simulation_finished",
            "kind": kind,
            "result_id": result.result_id,
            "backend": backend_name,
        },
    )
    return result


def _resolve_config(scene: Scene, request: SimulateRequest) -> SimulationConfig:
    if request.config is not None:
        return request.config
    if request.config_id is not None:
        for cfg in scene.simulation_configs:
            if cfg.id == request.config_id:
                return cfg
        raise HTTPException(
            status_code=404,
            detail=f"simulation config not found: {request.config_id}",
        )
    if scene.simulation_configs:
        return scene.simulation_configs[0]
    return SimulationConfig()


class PreviewMove(StrictModel):
    kind: Literal["device", "actor"]
    id: str
    position: Vec3


class PathsRequest(SimulateRequest):
    """Automatic motion updates can return geometry without saving a result."""
    persist: bool = True
    preview_move: Optional[PreviewMove] = None

    @model_validator(mode="before")
    @classmethod
    def _require_preview(cls, data):
        if isinstance(data, dict) and data.get("preview_move") is not None and "persist" not in data:
            return {**data, "persist": False}
        return data

    @model_validator(mode="after")
    def _validate_preview(self):
        if self.preview_move is not None and self.persist:
            raise ValueError("preview_move requires persist=false")
        return self


def _solve_drag_preview(backend, project_dir, scene, library, config, move):
    from seam_studio.services.scenario import _device_states_at, _frame_scene, _solve_frame_paths

    if not all(math.isfinite(v) for v in move.position):
        raise HTTPException(422, "preview_move.position must contain finite coordinates")
    if move.kind == "device":
        if scene.device_by_id(move.id) is None:
            raise HTTPException(404, f"unknown device: {move.id}")
        poses = _frame_scene(scene, [], {move.id: move.position}, {}, move_actors=False)
        return backend.simulate_paths(project_dir, poses, library, config), poses

    actor = next((item for item in scene.actors if item.id == move.id), None)
    if actor is None:
        raise HTTPException(404, f"unknown actor: {move.id}")
    states = [ActorState(id=actor.id, position=move.position, orientation_deg=actor.orientation_deg)]
    _, riders = _device_states_at(scene, states)
    poses = _frame_scene(scene, states, riders, {}, move_actors=True)
    if backend.name == "sionna" and config.engine not in (None, "builtin"):
        # External workers load actor geometry from disk; bake the pose into
        # a scratch projection for this request.
        from seam_studio.api.frame_rays import _preview_workspace

        with _preview_workspace(project_dir) as scratch:
            compiled = backend.compile(scratch, poses, library)
            if not compiled.ok:
                raise HTTPException(409, "; ".join(compiled.errors) or "preview compilation failed")
            return backend.simulate_paths(scratch, poses, library, config), poses
    result = _solve_frame_paths(backend, project_dir, scene, library, config,
                                states, riders, {}, {})
    return result, poses


def _run_simulation(
    project_id: str,
    request: Optional[SimulateRequest],
    kind: ResultKind,
) -> Union[PathResultSet, RadioMapResultSet]:
    preview = isinstance(request, PathsRequest) and not request.persist
    with (_project_lock(project_id) if preview else _solve_guard(project_id, kind)):
        store = get_store()
        scene = load_scene_live(store, project_id)
        library = store.load_materials(project_id)
        config = _resolve_config(scene, request or SimulateRequest())

        try:
            backend = resolve_backend(config)
        except BackendUnavailableError as exc:
            raise HTTPException(status_code=409, detail=str(exc))

        project_dir = store.resolve(project_id)
        if kind == "paths":
            if preview and request.preview_move is not None:
                result, scene = _solve_drag_preview(
                    backend, project_dir, scene, library, config, request.preview_move
                )
            else:
                result = backend.simulate_paths(project_dir, scene, library, config)
            result = result.limited_per_tx(config.max_returned_paths_per_tx)
            if preview:
                result.result_id = "live_preview"
                result.created_at = datetime.now(timezone.utc).isoformat()
                result.metadata["config_snapshot"] = config.model_dump(mode="json")
                # A live feed may advance between the position poll and this
                # solve. Return the poses used by the rays in the same response.
                result.metadata["preview_poses"] = {
                    name: [
                        item.model_dump(include={"id", "position", "orientation_deg"})
                        for item in items
                    ]
                    for name, items in (("devices", scene.devices), ("actors", scene.actors))
                }
                availability.note_auto_fallback(result.warnings, config, backend.name)
                return result
        else:
            result = backend.simulate_radio_map(project_dir, scene, library, config)

        return _persist_result(
            project_id, scene, project_dir, kind, backend.name, config.id, result,
            config=config,
        )


def _load_result(project_id: str, kind: ResultKind, result_id: Optional[str]) -> dict:
    store = get_store()
    scene = load_scene_live(store, project_id)
    refs = [ref for ref in scene.result_sets if ref.kind == kind]
    if result_id is None:
        if not refs:
            raise HTTPException(
                status_code=404, detail=f"no {kind} results in project {project_id}"
            )
        ref = refs[-1]  # latest = last appended ref of this kind
    else:
        ref = next((r for r in refs if r.result_id == result_id), None)
        if ref is None:
            raise HTTPException(
                status_code=404, detail=f"unknown {kind} result: {result_id}"
            )
    try:
        return store.load_json(project_id, ref.uri)
    except (OSError, ValueError):
        raise HTTPException(
            status_code=404,
            detail=f"result file missing or unreadable: {ref.uri}",
        )


@router.post("/projects/{project_id}/simulate/paths", response_model=PathResultSet)
def simulate_paths(
    project_id: str, request: Optional[PathsRequest] = None
) -> PathResultSet:
    return _run_simulation(project_id, request, "paths")


@router.post(
    "/projects/{project_id}/simulate/radio-map", response_model=RadioMapResultSet
)
def simulate_radio_map(
    project_id: str, request: Optional[SimulateRequest] = None
) -> RadioMapResultSet:
    return _run_simulation(project_id, request, "radio_map")


@router.post(
    "/projects/{project_id}/simulate/mesh-radio-map",
    response_model=MeshRadioMapResultSet,
)
def simulate_mesh_radio_map(
    project_id: str, request: MeshRadioMapRequest
) -> MeshRadioMapResultSet:
    """Per-triangle coverage on the requested prims' surfaces (facades,
    roads, floors) - probe receivers at triangle centers, chunk-solved with
    the active backend."""
    from seam_studio.services.mesh_radio_map import mesh_radio_map

    with _solve_guard(project_id, "mesh_radio_map"):
        store = get_store()
        scene = load_scene_live(store, project_id)
        library = store.load_materials(project_id)
        config = _resolve_config(
            scene, SimulateRequest(config_id=request.config_id, config=request.config)
        )
        try:
            backend = resolve_backend(config)
        except BackendUnavailableError as exc:
            raise HTTPException(status_code=409, detail=str(exc))
        project_dir = store.resolve(project_id)
        try:
            result = mesh_radio_map(backend, project_dir, scene, library, config, request)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        return _persist_result(
            project_id, scene, project_dir, "mesh_radio_map", backend.name, config.id,
            result, config=config,
        )


@router.get(
    "/projects/{project_id}/results/mesh-radio-map",
    response_model=MeshRadioMapResultSet,
)
def get_mesh_radio_map_result(
    project_id: str, result_id: Optional[str] = Query(default=None)
) -> MeshRadioMapResultSet:
    return MeshRadioMapResultSet(**_load_result(project_id, "mesh_radio_map", result_id))


@router.get("/projects/{project_id}/results/paths", response_model=PathResultSet)
def get_paths_result(
    project_id: str, result_id: Optional[str] = Query(default=None)
) -> PathResultSet:
    return PathResultSet.model_validate(_load_result(project_id, "paths", result_id))


@router.get(
    "/projects/{project_id}/results/channel", response_model=ChannelAnalysisResult
)
def get_channel_result(
    project_id: str, result_id: Optional[str] = Query(default=None)
) -> ChannelAnalysisResult:
    """Latest (or a specific) persisted channel analysis — lets the Metrics
    dashboard reload what the user last analyzed instead of starting empty."""
    return ChannelAnalysisResult.model_validate(
        _load_result(project_id, "channel", result_id)
    )


@router.get(
    "/projects/{project_id}/results/radio-map", response_model=RadioMapResultSet
)
def get_radio_map_result(
    project_id: str, result_id: Optional[str] = Query(default=None)
) -> RadioMapResultSet:
    return RadioMapResultSet.model_validate(
        _load_result(project_id, "radio_map", result_id)
    )


@router.post("/projects/{project_id}/results/prune")
def prune_results(project_id: str, request: Optional[ResultsPruneRequest] = None) -> dict:
    """Delete older result files and their ResultSetRef entries.

    For each result kind in scope (all kinds, or those named in
    ``request.kinds``), the newest ``keep_latest`` refs are retained and the
    older ones dropped: their result files are removed (a file already gone is
    still dropped from the scene, logged as a warning) and their refs deleted
    from ``scene.result_sets``. Surviving refs keep their original order. One
    ``results_pruned`` provenance event is appended with the removed count.
    """
    request = request or ResultsPruneRequest()
    store = get_store()
    # Pruning only edits result_sets — never device/actor positions — so load
    # the CLEAN scene (no live overlay) and keep any overlay intact on save.
    # Not a position edit: any live overlay is kept, so a running live
    # session is not ended by a housekeeping prune.
    removed_ids, kept_ids, freed_bytes = _update_refs(
        store,
        project_id,
        lambda scene: _prune_refs(
            store, project_id, scene, request.kinds, request.keep_latest
        ),
    )
    store.append_provenance(
        project_id,
        {"type": "results_pruned", "removed_count": len(removed_ids)},
    )
    return {"removed": removed_ids, "kept": kept_ids, "freed_bytes": freed_bytes}


def _prune_refs(
    store,
    project_id: str,
    scene: Scene,
    kinds: Optional[list[str]],
    keep_latest: int,
    *,
    keep_imported: bool = False,
) -> tuple[list[str], list[str], int]:
    """Drop all but the newest ``keep_latest`` unlabeled refs of each kind in
    ``kinds`` (None = every kind) from ``scene.result_sets`` and delete their
    files; returns (removed ids, kept ids, freed bytes), both id lists
    chronological. Labeled runs are named baselines: never removed and not
    counted in the keep window; ``keep_imported`` (the automatic prune) treats
    imported AODT results the same way, since they cannot be re-solved, and
    retrack results (#28), which are no solves and would otherwise evict the
    run they were replayed from. The caller saves the scene."""
    from seam_studio.services.aodt_import import BACKEND_NAME as IMPORTED_BACKEND
    from seam_studio.services.sensing_retrack import RETRACK_BACKEND

    exempt_backends = {IMPORTED_BACKEND, RETRACK_BACKEND}

    scope = set(kinds) if kinds is not None else set(RESULT_KINDS)
    removed_ids: list[str] = []
    survivors: list[ResultSetRef] = []
    # Refs are appended chronologically; the last N of a kind are the newest.
    kept_per_kind: dict[str, int] = {}
    freed_bytes = 0
    for ref in reversed(scene.result_sets):
        if (
            ref.kind not in scope
            or ref.label
            or (keep_imported and ref.backend in exempt_backends)
        ):
            survivors.append(ref)
            continue
        seen = kept_per_kind.get(ref.kind, 0)
        if seen < keep_latest:
            kept_per_kind[ref.kind] = seen + 1
            survivors.append(ref)
            continue
        # Older than the keep window -> remove file + ref.
        try:
            file_path = store.asset_path(project_id, ref.uri)
            if file_path.exists():
                freed_bytes += file_path.stat().st_size
                file_path.unlink()
            else:
                logger.warning(
                    "prune: result file already missing for %s: %s",
                    ref.result_id,
                    ref.uri,
                )
        except (OSError, ValueError) as exc:
            # Never let a stray/unreadable path block the ref cleanup.
            logger.warning(
                "prune: could not delete result file for %s (%s): %s",
                ref.result_id,
                ref.uri,
                exc,
            )
        removed_ids.append(ref.result_id)
    survivors.reverse()  # restore chronological order
    scene.result_sets = survivors
    removed_ids.reverse()
    return removed_ids, [ref.result_id for ref in survivors], freed_bytes


def _reject_retrack_source(source: ScenarioResultSet) -> None:
    """400 for a retrack result (#28) as the ensemble source: it carries no
    echoes, background or solvable backend; name the run it replayed."""
    from seam_studio.services.sensing_retrack import RETRACK_BACKEND

    if source.backend != RETRACK_BACKEND:
        return
    origin = (source.metadata.get("retrack") or {}).get("source_result_id", "unknown")
    raise HTTPException(
        status_code=400,
        detail=(
            f"{source.result_id} is a retrack of {origin} (fusion + tracking only, no solve, "
            f"no echoes or background); use {origin} as the ensemble source"
        ),
    )


def _reject_unsolvable_materials(
    backend_name: str,
    scene: Scene,
    library,
    config: SimulationConfig,
    *,
    engine: Optional[str] = None,
    reasons: tuple = ("carrier", "load"),
) -> None:
    """422 before a multi-frame / multi-run Sionna solve whose every frame
    would fail for an ITU band reason: a material undefined at the carrier, or
    at the 3.5 GHz Sionna loads every scene at (services/itu_bands.py). The
    mock backend and alternate engine venvs pass (they keep today's
    behaviour); frame-specific failures are never predicted here."""
    from seam_studio.services.itu_bands import UnsolvableMaterialError, check_sionna_solvable

    try:
        check_sionna_solvable(
            backend_name, scene, library, config.frequency_hz,
            engine=engine, reasons=reasons,
        )
    except UnsolvableMaterialError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post(
    "/projects/{project_id}/simulate/trajectory", response_model=TrajectoryResultSet
)
def simulate_trajectory(
    project_id: str, request: TrajectorySimulateRequest
) -> TrajectoryResultSet:
    from seam_studio.services.trajectory import run_trajectory

    with _solve_guard(project_id, "trajectory"):
        store = get_store()
        scene = load_scene_live(store, project_id)
        library = store.load_materials(project_id)
        config = _resolve_config(
            scene, SimulateRequest(config_id=request.config_id, config=request.config)
        )
        try:
            backend = resolve_backend(config)
        except BackendUnavailableError as exc:
            raise HTTPException(status_code=409, detail=str(exc))

        _reject_unsolvable_materials(
            backend.name, scene, library, config, engine=config.engine
        )
        project_dir = store.resolve(project_id)
        try:
            result = run_trajectory(backend, project_dir, scene, library, config, request)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        return _persist_result(
            project_id, scene, project_dir, "trajectory", backend.name, config.id, result,
            config=config,
        )


@router.get(
    "/projects/{project_id}/results/trajectory", response_model=TrajectoryResultSet
)
def get_trajectory_result(
    project_id: str, result_id: Optional[str] = Query(default=None)
) -> TrajectoryResultSet:
    return TrajectoryResultSet.model_validate(
        _load_result(project_id, "trajectory", result_id)
    )


@router.post(
    "/projects/{project_id}/simulate/playback", response_model=PlaybackResultSet
)
def simulate_playback(
    project_id: str, request: PlaybackBuildRequest
) -> PlaybackResultSet:
    """GT-vs-DT playback pack (issue #3): replay the project's sensor manifest,
    one paths solve + one codebook sweep per selected frame."""
    from seam_studio.services.playback import build_playback
    from seam_studio.services.sensor_store import MANIFEST_REL, load_manifest

    with _solve_guard(project_id, "playback"):
        store = get_store()
        scene = load_scene_live(store, project_id)
        library = store.load_materials(project_id)
        config = _resolve_config(
            scene, SimulateRequest(config_id=request.config_id, config=request.config)
        )
        try:
            backend = resolve_backend(config)
        except BackendUnavailableError as exc:
            raise HTTPException(status_code=409, detail=str(exc))

        _reject_unsolvable_materials(
            backend.name, scene, library, config, engine=config.engine
        )
        project_dir = store.resolve(project_id)
        try:
            manifest = load_manifest(project_dir)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc))
        if manifest is None:
            raise HTTPException(
                status_code=404, detail=f"no sensor data: {MANIFEST_REL} not found"
            )
        try:
            result = build_playback(
                backend, project_dir, scene, library, config, request, manifest,
                tick=solve_ctx.tick,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        return _persist_result(
            project_id, scene, project_dir, "playback", backend.name, config.id,
            result, config=config,
        )


@router.get(
    "/projects/{project_id}/results/playback", response_model=PlaybackResultSet
)
def get_playback_result(
    project_id: str, result_id: Optional[str] = Query(default=None)
) -> PlaybackResultSet:
    return PlaybackResultSet.model_validate(
        _load_result(project_id, "playback", result_id)
    )


def _resolve_sensing_backend(
    config: SimulationConfig,
) -> tuple[RayTracingBackend, list[str]]:
    """Backend for a sensing solve plus warnings to prepend to the result.

    "auto" keeps its "sionna when usable, else mock" meaning: a sionna-rt
    without the RCS module (< 2.2) falls back to the mock with a note instead
    of blocking the solve. An explicit backend without sensing raises
    BackendUnavailableError (the route answers 409)."""
    if config.backend == "auto":
        sionna = get_backend("sionna")
        if sionna.is_available() and sionna.capabilities().get("sensing"):
            return sionna, []
        note = (
            ["sionna-rt has no RCS solver (needs >=2.2); the sensing solve used the mock backend"]
            if sionna.is_available()
            else []
        )
        return get_backend("mock"), note
    backend = resolve_backend(config)
    if not backend.capabilities().get("sensing", False):
        raise BackendUnavailableError(
            "sensing requires sionna-rt>=2.2 (sionna.rt.rcs not found)"
        )
    return backend, []


@router.post(
    "/projects/{project_id}/simulate/sensing", response_model=SensingResultSet
)
def simulate_sensing(
    project_id: str, request: Optional[SensingSimulateRequest] = None
) -> SensingResultSet:
    """Radar (RCS) solve over every actor bound as a sensing target: echo paths
    TX -> target scattering point -> RX with per-path Doppler. Place an RX at
    the TX for monostatic sensing."""
    from seam_studio.services.sensing import SensingRequestError, run_sensing, select_targets

    request = request or SensingSimulateRequest()
    store = get_store()
    scene = load_scene_live(store, project_id)
    library = store.load_materials(project_id)
    config = _resolve_config(
        scene, SimulateRequest(config_id=request.config_id, config=request.config)
    )
    overrides = {
        key: value
        for key, value in (("tx_ids", request.tx_ids), ("rx_ids", request.rx_ids))
        if value is not None
    }
    if overrides:
        config = config.model_copy(update=overrides)
    # Validation stays outside the guard so a 4xx never announces a solve.
    for kind, wanted in (("tx", request.tx_ids), ("rx", request.rx_ids)):
        for device_id in wanted or []:
            if not any(d.id == device_id and d.kind == kind for d in scene.devices):
                raise HTTPException(
                    status_code=400, detail=f"{kind} device not found: {device_id}"
                )
    selected = {
        kind: [
            d
            for d in scene.devices
            if d.kind == kind and (ids is None or d.id in ids)
        ]
        for kind, ids in (("tx", config.tx_ids), ("rx", config.rx_ids))
    }
    if not selected["tx"] or not selected["rx"]:
        raise HTTPException(
            status_code=400,
            detail=(
                "sensing needs at least one tx and one rx device (place an rx at "
                "the tx for monostatic sensing)"
            ),
        )
    try:
        targets = select_targets(scene, request.target_actor_ids)
    except SensingRequestError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    try:
        backend, notes = _resolve_sensing_backend(config)
    except BackendUnavailableError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    project_dir = store.resolve(project_id)

    with _solve_guard(project_id, "sensing"):
        try:
            result = run_sensing(
                backend, project_dir, scene, library, config, request, targets,
                tick=solve_ctx.tick, extra_warnings=notes,
            )
        except BackendUnavailableError as exc:
            raise HTTPException(status_code=409, detail=str(exc))
        return _persist_result(
            project_id, scene, project_dir, "sensing", backend.name, config.id,
            result, config=config,
        )


@router.get(
    "/projects/{project_id}/results/sensing", response_model=SensingResultSet
)
def get_sensing_result(
    project_id: str, result_id: Optional[str] = Query(default=None)
) -> SensingResultSet:
    return SensingResultSet.model_validate(
        _load_result(project_id, "sensing", result_id)
    )


@router.post("/projects/{project_id}/simulate/isac", response_model=ISACResultSet)
def simulate_isac(
    project_id: str, request: Optional[ISACRequest] = None
) -> ISACResultSet:
    """ISAC beam trade-off: per TX, the azimuth (or azimuth x elevation)
    codebook scored for its UEs' rate and its targets' echo SNR from one
    t = 0 echo + comm solve, and the Pd-rate Pareto front of sharing slots
    between the comm and sensing beams. The Monte Carlo budget is checked
    here, before the solve guard (400)."""
    from seam_studio.services.isac import (
        ISACRequestError,
        isac_mc_estimates,
        plan_isac_roles,
        run_isac,
    )
    from seam_studio.services.numerology import resolve_numerology
    from seam_studio.services.sensing import SensingRequestError, select_targets

    request = request or ISACRequest()
    store = get_store()
    scene = load_scene_live(store, project_id)
    library = store.load_materials(project_id)
    config = _resolve_config(
        scene, SimulateRequest(config_id=request.config_id, config=request.config)
    )
    # Validation stays outside the guard so a 4xx never announces a solve.
    if not request.use_device_orientation:
        raise HTTPException(
            status_code=400,
            detail=(
                "ISAC needs fixed-bearing arrays (use_device_orientation=true): "
                "look_at cannot aim one panel at both its UEs and its targets"
            ),
        )
    try:
        plan = plan_isac_roles(
            scene, request.tx_ids, request.ue_rx_ids, request.sensing_rx_ids
        )
        targets = select_targets(scene, request.target_actor_ids)
        if request.waveform is not None:
            resolve_numerology(request.waveform, request.cpi_s)
    except (ISACRequestError, SensingRequestError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    trials = request.detector.monte_carlo_trials
    estimates = isac_mc_estimates(request, len(plan.txs))
    if trials * estimates > MAX_MC_TOTAL_TRIALS:
        raise HTTPException(
            status_code=400,
            detail=(
                f"{trials} Monte Carlo trials x {estimates} Pd estimates ({len(plan.txs)} tx "
                f"x beams x (1 + nonzero slot ratios)) = {trials * estimates} trials; at most "
                f"{MAX_MC_TOTAL_TRIALS}"
            ),
        )
    try:
        backend, notes = _resolve_sensing_backend(config)
    except BackendUnavailableError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    project_dir = store.resolve(project_id)

    with _solve_guard(project_id, "isac"):
        try:
            result = run_isac(
                backend, project_dir, scene, library, config, request, plan, targets,
                tick=solve_ctx.tick, extra_warnings=notes,
            )
        except BackendUnavailableError as exc:
            raise HTTPException(status_code=409, detail=str(exc))
        return _persist_result(
            project_id, scene, project_dir, "isac", backend.name, config.id,
            result, config=config,
        )


@router.get("/projects/{project_id}/results/isac", response_model=ISACResultSet)
def get_isac_result(
    project_id: str, result_id: Optional[str] = Query(default=None)
) -> ISACResultSet:
    return ISACResultSet.model_validate(_load_result(project_id, "isac", result_id))


@router.post(
    "/projects/{project_id}/simulate/sensing-coverage",
    response_model=SensingCoverageResultSet,
)
def simulate_sensing_coverage(
    project_id: str, request: Optional[SensingCoverageRequest] = None
) -> SensingCoverageResultSet:
    """Sensing coverage map: bistatic radar equation of a virtual point target
    over a grid at one height, per TX x sensing-RX link with two-leg LOS, plus
    the links detected and the multistatic fusion feasibility per cell."""
    from seam_studio.services.isac import ISACRequestError, plan_isac_roles
    from seam_studio.services.scene_bounds import compute_scene_bounds
    from seam_studio.services.sensing_coverage import (
        SensingCoverageError,
        coverage_grid,
        run_sensing_coverage,
    )

    request = request or SensingCoverageRequest()
    store = get_store()
    scene = load_scene_live(store, project_id)
    library = store.load_materials(project_id)
    config = _resolve_config(
        scene, SimulateRequest(config_id=request.config_id, config=request.config)
    )
    project_dir = store.resolve(project_id)
    try:
        plan = plan_isac_roles(
            scene, request.tx_ids, None, request.sensing_rx_ids, require_ues=False
        )
        bounds = (
            compute_scene_bounds(project_dir, scene) if request.center_xy is None else None
        )
        grid = coverage_grid(request, bounds)
    except (ISACRequestError, SensingCoverageError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    try:
        backend = resolve_backend(config)
    except BackendUnavailableError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    # Coverage loads the scene for its LOS rays but never sets the carrier, so
    # only a material Sionna cannot load fails it (every cell blocked before).
    _reject_unsolvable_materials(backend.name, scene, library, config, reasons=("load",))

    with _solve_guard(project_id, "sensing_coverage"):
        result = run_sensing_coverage(
            backend, project_dir, scene, library, config, request,
            plan=plan, grid=grid, tick=solve_ctx.tick,
        )
        return _persist_result(
            project_id, scene, project_dir, "sensing_coverage", backend.name,
            config.id, result, config=config,
        )


@router.get(
    "/projects/{project_id}/results/sensing-coverage",
    response_model=SensingCoverageResultSet,
)
def get_sensing_coverage_result(
    project_id: str, result_id: Optional[str] = Query(default=None)
) -> SensingCoverageResultSet:
    return SensingCoverageResultSet.model_validate(
        _load_result(project_id, "sensing_coverage", result_id)
    )


@router.post(
    "/projects/{project_id}/simulate/sensing-background-ensemble",
    response_model=SensingBackgroundEnsembleResultSet,
)
def simulate_sensing_background_ensemble(
    project_id: str, request: BackgroundEnsembleRequest
) -> SensingBackgroundEnsembleResultSet:
    """H0 calibration ensemble (#30): the target-free background of one stored
    scenario frame, re-solved at that frame's node poses per realization
    (realization 0 nominal, later ones with seeded material / node-position /
    CFO perturbations), with the seed that defines every realization's noise
    frames. Solves serially with the source run's backend."""
    from seam_studio.services.sensing_ensemble import (
        EnsembleError,
        prepare_ensemble,
        run_background_ensemble,
    )

    store = get_store()
    scene = load_scene_or_404(store, project_id)
    library = store.load_materials(project_id)
    raw = _load_result(project_id, "scenario", request.source.result_id)
    try:
        source = ScenarioResultSet.model_validate(raw)
    except ValueError:
        raise HTTPException(
            status_code=404,
            detail=f"not a valid scenario result: {request.source.result_id}",
        )
    _reject_retrack_source(source)
    # Validation stays outside the guard so a 4xx never announces a solve.
    try:
        setup = prepare_ensemble(
            scene, request, source,
            scene_hash=_provenance_hashes(scene, None)["scene_hash"],
        )
    except EnsembleError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    try:
        backend = get_backend(source.backend)
        if not backend.is_available():
            raise BackendUnavailableError(
                f"backend {backend.name!r} of {source.result_id} is not available on this machine"
            )
    except (ValueError, BackendUnavailableError) as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    if not backend.capabilities().get("sensing", False):
        raise HTTPException(
            status_code=409,
            detail=f"the background ensemble needs a backend with sensing; {backend.name} has none",
        )
    _reject_unsolvable_materials(backend.name, scene, library, setup.config)
    project_dir = store.resolve(project_id)

    with _solve_guard(project_id, "sensing_background_ensemble"):
        try:
            result = run_background_ensemble(
                backend, project_dir, scene, library, request, source,
                tick=solve_ctx.tick, setup=setup,
            )
        except EnsembleError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except BackendUnavailableError as exc:
            raise HTTPException(status_code=409, detail=str(exc))
        return _persist_result(
            project_id, scene, project_dir, "sensing_background_ensemble", backend.name,
            setup.config.id, result, config=setup.config,
        )


@router.get(
    "/projects/{project_id}/results/sensing-background-ensemble",
    response_model=SensingBackgroundEnsembleResultSet,
)
def get_sensing_background_ensemble_result(
    project_id: str,
    result_id: Optional[str] = Query(default=None),
    summary: bool = Query(default=False),
) -> SensingBackgroundEnsembleResultSet:
    """summary=true: every realization without its background_h0 paths (the
    counts, draws and powers only; a large ensemble is GB of JSON)."""
    raw = _load_result(project_id, "sensing_background_ensemble", result_id)
    if summary:
        for realization in raw.get("realizations") or []:
            if isinstance(realization, dict):
                realization["background_h0"] = None
    return SensingBackgroundEnsembleResultSet.model_validate(raw)


@router.post("/projects/{project_id}/analysis/pd-curve", response_model=PdCurveResult)
def analysis_pd_curve(
    project_id: str, request: Optional[PdCurveRequest] = None
) -> PdCurveResult:
    """Pd vs post-integration SNR per detector model (Swerling 0/1/3,
    square-law), with a Monte Carlo per point when monte_carlo_trials > 0.
    Pure math: no solve, no solve guard, not persisted."""
    from seam_studio.services.detector import DetectorError, pd_curve

    request = request or PdCurveRequest()
    load_scene_or_404(get_store(), project_id)
    try:
        return pd_curve(request)
    except DetectorError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post(
    "/projects/{project_id}/simulate/beamforming", response_model=BeamformingResult
)
def simulate_beamforming(
    project_id: str, request: Optional[BeamformingRequest] = None
) -> BeamformingResult:
    """MIMO beamforming gain (MRT / SVD) over one TX->RX link. Computed on
    demand and returned directly (not stored as a result set)."""
    request = request or BeamformingRequest()
    store = get_store()
    scene = load_scene_live(store, project_id)
    # Explicit ids must resolve (audit M3): silently falling back to the first
    # device returned plausible-but-wrong numbers for a typo. Matches the
    # 400 contract of analyze/channel and simulate/trajectory.
    for wanted, kind in ((request.tx_id, "tx"), (request.rx_id, "rx")):
        if wanted is not None and not any(
            d.id == wanted and d.kind == kind for d in scene.devices
        ):
            raise HTTPException(
                status_code=400, detail=f"{kind} device not found: {wanted}"
            )
    library = store.load_materials(project_id)
    config = _resolve_config(
        scene, SimulateRequest(config_id=request.config_id, config=request.config)
    )
    try:
        backend = resolve_backend(config)
    except BackendUnavailableError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    project_dir = store.resolve(project_id)
    # Validation stays outside the guard so a 400/409 never announces a solve.
    # The guard matters beyond UX here: the backend swaps devices on the shared
    # cached rt_scene, so an unguarded beamforming racing another solve on the
    # same project could silently corrupt both results.
    with _solve_guard(project_id, "beamforming"):
        result = backend.simulate_beamforming(
            project_dir, scene, library, config, request
        )
        availability.note_auto_fallback(result.warnings, config, backend.name)
        # Beamforming is the one solve that does not persist a result set, so
        # the finished event (elsewhere published by _persist_result) is manual.
        from seam_studio.services.events import publish_event

        publish_event(
            project_id,
            {
                "type": "simulation_finished",
                "kind": "beamforming",
                "backend": backend.name,
            },
        )
        return result


@router.post("/projects/{project_id}/simulate/cancel")
def cancel_solve(project_id: str) -> dict:
    """Request cooperative cancellation of the project's running solve.

    Loop-based solves (trajectory, dataset, mesh radio map, scenario, height
    sweeps) stop at their next checkpoint; a single-shot solver call finishes
    its current invocation first.
    """
    solve_ctx.request_cancel(project_id)
    return {"requested": True}


class ResultLabelRequest(StrictModel):
    label: Optional[str] = Field(default=None, max_length=80)


@router.patch("/projects/{project_id}/results/{result_id}/label")
def label_result(
    project_id: str, result_id: str, request: ResultLabelRequest
) -> ResultSetRef:
    """Name a stored run ("before-glass-facade"); labeled runs survive prune.

    Passing label=null clears the name.
    """
    store = get_store()
    label = (request.label or "").strip() or None

    def relabel(scene: Scene) -> ResultSetRef:
        if not any(r.result_id == result_id for r in scene.result_sets):
            raise HTTPException(
                status_code=404, detail=f"unknown result: {result_id}"
            )
        scene.result_sets = [
            r.model_copy(update={"label": label}) if r.result_id == result_id else r
            for r in scene.result_sets
        ]
        return next(r for r in scene.result_sets if r.result_id == result_id)

    return _update_refs(store, project_id, relabel)


class RadioMapSweepRequest(StrictModel):
    """Coverage-vs-altitude: one planar radio map per requested height."""

    heights_m: list[float] = Field(min_length=1, max_length=12)
    # Coverage = fraction of solved cells at or above this metric threshold
    # (same metric the grid config selects); omit to skip the summary.
    threshold_db: Optional[float] = None
    config_id: Optional[str] = None
    config: Optional[SimulationConfig] = None


@router.post("/projects/{project_id}/simulate/radio-map-sweep")
def simulate_radio_map_sweep(
    project_id: str, request: RadioMapSweepRequest
) -> dict:
    """Solve the planar radio map at each height and persist every run
    (auto-labeled "h=<H> m" so the sweep survives pruning). Returns the run
    ids plus a per-height coverage summary for the altitude curve."""
    with _solve_guard(project_id, "radio_map_sweep"):
        store = get_store()
        scene = load_scene_live(store, project_id)
        library = store.load_materials(project_id)
        base = _resolve_config(
            scene, SimulateRequest(config_id=request.config_id, config=request.config)
        )
        try:
            backend = resolve_backend(base)
        except BackendUnavailableError as exc:
            raise HTTPException(status_code=409, detail=str(exc))
        _reject_unsolvable_materials(backend.name, scene, library, base)
        project_dir = store.resolve(project_id)

        runs: list[dict] = []
        coverage: list[dict] = []
        total = len(request.heights_m)
        for i, height in enumerate(request.heights_m):
            solve_ctx.tick(i, total)
            grid = base.radio_map.model_copy(update={"height_m": float(height)})
            config = base.model_copy(update={"radio_map": grid})
            result = backend.simulate_radio_map(project_dir, scene, library, config)
            persisted = _persist_result(
                project_id, scene, project_dir, "radio_map", backend.name,
                config.id, result, config=config, label=f"h={height:g} m",
            )
            runs.append({"height_m": height, "result_id": persisted.result_id})
            frac = None
            if request.threshold_db is not None:
                solved = [
                    v
                    for row in persisted.values
                    for v in row
                    if v is not None
                ]
                if solved:
                    frac = sum(
                        1 for v in solved if v >= request.threshold_db
                    ) / len(solved)
            coverage.append({"height_m": height, "coverage": frac})
        solve_ctx.tick(total, total)
        return {"runs": runs, "coverage": coverage}
