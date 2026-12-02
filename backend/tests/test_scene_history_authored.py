"""Unit tests: the authored view of a Scene and the undo ring mechanics."""

from __future__ import annotations

import pytest

from seam_studio.schemas.devices import Device
from seam_studio.schemas.scene import ResultSetRef, Scene
from seam_studio.services import history_ring
from seam_studio.services.history_ring import HISTORY_KEEP, NothingToStepError, StaleRevisionError
from seam_studio.services.scene_history import (
    NON_AUTHORED_FIELDS,
    SUMMARY_ID_CAP,
    authored_digest,
    authored_view,
    is_empty_scaffold,
    provenance_marks_generated,
    same_authored,
    summarize_change,
    with_authored_from,
)

from .conftest import DEMO_PROJECT_ID, make_demo_scene


def _ref(result_id: str) -> ResultSetRef:
    return ResultSetRef(
        result_id=result_id, kind="paths", backend="mock",
        simulation_config_id="default", uri=f"results/{result_id}.json",
    )


def _rx(dev_id: str, x: float = 0.0) -> Device:
    return Device(id=dev_id, name=dev_id, kind="rx", position=[x, 0.0, 1.5])


# ------------------------------------------------------------ authored view


def test_authored_view_ignores_result_refs_revision_and_identity():
    # Arrange
    a = make_demo_scene()
    b = a.model_copy(
        update={"result_sets": [_ref("r1")], "revision": 9, "schema_version": "0.0"}
    )

    # Act / Assert
    assert same_authored(a, b)
    assert authored_digest(a) == authored_digest(b)
    assert NON_AUTHORED_FIELDS.isdisjoint(authored_view(a))


def test_authored_view_sees_a_moved_device_and_a_config_change():
    # Arrange
    a = make_demo_scene()
    moved = a.model_copy(deep=True)
    moved.devices[0].position = [99.0, 0.0, 1.0]
    renamed = a.model_copy(update={"environment": "indoor"})

    # Act / Assert
    assert not same_authored(a, moved)
    assert authored_digest(a) != authored_digest(renamed)


def test_with_authored_from_keeps_current_results_and_revision():
    # Arrange
    old = make_demo_scene().model_copy(update={"result_sets": [], "revision": 2})
    current = old.model_copy(
        update={"devices": [], "result_sets": [_ref("r1"), _ref("r2")], "revision": 7}
    )

    # Act
    restored = with_authored_from(old, current)

    # Assert
    assert [d.id for d in restored.devices] == [d.id for d in old.devices]
    assert [r.result_id for r in restored.result_sets] == ["r1", "r2"]
    assert restored.revision == 7


def test_summarize_change_lists_ids_by_kind():
    # Arrange
    before = Scene(scene_id="s", devices=[_rx("rx_a"), _rx("rx_b")])
    after = Scene(
        scene_id="s", devices=[_rx("rx_b", 5.0), _rx("rx_c")], environment="indoor"
    )

    # Act
    change = summarize_change(before, after)

    # Assert
    assert change.devices.added == ["rx_c"]
    assert change.devices.removed == ["rx_a"]
    assert change.devices.changed == ["rx_b"]
    assert change.actors.added_count == 0
    assert change.fields_changed == ["environment"]


def test_summarize_change_caps_ids_but_keeps_the_total():
    # Arrange
    many = [_rx(f"rx_{i:03d}") for i in range(SUMMARY_ID_CAP + 5)]

    # Act
    change = summarize_change(Scene(scene_id="s"), Scene(scene_id="s", devices=many))

    # Assert
    assert len(change.devices.added) == SUMMARY_ID_CAP
    assert change.devices.added_count == SUMMARY_ID_CAP + 5


def test_scaffold_needs_no_revision_and_no_content():
    assert is_empty_scaffold(Scene(scene_id="s"))
    assert not is_empty_scaffold(Scene(scene_id="s", revision=3))
    assert not is_empty_scaffold(Scene(scene_id="s", devices=[_rx("rx")]))


