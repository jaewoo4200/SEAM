/**
 * UI overhaul stage 3: static markup of the Results tab strip and of what each
 * tab shows (blueprint 1.4, stage 3). Rendered with react-dom/server against
 * the store's initial state (no DOM).
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";

import { useAppStore } from "../store/appStore";
import type { AppState } from "../store/appStore";
import ResultsTabs from "../components/ResultsTabs";
import SolverControls from "../components/SolverControls";
import ResultExplorer from "../components/ResultExplorer";
import { PanelCard } from "../components/PanelHost";
import { usePanelVisible } from "../components/panelVisibility";
import type { ResultsTab } from "../uiPrefs";
import type { PanelPlacement } from "../panelLayout";
import type { PathResultSet } from "../types/api";
import { markup } from "./renderMarkup";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

function serveState(partial: Partial<AppState>): void {
  Object.assign(useAppStore.getInitialState(), partial);
}

/** The opening tags of the strip's buttons, in order. */
function tabButtons(html: string): string[] {
  return html.match(/<button[^>]*>[^<]*<\/button>/g) ?? [];
}

test("tab strip has role tablist, tabs with aria-selected and aria-controls results-tabpanel", () => {
  serveState({ uiLevel: "advanced", resultsTab: "all", mode: "results" });
  const html = markup(ResultsTabs, {});
  assert.match(html, /^<div class="results-tabs" role="tablist" aria-label="Results sections">/);
  const buttons = tabButtons(html);
  assert.deepEqual(
    buttons.map((b) => b.replace(/<[^>]*>/g, "")),
    ["Links", "Coverage", "Motion", "Sensing", "Data", "All"],
  );
  for (const b of buttons) {
    assert.match(b, /^<button type="button" role="tab" id="results-tab-[a-z]+"/);
    assert.match(b, /aria-controls="results-tabpanel"/);
    assert.match(b, / title="[^"]+"/);
    assert.doesNotMatch(b, /disabled/);
  }
  assert.match(buttons[5], /id="results-tab-all" aria-selected="true"/);
  assert.match(buttons[5], /class="active"/);
  for (const b of buttons.slice(0, 5)) {
    assert.match(b, /aria-selected="false"/);
    assert.doesNotMatch(b, /class=/);
  }
  assert.match(buttons[0], /title="Paths, beamforming, channel analysis and metrics of TX → RX links"/);
});

test("the active tab has tabIndex 0 and the others -1", () => {
  serveState({ uiLevel: "basic", resultsTab: "coverage", mode: "results" });
  const buttons = tabButtons(markup(ResultsTabs, {}));
  assert.deepEqual(
    buttons.map((b) => b.replace(/<[^>]*>/g, "")),
    ["Links", "Coverage", "Motion", "Data", "All"],
  );
  assert.deepEqual(
    buttons.map((b) => b.match(/tabindex="(-?\d)"/)?.[1]),
    ["-1", "0", "-1", "-1", "-1"],
  );
});

test("App renders the strip and a tabpanel around the Results column, PanelHost stays outside", () => {
  const app = readFileSync(join(SRC, "App.tsx"), "utf8");
  assert.match(
    app,
    /<ResultsTabs \/>\s*<div\s+id="results-tabpanel"\s+role="tabpanel"\s+aria-labelledby=\{`results-tab-\$\{resultsTab\}`\}\s+className="results-tabpanel"\s*>\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<MotionGate>\s*<MotionCard key=\{`mc-\$\{projectId\}`\} \/>\s*<\/MotionGate>\s*<SolverControls key=\{`sc-\$\{projectId\}`\} \/>\s*<ResultExplorer key=\{`re-\$\{projectId\}`\} \/>\s*<\/div>/,
  );
  // The right-docked cards keep their parent: the aside, after {rightPanel}.
  assert.match(app, /\{rightPanel\}[\s\S]*?<PanelHost side="right" \/>\s*<\/aside>/);
});

