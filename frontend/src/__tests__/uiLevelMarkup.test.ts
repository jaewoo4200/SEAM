/**
 * UI overhaul stage 2: static markup of the level switch, the gates, the
 * advanced line and the hidden-settings chip (blueprint 1.2, 1.3, stage 2).
 * Rendered with react-dom/server against the store's initial state.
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
import { Advanced, AdvancedChip, AdvancedLine, TabGate } from "../components/Advanced";
import HiddenKnobChip from "../components/HiddenKnobChip";
import LevelSwitch from "../components/LevelSwitch";
import { PanelVisibleContext, usePanelVisible } from "../components/panelVisibility";
import { defaultSimConfig } from "../simConfig";
import SolverControls from "../components/SolverControls";
import ResultExplorer, { ScenarioSection } from "../components/ResultExplorer";
import ChannelPanel from "../components/ChannelPanel";
import { ExportsSection } from "../components/results/ExportsSection";
import ActionsMenu from "../components/ActionsMenu";
import { ACTION_META } from "../utils/actionItems";
import { rememberOpen } from "../utils/sectionOpenMemory";
import type { PathResultSet, SensingDatasetExportResult } from "../types/api";
import { markup } from "./renderMarkup";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

function serveState(partial: Partial<AppState>): void {
  Object.assign(useAppStore.getInitialState(), partial);
}

/** Renders "visible" or "hidden" from the PanelVisibleContext it sits in. */
function VisibleProbe() {
  return createElement("i", null, usePanelVisible() ? "visible" : "hidden");
}

const probe = createElement(VisibleProbe);

test("LevelSwitch renders two buttons with aria-pressed", () => {
  serveState({ uiLevel: "basic" });
  const html = markup(LevelSwitch, {});
  assert.match(html, /^<span class="level-switch" role="group" aria-label="Interface level">/);
  assert.equal(html.match(/<button/g)?.length, 2);
  assert.match(
    html,
    /<button type="button" aria-pressed="true" title="Basic: the controls a first project needs\. Advanced options stay one click away\.">Basic<\/button>/,
  );
  assert.match(html, /<button type="button" aria-pressed="false" title="Advanced: every option\.">Advanced<\/button>/);
  assert.doesNotMatch(html, /disabled/);
  serveState({ uiLevel: "advanced" });
  const adv = markup(LevelSwitch, {});
  assert.match(adv, /aria-pressed="false"[^>]*>Basic</);
  assert.match(adv, /aria-pressed="true"[^>]*>Advanced</);
});

test("the toolbar mounts LevelSwitch directly after the Env label", () => {
  const toolbar = readFileSync(join(SRC, "components", "Toolbar.tsx"), "utf8");
  assert.match(toolbar, /<\/label>\s*<LevelSwitch \/>\s*<span className="spacer" \/>/);
});

test("Advanced shows its children in Advanced and keeps them mounted under display:none in Basic", () => {
  serveState({ uiLevel: "advanced", revealed: {} });
  const shown = markup(Advanced, { group: "solver:global", part: 2, children: probe });
  assert.equal(shown, '<div class="ui-gate" id="adv-solver-global-2" style="display:contents"><i>visible</i></div>');
  serveState({ uiLevel: "basic", revealed: {} });
  const hidden = markup(Advanced, { group: "solver:global", part: 2, children: probe });
  assert.equal(hidden, '<div class="ui-gate" id="adv-solver-global-2" style="display:none"><i>hidden</i></div>');
  serveState({ uiLevel: "basic", revealed: { "solver:global": true } });
  const revealed = markup(Advanced, { group: "solver:global", part: 2, children: probe });
  assert.match(revealed, /style="display:contents"><i>visible<\/i>/);
  serveState({ revealed: {} });
});

test("a hidden parent context stays hidden inside a shown gate", () => {
  serveState({ uiLevel: "advanced" });
  // A collapsed dock card provides false; a shown gate inside it must not
  // claim its children are visible.
  const inCollapsedCard = () =>
    createElement(
      PanelVisibleContext.Provider,
      { value: false },
      createElement(Advanced, { group: "results:research", part: 6, children: probe }),
    );
  assert.equal(
    markup(inCollapsedCard, {}),
    '<div class="ui-gate" id="adv-results-research-6" style="display:contents"><i>hidden</i></div>',
  );
});

