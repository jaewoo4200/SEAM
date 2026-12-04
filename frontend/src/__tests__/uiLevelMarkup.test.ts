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
