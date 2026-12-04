/**
 * UI overhaul stage 3: the pure tab model of the Results column (blueprint
 * 1.4, resultsTabs.ts). Which tabs a level offers, which tab a solve selects,
 * the home tab of every dock card, and the strip's arrow-key navigation.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  KIND_TAB,
  OWNER_KIND_TAB,
  PANEL_HOME_TAB,
  RESULTS_TABS,
  TAB_LABEL,
  TAB_TITLE,
  tabAfterSolve,
  tabForDockedCard,
  tabForKey,
  tabForOwner,
  tabsForLevel,
} from "../resultsTabs";
import type { ResultKindForTab } from "../resultsTabs";
import * as uiPrefs from "../uiPrefs";
import { PANEL_REGISTRY } from "../components/PanelHost";
import { DOCKABLE_PANELS } from "../panelLayout";

test("resultsTabs re-exports the tab list and tabsForLevel of uiPrefs (one definition)", () => {
  assert.equal(RESULTS_TABS, uiPrefs.RESULTS_TABS);
  assert.equal(tabsForLevel, uiPrefs.tabsForLevel);
  assert.deepEqual([...RESULTS_TABS], ["links", "coverage", "motion", "sensing", "data", "all"]);
});

test("basic tabs omit sensing", () => {
  assert.deepEqual(tabsForLevel("basic"), ["links", "coverage", "motion", "data", "all"]);
  assert.deepEqual(tabsForLevel("advanced"), ["links", "coverage", "motion", "sensing", "data", "all"]);
});

test("every tab has a label and a title", () => {
  assert.deepEqual(
    RESULTS_TABS.map((t) => TAB_LABEL[t]),
    ["Links", "Coverage", "Motion", "Sensing", "Data", "All"],
  );
  assert.equal(TAB_TITLE.links, "Paths, beamforming, channel analysis and metrics of TX → RX links");
  assert.equal(TAB_TITLE.coverage, "Radio maps: cell map, mesh map and comparisons");
  assert.equal(TAB_TITLE.motion, "Moving receivers and actors along their routes and trajectories");
  assert.equal(TAB_TITLE.sensing, "Sensing, ISAC trade-off, sensing coverage and detector curves");
  assert.equal(TAB_TITLE.data, "ML datasets, exports, run history and A/B compare");
  assert.equal(TAB_TITLE.all, "Every Results section in one column");
});

test("tabAfterSolve keeps all", () => {
  for (const kind of Object.keys(KIND_TAB) as ResultKindForTab[]) {
    assert.equal(tabAfterSolve(kind, "all", "advanced"), "all");
    assert.equal(tabAfterSolve(kind, "all", "basic"), "all");
  }
});

test("tabAfterSolve keeps data", () => {
  for (const kind of Object.keys(KIND_TAB) as ResultKindForTab[]) {
    assert.equal(tabAfterSolve(kind, "data", "advanced"), "data");
    // Basic has no Sensing tab: a sensing result selects All even from Data (D1).
    const basicExpected = KIND_TAB[kind] === "sensing" ? "all" : "data";
    assert.equal(tabAfterSolve(kind, "data", "basic"), basicExpected);
  }
});

test("tabAfterSolve maps every kind", () => {
  const expected: Record<ResultKindForTab, string> = {
    paths: "links",
    channel: "links",
    beamforming: "links",
    radio_map: "coverage",
    mesh_radio_map: "coverage",
    trajectory: "motion",
    scenario: "motion",
    playback: "motion",
    sensing: "sensing",
    isac: "sensing",
    sensing_coverage: "sensing",
  };
  assert.deepEqual({ ...KIND_TAB }, expected);
  for (const [kind, tab] of Object.entries(expected)) {
    assert.equal(tabAfterSolve(kind as ResultKindForTab, "coverage", "advanced"), tab);
    assert.equal(tabAfterSolve(kind as ResultKindForTab, "motion", "advanced"), tab);
  }
});

test("a sensing result in Basic selects All from any tab (D1); Advanced selects Sensing", () => {
  // Basic has no Sensing tab, so the result's card shows only on All.
  for (const kind of ["sensing", "isac", "sensing_coverage"] as const) {
    for (const tab of ["links", "coverage", "motion", "data", "all"] as const) {
      assert.equal(tabAfterSolve(kind, tab, "basic"), "all", `${kind} from ${tab}`);
    }
    assert.equal(tabAfterSolve(kind, "links", "advanced"), "sensing");
    assert.equal(tabAfterSolve(kind, "all", "advanced"), "all");
    assert.equal(tabAfterSolve(kind, "data", "advanced"), "data");
  }
});

test("tabForDockedCard selects the home tab, keeps all", () => {
  assert.equal(tabForDockedCard("mlDataset", "links", "basic"), "data");
  assert.equal(tabForDockedCard("scenario", "data", "advanced"), "motion");
  assert.equal(tabForDockedCard("trajectory", "coverage", "basic"), "motion");
  assert.equal(tabForDockedCard("metrics", "sensing", "advanced"), "links");
  assert.equal(tabForDockedCard("channel", "links", "advanced"), "links");
  assert.equal(tabForDockedCard("mlDataset", "all", "advanced"), "all");
  assert.equal(tabForDockedCard("not-a-panel", "links", "advanced"), "links");
});

test("the viewport banner's owners open the Motion tab unless the user is on All", () => {
  assert.deepEqual(
    { ...OWNER_KIND_TAB },
    { scenario: "motion", trajectory: "motion", playback: "motion", preview: "motion" },
  );
  assert.equal(tabForOwner("scenario", "links", "basic"), "motion");
  assert.equal(tabForOwner("trajectory", "data", "advanced"), "motion");
  assert.equal(tabForOwner("playback", "all", "advanced"), "all");
  assert.equal(tabForOwner("preview", "motion", "basic"), "motion");
});

test("tabForKey wraps with arrows and handles Home/End", () => {
  const tabs = tabsForLevel("basic");
  assert.equal(tabForKey(tabs, "links", "ArrowRight"), "coverage");
  assert.equal(tabForKey(tabs, "all", "ArrowRight"), "links");
  assert.equal(tabForKey(tabs, "links", "ArrowLeft"), "all");
  assert.equal(tabForKey(tabs, "motion", "ArrowLeft"), "coverage");
  // Basic has no Sensing tab: Right from Motion goes to Data.
  assert.equal(tabForKey(tabs, "motion", "ArrowRight"), "data");
  assert.equal(tabForKey(tabs, "data", "Home"), "links");
  assert.equal(tabForKey(tabs, "links", "End"), "all");
  assert.equal(tabForKey(tabs, "links", "Enter"), null);
  assert.equal(tabForKey(tabs, "links", "ArrowDown"), null);
});

test("every PanelHost registry id has a home tab", () => {
  const ids = PANEL_REGISTRY.map((d) => d.id).sort();
  assert.deepEqual(Object.keys(PANEL_HOME_TAB).sort(), ids);
  assert.deepEqual(DOCKABLE_PANELS.map((d) => d.id).sort(), ids);
  assert.deepEqual(
    { ...PANEL_HOME_TAB },
    { metrics: "links", channel: "links", trajectory: "motion", scenario: "motion", mlDataset: "data" },
  );
});