// ------------------------------------------------- gates by tab (commit 2)

/** Renders "visible" or "hidden" from the PanelVisibleContext it sits in. */
function VisibilityProbe() {
  return createElement("i", null, usePanelVisible() ? "visible" : "hidden");
}

const VOID = new Set(["input", "br", "img", "hr", "meta", "link", "area", "col", "source", "wbr"]);

/** The markup with every display:none ui-gate subtree removed: what a user
 *  sees (shown gates are display:contents and stay). */
function visible(html: string): string {
  const out: string[] = [];
  const re = /<(\/?)([a-zA-Z0-9]+)([^>]*)>/g;
  let last = 0;
  let depth = 0; // > 0 while inside a hidden gate
  const stack: boolean[] = [];
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (depth === 0) out.push(html.slice(last, m.index));
    last = re.lastIndex;
    const [tag, close, name, attrs] = m;
    if (close) {
      const hiddenGate = stack.pop();
      if (hiddenGate) depth -= 1;
      else if (depth === 0) out.push(tag);
      continue;
    }
    if (VOID.has(name) || attrs.endsWith("/")) {
      if (depth === 0) out.push(tag);
      continue;
    }
    const hiddenGate = name === "div" && /^ class="ui-gate"/.test(attrs) && attrs.includes("display:none");
    stack.push(hiddenGate);
    if (hiddenGate) depth += 1;
    else if (depth === 0) out.push(tag);
  }
  if (depth === 0) out.push(html.slice(last));
  return out.join("");
}

const PATHS = {
  result_id: "paths_1",
  kind: "paths",
  backend: "mock",
  simulation_config_id: "default",
  created_at: null,
  warnings: [],
  metadata: {},
  paths: ["rx_001", "rx_002"].map((rx, i) => ({
    path_id: `p${i}`,
    path_type: "los",
    tx_id: "tx_001",
    rx_id: rx,
    power_dbm: -60 - i,
    delay_ns: 10,
    interactions: [],
    vertices: [
      [0, 0, 10],
      [20, 0, 1.5],
    ],
  })),
} as unknown as PathResultSet;

function resultsOn(level: "basic" | "advanced", tab: ResultsTab, extra: Partial<AppState> = {}): void {
  serveState({
    uiLevel: level,
    resultsTab: tab,
    revealed: {},
    mode: "results",
    projectId: "p",
    busy: null,
    pathResults: PATHS,
    ...extra,
  });
}

const SECTION_TITLES = {
  mesh: "Mesh radio map",
  altitude: "Radio-map altitude sweep",
  isac: "ISAC trade-off",
  coverage: "Sensing coverage",
  pd: "Detector (Pd curve)",
  ab: "A/B compare (pin A → re-solve → B)",
  abRadio: "A/B radio-map compare",
  history: "Run history",
  exports: "Exports",
};

function shownSections(html: string): string[] {
  const v = visible(html);
  return Object.entries(SECTION_TITLES)
    .filter(([, title]) => v.includes(`${title}</button>`) || v.includes(`${title}<`))
    .map(([k]) => k);
}

test("Advanced Results card: every tab shows its own sections in the v0.1.19 order", () => {
  const expected: Record<ResultsTab, string[]> = {
    all: ["mesh", "altitude", "isac", "coverage", "pd", "ab", "abRadio", "history", "exports"],
    links: [],
    coverage: ["mesh", "altitude", "abRadio"],
    motion: [],
    sensing: ["isac", "coverage", "pd"],
    data: ["ab", "history", "exports"],
  };
  for (const [tab, sections] of Object.entries(expected)) {
    resultsOn("advanced", tab as ResultsTab);
    assert.deepEqual(shownSections(markup(ResultExplorer, {})), sections, `tab ${tab}`);
  }
});

