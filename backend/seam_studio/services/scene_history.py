"""What counts as an authored scene edit, for undo / redo.

One definition, used everywhere the undo ring compares scenes:

* ``save_scene`` records an undo snapshot only when the authored view changes,
* an undo / redo skips snapshots whose authored view equals the current one,
* a restore takes the authored fields from the snapshot and keeps the rest of
  the CURRENT scene,
* the change summary of an undo / redo response lists authored differences.

Authored fields are every ``Scene`` field except ``NON_AUTHORED_FIELDS``:
``name``, ``environment``, ``coordinate_system``, ``assets``, ``prims``,
``devices``, ``actors`` and ``simulation_configs``. Non-authored ones are
bookkeeping the user never edits through the scene: ``result_sets`` (result
references written by solves, prune, label, retrack and result imports; the
result files stay on disk and must stay listed), ``revision`` (the
optimistic-concurrency counter, which only grows), ``schema_version`` and
``scene_id`` (identity of the current file).
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Iterable

from seam_studio.schemas.scene import Scene
from seam_studio.schemas.scene_history import EntityChange, SceneChangeSummary

NON_AUTHORED_FIELDS: frozenset[str] = frozenset(
    {"result_sets", "revision", "schema_version", "scene_id"}
)
# Scene lists summarised per id; the remaining authored fields are reported
# by name only.
ENTITY_FIELDS: tuple[str, ...] = ("devices", "actors", "prims")
# At most this many ids per added / removed / changed list in a summary.
SUMMARY_ID_CAP = 20

# provenance.json ``created_by`` suffixes and event types that mark a project
# whose first visible content came from a template or an import, not from an
# empty scaffold the user saw.
# Written by services/demo_project.py, api/import_scene.py and
# services/osm_import.py (v0.1.17 and later).
_GENERATED_CREATED_BY_MARKERS = ("(demo template)", "(import)")
_GENERATED_EVENT_TYPES = frozenset({"import_osm"})


def authored_view(scene: Scene) -> dict[str, Any]:
    """The JSON-mode dump of the authored fields of ``scene``."""
    return scene.model_dump(mode="json", exclude=set(NON_AUTHORED_FIELDS))


def authored_digest(scene: Scene) -> str:
    """Stable hash of ``authored_view`` (key order independent)."""
    text = json.dumps(authored_view(scene), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def same_authored(a: Scene, b: Scene) -> bool:
    return authored_view(a) == authored_view(b)


def with_authored_from(source: Scene, current: Scene) -> Scene:
    """``source``'s authored content on top of ``current``'s bookkeeping
    (result references, revision, schema version, scene id)."""
    keep = {field: getattr(current, field) for field in NON_AUTHORED_FIELDS}
    return source.model_copy(update=keep, deep=True)


def is_empty_scaffold(scene: Scene) -> bool:
    """True for the scene ``ProjectStore.create_project`` writes: never saved
    through ``save_scene`` (revision None) and without any content."""
    return (
        scene.revision is None
        and not scene.prims
        and not scene.devices
        and not scene.actors
        and not scene.simulation_configs
    )


def provenance_marks_generated(provenance: dict[str, Any]) -> bool:
    """True when provenance records that the project was filled by a template
    or an import right after its scaffold was written."""
    created_by = str(provenance.get("created_by") or "")
    if any(created_by.endswith(marker) for marker in _GENERATED_CREATED_BY_MARKERS):
        return True
    events = provenance.get("events")
    if not isinstance(events, list):
        return False
    return any(
        isinstance(e, dict) and e.get("type") in _GENERATED_EVENT_TYPES for e in events
    )


def _by_id(items: Iterable[Any]) -> dict[str, dict[str, Any]]:
    return {item.id: item.model_dump(mode="json") for item in items}


def _entity_change(before: Iterable[Any], after: Iterable[Any]) -> EntityChange:
    old, new = _by_id(before), _by_id(after)
    added = [i for i in new if i not in old]
    removed = [i for i in old if i not in new]
    changed = [i for i in new if i in old and new[i] != old[i]]
    return EntityChange(
        added=added[:SUMMARY_ID_CAP],
        removed=removed[:SUMMARY_ID_CAP],
        changed=changed[:SUMMARY_ID_CAP],
        added_count=len(added),
        removed_count=len(removed),
        changed_count=len(changed),
    )


def summarize_change(before: Scene, after: Scene) -> SceneChangeSummary:
    """Authored difference from ``before`` to ``after``."""
    old_view, new_view = authored_view(before), authored_view(after)
    other = sorted(
        field
        for field in old_view
        if field not in ENTITY_FIELDS and old_view[field] != new_view.get(field)
    )
    return SceneChangeSummary(
        devices=_entity_change(before.devices, after.devices),
        actors=_entity_change(before.actors, after.actors),
        prims=_entity_change(before.prims, after.prims),
        fields_changed=other,
    )
