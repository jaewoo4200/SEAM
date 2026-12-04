/**
 * UI overhaul stage 3: the store side of the Results tabs (blueprint 1.4).
 * Docking a card right selects its home tab (and in Basic reveals the classic
 * motion cards), a user-started solve selects its result's tab unless the user
 * is on All or Data, and auto reruns, Run history Load and level changes keep
 * the rules of 1.1 and 1.4.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { useAppStore } from "../store/appStore";
import { RESULTS_TAB_KEY } from "../uiPrefs";
import type { ResultsTab, UiLevel } from "../uiPrefs";

const state = () => useAppStore.getState();

function start(level: UiLevel, tab: ResultsTab, mode: "results" | "visual" = "results"): void {
  useAppStore.setState({ uiLevel: level, resultsTab: tab, mode, revealed: {} });
}

test("docking ML dataset right while on Links selects Data", () => {
  start("basic", "links");
  state().setPanelDock("mlDataset", "float");
  assert.equal(state().resultsTab, "links", "floating a card leaves the tab");
  state().setPanelDock("mlDataset", "right");
  assert.equal(state().panelLayout.mlDataset.dock, "right");
  assert.equal(state().resultsTab, "data");
  assert.equal(localStorage.getItem(RESULTS_TAB_KEY), "data");
});

test("docking Scenario playback right in Basic reveals motion:classic and selects Motion", () => {
  start("basic", "coverage");
  state().setPanelDock("scenario", "left");
  assert.equal(state().resultsTab, "coverage", "docking left leaves the tab");
  assert.deepEqual(state().revealed, {});
  state().setPanelDock("scenario", "right");
  assert.equal(state().resultsTab, "motion");
  assert.equal(state().revealed["motion:classic"], true);
  // A second dock keeps the group revealed (no toggle back).
  state().setPanelDock("scenario", "right");
  assert.equal(state().revealed["motion:classic"], true);
});

test("docking a card right on All keeps All, and Advanced never reveals a group", () => {
  start("advanced", "all");
  state().setPanelDock("trajectory", "float");
  state().setPanelDock("trajectory", "right");
  assert.equal(state().resultsTab, "all");
  assert.deepEqual(state().revealed, {});
});

test("docking right outside Results selects the home tab for the next visit", () => {
  start("advanced", "coverage", "visual");
  state().setPanelDock("metrics", "float");
  state().setPanelDock("metrics", "right");
  assert.equal(state().mode, "visual");
  assert.equal(state().resultsTab, "links");
});