test("Results action row: each button on its own tab, the row hidden where none shows", () => {
  const buttons = (v: string) =>
    ["Simulate paths", "Simulate radio map", "Beamforming", "Prune results"].filter((b) =>
      new RegExp(`>${b.replace(/[()]/g, "\\$&")}</button>`).test(v),
    );
  resultsOn("advanced", "links");
  assert.deepEqual(buttons(visible(markup(ResultExplorer, {}))), ["Simulate paths", "Beamforming"]);
  resultsOn("advanced", "coverage");
  assert.deepEqual(buttons(visible(markup(ResultExplorer, {}))), ["Simulate radio map"]);
  resultsOn("advanced", "data");
  assert.deepEqual(buttons(visible(markup(ResultExplorer, {}))), ["Prune results"]);
  resultsOn("advanced", "all");
  assert.deepEqual(buttons(visible(markup(ResultExplorer, {}))), [
    "Simulate paths",
    "Simulate radio map",
    "Beamforming",
    "Prune results",
  ]);
  for (const tab of ["motion", "sensing"] as ResultsTab[]) {
    resultsOn("advanced", tab);
    const v = visible(markup(ResultExplorer, {}));
    assert.deepEqual(buttons(v), [], `tab ${tab}`);
    assert.doesNotMatch(v, /class="panel-actions"/, `tab ${tab}: the empty action row is hidden`);
  }
});

test("the path table, link chips and empty state show on Links only; the Show row on every tab", () => {
  for (const tab of ["links", "coverage", "motion", "sensing", "data", "all"] as ResultsTab[]) {
    resultsOn("advanced", tab);
    const v = visible(markup(ResultExplorer, {}));
    const onLinks = tab === "links" || tab === "all";
    assert.equal(/class="results-table"/.test(v), onLinks, `table on ${tab}`);
    assert.equal(/class="link-chips"/.test(v), onLinks, `link chips on ${tab}`);
    assert.match(v, /class="overlay-toggles"/, `Show row on ${tab}`);
    assert.match(v, /<h3 class="panel-title">Results<\/h3>/, `heading on ${tab}`);
  }
  resultsOn("advanced", "coverage", { pathResults: null });
  assert.doesNotMatch(visible(markup(ResultExplorer, {})), /No path results yet/);
  resultsOn("advanced", "links", { pathResults: null });
  assert.match(visible(markup(ResultExplorer, {})), /No path results yet/);
});

test("the results:research line names only the current tab's sections in Basic", () => {
  const line = (html: string) => visible(html).match(/<button type="button" class="adv-line"[^]*?<\/button>/g) ?? [];
  const research = (html: string) => line(html).filter((b) => /Radio-map altitude|ISAC|Sensing coverage|Detector|GT vs DT|A\/B radio-map/.test(b));
  resultsOn("basic", "coverage");
  const cov = research(markup(ResultExplorer, {}));
  assert.equal(cov.length, 1);
  assert.match(cov[0], /2 advanced sections<span class="adv-line-names">: Radio-map altitude sweep, A\/B radio-map compare<\/span>/);
  resultsOn("basic", "links");
  assert.deepEqual(research(markup(ResultExplorer, {})), []);
  resultsOn("basic", "data");
  assert.deepEqual(research(markup(ResultExplorer, {})), []);
  // No sensor data: the Motion tab has no research section to name.
  resultsOn("basic", "motion", { sensors: null });
  assert.deepEqual(research(markup(ResultExplorer, {})), []);
  resultsOn("basic", "all");
  const all = research(markup(ResultExplorer, {}));
  assert.equal(all.length, 1);
  assert.match(all[0], /5 advanced sections/);
});

