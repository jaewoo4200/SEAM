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
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { stubResponses } from "./storeNodeGlobals";
import { useAppStore } from "../store/appStore";
import { RESULTS_TAB_KEY } from "../uiPrefs";
import type { ResultsTab, UiLevel } from "../uiPrefs";
import { openResultsFor } from "../components/ViewportOwnerBanner";
import type { Device, PathResultSet, RadioMapResultSet, Scene } from "../types/api";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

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

test("Reset panel layout off All selects Links, where the expanded Metrics card lives", () => {
  start("basic", "data");
  for (const id of ["metrics", "channel", "trajectory", "scenario", "mlDataset"] as const) {
    state().setPanelDock(id, "float");
  }
  assert.equal(state().resultsTab, "data", "floating leaves the tab");
  state().resetPanelLayout();
  assert.equal(state().panelLayout.metrics.dock, "right");
  assert.equal(state().panelLayout.metrics.collapsed, false);
  assert.equal(state().resultsTab, "links");
  assert.equal(localStorage.getItem(RESULTS_TAB_KEY), "links");
  assert.deepEqual(state().revealed, {}, "a reset reveals no group");
});

test("Reset panel layout on All keeps All", () => {
  start("advanced", "all");
  state().setPanelDock("metrics", "float");
  localStorage.removeItem(RESULTS_TAB_KEY);
  state().resetPanelLayout();
  assert.equal(state().resultsTab, "all");
  assert.equal(localStorage.getItem(RESULTS_TAB_KEY), null, "an unchanged tab is not written");
});

// ------------------------------------------------- solves select a tab (commit 3)

function dev(id: string): Device {
  return {
    id,
    name: id,
    kind: id.startsWith("tx") ? "tx" : "rx",
    position: [0, 0, 1.5],
    orientation_deg: [0, 0, 0],
    power_dbm: 30,
    antenna: { pattern: "iso", polarization: "cross", num_rows: 1, num_cols: 1 },
    color: "#2e9bff",
  } as Device;
}

const SCENE = {
  scene_id: "s",
  prims: [],
  actors: [],
  devices: [dev("tx_001"), dev("rx_001")],
  simulation_configs: [],
  result_sets: [],
} as unknown as Scene;

const PATHS = {
  result_id: "paths_1",
  kind: "paths",
  backend: "mock",
  simulation_config_id: "default",
  created_at: null,
  warnings: [],
  metadata: {},
  paths: [],
} as unknown as PathResultSet;

const RADIO_MAP = { result_id: "rm_1", backend: "mock", warnings: [] } as unknown as RadioMapResultSet;

/** A project "p" with one TX and one RX; answers the paths and radio-map
 *  solves, the scene refetch and the history depth. */
function arrange(level: UiLevel, tab: ResultsTab, mode: "results" | "visual" = "visual") {
  useAppStore.setState({
    projectId: "p",
    busy: null,
    error: null,
    scene: SCENE,
    pathResults: null,
    uiLevel: level,
    resultsTab: tab,
    mode,
    revealed: {},
  });
  localStorage.removeItem(RESULTS_TAB_KEY);
  return stubResponses([
    { method: "POST", match: "/projects/p/simulate/paths", body: PATHS },
    { method: "POST", match: "/projects/p/simulate/radio-map", body: RADIO_MAP },
    { method: "GET", match: "/projects/p/results/paths", body: PATHS },
    { method: "GET", match: /\/projects\/p\/scene\/history$/, body: { depth: 0, redo_depth: 0 } },
    { method: "GET", match: /\/projects\/p\/scene$/, body: () => useAppStore.getState().scene },
  ]);
}

test("a paths solve from Coverage selects Links and persists it", async () => {
  const seen = arrange("basic", "coverage");
  await state().simulatePaths();
  assert.ok(seen.some((r) => r.method === "POST" && r.url.endsWith("/simulate/paths")));
  assert.equal(state().error, null);
  assert.equal(state().mode, "results");
  assert.equal(state().resultsTab, "links");
  assert.equal(localStorage.getItem(RESULTS_TAB_KEY), "links");
});

test("a radio map solve on All stays on All", async () => {
  arrange("advanced", "all");
  await state().simulateRadioMap();
  assert.equal(state().error, null);
  assert.equal(state().mode, "results");
  assert.equal(state().resultsTab, "all");
  assert.equal(localStorage.getItem(RESULTS_TAB_KEY), null, "an unchanged tab is not written");
});

test("a radio map solve from Links selects Coverage", async () => {
  arrange("advanced", "links", "results");
  await state().simulateRadioMap();
  assert.equal(state().resultsTab, "coverage");
  assert.equal(localStorage.getItem(RESULTS_TAB_KEY), "coverage");
});

test("a paths solve from Data keeps Data", async () => {
  arrange("advanced", "data", "results");
  await state().simulatePaths();
  assert.equal(state().mode, "results");
  assert.equal(state().resultsTab, "data");
});

test("an auto rerun does not change mode or tab", async () => {
  arrange("basic", "coverage", "visual");
  useAppStore.setState({ autoPaths: true });
  const seen = stubResponses([{ method: "POST", match: "/projects/p/simulate/paths", body: PATHS }]);
  await state().simulatePaths(true);
  assert.ok(seen.some((r) => r.method === "POST" && r.url.endsWith("/simulate/paths")), "the auto rerun ran");
  assert.equal(state().pathResults?.result_id, "paths_1", "its result arrived");
  assert.equal(state().mode, "visual");
  assert.equal(state().resultsTab, "coverage");
});