test("TabGate shows children on All and on its own tabs, hides them elsewhere in Results", () => {
  serveState({ mode: "results", resultsTab: "all" });
  assert.equal(
    markup(TabGate, { tabs: ["links"], children: probe }),
    '<div class="ui-gate" style="display:contents"><i>visible</i></div>',
  );
  serveState({ resultsTab: "links" });
  assert.match(markup(TabGate, { tabs: ["links", "coverage"], children: probe }), /display:contents"><i>visible/);
  serveState({ resultsTab: "data" });
  assert.match(markup(TabGate, { tabs: ["links", "coverage"], children: probe }), /display:none"><i>hidden/);
  serveState({ mode: "visual" });
  assert.match(markup(TabGate, { tabs: ["links"], children: probe }), /display:contents"><i>visible/);
  serveState({ mode: "visual", resultsTab: "links" });
});

test("AdvancedLine renders the exact Basic copy and nothing in Advanced", () => {
  serveState({ uiLevel: "basic", revealed: {} });
  const html = markup(AdvancedLine, { group: "solver:global", names: ["Engine", "Seed"] });
  assert.equal(
    html,
    '<button type="button" class="adv-line" aria-expanded="false" title="Engine, Seed. Shown for this session; the Basic / Advanced switch in the toolbar shows every option.">' +
      '▸ 2 advanced options<span class="adv-line-names">: Engine, Seed</span></button>',
  );
  const paths = markup(AdvancedLine, { group: "solver:paths" });
  assert.match(paths, /▸ 14 advanced options<span class="adv-line-names">: Max depth, Samples \/ it \(log 10\), Candidate paths \/ source, …<\/span>/);
  assert.match(paths, /title="Max depth, Samples \/ it \(log 10\), .*, Atmospheric absorption\. Shown for this session;/);
  const one = markup(AdvancedLine, { group: "solver:live" });
  assert.match(one, /▸ 1 advanced section<span class="adv-line-names">: Live &amp; AI<\/span>/);
  assert.equal(markup(AdvancedLine, { group: "solver:global", names: [] }), "");
  serveState({ uiLevel: "basic", revealed: { "solver:global": true } });
  const open = markup(AdvancedLine, { group: "solver:global", names: ["Seed"] });
  assert.match(open, /aria-expanded="true"[^>]*>▾ 1 advanced option<span class="adv-line-names">: Seed<\/span>/);
  serveState({ uiLevel: "advanced", revealed: {} });
  assert.equal(markup(AdvancedLine, { group: "solver:global", names: ["Engine", "Seed"] }), "");
});

test("AdvancedChip renders the Sensing (ISAC) name in Basic and nothing in Advanced", () => {
  serveState({ uiLevel: "basic" });
  assert.equal(
    markup(AdvancedChip, { names: ["Sensing (ISAC)"] }),
    '<span class="adv-chip" title="Sensing (ISAC). Hidden in Basic, still sent with every run. Switch to Advanced to change them.">' +
      "Advanced settings in use: Sensing (ISAC)</span>",
  );
  assert.match(markup(AdvancedChip, { names: ["A", "B", "C", "D", "E"] }), />Advanced settings in use: A, B, C, \+2 more<\/span>/);
  assert.equal(markup(AdvancedChip, { names: [] }), "");
  serveState({ uiLevel: "advanced" });
  assert.equal(markup(AdvancedChip, { names: ["Sensing (ISAC)"] }), "");
});

test("Basic shows the chip naming Seed when seed differs", () => {
  const paths = { ...defaultSimConfig(), seed: 7 };
  serveState({
    uiLevel: "basic",
    revealed: {},
    scene: null,
    pathsConfig: paths,
    radioMapConfig: { ...defaultSimConfig(), seed: 7 },
    radioMapIntervalSec: null,
    liveMode: false,
    sendScreenshot: false,
  });
  assert.match(markup(HiddenKnobChip, {}), />Advanced settings in use: Seed<\/span>$/);
  serveState({ uiLevel: "advanced" });
  assert.equal(markup(HiddenKnobChip, {}), "");
  serveState({ uiLevel: "basic", pathsConfig: defaultSimConfig(), radioMapConfig: defaultSimConfig() });
  assert.equal(markup(HiddenKnobChip, {}), "");
});

// ---------------------------------------------------------------- part B
/** The markup of the element that opens at `start` (balanced on its tag). */
function elementAt(html: string, start: number): string {
  const tag = /^<([a-z0-9]+)/.exec(html.slice(start))?.[1];
  assert.ok(tag, `no element at ${start}`);
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "g");
  re.lastIndex = start;
  let depth = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, m.index + m[0].length);
  }
  throw new Error(`unbalanced <${tag}> at ${start}`);
}

/** The whole gate element with this id (asserts it exists). */
function gate(html: string, id: string): string {
  const at = html.indexOf(`<div class="ui-gate" id="${id}"`);
  assert.ok(at >= 0, `gate ${id} not rendered`);
  return elementAt(html, at);
}

const HIDDEN = 'style="display:none"';
const SHOWN = 'style="display:contents"';

/** Every adv-line button's text (tags stripped). */
function lines(html: string): string[] {
  return [...html.matchAll(/<button type="button" class="adv-line"[^>]*>(.*?)<\/button>/g)].map((m) =>
    m[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&"),
  );
}

function solverState(level: "basic" | "advanced"): void {
  serveState({
    uiLevel: level,
    revealed: {},
    resultsTab: level === "basic" ? "links" : "all",
    mode: "results",
    projectId: "p",
    busy: null,
    scene: null,
    engines: [],
    pathsConfig: defaultSimConfig(),
    radioMapConfig: defaultSimConfig(),
    radioMapIntervalSec: null,
    liveMode: false,
    sendScreenshot: false,
  });
}

test("Basic SolverControls renders the Global, Paths and Live & AI lines with exact text", () => {
  solverState("basic");
  const html = markup(SolverControls, {});
  assert.deepEqual(lines(html), [
    "▸ 1 advanced option: Seed",
    "▸ 14 advanced options: Max depth, Samples / it (log 10), Candidate paths / source, …",
    "▸ 11 advanced options: Radio map every, Max depth, Samples / it (log 10), …",
    "▸ 1 advanced section: Live & AI",
  ]);
  // With more than one engine the Global line names Engine too.
  serveState({
    engines: [
      { id: "builtin", label: "builtin", kind: "builtin", adapter: "builtin", python: null, available: true },
      { id: "alt", label: "alt", kind: "subprocess", adapter: "sionna_rt", python: null, available: true },
    ] as AppState["engines"],
  });
  assert.equal(lines(markup(SolverControls, {}))[0], "▸ 2 advanced options: Engine, Seed");
  serveState({ engines: [] });
});

test("Basic keeps hidden solver fields in the markup inside display:none", () => {
  solverState("basic");
  const html = markup(SolverControls, {});
  const seed = gate(html, "adv-solver-global-2");
  assert.ok(seed.includes(HIDDEN) && seed.includes(">Seed<"));
  const depth = gate(html, "adv-solver-paths-1");
  assert.ok(depth.startsWith(`<div class="ui-gate" id="adv-solver-paths-1" ${HIDDEN}>`));
  assert.match(depth, /Max depth/);
  assert.match(depth, /Samples \/ it \(log 10\)/);
  const knobs = gate(html, "adv-solver-paths-2");
  for (const name of ["Candidate paths / source", "Keep paths / TX", "Synthetic array", "Deterministic", "Mechanisms", "Lit-region diffraction", "Atmospheric absorption"]) {
    assert.ok(knobs.includes(name), `${name} not inside adv-solver-paths-2`);
  }
  assert.match(gate(html, "adv-solver-radiomap-1"), /every<select/);
  assert.match(gate(html, "adv-solver-radiomap-2"), /Max depth/);
  assert.match(gate(html, "adv-solver-radiomap-3"), /Mechanisms.*Line of sight/);
  assert.match(gate(html, "adv-solver-live-1"), /Live sync.*Attach viewport to AI/);
  for (const id of ["adv-solver-global-1", "adv-solver-radiomap-1", "adv-solver-live-1"]) {
    assert.ok(gate(html, id).includes(HIDDEN), id);
  }
  // The Accuracy buttons, Simulate and the Beamforming section stay visible.
  assert.ok(!knobs.includes("Accuracy") && !depth.includes("Accuracy"));
  assert.match(html, /aria-label="Accuracy preset"/);
});

test("Advanced SolverControls renders no advanced line and no chip", () => {
  solverState("advanced");
  serveState({ pathsConfig: { ...defaultSimConfig(), seed: 7 } });
  const html = markup(SolverControls, {});
  assert.doesNotMatch(html, /adv-line/);
  assert.doesNotMatch(html, /adv-chip/);
  for (const id of ["adv-solver-global-1", "adv-solver-global-2", "adv-solver-paths-1", "adv-solver-paths-2", "adv-solver-radiomap-1", "adv-solver-radiomap-2", "adv-solver-radiomap-3", "adv-solver-live-1"]) {
    assert.ok(gate(html, id).includes(SHOWN), id);
  }
});

test("the hidden-settings chip sits directly under the Simulation title in Basic", () => {
  solverState("basic");
  serveState({ pathsConfig: { ...defaultSimConfig(), seed: 7 }, radioMapConfig: { ...defaultSimConfig(), seed: 7 } });
  assert.match(
    markup(SolverControls, {}),
    /<h3 class="panel-title">Simulation<\/h3><span class="adv-chip"[^>]*>Advanced settings in use: Seed<\/span>/,
  );
  // Revealing Global shows Seed on screen, so the chip drops it.
  serveState({ revealed: { "solver:global": true } });
  assert.doesNotMatch(markup(SolverControls, {}), /adv-chip/);
  serveState({ revealed: {} });
});

test("beamforming array selects have aria-labels", () => {
  solverState("advanced");
  const html = markup(SolverControls, {});
  for (const name of ["TX rows", "TX cols", "RX rows", "RX cols"]) {
    assert.match(html, new RegExp(`<select aria-label="${name}"`));
  }
});

test("Accuracy buttons carry aria-pressed", () => {
  solverState("advanced");
  const html = markup(SolverControls, {});
  // Default config (1e6, depth 3) = Balanced, in Paths and in Radio map.
  assert.equal(html.match(/aria-pressed="true"[^>]*>Balanced</g)?.length, 2);
  assert.equal(html.match(/aria-pressed="false"[^>]*>Preview</g)?.length, 2);
  assert.equal(html.match(/aria-pressed="false"[^>]*>High</g)?.length, 2);
});

test("ChannelPanel section carets carry aria-expanded", () => {
  resultsState("advanced");
  // All four sections start closed (rename 5: the attribute is new, the text is not).
  assert.equal(markup(ChannelPanel, {}).match(/<button class="solver-caret" aria-expanded="false"[^>]*>/g)?.length, 4);
});

test("the Backend select explains auto and mock in its title", () => {
  solverState("basic");
  assert.match(
    markup(SolverControls, {}),
    /<select title="auto: Sionna when installed, else mock\. mock: fast synthetic rays for trying the UI\.">/,
  );
});

const PATHS: PathResultSet = {
  result_id: "paths_1",
  kind: "paths",
  backend: "mock",
  simulation_config_id: "default",
  created_at: null,
  paths: [],
  warnings: [],
  metadata: {},
};

function resultsState(level: "basic" | "advanced"): void {
  solverState(level);
  serveState({
    pathResults: null,
    radioMap: null,
    beamforming: null,
    trajectory: null,
    scenario: null,
    playback: null,
    sensing: null,
    sensors: null,
    lastRfdataExport: null,
    lastChannelNpzExport: null,
    lastSensingDatasetExport: null,
  });
}

/** Labels of the Show row's toggles, or null when the row is not rendered. */
function showRow(html: string): string[] | null {
  const at = html.indexOf('<div class="overlay-toggles">');
  if (at < 0) return null;
  return [...elementAt(html, at).matchAll(/<label[^>]*>.*?<\/label>/g)].map((m) =>
    m[0].replace(/<[^>]+>/g, "").trim(),
  );
}

test("Basic Show row renders only toggles with data", () => {
  resultsState("basic");
  assert.equal(showRow(markup(ResultExplorer, {})), null, "no data: the row is omitted");
  serveState({ pathResults: PATHS });
  assert.deepEqual(showRow(markup(ResultExplorer, {})), ["Rays"]);
  resultsState("advanced");
  assert.deepEqual(showRow(markup(ResultExplorer, {})), [
    "Rays",
    "Radio map",
    "Beamforming",
    "UE trajectory",
    "Scenario",
    "Playback",
    "Beam lobe",
    "Sensing",
  ]);
});

test("Basic Results card keeps the research sections mounted and lines them up", () => {
  resultsState("basic");
  // Stage 3 filters the line by tab (resultsTabsMarkup.test.ts); All names
  // every research section, as the single column did in stage 2.
  serveState({ resultsTab: "all" });
  const html = markup(ResultExplorer, {});
  for (let part = 1; part <= 6; part += 1) {
    assert.ok(gate(html, `adv-results-research-${part}`).includes(HIDDEN), `part ${part}`);
  }
  assert.match(gate(html, "adv-results-research-1"), /Radio-map altitude sweep/);
  assert.match(gate(html, "adv-results-research-6"), /A\/B radio-map compare/);
  // No sensor_data/: GT vs DT playback would not render, so the line leaves it out.
  assert.deepEqual(lines(html), [
    "▸ 5 advanced sections: Radio-map altitude sweep, ISAC trade-off, Sensing coverage, …",
  ]);
  const line = html.indexOf('class="adv-line"');
  assert.ok(line > html.indexOf("Mesh radio map") && line < html.indexOf('id="adv-results-research-1"'));
  resultsState("advanced");
  const adv = markup(ResultExplorer, {});
  assert.deepEqual(lines(adv), []);
  assert.ok(gate(adv, "adv-results-research-4").includes(SHOWN));
});

const SENSING_EXPORT = {
  export_dir: "export/sensing_dataset",
  zip_name: "s.zip",
  download_url: "",
  files: [],
  result_ids: ["scenario_1"],
  num_rows: 4,
  rows_per_result: {},
  rows_per_split: {},
  num_echo_rows: 0,
  detected_fraction: null,
  size_bytes: 10,
  elapsed_s: 0,
  warnings: [],
} as unknown as SensingDatasetExportResult;

test("Basic Exports names only the shown rows and lines up the sensing dataset", () => {
  rememberOpen("results:Exports", true);
  resultsState("basic");
  let html = markup(ExportsSection, {});
  assert.match(html, />Run Export RFData or Channel dataset \(\.npz\) from Actions ▾; the\s+exported files are listed here\.</);
  assert.deepEqual(lines(html), []);
  serveState({ lastSensingDatasetExport: SENSING_EXPORT });
  html = markup(ExportsSection, {});
  // Only the hidden sensing row is ready: no "· 1 ready", the empty hint stays.
  assert.doesNotMatch(html, /ready/);
  assert.match(html, /Run Export RFData or Channel dataset/);
  assert.ok(gate(html, "adv-results-exports-1").includes(HIDDEN));
  assert.match(gate(html, "adv-results-exports-1"), /Sensing dataset: 4 link row/);
  assert.deepEqual(lines(html), ["▸ 1 advanced option: Sensing dataset"]);
  serveState({ revealed: { "results:exports": true } });
  assert.match(markup(ExportsSection, {}), /· 1 ready/);
  resultsState("advanced");
  html = markup(ExportsSection, {});
  assert.match(html, />Run Export RFData, Channel dataset \(\.npz\) or Sensing dataset \(\.npz\) from Actions ▾;/);
  serveState({ lastSensingDatasetExport: SENSING_EXPORT });
  assert.match(markup(ExportsSection, {}), /· 1 ready/);
  rememberOpen("results:Exports", false);
});

test("Basic Exports hint names Sensing dataset once the Actions line is revealed", () => {
  rememberOpen("results:Exports", true);
  resultsState("basic");
  serveState({ revealed: { "toolbar:actions": true } });
  const html = markup(ExportsSection, {});
  assert.match(html, />Run Export RFData, Channel dataset \(\.npz\) or Sensing dataset \(\.npz\) from Actions ▾;/);
  serveState({ revealed: {} });
  rememberOpen("results:Exports", false);
});

test("Basic Scenario card keeps the Sensing (ISAC) checkbox in the markup inside a display:none ui-gate and renders the scenario:sensing line", () => {
  resultsState("basic");
  const html = markup(ScenarioSection, {});
  const sensing = gate(html, "adv-scenario-sensing-1");
  assert.ok(sensing.startsWith(`<div class="ui-gate" id="adv-scenario-sensing-1" ${HIDDEN}>`));
  assert.match(sensing, /type="checkbox"[^>]*\/?>Sensing \(ISAC\)/);
  assert.deepEqual(lines(html), ["▸ 1 advanced option: Sensing (ISAC)"]);
  // The line takes the checkbox's place, above the Simulate scenario row.
  assert.ok(html.indexOf('class="adv-line"') < html.indexOf("Simulate scenario"));
  resultsState("advanced");
  const adv = markup(ScenarioSection, {});
  assert.deepEqual(lines(adv), []);
  assert.ok(gate(adv, "adv-scenario-sensing-1").includes(SHOWN));
});

test("Basic Channel analysis keeps the three advanced sections inside a display:none gate", () => {
  resultsState("basic");
  const html = markup(ChannelPanel, {});
  const advanced = gate(html, "adv-channel-advanced-1");
  assert.ok(advanced.includes(HIDDEN));
  for (const t of ["Channel sweep", "Doppler-time spectrogram", "Flight-log validation"]) assert.ok(advanced.includes(t), t);
  assert.deepEqual(lines(html), ["▸ 3 advanced sections: Channel sweep, Doppler-time spectrogram, Flight-log validation"]);
  resultsState("advanced");
  assert.ok(gate(markup(ChannelPanel, {}), "adv-channel-advanced-1").includes(SHOWN));
});

test("Basic Channel analysis keeps CFR points and Live parameters inside gates (source)", () => {
  // The inner section starts closed and holds its open flag locally, so
  // static markup cannot open it: the gates are checked in the source.
  const src = readFileSync(join(SRC, "components", "ChannelPanel.tsx"), "utf8");
  const part1 = src.indexOf('<Advanced group="channel:live" part={1}>');
  const part2 = src.indexOf('<Advanced group="channel:live" part={2}>');
  assert.ok(part1 > 0 && part2 > part1);
  const cfr = src.indexOf('<span className="solver-field-label">CFR points</span>', part1);
  const live = src.indexOf('className="channel-live"', part1);
  const reset = src.indexOf("Reset to config", part1);
  const scs = src.indexOf('<span className="solver-field-label">SCS (kHz)</span>', part1);
  const analyze = src.indexOf("void analyzeChannel(txId, rxId, numCfrPoints, live.scsKhz, { persist: true })");
  assert.ok(part1 < cfr && cfr < part2 && part2 < live && live < reset && reset < scs && scs < analyze);
  assert.match(src, /<AdvancedLine group="channel:live" \/>/);
  assert.match(src, /<AdvancedChip names=\{channelChip\} \/>/);
});

test("Basic Actions menu shows six items and the advanced line before Delete project", () => {
  const items = ACTION_META.map((m) => ({ label: m.label, onClick: () => {} }));
  serveState({ uiLevel: "basic", revealed: {} });
  const html = markup(ActionsMenu, { disabled: false, items, defaultOpen: true });
  const entries = [...html.matchAll(/<button[^>]*role="menuitem"[^>]*>(.*?)<\/button>/g)].map((m) =>
    m[1].replace(/<[^>]+>/g, ""),
  );
  assert.deepEqual(entries, [
    "Validate",
    "Compile RF",
    "Beamforming",
    "Export RFData",
    "Channel dataset (.npz)",
    "▸ 4 advanced actions: Sensing solve, Sensing dataset (.npz), AODT export (parquet), …",
    "Delete project…",
  ]);
  assert.match(html, /role="menuitem" class="adv-line" aria-expanded="false"/);
  serveState({ revealed: { "toolbar:actions": true } });
  const open = markup(ActionsMenu, { disabled: false, items, defaultOpen: true });
  assert.match(open, /aria-expanded="true"[^>]*>▾ 4 advanced actions/);
  assert.equal(open.match(/role="menuitem"/g)?.length, 11);
  serveState({ uiLevel: "advanced", revealed: {} });
  const adv = markup(ActionsMenu, { disabled: false, items, defaultOpen: true });
  assert.doesNotMatch(adv, /adv-line/);
  assert.equal(adv.match(/role="menuitem"/g)?.length, 10);
});

test("the toolbar builds its Actions items from ACTION_META", () => {
  const toolbar = readFileSync(join(SRC, "components", "Toolbar.tsx"), "utf8");
  assert.match(toolbar, /ACTION_META\.map\(/);
  for (const m of ACTION_META) assert.ok(toolbar.includes(`"${m.label}": {`), `no handler for ${m.label}`);
});
