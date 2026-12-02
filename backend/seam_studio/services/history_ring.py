"""File mechanics of the undo ring (``history/``) and redo stack (``redo/``).

Both are folders of ``scene.<UTC stamp>.json`` copies of the scene file, the
layout v0.1.17 writes for ``history/`` (so a project stays readable by it;
v0.1.17 ignores ``redo/``). Names sort in time order; each folder keeps at
most ``HISTORY_KEEP`` files. Used only by ``ProjectStore``.
"""

from __future__ import annotations

import json
import logging
import shutil
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from pydantic import ValidationError as PydanticValidationError

from seam_studio.schemas.scene import Scene
from seam_studio.services.scene_history import (
    authored_digest,
    is_empty_scaffold,
    provenance_marks_generated,
)

HISTORY_KEEP = 20
SNAPSHOT_GLOB = "scene.*.json"
# Marker in redo/ (not matched by SNAPSHOT_GLOB): see write_redo_marker.
REDO_MARKER = "state.json"
_STAMP_FORMAT = "%Y%m%dT%H%M%S%f"
# Bound of the in-process digest cache (entries are ~100 bytes each).
_DIGEST_CACHE_MAX = 1024

_logger = logging.getLogger(__name__)


class NothingToStepError(FileNotFoundError):
    """No undo (or redo) step that would change authored content is left."""


class StaleRevisionError(ValueError):
    def __init__(self, *, on_disk: int, given: int):
        super().__init__(f"scene changed on disk (revision {on_disk}, you had {given})")
        self.on_disk = on_disk
        self.given = given


# ------------------------------------------------------------------- locks

_scene_locks: dict[str, threading.RLock] = {}
_scene_locks_guard = threading.Lock()


def scene_lock(project_dir: Path) -> threading.RLock:
    """Per-project lock around read-compare-write of the scene and its rings
    (re-entrant: an undo writes the scene while holding it)."""
    key = str(project_dir.resolve())
    with _scene_locks_guard:
        lock = _scene_locks.get(key)
        if lock is None:
            lock = threading.RLock()
            _scene_locks[key] = lock
        return lock


# --------------------------------------------------------------- snapshots


def snapshots(folder: Path) -> list[Path]:
    """Newest-first snapshot files of ``folder`` (empty when it is missing)."""
    if not folder.is_dir():
        return []
    return sorted(folder.glob(SNAPSHOT_GLOB), reverse=True)


def _next_stamp(folder: Path) -> str:
    stamp = datetime.now(timezone.utc)
    newest = snapshots(folder)
    if newest:
        last = newest[0].name[len("scene.") : -len(".json")]
        try:
            last_time = datetime.strptime(last, _STAMP_FORMAT).replace(tzinfo=timezone.utc)
        except ValueError:  # a hand-named file: ordering by name still holds
            last_time = None
        if last_time is not None and stamp <= last_time:
            stamp = last_time + timedelta(microseconds=1)
    return stamp.strftime(_STAMP_FORMAT)


def push_snapshot(folder: Path, scene_file: Path) -> None:
    """Copy ``scene_file`` into ``folder`` as its newest snapshot; trim."""
    if not scene_file.exists():
        return
    folder.mkdir(parents=True, exist_ok=True)
    shutil.copy2(scene_file, folder / f"scene.{_next_stamp(folder)}.json")
    for old in snapshots(folder)[HISTORY_KEEP:]:
        old.unlink(missing_ok=True)


def clear_snapshots(folder: Path) -> None:
    for snap in snapshots(folder):
        snap.unlink(missing_ok=True)


def write_redo_marker(folder: Path, digest: str) -> None:
    """Record the authored digest of the scene an undo / redo just wrote.
    The redo stack in ``folder`` is valid only while the scene still has it."""
    folder.mkdir(parents=True, exist_ok=True)
    tmp = folder / f"{REDO_MARKER}.tmp"
    tmp.write_text(json.dumps({"authored_digest": digest}), encoding="utf-8")
    tmp.replace(folder / REDO_MARKER)