test("an auto radio-map rerun does not change mode or tab, nor write the tab", async () => {
  arrange("basic", "links", "visual");
  useAppStore.setState({ radioMap: null, autoPaths: false, autoBeamforming: false, autoChannel: false, autoRadioMap: false });
  try {
    // Arming Auto update recomputes through the debounced auto path (autoRun).
    state().setAuto("radioMap", true);
    const deadline = Date.now() + 5000;
    while ((state().radioMap?.result_id !== "rm_1" || state().busy !== null) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(state().radioMap?.result_id, "rm_1", "the auto rerun ran and its result arrived");
    assert.equal(state().error, null);
    assert.equal(state().mode, "visual");
    assert.equal(state().resultsTab, "links");
    assert.equal(localStorage.getItem(RESULTS_TAB_KEY), null, "an auto rerun never writes the tab");
  } finally {
    state().setAuto("radioMap", false);
  }
});

test("a periodic radio-map refresh keeps the tab and does not write it", async () => {
  arrange("advanced", "links", "visual");
  useAppStore.setState({ radioMap: null });
  try {
    state().setRadioMapInterval(1);
    const deadline = Date.now() + 5000;
    while ((state().radioMap?.result_id !== "rm_1" || state().busy !== null) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(state().radioMap?.result_id, "rm_1", "the periodic refresh ran and its result arrived");
    // v0.1.19 already switched the mode to Results on a periodic tick; that stays.
    assert.equal(state().mode, "results");
    assert.equal(state().resultsTab, "links", "a periodic refresh is automatic: the tab stays");
    assert.equal(localStorage.getItem(RESULTS_TAB_KEY), null, "a periodic refresh never writes the tab");
  } finally {
    state().setRadioMapInterval(null);
  }
});

test("activateResult does not change the tab", async () => {
  arrange("advanced", "coverage", "visual");
  await state().activateResult({ kind: "paths", result_id: "paths_1" } as never);
  assert.equal(state().error, null);
  assert.equal(state().pathResults?.result_id, "paths_1");
  assert.equal(state().mode, "results");
  assert.equal(state().resultsTab, "coverage");
});

test("setUiLevel basic moves Sensing to Links", () => {
  start("advanced", "sensing");
  state().setUiLevel("basic");
  assert.equal(state().resultsTab, "links");
});

test("setResultsTab ignores sensing in basic", () => {
  start("basic", "motion");
  state().setResultsTab("sensing");
  assert.equal(state().resultsTab, "motion");
});

test("every user-started solve passes its result kind to resultsMode; Run history Load passes none", () => {
  const src = readFileSync(join(SRC, "store", "appStore.ts"), "utf8");
  /** The body of one store action, from `name: async` to the next action. */
  const action = (name: string): string => {
    const at = src.indexOf(`\n    ${name}: async`);
    assert.ok(at >= 0, `action ${name}`);
    const next = src.slice(at + 1).search(/\n    [a-zA-Z]+: (async )?\(/);
    return src.slice(at, at + 1 + next);
  };
  const kinds = (body: string) => [...body.matchAll(/resultsMode\(([^)]*)\)/g)].map((m) => m[1]);
  // A manual radio map passes its kind; an automatic one (Auto update, the
  // periodic refresh) passes none, so it keeps the tab (behaviour test above).
  assert.deepEqual(kinds(action("simulateRadioMap")), ['automatic ? undefined : "radio_map"']);
  assert.deepEqual(kinds(action("simulateMeshRadioMap")), ['"mesh_radio_map"']);
  assert.deepEqual(kinds(action("runBeamforming")), ['"beamforming"']);
  assert.deepEqual(kinds(action("simulateTrajectory")), ['"trajectory"']);
  assert.deepEqual(kinds(action("simulateScenario")), ['"scenario"']);
  assert.deepEqual(kinds(action("retrackScenario")), ['"scenario"']);
  assert.deepEqual(kinds(action("runPlaybackBuild")), ['"playback"']);
  assert.deepEqual(kinds(action("runSensing")), ['"sensing"']);
  assert.deepEqual(kinds(action("runIsac")), ['"isac"']);
  assert.deepEqual(kinds(action("runSensingCoverage")), ['"sensing_coverage"']);
  const load = kinds(action("activateResult"));
  assert.equal(load.length, 10);
  assert.ok(load.every((k) => k === ""), "Run history Load keeps the tab");
  // The manual paths branch keeps its literal mode and adds the tab patch.
  assert.match(action("simulatePaths"), /mode: "results",\s*\.\.\.tabPatch\("paths"\),/);
  assert.doesNotMatch(action("analyzeChannel"), /resultsMode|mode: "results"/);
});

test("the viewport banner's Open Results selects Motion, and All stays All", () => {
  start("basic", "links", "visual");
  openResultsFor({ kind: "scenario", frame: 0, frames: 4, timeS: 0, stale: false });
  assert.equal(state().mode, "results");
  assert.equal(state().resultsTab, "motion");
  start("advanced", "data", "visual");
  openResultsFor({ kind: "playback", rxId: null, frame: 0, frames: 4, stale: false });
  assert.equal(state().resultsTab, "motion");
  start("advanced", "all", "visual");
  openResultsFor({ kind: "scenario", frame: 0, frames: 4, timeS: 0, stale: false });
  assert.equal(state().mode, "results");
  assert.equal(state().resultsTab, "all");
  start("advanced", "coverage", "visual");
  openResultsFor(null);
  assert.equal(state().mode, "results");
  assert.equal(state().resultsTab, "coverage");
});
