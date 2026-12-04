/**
 * UI overhaul stage 2: the ui-level preference is decided once per browser
 * (blueprint 1.1). Pure decisions with a fake storage; no DOM.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  decideFirstRun,
  decideUiLevel,
  FIRST_RUN_KEY,
  initialResultsTab,
  isFreshProfile,
  loadUiPrefs,
  RESULTS_TAB_KEY,
  tabsForLevel,
  UI_LEVEL_KEY,
} from "../uiPrefs";
import type { PrefStorage } from "../uiPrefs";

/** In-memory storage that counts writes per key. */
function fakeStorage(initial: Record<string, string> = {}): PrefStorage & {
  data: Map<string, string>;
  writes: Map<string, number>;
} {
  const data = new Map(Object.entries(initial));
  const writes = new Map<string, number>();
  return {
    data,
    writes,
    get length() {
      return data.size;
    },
    key: (i) => Array.from(data.keys())[i] ?? null,
    getItem: (k) => (data.has(k) ? (data.get(k) as string) : null),
    setItem: (k, v) => {
      data.set(k, String(v));
      writes.set(k, (writes.get(k) ?? 0) + 1);
    },
  };
}

/** Every access throws, like a browser with storage blocked. */
const throwingStorage: PrefStorage = {
  get length(): number {
    throw new Error("SecurityError");
  },
  key: () => {
    throw new Error("SecurityError");
  },
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("SecurityError");
  },
};

const DISMISSED = { v: 1, dismissed: true, collapsed: false, done: [] };
const OPEN = { v: 1, dismissed: false, collapsed: false, done: [] };

test("isFreshProfile treats an empty storage as fresh", () => {
  assert.equal(isFreshProfile(fakeStorage(), false), true);
});

test("isFreshProfile sees stw.panelWidths as an existing browser", () => {
  assert.equal(isFreshProfile(fakeStorage({ "stw.panelWidths": '{"left":280,"right":340}' }), false), false);
});

test("isFreshProfile sees seam.motionAutoPaths.v1 as an existing browser", () => {
  assert.equal(isFreshProfile(fakeStorage({ "seam.motionAutoPaths.v1": "true" }), false), false);
});

test("isFreshProfile ignores keys of other apps on the same origin", () => {
  assert.equal(isFreshProfile(fakeStorage({ "other.key": "1", stw: "x", seam: "y" }), false), true);
});

test("a throwing storage is not fresh: advanced, checklist dismissed, loadUiPrefs does not throw", () => {
  assert.equal(isFreshProfile(throwingStorage, false), false);
  assert.equal(isFreshProfile(null, false), false);
  const prefs = loadUiPrefs(throwingStorage, false);
  assert.deepEqual(prefs, { uiLevel: "advanced", resultsTab: "all", firstRun: DISMISSED, fresh: false });
  assert.deepEqual(loadUiPrefs(null, false), prefs);
});

test("an automated browser with empty storage decides advanced with the checklist dismissed and fresh false", () => {
  const storage = fakeStorage();
  const prefs = loadUiPrefs(storage, true);
  assert.deepEqual(prefs, { uiLevel: "advanced", resultsTab: "all", firstRun: DISMISSED, fresh: false });
  assert.equal(storage.data.get(UI_LEVEL_KEY), "advanced");
  assert.deepEqual(JSON.parse(storage.data.get(FIRST_RUN_KEY) as string), DISMISSED);
});

test("a v0.1.19-shaped storage (stw.panelWidths and stw.lastProject.v1 only) decides advanced, tab all, checklist dismissed", () => {
  const storage = fakeStorage({
    "stw.panelWidths": '{"left":280,"right":340}',
    "stw.lastProject.v1": "sample_demo",
  });
  const prefs = loadUiPrefs(storage, false);
  assert.deepEqual(prefs, { uiLevel: "advanced", resultsTab: "all", firstRun: DISMISSED, fresh: false });
  // The tab is derived, not written; the two decided keys are written once.
  assert.equal(storage.data.has(RESULTS_TAB_KEY), false);
  assert.equal(storage.writes.get(UI_LEVEL_KEY), 1);
  assert.equal(storage.writes.get(FIRST_RUN_KEY), 1);
});

