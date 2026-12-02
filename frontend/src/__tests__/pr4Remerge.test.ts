/**
 * PR #4 merged with v0.1.18: where the PR's motion / solve state meets the
 * hotfix's monotonic revisions, undo / redo and Delete-key rule.
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { sceneAfterSolve } from "../utils/sceneRefresh";
import { deletionMotion, historyStepMotion, selectionHiddenInViewport } from "../utils/motionLayers";
import { deleteKeyTarget } from "../utils/sceneShortcuts";
import type { DeleteKeyInput } from "../utils/sceneShortcuts";
import type { EntityChange, Scene, SceneChangeSummary } from "../types/api";

function scene(revision: number | null, over: Partial<Scene> = {}): Scene {
  return {
    scene_id: "s",
    name: "S",
    revision,
    devices: [{ id: "rx_001", name: "RX", kind: "rx", position: [0, 0, 1.5] }],
    actors: [],
    prims: [],
    result_sets: [],
    simulation_configs: [],
    ...over,
  } as unknown as Scene;
}

const ref = { result_id: "paths_1", kind: "paths" } as unknown as Scene["result_sets"][number];

// ------------------------------------------------------- point 3: revisions

test("a solve's own ref write keeps the local scene and adopts refs and revision", () => {
  const local = scene(4, { name: "local" });
  const server = scene(5, { name: "local", result_sets: [ref] });
  const next = sceneAfterSolve(local, server);
  assert.equal(next.revision, 5);
  assert.deepEqual(next.result_sets, [ref]);
  assert.equal(next.devices, local.devices);
});

test("a first save from an unsaved scene counts from revision 0", () => {
  const next = sceneAfterSolve(scene(null), scene(1, { result_sets: [ref] }));
  assert.equal(next.revision, 1);
});

test("another writer between load and solve: the server scene wins", () => {
  // Another tab saved rev 5 (moved the RX), then the solve wrote rev 6.
  const local = scene(4);
  const server = scene(6, {
    devices: [{ id: "rx_001", name: "RX", kind: "rx", position: [9, 9, 1.5] }],
    result_sets: [ref],
  } as Partial<Scene>);
  const next = sceneAfterSolve(local, server);
  assert.equal(next, server);
  assert.deepEqual(next.devices[0].position, [9, 9, 1.5]);
});

test("a local save answered after the solve's GET never lowers the revision", () => {
  const local = scene(7);
  const server = scene(6, { result_sets: [ref] });
  const next = sceneAfterSolve(local, server);
  assert.equal(next.revision, 7);
  assert.equal(next, local);
});

test("no local scene: the server scene is taken", () => {
  const server = scene(3);
  assert.equal(sceneAfterSolve(null, server), server);
});

// ------------------------------------------- points 4 and 6: undo / redo

function entity(over: Partial<EntityChange> = {}): EntityChange {
  return {
    added: [], removed: [], changed: [],
    added_count: 0, removed_count: 0, changed_count: 0, ...over,
  };
}

function change(over: Partial<SceneChangeSummary> = {}): SceneChangeSummary {
  return {
    devices: entity(), actors: entity(), prims: entity(), fields_changed: [], ...over,
  };
}

test("an undo that restores a device leaves the motion views so it is shown", () => {
  const { patch, refreshPaths } = historyStepMotion(
    change({ devices: entity({ added: ["rx_002"], added_count: 1 }) }),
  );
  // Routed receivers are hidden only while a trajectory / playback view is on.
  assert.equal(patch.showTrajectoryRays, false);
  assert.equal(patch.showPlayback, false);
  assert.equal(patch.showScenario, false);
  assert.equal(patch.trajFrame, 0);
  assert.deepEqual(patch.trajUeFrames, {});
  assert.equal(refreshPaths, true);
});

test("an undo that moves or removes an actor also drops the motion views", () => {
  const moved = historyStepMotion(change({ actors: entity({ changed: ["car"], changed_count: 1 }) }));
  assert.equal(moved.patch.showScenario, false);
  const removed = historyStepMotion(change({ devices: entity({ removed: ["rx_001"], removed_count: 1 }) }));
  assert.equal(removed.patch.showTrajectoryRays, false);
});

test("every step drops the drag preview of the replaced scene", () => {
  const { patch } = historyStepMotion(change({ fields_changed: ["environment"] }));
  assert.equal(patch.dragPathPreview, null);
});

test("a step that moves no device or actor keeps the motion view and the pose rays", () => {
  // Undoing a prim edit or "Save as project default config" changes neither
  // the poses the Visual rays were traced for nor the routed receivers, so
  // it keeps them, as the forward edit did; nothing would retrace them.
  for (const step of [
    change({ fields_changed: ["simulation_configs"] }),
    change({ fields_changed: ["environment"] }),
    change({ prims: entity({ changed: ["wall"], changed_count: 1 }) }),
  ]) {
    const { patch, refreshPaths } = historyStepMotion(step);
    assert.equal("visualPosePaths" in patch, false);
    assert.equal("showTrajectoryRays" in patch, false);
    assert.equal(refreshPaths, false);
  }
});

test("a step that moves a device drops the pose rays and asks for a retrace", () => {
  const { patch, refreshPaths } = historyStepMotion(
    change({ devices: entity({ changed: ["rx_001"], changed_count: 1 }) }),
  );
  assert.equal(patch.visualPosePaths, null);
  assert.equal(refreshPaths, true);
});

// ------------------------------------------- point 5: Delete key

function delInput(over: Partial<DeleteKeyInput> = {}): DeleteKeyInput {
  return {
    key: "Delete", mode: "visual", target: "viewport", dialogOpen: false,
    hasModifier: false, repeat: false, selectedDeviceId: "rx_001", selectedActorId: null,
    ...over,
  };
}

test("Delete in the viewport never removes a receiver the route view hides", () => {
  // A trajectory view draws the routed RX as a route marker; its authored
  // marker (and the selection gizmo) is not shown in the viewport.
  assert.equal(deleteKeyTarget(delInput({ selectionHiddenInViewport: true })), null);
});

test("Delete from the scene tree still removes it: the selected row is shown there", () => {
  assert.deepEqual(
    deleteKeyTarget(delInput({ target: "scene-tree", selectionHiddenInViewport: true })),
    { kind: "device", id: "rx_001" },
  );
});

test("deleting a device or actor leaves the motion views, as the undo of that change does", () => {
  // A trajectory / playback view draws its routed receiver from the result,
  // never from scene.devices: deleting it from the scene tree must not leave
  // a moving marker (and its rays) of a receiver that no longer exists.
  const deleted = deletionMotion();
  assert.equal(deleted.patch.showTrajectoryRays, false);
  assert.equal(deleted.patch.showPlayback, false);
  assert.equal(deleted.patch.showScenario, false);
  assert.equal(deleted.patch.visualPosePaths, null);
  assert.equal(deleted.refreshPaths, true);
  const undone = historyStepMotion(change({ devices: entity({ removed: ["rx_001"], removed_count: 1 }) }));
  assert.deepEqual(deleted, undone);
});

test("a shown selection deletes from the viewport as before", () => {
  assert.deepEqual(deleteKeyTarget(delInput()), { kind: "device", id: "rx_001" });
  assert.deepEqual(
    deleteKeyTarget(delInput({ selectionHiddenInViewport: false })),
    { kind: "device", id: "rx_001" },
  );
});

test("which selection the viewport hides in each motion view", () => {
  const sel = { selectedDeviceId: "rx_001", selectedActorId: null };
  const none = { scenario: false, trajectoryUeIds: null, playbackRxId: null };
  assert.equal(selectionHiddenInViewport(none, sel), false);
  // UE trajectory: only the routed receivers are drawn as route markers.
  assert.equal(selectionHiddenInViewport({ ...none, trajectoryUeIds: ["rx_001"] }, sel), true);
  assert.equal(selectionHiddenInViewport({ ...none, trajectoryUeIds: ["rx_002"] }, sel), false);
  // Playback: its receiver.
  assert.equal(selectionHiddenInViewport({ ...none, playbackRxId: "rx_001" }, sel), true);
  // Scenario: frame poses replace every authored device and actor marker.
  assert.equal(selectionHiddenInViewport({ ...none, scenario: true }, sel), true);
  assert.equal(
    selectionHiddenInViewport({ ...none, scenario: true }, { selectedDeviceId: null, selectedActorId: "car" }),
    true,
  );
  assert.equal(
    selectionHiddenInViewport({ ...none, scenario: true }, { selectedDeviceId: null, selectedActorId: null }),
    false,
  );
});