test("the Simulation card shows each section on its tabs and hides as a whole on Data", () => {
  const sections = (v: string) =>
    ["Global", "Paths", "Radio map", "Beamforming", "Live &amp; AI"].filter((t) =>
      v.includes(`<span class="caret">▾</span>${t}</button>`) || v.includes(`<span class="caret">▸</span>${t}</button>`),
    );
  const expected: Record<ResultsTab, string[]> = {
    all: ["Global", "Paths", "Radio map", "Beamforming", "Live &amp; AI"],
    links: ["Global", "Paths", "Beamforming", "Live &amp; AI"],
    coverage: ["Global", "Radio map"],
    motion: ["Global"],
    sensing: ["Global"],
    data: [],
  };
  for (const [tab, want] of Object.entries(expected)) {
    resultsOn("advanced", tab as ResultsTab);
    const html = markup(SolverControls, {});
    const v = visible(html);
    assert.deepEqual(sections(v), want, `tab ${tab}`);
    assert.equal(/Save as project default/.test(v), tab === "links" || tab === "all", `Save row on ${tab}`);
    assert.equal(/<h3 class="panel-title">Simulation<\/h3>/.test(v), tab !== "data", `card on ${tab}`);
  }
});

test("Basic Data tab renders SolverControls hidden but mounted", () => {
  resultsOn("basic", "data");
  const html = markup(SolverControls, {});
  assert.match(html, /^<div class="ui-gate" style="display:none"><div class="panel solver-controls">/);
  assert.match(html, /Save as project default/);
  assert.equal(visible(html), "");
});

test("the Basic solver:live line follows the Live & AI section onto Links only", () => {
  resultsOn("basic", "coverage");
  assert.doesNotMatch(visible(markup(SolverControls, {})), /advanced section<span class="adv-line-names">: Live &amp; AI/);
  resultsOn("basic", "links");
  assert.match(visible(markup(SolverControls, {})), /1 advanced section<span class="adv-line-names">: Live &amp; AI/);
});

function layoutWith(id: string, placement: Partial<PanelPlacement>): Record<string, PanelPlacement> {
  const layout = { ...useAppStore.getInitialState().panelLayout };
  layout[id] = { ...layout[id], collapsed: false, ...placement };
  return layout;
}

const metricsDef = { id: "metrics", title: "Metrics dashboard", render: () => createElement(VisibilityProbe) };

test("PanelCard of a right-docked metrics card is display:none on Data and provides PanelVisibleContext false", () => {
  resultsOn("advanced", "data", { panelLayout: layoutWith("metrics", { dock: "right" }) });
  const html = markup(PanelCard, { def: metricsDef });
  assert.match(html, /^<div class="dock-card" style="display:none"><div class="dock-card-header">/);
  assert.match(html, /<i>hidden<\/i>/);
  for (const tab of ["links", "all"] as ResultsTab[]) {
    resultsOn("advanced", tab, { panelLayout: layoutWith("metrics", { dock: "right" }) });
    const shown = markup(PanelCard, { def: metricsDef });
    assert.match(shown, /^<div class="dock-card"><div class="dock-card-header">/, `tab ${tab}`);
    assert.match(shown, /<i>visible<\/i>/, `tab ${tab}`);
  }
  // Outside Results the PanelHost wrapper hides the card; the card itself keeps v0.1.19 markup.
  resultsOn("advanced", "data", { mode: "visual", panelLayout: layoutWith("metrics", { dock: "right" }) });
  assert.match(markup(PanelCard, { def: metricsDef }), /^<div class="dock-card"><div class="dock-card-header">/);
});

test("a left-docked card ignores the tab", () => {
  resultsOn("advanced", "data", { panelLayout: layoutWith("metrics", { dock: "left" }) });
  const html = markup(PanelCard, { def: metricsDef });
  assert.match(html, /^<div class="dock-card"><div class="dock-card-header">/);
  assert.match(html, /<i>visible<\/i>/);
});

test("a collapsed right-docked card on its home tab still reports hidden content", () => {
  resultsOn("advanced", "links", { panelLayout: layoutWith("metrics", { dock: "right", collapsed: true }) });
  const html = markup(PanelCard, { def: metricsDef });
  assert.match(html, /^<div class="dock-card"><div class="dock-card-header">/);
  assert.match(html, /<i>hidden<\/i>/);
});