def redo_is_current(folder: Path, digest: str) -> bool:
    """True when the redo stack was pushed over the scene whose authored
    digest is ``digest``. An authored edit by a version that ignores redo/
    (v0.1.17), or a missing or unreadable marker, makes it stale."""
    try:
        marker = json.loads((folder / REDO_MARKER).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    return isinstance(marker, dict) and marker.get("authored_digest") == digest


def read_on_disk(scene_file: Path) -> tuple[Optional[Scene], Optional[int]]:
    """(validated scene or None, stored revision or None) of ``scene_file``.
    The revision is read even from a file that no longer validates."""
    try:
        raw = scene_file.read_text(encoding="utf-8")
    except OSError:
        return None, None
    try:
        scene = Scene.model_validate_json(raw)
        return scene, scene.revision
    except PydanticValidationError:
        pass
    try:
        revision = json.loads(raw).get("revision")
    except (ValueError, AttributeError):
        return None, None
    return None, revision if isinstance(revision, int) else None


def load_snapshot(path: Path) -> Optional[Scene]:
    try:
        return Scene.model_validate_json(path.read_text(encoding="utf-8"))
    except (OSError, PydanticValidationError):
        return None


# -------------------------------------------------- authored comparison


class ScaffoldRule:
    """Decides whether an empty-scaffold snapshot is hidden from undo (see
    ``ProjectStore._hidden_scaffold``). ``None`` never hides anything."""

    def __init__(self, provenance_file: Optional[Path]):
        self._provenance_file = provenance_file
        self._generated: Optional[bool] = None

    def hides(self, scaffold: bool) -> bool:
        if not scaffold or self._provenance_file is None:
            return False
        if self._generated is None:
            self._generated = provenance_marks_generated(self._read_provenance())
        return self._generated

    def _read_provenance(self) -> dict[str, Any]:
        try:
            data = json.loads(self._provenance_file.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            return {}
        return data if isinstance(data, dict) else {}


_digest_cache: dict[tuple[str, int, int], Optional[tuple[str, bool]]] = {}
_digest_cache_guard = threading.Lock()


def snapshot_digest(path: Path) -> Optional[tuple[str, bool]]:
    """(authored digest, is empty scaffold) of a snapshot, or None when it
    cannot be read. Cached by path, mtime and size: snapshots never change."""
    try:
        stat = path.stat()
    except OSError:
        return None
    key = (str(path), stat.st_mtime_ns, stat.st_size)
    with _digest_cache_guard:
        if key in _digest_cache:
            return _digest_cache[key]
    scene = load_snapshot(path)
    if scene is None:
        _logger.warning("history snapshot %s does not validate; skipped", path)
    value = None if scene is None else (authored_digest(scene), is_empty_scaffold(scene))
    with _digest_cache_guard:
        if len(_digest_cache) >= _DIGEST_CACHE_MAX:
            _digest_cache.clear()
        _digest_cache[key] = value
    return value


def effective_depth(snaps: list[Path], current: str, rule: ScaffoldRule) -> int:
    """How many successive steps through ``snaps`` (newest first) change the
    authored content, starting from the ``current`` digest."""
    depth, previous = 0, current
    for snap in snaps:
        info = snapshot_digest(snap)
        if info is None or rule.hides(info[1]):
            continue
        if info[0] != previous:
            depth += 1
            previous = info[0]
    return depth


def next_target(
    snaps: list[Path], current: str, rule: ScaffoldRule
) -> tuple[Optional[Path], Optional[Scene]]:
    """The newest snapshot whose authored content differs from ``current``.
    Snapshots equal to ``current`` are deleted on the way (they hold nothing
    an undo could bring back); unreadable or hidden ones are left alone."""
    for snap in snaps:
        info = snapshot_digest(snap)
        if info is None or rule.hides(info[1]):
            continue
        if info[0] == current:
            snap.unlink(missing_ok=True)
            continue
        scene = load_snapshot(snap)
        if scene is not None:
            return snap, scene
    return None, None
