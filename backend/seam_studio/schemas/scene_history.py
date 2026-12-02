"""Response models of the scene undo / redo routes."""

from pydantic import Field

from .common import StrictModel
from .scene import Scene


class EntityChange(StrictModel):
    """Ids added, removed or changed in one scene list, oldest-state first.

    Each id list is capped (see ``scene_history.SUMMARY_ID_CAP``); the
    ``*_count`` fields always hold the full totals."""

    added: list[str] = Field(default_factory=list)
    removed: list[str] = Field(default_factory=list)
    changed: list[str] = Field(default_factory=list)
    added_count: int = 0
    removed_count: int = 0
    changed_count: int = 0


class SceneChangeSummary(StrictModel):
    """Authored difference from the scene before a step to the scene after it."""

    devices: EntityChange = Field(default_factory=EntityChange)
    actors: EntityChange = Field(default_factory=EntityChange)
    prims: EntityChange = Field(default_factory=EntityChange)
    # Other authored top-level Scene fields that differ ("simulation_configs",
    # "environment", "name", "coordinate_system", "assets").
    fields_changed: list[str] = Field(default_factory=list)


class SceneHistoryDepth(StrictModel):
    """Steps available. ``depth`` (undo) keeps its v0.1.17 meaning; it counts
    only steps that change authored content."""

    depth: int
    redo_depth: int = 0


class SceneHistoryStep(StrictModel):
    """Result of one undo or redo: the new current scene and what changed."""

    scene: Scene
    change: SceneChangeSummary
    undo_depth: int
    redo_depth: int
