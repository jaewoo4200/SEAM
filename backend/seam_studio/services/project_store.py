"""Project folder persistence.

A SEAM project is a plain folder that contains at minimum a canonical scene
file. Layout (HANDOFF.md section 4):

    <project>/
      scene.seam.json            canonical unified scene (source of truth)
      visual/                    GLB + textures (visual projection source)
      rf/materials.yaml          project RF material library
      rf/meshes/                 compiled RF submeshes (generated)
      rf/generated_scene.xml     compiled Sionna/Mitsuba projection (generated)
      mapping/                   prim id <-> mesh/face-group maps (generated)
      ai/suggestions.jsonl       AI suggestion + decision provenance log
      results/                   normalized simulation results
      provenance.json            project-level event log

Dual format (SionnaTwin -> SEAM rename):
    NEW projects are created as ``<id>.seam`` folders holding ``scene.seam.json``.
    LEGACY projects named ``<id>.sionnatwin`` holding ``scene.sionnatwin.json``
    keep loading forever - they are discovered alongside new ones, and saving
    a legacy project writes back to its original ``scene.sionnatwin.json``
    (never silently migrated). Discovery globs both suffixes; on an id
    collision (both ``<id>.seam`` and ``<id>.sionnatwin`` in one root) the
    ``.seam`` folder wins and a warning is logged.

All writes are atomic (tmp file + os.replace) so a crash never corrupts the
canonical scene.
"""

import json
import logging
import os
import re
import threading
import uuid
import warnings
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Iterator, Optional, TypeVar

import yaml
from pydantic import ValidationError as PydanticValidationError

from seam_studio.core.config import APP_VERSION, get_settings
from seam_studio.core.paths import DEFAULT_RF_MATERIALS_FILE
from seam_studio.schemas.materials import RFMaterialLibrary
from seam_studio.schemas.projects import ProjectInfo
from seam_studio.schemas.scene import Scene
from seam_studio.services.history_ring import HISTORY_KEEP  # noqa: F401 (re-export)
from seam_studio.services.history_ring import NothingToStepError, StaleRevisionError
from seam_studio.services.history_ring import ScaffoldRule as _ScaffoldRule
from seam_studio.services.history_ring import clear_snapshots as _clear_snapshots
from seam_studio.services.history_ring import effective_depth as _effective_depth
from seam_studio.services.history_ring import next_target as _next_target
from seam_studio.services.history_ring import push_snapshot as _push_snapshot
from seam_studio.services.history_ring import read_on_disk as _read_on_disk
from seam_studio.services.history_ring import redo_is_current as _redo_is_current
from seam_studio.services.history_ring import scene_lock as _scene_lock
from seam_studio.services.history_ring import snapshots as _snapshots
from seam_studio.services.history_ring import write_redo_marker as _write_redo_marker
from seam_studio.services.scene_history import (
    authored_digest,
    same_authored,
    with_authored_from,
)

# New (SEAM) format, written for all newly created projects.
SCENE_FILENAME = "scene.seam.json"
PROJECT_SUFFIX = ".seam"

# Legacy (SionnaTwin) format, still discovered and saved back in place.
LEGACY_SCENE_FILENAME = "scene.sionnatwin.json"
LEGACY_PROJECT_SUFFIX = ".sionnatwin"

# Bounded scene-edit history (undo ring + corrupt-scene recovery source) and
# its sibling redo stack, same layout and bound (services/history_ring.py).
HISTORY_DIRNAME = "history"
REDO_DIRNAME = "redo"
# Copy of the last scene the server wrote, refreshed on EVERY save (result-ref
# writes included); the first source ``load_scene`` recovers a corrupt scene
# file from. Kept apart from the undo ring, which only holds authored edits.
RECOVERY_DIRNAME = "recovery"
RECOVERY_FILENAME = "scene.last-good.json"

_logger = logging.getLogger(__name__)

_T = TypeVar("_T")

# Every scene filename we recognize, in preference order (new wins).
SCENE_FILENAMES = (SCENE_FILENAME, LEGACY_SCENE_FILENAME)
# Every project-folder suffix we recognize, longest/newest first.
PROJECT_SUFFIXES = (PROJECT_SUFFIX, LEGACY_PROJECT_SUFFIX)


class ProjectNotFoundError(KeyError):
    def __init__(self, project_id: str):
        super().__init__(project_id)
        self.project_id = project_id

    def __str__(self) -> str:
        return f"project not found: {self.project_id}"


