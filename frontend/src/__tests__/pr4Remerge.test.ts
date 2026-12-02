/**
 * PR #4 merged with v0.1.18: where the PR's motion / solve state meets the
 * hotfix's monotonic revisions, undo / redo and Delete-key rule.
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { sceneAfterSolve } from "../utils/sceneRefresh";
import type { Scene } from "../types/api";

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
