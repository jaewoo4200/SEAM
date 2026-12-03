"""Scene read/write, validation, and project asset serving endpoints."""

import mimetypes

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from seam_studio.api import deps
from seam_studio.services.device_routes import route_pose_problem
from seam_studio.services.events import publish_event
from seam_studio.schemas.scene import Scene, SceneBounds
from seam_studio.schemas.scene_history import SceneHistoryDepth, SceneHistoryStep
from seam_studio.schemas.validation import ValidationReport
from seam_studio.services.project_store import (
    InvalidAssetPathError,
    NothingToStepError,
    ProjectNotFoundError,
    StaleRevisionError,
)
from seam_studio.services.scene_bounds import compute_scene_bounds
from seam_studio.services.scene_history import summarize_change
from seam_studio.services.scene_validator import validate_scene

router = APIRouter(tags=["scene"])

_MEDIA_TYPES = {
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".json": "application/json",
    ".xml": "application/xml",
    ".yaml": "application/yaml",
    ".yml": "application/yaml",
    ".obj": "text/plain",
    ".ply": "application/octet-stream",
}


@router.get("/projects/{project_id}/scene", response_model=Scene)
def get_scene(project_id: str) -> Scene:
    # Live overlay applied so the viewer's Live sync polling follows external
    # (persist=false) /live/state pushes without the scene file changing.
    return deps.load_scene_live(deps.get_store(), project_id)


@router.get("/projects/{project_id}/scene/positions")
def get_scene_positions(project_id: str) -> dict:
    """Positions-only live feed: device/actor poses without the full scene.

    The Live-sync poll only merges positions client-side, but used to download
    the ENTIRE scene (prims, result refs — MBs on a campus) every 2 s to get
    them. This returns just the pose table, with the same live-state overlay
    semantics as GET /scene so external (persist=false) pushes are followed.
    """
    scene = deps.load_scene_live(deps.get_store(), project_id)
    return {
        "devices": [
            {"id": d.id, "position": d.position, "orientation_deg": d.orientation_deg}
            for d in scene.devices
        ],
        "actors": [
            {"id": a.id, "position": a.position, "orientation_deg": a.orientation_deg}
            for a in scene.actors
        ],
    }


@router.get("/projects/{project_id}/scene/bounds", response_model=SceneBounds)
def get_scene_bounds(project_id: str) -> SceneBounds:
    """World-space AABB of the visual scene (devices/actors merged in).

    Lets the UI seed dataset sampling regions, trajectory endpoints, and
    placement defaults from real geometry. 404s when the project has neither
    a visual mesh nor any devices to bound.
    """
    store = deps.get_store()
    scene = deps.load_scene_or_404(store, project_id)
    bounds = compute_scene_bounds(store.resolve(project_id), scene)
    if bounds is None:
        raise HTTPException(
            status_code=404,
            detail="scene has no visual mesh or devices to compute bounds from",
        )
    return bounds


@router.put("/projects/{project_id}/scene", response_model=Scene)
def put_scene(project_id: str, body: Scene) -> Scene:
    store = deps.get_store()
    existing = deps.load_scene_or_404(store, project_id)
    if body.scene_id != existing.scene_id:
        raise HTTPException(
            status_code=400,
            detail=(
                f"scene_id mismatch: project scene is {existing.scene_id!r}, "
                f"body has {body.scene_id!r}"
            ),
        )
    # A routed receiver's position is its route start, its velocity comes from
    # the route and its start orientation matches (services/device_routes.py).
    problem = route_pose_problem(body)
    if problem is not None:
        raise HTTPException(status_code=422, detail=problem[1])
    # Optimistic concurrency: a client that round-trips the scene carries the
    # revision it fetched; a stale write (another tab / external script saved
    # meanwhile) gets 409 instead of silently clobbering the newer state. The
    # store compares under its scene lock. Clients that send no revision
    # (older tools, tests) skip the check.
    try:
        saved = store.save_scene(project_id, body, expected_revision=body.revision)
    except StaleRevisionError as exc:
        raise HTTPException(
            status_code=409, detail=f"{exc} — refresh and retry"
        ) from exc
    publish_event(project_id, {"type": "scene_saved", "revision": saved.revision})
    return saved


