"""Read-only communication-ray previews for previously saved motion results."""

from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field
import logging
import os
from pathlib import Path
import shutil
from tempfile import mkdtemp
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException
from pydantic import Field

from seam_studio.api.deps import get_store, load_scene_live
from seam_studio.api.simulate import _load_result, _readout_guard
from seam_studio.schemas.actors import ActorState, ScenarioResultSet
from seam_studio.schemas.common import StrictModel
from seam_studio.schemas.results import PathResultSet, RayPath, TrajectoryResultSet
from seam_studio.schemas.simulation import SimulationConfig
from seam_studio.services import solve_ctx
from seam_studio.services.project_store import HISTORY_DIRNAME, RECOVERY_DIRNAME, REDO_DIRNAME
from seam_studio.services.rf_compiler import SCENE_XML_REL
from seam_studio.services.scenario import _solve_frame_paths
from seam_studio.services.simulation_backends import BackendUnavailableError, resolve_backend
from seam_studio.services.simulation_backends.sionna_backend import _SCENE_CACHE

logger = logging.getLogger(__name__)
router = APIRouter(tags=["simulate"])


class FrameRaysRequest(StrictModel):
    # None (absent) = every completed path, like a solve without the limit;
    # the GUI sends it only when the user set a returned-path limit.
    max_returned_paths_per_tx: Optional[int] = Field(default=None, ge=1)


class FrameRaysResponse(StrictModel):
    paths: list[list[RayPath]]
    warnings: list[str]


@dataclass
class _Frame:
    time: float
    positions: dict[str, list[float]] = field(default_factory=dict)
    actors: list[ActorState] = field(default_factory=list)
    samples: list[tuple[int, Optional[str]]] = field(default_factory=list)
    archived: Optional[list[RayPath]] = field(default_factory=list)
    tx_ids: Optional[list[str]] = None
    rx_ids: Optional[list[str]] = None
    orientations: dict[str, list[float]] = field(default_factory=dict)
    velocities: dict[str, list[float]] = field(default_factory=dict)


def _frames(kind, raw):
    if kind == "scenario":
        rows = ScenarioResultSet.model_validate(raw).frames
        return [
            _Frame(
                time=row.time_s,
                positions={device.id: device.position for device in row.device_states},
                orientations={d.id: d.orientation_deg for d in row.device_states if d.orientation_deg is not None},
                velocities={d.id: d.velocity_m_s for d in row.device_states if d.velocity_m_s is not None},
                actors=row.actor_states,
                samples=[(i, None)],
                archived=row.paths,
                tx_ids=sorted({link.tx_id for link in row.links}) or None,
                rx_ids=sorted({link.rx_id for link in row.links}) or None,
            )
            for i, row in enumerate(rows)
        ], len(rows)
    rows = TrajectoryResultSet.model_validate(raw).samples
    by_time = {}
    for i, row in enumerate(rows):
        frame = by_time.setdefault(row.time_s, _Frame(row.time_s))
        frame.positions[row.ue_id] = row.position
        if row.orientation_deg is not None:
            frame.orientations[row.ue_id] = row.orientation_deg
        frame.samples.append((i, row.ue_id))
        if row.paths is None:
            frame.archived = None
        elif frame.archived is not None:
            frame.archived.extend(row.paths)
    frames = sorted(by_time.values(), key=lambda frame: frame.time)
    for frame in frames:
        frame.rx_ids = list(frame.positions)
    return frames, len(rows)


def _velocities(before, after, dt):
    if dt <= 0:
        return {}
    return {
        key: [(b - a) / dt for a, b in zip(pos, after[key])]
        for key, pos in before.items() if key in after
    }


# A solve reads the RF projection and the visual assets; only a (re)compile
# writes, and only into rf/ and mapping/. Those two are copied into a scratch
# project; the rest is shared by link, except folders no solve reads.
_COMPILE_OUTPUTS = ("rf", "mapping")
_NOT_READ_BY_SOLVES = ("results", HISTORY_DIRNAME, REDO_DIRNAME, RECOVERY_DIRNAME,
                       "ai", "export")
# A scene save takes only the scene lock, so it can run during the copy; its
# atomic write's temporary file may be renamed away between listing and link.
_IN_FLIGHT_WRITE = "*.tmp"
# The backend's "recompiled" note then describes the temporary copy.
SCRATCH_COMPILE_NOTE = (
    "The project's RF projection is out of date; these rays were compiled in a "
    "temporary copy, and the project itself is recompiled on its next solve."
)


def _link_or_copy(src, dst):
    """Share ``src`` at ``dst`` without privilege: a hard link (same volume),
    else a symbolic link (POSIX; Windows needs a privilege for it), else a copy.
    Removing either link later never touches the project's file."""
    try:
        os.link(src, dst)
        return dst
    except OSError:
        pass
    try:
        os.symlink(src, dst)
        return dst
    except OSError:
        return shutil.copy2(src, dst)


