/**
 * UI overhaul stage 2: the Actions ▾ menu reads one list (ACTION_META) and
 * Basic filters the four advanced actions out until the line reveals them.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { ACTION_META, visibleActionLabels } from "../utils/actionItems";
import { ADVANCED_GROUPS } from "../advancedGroups";

// Copied from Toolbar.tsx:232-297 at 4baceb7 (v0.1.19).
const V0119_ACTIONS = [
  "Validate",
  "Compile RF",
  "Beamforming",
  "Sensing solve",
  "Export RFData",
  "Channel dataset (.npz)",
  "Sensing dataset (.npz)",
  "AODT export (parquet)",
  "AODT import (parquet)",
  "Delete project…",
];

test("ACTION_META labels equal the v0.1.19 Actions order", () => {
  assert.deepEqual(
    ACTION_META.map((m) => m.label),
    V0119_ACTIONS,
  );
});

test("the advanced actions are the toolbar:actions names", () => {
  assert.deepEqual(
    ACTION_META.filter((m) => m.advanced).map((m) => m.label),
    ADVANCED_GROUPS["toolbar:actions"].names,
  );
});

test("Basic hides the four advanced actions", () => {
  assert.deepEqual(visibleActionLabels("basic", {}), [
    "Validate",
    "Compile RF",
    "Beamforming",
    "Export RFData",
    "Channel dataset (.npz)",
    "Delete project…",
  ]);
});

test("revealing shows them in their v0.1.19 positions", () => {
  assert.deepEqual(visibleActionLabels("basic", { "toolbar:actions": true }), V0119_ACTIONS);
  // Another group's reveal does not count.
  assert.equal(visibleActionLabels("basic", { "solver:paths": true }).length, 6);
});

test("Advanced shows every label in order", () => {
  assert.deepEqual(visibleActionLabels("advanced", {}), V0119_ACTIONS);
});