class InvalidAssetPathError(ValueError):
    pass


def _utcnow() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_provenance(prov_file: Path, raw: bytes) -> dict:
    """The provenance log in ``raw``; an unreadable one (bad JSON, not UTF-8,
    wrong shape) is moved aside to ``provenance.corrupt-<UTC stamp>.json``
    (never overwritten) and a fresh log starts with a ``provenance_recovered``
    event naming the backup. A UTF-8 BOM (Notepad) is accepted."""
    try:
        data = json.loads(raw.decode("utf-8-sig"))
        if not isinstance(data, dict):
            raise ValueError(f"top level is {type(data).__name__}, not an object")
        if not isinstance(data.setdefault("events", []), list):
            raise ValueError("'events' is not a list")
        return data
    except ValueError as exc:  # JSONDecodeError / UnicodeDecodeError are ValueErrors
        reason = str(exc)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup = prov_file.with_name(f"provenance.corrupt-{stamp}.json")
    n = 1
    while backup.exists():
        backup = prov_file.with_name(f"provenance.corrupt-{stamp}-{n}.json")
        n += 1
    try:
        os.replace(prov_file, backup)
        backup_name: Optional[str] = backup.name
    except OSError as exc:  # a recovery problem must not fail the solve
        backup_name = None
        reason = f"{reason}; backup failed: {exc}"
    _logger.warning(
        "provenance.json of %s could not be parsed (%s); kept as %s and restarted",
        prov_file.parent, reason, backup_name,
    )
    now = _utcnow()
    return {
        "created_at": now,
        "events": [
            {
                "timestamp": now,
                "type": "provenance_recovered",
                "corrupt_backup": backup_name,
                "reason": reason,
            }
        ],
    }


# Per-project append lock, keyed on the resolved project dir. Serializes the
# read-modify-write of provenance.json (and appends to jsonl logs) so that
# concurrent writers - FastAPI sync endpoints run in a threadpool - never lose
# events to a lost update. Kept deliberately SEPARATE from
# material_segmentation.project_write_lock (which is non-reentrant and held by
# GLB-mutating API routes): acquiring this one inside the store can never
# deadlock a caller already holding that other lock. The whole fix lives here
# so all call sites are covered without touching the API routes.
_append_locks: dict[str, threading.Lock] = {}
_append_locks_guard = threading.Lock()


def _append_lock(project_dir: Path) -> threading.Lock:
    key = str(project_dir.resolve())
    with _append_locks_guard:
        lock = _append_locks.get(key)
        if lock is None:
            lock = threading.Lock()
            _append_locks[key] = lock
        return lock


def _atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Unique tmp suffix (pid + thread id + uuid) so two concurrent atomic
    # writers to the same target never share - and clobber - one tmp file.
    tmp = path.with_suffix(
        f"{path.suffix}.{os.getpid()}.{threading.get_ident()}.{uuid.uuid4().hex}.tmp"
    )
    try:
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def load_default_library() -> RFMaterialLibrary:
    raw = yaml.safe_load(DEFAULT_RF_MATERIALS_FILE.read_text(encoding="utf-8"))
    return RFMaterialLibrary.model_validate(raw)


def project_id_from_dir(path: Path) -> str:
    name = path.name
    for suffix in PROJECT_SUFFIXES:
        if name.endswith(suffix):
            return name[: -len(suffix)]
    return name


def _first_error(exc: PydanticValidationError) -> str:
    """``loc: msg`` of a validation error's first entry, for the fallback log."""
    errors = exc.errors()
    if not errors:
        return str(exc)
    first = errors[0]
    loc = ".".join(str(part) for part in first.get("loc", ()))
    msg = first.get("msg", "")
    return f"{loc}: {msg}" if loc else msg


def scene_file_in(project_dir: Path) -> Optional[Path]:
    """Return the canonical scene file inside ``project_dir``.

    Prefers the new ``scene.seam.json`` and falls back to the legacy
    ``scene.sionnatwin.json``. Returns ``None`` when the folder is not a
    project (no recognized scene file present).
    """
    for name in SCENE_FILENAMES:
        candidate = project_dir / name
        if candidate.is_file():
            return candidate
    return None


def slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9_\-]+", "_", name.strip().lower()).strip("_")
    return slug or "project"