@contextmanager
def _preview_workspace(project_dir):
    """A scratch copy of ``project_dir`` for a solve that must compile without
    touching the real project. Removed on exit, also when the solve fails."""
    dest = Path(mkdtemp(prefix="seam-frame-rays-"))
    try:
        skip_in_flight = shutil.ignore_patterns(_IN_FLIGHT_WRITE)
        for item in project_dir.iterdir():
            if item.name in _NOT_READ_BY_SOLVES or item.match(_IN_FLIGHT_WRITE):
                continue
            target = dest / item.name
            if item.is_dir():
                copy = shutil.copy2 if item.name in _COMPILE_OUTPUTS else _link_or_copy
                shutil.copytree(item, target, copy_function=copy, ignore=skip_in_flight)
            elif item.name not in _COMPILE_OUTPUTS:
                _link_or_copy(item, target)
        yield dest
    finally:
        _SCENE_CACHE.pop(str(dest / SCENE_XML_REL), None)
        shutil.rmtree(dest, ignore_errors=True)
        if dest.exists():
            logger.warning("frame-rays scratch project %s could not be removed", dest)


def _solve_dir(resources, project_dir, scene, library):
    """The real project when its RF projection is current (the solve then only
    reads it), else a scratch copy where the solve may recompile."""
    from seam_studio.services.rf_compiler import projection_stale_reason

    if (project_dir / SCENE_XML_REL).is_file() and projection_stale_reason(
        project_dir, scene, library
    ) is None:
        return project_dir
    return resources.enter_context(_preview_workspace(project_dir))


@router.post("/projects/{project_id}/results/{kind}/{result_id}/frame-rays",
             response_model=FrameRaysResponse)
def frame_rays(project_id: str, kind: Literal["scenario", "trajectory"],
               result_id: str, request: FrameRaysRequest) -> FrameRaysResponse:
    raw = _load_result(project_id, kind, result_id)
    frames, count = _frames(kind, raw)
    limit = request.max_returned_paths_per_tx
    output = [[] for _ in range(count)]
    warnings = {}
    with _readout_guard(project_id, "frame_rays", raw["backend"]), ExitStack() as resources:
        backend = None
        for i, frame in enumerate(frames):
            solve_ctx.tick(i, len(frames))
            if frame.archived is not None:
                archived = PathResultSet(result_id=result_id, backend=raw["backend"],
                                         simulation_config_id=raw["simulation_config_id"],
                                         paths=frame.archived)
                rays = archived.limited_per_tx(limit).paths
            else:
                if backend is None:
                    store = get_store()
                    scene = load_scene_live(store, project_id)
                    library = store.load_materials(project_id)
                    snapshot = raw.get("metadata", {}).get("config_snapshot")
                    if snapshot:
                        config = SimulationConfig.model_validate(snapshot)
                    else:
                        config = next((c for c in scene.simulation_configs
                                       if c.id == raw["simulation_config_id"]), SimulationConfig())
                        warnings["The saved result has no solver settings. Using the current project settings."] = None
                    # The stored max_num_paths_per_src is the candidate budget
                    # the run solved with; re-solving with it keeps its rays
                    # and its GPU memory bound.
                    if raw["backend"] in ("sionna", "mock"):
                        config = config.model_copy(update={"backend": raw["backend"]})
                    try:
                        backend = resolve_backend(config)
                    except BackendUnavailableError as exc:
                        raise HTTPException(409, str(exc)) from exc
                    project_dir = store.resolve(project_id)
                    if backend.name == "sionna":
                        solve_dir = _solve_dir(resources, project_dir, scene, library)
                        if solve_dir != project_dir:
                            warnings[SCRATCH_COMPILE_NOTE] = None
                        project_dir = solve_dir
                    warnings["Reconstructed rays use recorded positions with the current geometry, materials and device settings."] = None
                    if kind == "trajectory" and any(row.positions.keys() - row.orientations.keys() for row in frames):
                        warnings["Where the trajectory omits antenna orientation, the preview uses the current device orientation."] = None
                # Estimate velocities from the recorded positions, including
                # the backward difference at the last frame.
                j = i + 1 if i + 1 < len(frames) else i
                prev, following = frames[max(j - 1, 0)], frames[j]
                dt = following.time - prev.time
                velocity = _velocities(prev.positions, following.positions, dt)
                velocity.update(frame.velocities)
                step_config = config.model_copy(update={
                    "rx_ids": frame.rx_ids if frame.rx_ids is not None else config.rx_ids,
                    "tx_ids": frame.tx_ids if frame.tx_ids is not None else config.tx_ids,
                })
                if kind == "scenario":
                    actor_velocity = _velocities(
                        {a.id: a.position for a in prev.actors},
                        {a.id: a.position for a in following.actors}, dt
                    )
                    result = _solve_frame_paths(
                        backend, project_dir, scene, library, step_config, frame.actors,
                        frame.positions, actor_velocity, velocity, frame.orientations,
                    )
                else:
                    step_scene = scene.model_copy(deep=True)
                    for uid, position in frame.positions.items():
                        device = step_scene.device_by_id(uid)
                        if device is None or device.kind != "rx":
                            raise HTTPException(409, f"Recorded receiver {uid!r} is missing from the current scene.")
                        device.position = position
                        if uid in frame.orientations:
                            device.orientation_deg = frame.orientations[uid]
                        device.velocity_m_s = velocity.get(uid, [0.0, 0.0, 0.0])
                    result = backend.simulate_paths(project_dir, step_scene, library, step_config)
                for warning in result.warnings:
                    if "backend failed:" in warning or "engine worker failed" in warning:
                        raise HTTPException(409, warning)
                    warnings[warning] = None
                rays = result.frame_rays(limit)
            for index, rx_id in frame.samples:
                output[index] = rays if rx_id is None else [p for p in rays if p.rx_id == rx_id]
        solve_ctx.tick(len(frames), len(frames))
    return FrameRaysResponse(paths=output, warnings=list(warnings))