test("decideUiLevel keeps a stored level", () => {
  assert.equal(decideUiLevel("advanced", true), "advanced");
  assert.equal(decideUiLevel("basic", false), "basic");
});

test("decideUiLevel ignores a junk stored value", () => {
  assert.equal(decideUiLevel("expert", true), "basic");
  assert.equal(decideUiLevel("", false), "advanced");
  assert.equal(decideUiLevel(null, false), "advanced");
});

test("a fresh profile decides basic and writes stw.uiLevel.v1 once", () => {
  const storage = fakeStorage();
  const first = loadUiPrefs(storage, false);
  assert.deepEqual(first, { uiLevel: "basic", resultsTab: "links", firstRun: OPEN, fresh: true });
  assert.equal(storage.data.get(UI_LEVEL_KEY), "basic");
  assert.deepEqual(JSON.parse(storage.data.get(FIRST_RUN_KEY) as string), OPEN);
  // The second load reads the decision back: nothing is written again and the
  // profile is no longer fresh (it holds stw.* keys now), but stays Basic.
  const second = loadUiPrefs(storage, false);
  assert.equal(second.uiLevel, "basic");
  assert.equal(second.fresh, false);
  assert.deepEqual(second.firstRun, OPEN);
  assert.equal(storage.writes.get(UI_LEVEL_KEY), 1);
  assert.equal(storage.writes.get(FIRST_RUN_KEY), 1);
});

test("an existing profile decides advanced and a second load keeps it", () => {
  const storage = fakeStorage({ "stw.panelLayout.v1": "{}" });
  assert.equal(loadUiPrefs(storage, false).uiLevel, "advanced");
  assert.equal(loadUiPrefs(storage, false).uiLevel, "advanced");
  assert.equal(storage.writes.get(UI_LEVEL_KEY), 1);
});

test("a stored level wins over freshness and automation", () => {
  const storage = fakeStorage({ [UI_LEVEL_KEY]: "basic" });
  assert.equal(loadUiPrefs(storage, true).uiLevel, "basic");
  assert.equal(storage.writes.get(UI_LEVEL_KEY), undefined);
});

test("initialResultsTab: advanced -> all, basic -> links, stored wins, sensing falls back to links in basic", () => {
  assert.equal(initialResultsTab("advanced", null), "all");
  assert.equal(initialResultsTab("basic", null), "links");
  assert.equal(initialResultsTab("basic", "data"), "data");
  assert.equal(initialResultsTab("advanced", "coverage"), "coverage");
  assert.equal(initialResultsTab("advanced", "sensing"), "sensing");
  assert.equal(initialResultsTab("basic", "sensing"), "links");
  assert.equal(initialResultsTab("advanced", "bogus"), "all");
});

test("a stored tab is read by loadUiPrefs", () => {
  const storage = fakeStorage({ [UI_LEVEL_KEY]: "advanced", [RESULTS_TAB_KEY]: "motion" });
  assert.equal(loadUiPrefs(storage, false).resultsTab, "motion");
});

test("tabsForLevel: basic has every tab but sensing", () => {
  assert.deepEqual(tabsForLevel("advanced"), ["links", "coverage", "motion", "sensing", "data", "all"]);
  assert.deepEqual(tabsForLevel("basic"), ["links", "coverage", "motion", "data", "all"]);
});

test("decideFirstRun: fresh -> open, existing -> dismissed, stored wins, unknown step ids are dropped", () => {
  assert.deepEqual(decideFirstRun(null, true), OPEN);
  assert.deepEqual(decideFirstRun(null, false), DISMISSED);
  const stored = JSON.stringify({ v: 1, dismissed: false, collapsed: true, done: ["paths", "bogus", "select"] });
  assert.deepEqual(decideFirstRun(stored, false), {
    v: 1,
    dismissed: false,
    collapsed: true,
    done: ["paths", "select"],
  });
  // Junk JSON or a wrong shape falls back to the freshness rule.
  assert.deepEqual(decideFirstRun("{not json", true), OPEN);
  assert.deepEqual(decideFirstRun(JSON.stringify({ v: 2, dismissed: true }), false), DISMISSED);
  assert.deepEqual(decideFirstRun(JSON.stringify({ v: 1, dismissed: "yes", collapsed: false, done: [] }), true), OPEN);
});