class ProjectStore:
    def __init__(self, roots: Optional[list[Path]] = None):
        if roots is None:
            roots = [Path(r) for r in get_settings().project_roots]
        self.roots = [Path(r) for r in roots]

    # ------------------------------------------------------------------ scan

    def _iter_project_dirs(self) -> Iterator[Path]:
        for root in self.roots:
            if not root.is_dir():
                continue
            # A root may itself be a project folder (new or legacy layout).
            if scene_file_in(root) is not None:
                yield root
                continue
            # Discover child project folders. Both ``.seam`` and
            # ``.sionnatwin`` are recognized; iteration is sorted for a
            # stable order, and on an id collision within this root the
            # ``.seam`` folder wins (a warning is emitted).
            best: dict[str, Path] = {}
            order: list[str] = []
            for child in sorted(root.iterdir()):
                if not child.is_dir() or scene_file_in(child) is None:
                    continue
                pid = project_id_from_dir(child)
                existing = best.get(pid)
                if existing is None:
                    best[pid] = child
                    order.append(pid)
                    continue
                # Collision: keep the ``.seam`` folder, warn about the other.
                # ``sorted`` yields ".seam" before ".sionnatwin" for a shared
                # stem, so ``existing`` is already the preferred one; but guard
                # explicitly rather than rely on lexical order.
                if child.name.endswith(PROJECT_SUFFIX) and not existing.name.endswith(
                    PROJECT_SUFFIX
                ):
                    best[pid] = child
                warnings.warn(
                    f"project id {pid!r} exists as both {existing.name!r} and "
                    f"{child.name!r} in {root}; preferring the .seam folder",
                    stacklevel=2,
                )
            for pid in order:
                yield best[pid]

    def resolve(self, project_id: str) -> Path:
        for d in self._iter_project_dirs():
            if project_id_from_dir(d) == project_id:
                return d
        raise ProjectNotFoundError(project_id)

    def info(self, project_dir: Path) -> ProjectInfo:
        scene_file = scene_file_in(project_dir) or (project_dir / SCENE_FILENAME)
        scene_id = None
        name = project_id_from_dir(project_dir)
        try:
            raw = json.loads(scene_file.read_text(encoding="utf-8"))
            scene_id = raw.get("scene_id")
            name = raw.get("name") or name
        except (OSError, json.JSONDecodeError):
            pass
        stat = scene_file.stat()
        return ProjectInfo(
            project_id=project_id_from_dir(project_dir),
            name=name,
            path=str(project_dir.resolve()),
            scene_id=scene_id,
            created_at=datetime.fromtimestamp(stat.st_ctime, timezone.utc).isoformat(),
            modified_at=datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(),
        )

    def list_projects(self) -> list[ProjectInfo]:
        out: list[ProjectInfo] = []
        seen: set[str] = set()
        for d in self._iter_project_dirs():
            pid = project_id_from_dir(d)
            if pid in seen:  # first root wins on id collision
                continue
            seen.add(pid)
            out.append(self.info(d))
        return out

    # ---------------------------------------------------------------- create

    def create_project(
        self,
        name: str,
        project_id: Optional[str] = None,
        root: Optional[Path] = None,
    ) -> ProjectInfo:
        pid = project_id or slugify(name)
        try:
            self.resolve(pid)
            raise ValueError(f"project already exists: {pid}")
        except ProjectNotFoundError:
            pass
        base = Path(root) if root else self.roots[0]
        project_dir = base / f"{pid}{PROJECT_SUFFIX}"
        for sub in ("visual", "rf/meshes", "mapping", "ai", "results"):
            (project_dir / sub).mkdir(parents=True, exist_ok=True)

        scene = Scene(scene_id=pid, name=name)
        _atomic_write_text(
            project_dir / SCENE_FILENAME, scene.model_dump_json(indent=2)
        )
        self.save_materials_to_dir(project_dir, load_default_library())
        _atomic_write_text(
            project_dir / "provenance.json",
            json.dumps(
                {
                    "created_at": _utcnow(),
                    "created_by": f"seam-studio/{APP_VERSION}",
                    "events": [],
                },
                indent=2,
            ),
        )
        return self.info(project_dir)

    # ------------------------------------------------------------ scene I/O

    def _history_dir(self, project_dir: Path) -> Path:
        return project_dir / HISTORY_DIRNAME

    def _redo_dir(self, project_dir: Path) -> Path:
        return project_dir / REDO_DIRNAME

    def _recovery_file(self, project_dir: Path) -> Path:
        return project_dir / RECOVERY_DIRNAME / RECOVERY_FILENAME

    def _rotate_history(self, project_dir: Path, scene_file: Path) -> None:
        """Copy the CURRENT on-disk scene into history/ before it is replaced.

        Bounded ring (HISTORY_KEEP): scene edits are frequent and campus scenes
        are a few MB, so the ceiling stays tens of MB per project."""
        _push_snapshot(self._history_dir(project_dir), scene_file)

    def history_snapshots(self, project_id: str) -> list[Path]:
        """Newest-first history snapshots for a project (may be empty)."""
        return _snapshots(self._history_dir(self.resolve(project_id)))

    def redo_snapshots(self, project_id: str) -> list[Path]:
        """Newest-first redo snapshots for a project (may be empty)."""
        return _snapshots(self._redo_dir(self.resolve(project_id)))

    def _hidden_scaffold(self, project_dir: Path) -> "_ScaffoldRule":
        """Rule for the empty scaffold of a template / imported project.

        ``create_project`` writes an empty scene (revision None) and the
        template or importer then saves its content; v0.1.17 recorded that
        scaffold as the oldest undo snapshot, although the user never saw it.
        It is no undo target when provenance says the project was generated.
        A blank project keeps it: there the empty scene is what the user saw.
        Any empty scene the user reaches by deleting is saved through
        ``save_scene`` and so has a revision, which this rule never matches."""
        return _ScaffoldRule(project_dir / "provenance.json")

    def history_depth(self, project_id: str) -> tuple[int, int]:
        """(undo, redo) steps that change authored content."""
        project_dir = self.resolve(project_id)
        current = authored_digest(self.load_scene(project_id))
        undo = _effective_depth(
            _snapshots(self._history_dir(project_dir)),
            current,
            self._hidden_scaffold(project_dir),
        )
        redo_dir = self._redo_dir(project_dir)
        redo = (
            _effective_depth(_snapshots(redo_dir), current, _ScaffoldRule(None))
            if _redo_is_current(redo_dir, current)
            else 0
        )
        return undo, redo

    def undo_scene(self, project_id: str) -> tuple[Scene, Scene]:
        """Undo one authored edit; returns (scene before, scene after).

        Restores the authored fields of the newest history snapshot that
        differs from the current scene (``scene_history.NON_AUTHORED_FIELDS``
        such as the result references stay as they are now), pushes the
        replaced scene onto the redo stack and writes revision current + 1.
        Snapshots equal in authored content are dropped on the way. Raises
        NothingToStepError when no such snapshot is left."""
        project_dir = self.resolve(project_id)
        return self._step(
            project_id,
            source=self._history_dir(project_dir),
            sink=self._redo_dir(project_dir),
            rule=self._hidden_scaffold(project_dir),
            what="undo",
        )

    def redo_scene(self, project_id: str) -> tuple[Scene, Scene]:
        """Redo the newest undone edit; the mirror image of ``undo_scene``.

        The redo stack is dropped (NothingToStepError) when the scene's
        authored content is no longer the one the last undo / redo wrote,
        e.g. after an edit by v0.1.17, which does not clear redo/."""
        project_dir = self.resolve(project_id)
        redo_dir = self._redo_dir(project_dir)
        with _scene_lock(project_dir):
            if not _redo_is_current(redo_dir, authored_digest(self.load_scene(project_id))):
                _clear_snapshots(redo_dir)
        return self._step(
            project_id,
            source=self._redo_dir(project_dir),
            sink=self._history_dir(project_dir),
            rule=_ScaffoldRule(None),
            what="redo",
        )

    def _step(
        self, project_id: str, *, source: Path, sink: Path, rule: "_ScaffoldRule", what: str
    ) -> tuple[Scene, Scene]:
        project_dir = self.resolve(project_id)
        with _scene_lock(project_dir):
            current = self.load_scene(project_id)
            snapshot, target = _next_target(
                _snapshots(source), authored_digest(current), rule
            )
            if snapshot is None or target is None:
                raise NothingToStepError(f"nothing to {what}")
            scene_file = scene_file_in(project_dir) or (project_dir / SCENE_FILENAME)
            _push_snapshot(sink, scene_file)
            snapshot.unlink(missing_ok=True)
            restored = with_authored_from(target, current)
            saved = self._write_scene(project_id, restored, record_history=False)
            _write_redo_marker(self._redo_dir(project_dir), authored_digest(saved))
        return current, saved

    def restore_scene(self, project_id: str, steps: int = 1) -> Scene:
        """Undo ``steps`` authored edits (the v0.1.17 restore route).

        Each step is one ``undo_scene``, so every replaced scene can be redone.
        Raises NothingToStepError (a FileNotFoundError) before changing
        anything when fewer steps are available."""
        available, _redo = self.history_depth(project_id)
        if steps < 1 or steps > available:
            raise NothingToStepError(
                f"nothing to undo {steps} step(s) back ({available} available)"
            )
        for _ in range(steps):
            self.undo_scene(project_id)
        return self.load_scene(project_id)

    def load_scene(self, project_id: str) -> Scene:
        project_dir = self.resolve(project_id)
        scene_file = scene_file_in(project_dir)
        if scene_file is None:  # resolve() guaranteed a scene file exists
            scene_file = project_dir / SCENE_FILENAME
        raw = scene_file.read_text(encoding="utf-8")
        try:
            return Scene.model_validate_json(raw)
        except PydanticValidationError as exc:
            # A corrupt / hand-edited / schema-drifted scene.json used to make
            # the whole project permanently unopenable (every endpoint 500s).
            # Fall back to the last scene written (recovery copy), then to the
            # newest loadable history snapshot.
            recovery = self._recovery_file(project_dir)
            sources = ([recovery] if recovery.is_file() else []) + self.history_snapshots(
                project_id
            )
            for snapshot in sources:
                try:
                    scene = Scene.model_validate_json(
                        snapshot.read_text(encoding="utf-8")
                    )
                except PydanticValidationError:
                    continue
                _logger.warning(
                    "scene.json for %s failed validation (%s); recovered from %s",
                    project_id,
                    _first_error(exc),
                    snapshot.name,
                )
                return scene
            raise

    def save_scene(
        self,
        project_id: str,
        scene: Scene,
        *,
        clear_live_overlay: bool = True,
        record_history: bool = True,
        expected_revision: Optional[int] = None,
    ) -> Scene:
        """Write ``scene`` as the project's current scene.

        ``record_history`` False is for writes that are no undo step: result
        reference writes and the first save of a new project. Even when True,
        an undo snapshot is recorded (and the redo stack cleared) only when the
        authored content changes (``scene_history.authored_view``). The stored
        revision is ``max(on-disk, scene.revision) + 1`` so it only grows.
        ``expected_revision`` (the revision a client loaded) raises
        StaleRevisionError when the file on disk moved on meanwhile."""
        project_dir = self.resolve(project_id)
        with _scene_lock(project_dir):
            return self._write_scene(
                project_id,
                scene,
                clear_live_overlay=clear_live_overlay,
                record_history=record_history,
                expected_revision=expected_revision,
            )

    def update_result_sets(
        self, project_id: str, change: Callable[[Scene], _T]
    ) -> tuple[Scene, _T]:
        """Read-modify-write of the scene's result references, atomically.

        Loads the scene from disk, lets ``change`` edit ``scene.result_sets``
        in place and saves it, all under the scene lock, so a PUT or an undo
        can never land between the read and the write and be overwritten.
        No undo step; the live overlay is kept. Returns (saved scene, the
        value ``change`` returned). Raises ValueError when ``change`` touched
        authored content (a programming error: use ``save_scene``)."""
        project_dir = self.resolve(project_id)
        with _scene_lock(project_dir):
            scene = self.load_scene(project_id)
            before = authored_digest(scene)
            value = change(scene)
            if authored_digest(scene) != before:
                raise ValueError("update_result_sets may change result_sets only")
            saved = self._write_scene(
                project_id, scene, clear_live_overlay=False, record_history=False
            )
        return saved, value

    def _write_scene(
        self,
        project_id: str,
        scene: Scene,
        *,
        clear_live_overlay: bool = True,
        record_history: bool,
        expected_revision: Optional[int] = None,
    ) -> Scene:
        project_dir = self.resolve(project_id)
        # Write back to whichever scene file the project already has; a legacy
        # project keeps its scene.sionnatwin.json (never silently migrated).
        scene_file = scene_file_in(project_dir) or (project_dir / SCENE_FILENAME)
        on_disk, disk_revision = _read_on_disk(scene_file)
        if (
            expected_revision is not None
            and disk_revision is not None
            and expected_revision != disk_revision
        ):
            raise StaleRevisionError(on_disk=disk_revision, given=expected_revision)
        authored_edit = on_disk is None or not same_authored(on_disk, scene)
        if record_history and authored_edit and scene_file.exists():
            self._rotate_history(project_dir, scene_file)
            _clear_snapshots(self._redo_dir(project_dir))
        # Optimistic-concurrency counter: strictly above every revision ever
        # handed out, so a stale copy can never match the file again.
        revision = max(disk_revision or 0, scene.revision or 0) + 1
        scene = scene.model_copy(update={"revision": revision})
        text = scene.model_dump_json(indent=2)
        _atomic_write_text(scene_file, text)
        _atomic_write_text(self._recovery_file(project_dir), text)
        # An authoritative position edit is now the truth: drop any non-persisted
        # live-state overlay so it can never resurrect stale positions on top of
        # the saved scene. Callers that only append a result-set ref / prune
        # results (NOT a position edit) pass clear_live_overlay=False so a solve
        # never ends the live session — the overlay survives across periodic
        # re-solves (see services/live_state.py and api/simulate._persist_result).
        if clear_live_overlay:
            from seam_studio.services import live_state

            live_state.clear(project_id)
        return scene

    # -------------------------------------------------------- materials I/O

    def load_materials(self, project_id: str) -> RFMaterialLibrary:
        mat_file = self.resolve(project_id) / "rf" / "materials.yaml"
        if not mat_file.is_file():
            return load_default_library()
        raw = yaml.safe_load(mat_file.read_text(encoding="utf-8"))
        return RFMaterialLibrary.model_validate(raw)

    def save_materials(self, project_id: str, library: RFMaterialLibrary) -> None:
        self.save_materials_to_dir(self.resolve(project_id), library)

    @staticmethod
    def save_materials_to_dir(project_dir: Path, library: RFMaterialLibrary) -> None:
        text = yaml.safe_dump(
            library.model_dump(mode="json"), sort_keys=False, allow_unicode=True
        )
        _atomic_write_text(project_dir / "rf" / "materials.yaml", text)

    # ------------------------------------------------------------ asset I/O

    def asset_path(self, project_id: str, relative: str) -> Path:
        """Resolve a project-relative asset path, refusing traversal escapes."""
        project_dir = self.resolve(project_id).resolve()
        candidate = (project_dir / relative).resolve()
        if not candidate.is_relative_to(project_dir):
            raise InvalidAssetPathError(f"asset path escapes project: {relative!r}")
        return candidate

    # ---------------------------------------------------------- misc  I/O

    def save_json(
        self, project_id: str, relative: str, obj: dict, *, compact: bool = False
    ) -> Path:
        """Atomically write ``obj`` as JSON; ``compact`` (result files) drops
        the indentation, about 2.2x smaller for large path/frame lists."""
        path = self.asset_path(project_id, relative)
        text = json.dumps(obj, separators=(",", ":")) if compact else json.dumps(obj, indent=2)
        _atomic_write_text(path, text)
        return path

    def save_text(self, project_id: str, relative: str, text: str) -> Path:
        """Atomically write raw text to a project-relative path (e.g. an
        imported CSV kept verbatim). Mirrors ``save_json`` traversal safety."""
        path = self.asset_path(project_id, relative)
        _atomic_write_text(path, text)
        return path

    def load_json(self, project_id: str, relative: str) -> dict:
        return json.loads(
            self.asset_path(project_id, relative).read_text(encoding="utf-8")
        )

    def append_jsonl(self, project_id: str, relative: str, record: dict) -> None:
        project_dir = self.resolve(project_id)
        path = self.asset_path(project_id, relative)
        path.parent.mkdir(parents=True, exist_ok=True)
        with _append_lock(project_dir):
            with path.open("a", encoding="utf-8") as f:
                f.write(json.dumps(record, ensure_ascii=False) + "\n")

    def append_provenance(self, project_id: str, event: dict) -> None:
        project_dir = self.resolve(project_id)
        prov_file = project_dir / "provenance.json"
        with _append_lock(project_dir):
            try:
                raw = prov_file.read_bytes()
            except OSError:
                data = {"created_at": _utcnow(), "events": []}
            else:
                data = _parse_provenance(prov_file, raw)
            data["events"].append({"timestamp": _utcnow(), **event})
            _atomic_write_text(prov_file, json.dumps(data, indent=2))