@pytest.mark.parametrize(
    ("provenance", "generated"),
    [
        ({"created_by": "seam-studio/0.1.17 (demo template)", "events": []}, True),
        ({"created_by": "seam-studio/0.1.17 (import)", "events": []}, True),
        ({"created_by": "seam-studio/0.1.17", "events": [{"type": "import_osm"}]}, True),
        ({"created_by": "seam-studio/0.1.17", "events": [{"type": "rf_assign"}]}, False),
        ({}, False),
    ],
)
def test_provenance_marks_generated_projects(provenance, generated):
    assert provenance_marks_generated(provenance) is generated


# ------------------------------------------------------------- ring files


def test_push_snapshot_names_sort_in_push_order_and_are_bounded(tmp_path):
    # Arrange
    scene_file = tmp_path / "scene.seam.json"
    folder = tmp_path / "history"

    # Act: more pushes than the bound, faster than the clock resolution.
    for i in range(HISTORY_KEEP + 3):
        scene_file.write_text(Scene(scene_id="s", name=str(i)).model_dump_json())
        history_ring.push_snapshot(folder, scene_file)

    # Assert
    snaps = history_ring.snapshots(folder)
    assert len(snaps) == HISTORY_KEEP
    names = [Scene.model_validate_json(p.read_text()).name for p in snaps]
    assert names == [str(i) for i in range(HISTORY_KEEP + 2, 2, -1)]


def test_read_on_disk_returns_revision_of_an_invalid_file(tmp_path):
    # Arrange
    bad = tmp_path / "scene.seam.json"
    bad.write_text('{"scene_id": "s", "revision": 4, "unknown_key": 1}')

    # Act
    scene, revision = history_ring.read_on_disk(bad)

    # Assert
    assert scene is None
    assert revision == 4


# ------------------------------------------------------------- the store


def test_save_scene_records_no_snapshot_for_a_result_only_change(store, demo_project):
    # Arrange
    scene = store.load_scene(DEMO_PROJECT_ID)
    depth_before = len(store.history_snapshots(DEMO_PROJECT_ID))

    # Act
    scene.result_sets.append(_ref("r1"))
    store.save_scene(DEMO_PROJECT_ID, scene)

    # Assert
    assert len(store.history_snapshots(DEMO_PROJECT_ID)) == depth_before


def test_save_scene_raises_on_a_stale_expected_revision(store, demo_project):
    # Arrange
    scene = store.load_scene(DEMO_PROJECT_ID)
    store.save_scene(DEMO_PROJECT_ID, scene.model_copy(update={"name": "x"}))

    # Act / Assert
    with pytest.raises(StaleRevisionError):
        store.save_scene(DEMO_PROJECT_ID, scene, expected_revision=scene.revision)


def test_redo_stack_is_bounded_like_the_history_ring(store, demo_project):
    # Arrange: more authored edits than the bound, then undo all of them.
    for i in range(HISTORY_KEEP + 4):
        scene = store.load_scene(DEMO_PROJECT_ID)
        store.save_scene(DEMO_PROJECT_ID, scene.model_copy(update={"name": f"n{i}"}))

    # Act
    undone = 0
    while True:
        try:
            store.undo_scene(DEMO_PROJECT_ID)
        except NothingToStepError:
            break
        undone += 1

    # Assert
    assert undone == HISTORY_KEEP
    assert store.history_depth(DEMO_PROJECT_ID) == (0, HISTORY_KEEP)
    assert len(store.redo_snapshots(DEMO_PROJECT_ID)) == HISTORY_KEEP


def test_undo_and_redo_write_increasing_revisions(store, demo_project):
    # Arrange
    scene = store.load_scene(DEMO_PROJECT_ID)
    edited = store.save_scene(DEMO_PROJECT_ID, scene.model_copy(update={"name": "x"}))

    # Act
    _before, undone = store.undo_scene(DEMO_PROJECT_ID)
    _before, redone = store.redo_scene(DEMO_PROJECT_ID)

    # Assert
    assert undone.revision == edited.revision + 1
    assert redone.revision == edited.revision + 2
    assert redone.name == "x"