@router.get("/projects/{project_id}/scene/history", response_model=SceneHistoryDepth)
def scene_history_depth(project_id: str) -> SceneHistoryDepth:
    """How many undo (``depth``) and redo (``redo_depth``) steps are available.

    Only steps that change authored content count (result references never
    do). The Undo button reads this so it survives operations that reload the
    scene (split, agent segmentation) instead of relying on a client-side
    counter that those reloads reset.
    """
    store = deps.get_store()
    deps.load_scene_or_404(store, project_id)  # 404 for unknown projects
    undo, redo = store.history_depth(project_id)
    return SceneHistoryDepth(depth=undo, redo_depth=redo)


@router.post("/projects/{project_id}/scene/restore", response_model=Scene)
def restore_scene(project_id: str, steps: int = 1) -> Scene:
    """Undo ``steps`` authored edits and return the scene (v0.1.17 shape).

    Same behaviour as ``POST /scene/undo``: result references stay, each
    replaced scene goes onto the redo stack. ``/scene/undo`` also says what
    changed."""
    store = deps.get_store()
    deps.load_scene_or_404(store, project_id)  # 404 for unknown projects
    try:
        scene = store.restore_scene(project_id, steps=steps)
    except NothingToStepError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    store.append_provenance(
        project_id, {"type": "scene_restore", "steps": steps}
    )
    publish_event(project_id, {"type": "scene_saved", "revision": scene.revision})
    return scene


def _history_step(project_id: str, direction: str) -> SceneHistoryStep:
    store = deps.get_store()
    deps.load_scene_or_404(store, project_id)  # 404 for unknown projects
    step = store.undo_scene if direction == "undo" else store.redo_scene
    try:
        before, after = step(project_id)
    except NothingToStepError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    change = summarize_change(before, after)
    store.append_provenance(
        project_id,
        {"type": f"scene_{direction}", "change": change.model_dump(mode="json")},
    )
    publish_event(project_id, {"type": "scene_saved", "revision": after.revision})
    undo_depth, redo_depth = store.history_depth(project_id)
    return SceneHistoryStep(
        scene=after, change=change, undo_depth=undo_depth, redo_depth=redo_depth
    )


@router.post("/projects/{project_id}/scene/undo", response_model=SceneHistoryStep)
def undo_scene(project_id: str) -> SceneHistoryStep:
    """Undo the newest authored edit; 404 when nothing is left to undo.

    Result references stay as they are; the replaced scene goes onto the redo
    stack. ``change`` lists the authored difference (before -> after)."""
    return _history_step(project_id, "undo")


@router.post("/projects/{project_id}/scene/redo", response_model=SceneHistoryStep)
def redo_scene(project_id: str) -> SceneHistoryStep:
    """Redo the newest undone edit; 404 when nothing is left to redo. A new
    authored edit clears the redo stack; solves do not."""
    return _history_step(project_id, "redo")


@router.post("/projects/{project_id}/scene/validate", response_model=ValidationReport)
def validate_project_scene(project_id: str) -> ValidationReport:
    store = deps.get_store()
    scene = deps.load_scene_or_404(store, project_id)
    project_dir = store.resolve(project_id)
    library = store.load_materials(project_id)
    return validate_scene(scene, library, project_dir=project_dir)


# HEAD is registered explicitly (FastAPI does not derive it from GET): the
# viewer probes the GLB's Last-Modified/ETag this way to key its mesh cache,
# so a rewritten scene.glb re-fetches without re-downloading on every edit.
@router.head("/projects/{project_id}/assets/{asset_path:path}", include_in_schema=False)
@router.get("/projects/{project_id}/assets/{asset_path:path}")
def get_asset(project_id: str, asset_path: str) -> FileResponse:
    store = deps.get_store()
    try:
        path = store.asset_path(project_id, asset_path)
    except ProjectNotFoundError:
        raise HTTPException(
            status_code=404, detail=f"project not found: {project_id}"
        )
    except InvalidAssetPathError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if not path.is_file():
        raise HTTPException(
            status_code=404, detail=f"asset not found: {asset_path}"
        )
    media_type = (
        _MEDIA_TYPES.get(path.suffix.lower())
        or mimetypes.guess_type(path.name)[0]
        or "application/octet-stream"
    )
    return FileResponse(path, media_type=media_type)
