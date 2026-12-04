/**
 * UI overhaul stage 2: the store slice of the ui level (blueprint 1.1). The
 * level, tab and reveal actions are view state only: they never touch the
 * solver configs (P2) and they persist the level and tab (P4).
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { useAppStore } from "../store/appStore";
import { RESULTS_TAB_KEY, UI_LEVEL_KEY } from "../uiPrefs";

test("the node test profile is fresh, so the store starts Basic on Links and wrote the decision", () => {
  // storeNodeGlobals installs an empty in-memory localStorage and node has no
  // navigator.webdriver: the store module decided on a fresh profile.
  const s = useAppStore.getState();
  assert.equal(s.uiFresh, true);
  assert.equal(s.uiLevel, "basic");
  assert.equal(s.resultsTab, "links");
  assert.deepEqual(s.revealed, {});
  assert.equal(localStorage.getItem(UI_LEVEL_KEY), "basic");
  assert.equal(localStorage.getItem(RESULTS_TAB_KEY), null);
});

test("setUiLevel and toggleReveal leave pathsConfig and radioMapConfig as the same objects", () => {
  const before = useAppStore.getState();
  const paths = before.pathsConfig;
  const radioMap = before.radioMapConfig;
  const scene = before.scene;
  before.setUiLevel("advanced");
  useAppStore.getState().toggleReveal("solver:paths");
  useAppStore.getState().setResultsTab("data");
  useAppStore.getState().setUiLevel("basic");
  useAppStore.getState().toggleReveal("solver:paths");
  const after = useAppStore.getState();
  assert.equal(after.pathsConfig, paths);
  assert.equal(after.radioMapConfig, radioMap);
  assert.equal(after.scene, scene);
});

test("setUiLevel persists the level and does not clear a notice", () => {
  useAppStore.setState({ notice: "kept" });
  useAppStore.getState().setUiLevel("advanced");
  assert.equal(useAppStore.getState().uiLevel, "advanced");
  assert.equal(localStorage.getItem(UI_LEVEL_KEY), "advanced");
  assert.equal(useAppStore.getState().notice, "kept");
  useAppStore.getState().setUiLevel("basic");
  assert.equal(localStorage.getItem(UI_LEVEL_KEY), "basic");
  useAppStore.setState({ notice: null });
});

test("setResultsTab persists a tab and ignores one the level does not offer", () => {
  const s = useAppStore.getState();
  s.setUiLevel("basic");
  s.setResultsTab("coverage");
  assert.equal(useAppStore.getState().resultsTab, "coverage");
  assert.equal(localStorage.getItem(RESULTS_TAB_KEY), "coverage");
  useAppStore.getState().setResultsTab("sensing");
  assert.equal(useAppStore.getState().resultsTab, "coverage");
  assert.equal(localStorage.getItem(RESULTS_TAB_KEY), "coverage");
});

test("switching to Basic on the Sensing tab moves to Links", () => {
  useAppStore.getState().setUiLevel("advanced");
  useAppStore.getState().setResultsTab("sensing");
  assert.equal(useAppStore.getState().resultsTab, "sensing");
  useAppStore.getState().setUiLevel("basic");
  assert.equal(useAppStore.getState().resultsTab, "links");
  assert.equal(localStorage.getItem(RESULTS_TAB_KEY), "links");
});

test("toggleReveal adds and removes a group with a new object each time", () => {
  const start = useAppStore.getState().revealed;
  useAppStore.getState().toggleReveal("solver:global");
  const opened = useAppStore.getState().revealed;
  assert.notEqual(opened, start);
  assert.deepEqual(opened, { ...start, "solver:global": true });
  useAppStore.getState().toggleReveal("solver:global");
  const closed = useAppStore.getState().revealed;
  assert.notEqual(closed, opened);
  assert.equal("solver:global" in closed, false);
  // The level does not reset the session reveals.
  useAppStore.getState().toggleReveal("channel:live");
  useAppStore.getState().setUiLevel("advanced");
  useAppStore.getState().setUiLevel("basic");
  assert.equal(useAppStore.getState().revealed["channel:live"], true);
});
