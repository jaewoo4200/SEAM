/**
 * UI overhaul stage 6: static markup of the Motion card, its gate, and the
 * classic motion cards behind the motion:classic line in Basic. Rendered with
 * react-dom/server against the store's initial state (no DOM).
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
import MotionCard, { MotionGate, RouteRow, Transport, focusAfterClear } from "../components/MotionCard";
import type { Actor, Device, DeviceRoute, Scene, ScenarioResultSet } from "../types/api";
import type { ResultsTab, UiLevel } from "../uiPrefs";
import { markup } from "./renderMarkup";
import { forgetMotionChoices, rememberMotionChoices } from "../utils/motionChoices";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

function serveState(partial: Partial<AppState>): void {
  Object.assign(useAppStore.getInitialState(), partial);
}

function dev(id: string, over: Partial<Device> = {}): Device {
  return {
    id,
    name: id,
    kind: id.startsWith("tx") ? "tx" : "rx",
    position: [0, 0, 1.5],
    orientation_deg: [0, 0, 0],
    velocity_m_s: null,
    power_dbm: 30,
    antenna: { pattern: "iso", polarization: "cross", num_rows: 1, num_cols: 1 },
    color: "#2e9bff",
    ...over,
  };
}

const ROUTE: DeviceRoute = {
  waypoints: [
    [10, 0, 1.5],
    [40, 0, 1.5],
  ],
  dt_s: 1,
  speed_m_s: 1.5,
  mode: "once",
};

const CAR = {
  id: "car_001",
  name: "Sedan",
  kind: "car",
  shape: "box",
  rf_material_id: null,
  position: [0, 0, 0],
  orientation_deg: [0, 0, 0],
  trajectory: {
    waypoints: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 0]],
    dt_s: 1,
    speed_m_s: 5,
    loop: true,
    mode: "loop",
  },
  attached_device_ids: [],
  color: null,
} as unknown as Actor;

function starter(routed: boolean): Scene {
  return {
    schema_version: "1",
    scene_id: "starter",
    name: "Starter",
    environment: "outdoor",
    prims: [],
    devices: [dev("tx_001", { position: [0, 0, 10] }), dev("rx_001", routed ? { route: ROUTE } : {})],
    actors: [CAR],
    simulation_configs: [],
    result_sets: [],
  } as unknown as Scene;
}

function on(level: UiLevel, tab: ResultsTab, extra: Partial<AppState> = {}): void {
  serveState({
    mode: "results",
    uiLevel: level,
    resultsTab: tab,
    revealed: {},
    projectId: "starter",
    busy: null,
    scene: starter(true),
    scenario: null,
    trajectory: null,
    showScenario: false,
    showTrajectoryRays: false,
    ...extra,
  });
}

const gated = () => markup(MotionGate, { children: createElement(MotionCard) });

test("Basic renders the Motion card with What moves? rows and checkboxes", () => {
  on("basic", "motion");
  const html = markup(MotionCard, {});
  assert.match(html, /^<div class="panel motion-card" data-seam-target="motion-card"><h3 class="panel-title">Motion<\/h3>/);
  assert.ok(html.includes('<p class="hint">Receivers with a route and actors with a trajectory move together on one clock.</p>'));
  assert.ok(html.includes('<h4 tabindex="-1">What moves?</h4>'));
  assert.match(html, /<ul class="motion-moves">/);
  assert.ok(html.includes("rx_001 · 2 points · 30.0 m · 1.5 m/s · once"));
  assert.ok(html.includes("car_001 (Sedan) · 5 waypoints · loop"));
  assert.equal(html.match(/<input type="checkbox" checked=""/g)?.length, 2, "both rows ticked by default");
  // Timing of a scenario run and the one run button.
  assert.match(html, />Num frames</);
  assert.match(html, />dt</);
  assert.match(html, /<button type="button" class="primary" data-motion-run="">Simulate scenario<\/button>/);
  // The route row comes after the list when a receiver has a route.
  assert.ok(html.indexOf("What moves?") < html.indexOf('data-seam-target="motion-card:route"'));
  assert.ok(html.includes("Give a receiver a route:"));
  assert.match(html, />Draw from here</);
  assert.match(html, />⤓ Import JSON…</);
  assert.doesNotMatch(html, /This card runs without/, "the classic-choices note is for when the classic cards show");
});

test("the default dt field shows the fitted step rounded, not 16 digits", () => {
  // rx_001's route takes 20 s; 20 frames -> 20 / 19 s per frame.
  on("basic", "motion");
  const html = markup(MotionCard, {});
  assert.match(html, /<input min="0.001" step="0.05" type="number" value="1.053"\/>/);
  assert.doesNotMatch(html, /1\.05263/);
});

test("with no routed receiver the route row comes first with the lead line", () => {
  on("basic", "motion", { scene: starter(false) });
  const html = markup(MotionCard, {});
  const lead = html.indexOf("First give the receiver a route: Draw from here, click points on the ground, press Enter.");
  assert.ok(lead > 0);
  const route = html.indexOf('data-seam-target="motion-card:route"');
  assert.ok(route > 0 && route < html.indexOf("What moves?"), "the route row before the list");
  assert.ok(html.includes("car_001 (Sedan) · 5 waypoints · loop"));
});

test("the route row's receiver pick comes from the card, so it survives the row moving below the list", () => {
  // The row moves from before the heading to after the list when the first
  // route is saved (a remount); the pick lives in MotionCard, not the row.
  const two = {
    ...starter(true),
    devices: [...starter(true).devices, dev("rx_002", { position: [5, 5, 1.5] })],
  } as Scene;
  on("basic", "motion", { scene: two });
  const keep = markup(RouteRow, { lead: false, picked: "rx_001", onPick: () => {} });
  assert.match(keep, /<option value="rx_001" selected="">rx_001 \(redraw\)<\/option>/, "the user's pick, though it has a route");
  const fresh = markup(RouteRow, { lead: false, picked: "", onPick: () => {} });
  assert.match(fresh, /<option value="rx_002" selected="">rx_002<\/option>/, "default: the first receiver without a route");
  const src = readFileSync(join(SRC, "components", "MotionCard.tsx"), "utf8");
  assert.match(src, /<RouteRow lead=\{!anyRouted\} picked=\{routePick\} onPick=\{setRoutePick\} \/>/);
});

test("the route row's controls carry the same focus keys before and after the row moves", () => {
  // The first saved route remounts the row (busy is set while it saves): the
  // busy-focus keeper finds the new Draw / Import button by its focus key.
  const keys = (html: string) => [...html.matchAll(/data-focus-key="([^"]+)"/g)].map((m) => m[1]);
  const two = (routed: boolean) =>
    ({ ...starter(routed), devices: [...starter(routed).devices, dev("rx_002", { position: [5, 5, 1.5] })] }) as Scene;
  on("basic", "motion", { scene: two(false) });
  const lead = markup(MotionCard, {});
  on("basic", "motion", { scene: two(true) });
  const below = markup(MotionCard, {});
  const expected = ["motion-route:receiver", "motion-route:draw", "motion-route:import"];
  assert.deepEqual(keys(lead), expected);
  assert.deepEqual(keys(below), expected);
  assert.ok(lead.indexOf("motion-route:import") < lead.indexOf("What moves?"), "lead row before the list");
  assert.ok(below.indexOf("motion-route:import") > below.indexOf("What moves?"), "row below the list");
});

test("a remounted Motion card restores the project's unticked rows, frames and dt", () => {
  // Leaving Results unmounts the card; on return it reads the session memory.
  forgetMotionChoices();
  on("basic", "motion");
  rememberMotionChoices("starter", { unchecked: new Set(["car_001"]), numFrames: 20, dtEdited: null });
  const receiversOnly = markup(MotionCard, {});
  assert.equal(receiversOnly.match(/<input type="checkbox" checked=""/g)?.length, 1, "the car stays unticked");
  assert.match(receiversOnly, />Simulate trajectory<\/button>/);
  rememberMotionChoices("starter", { unchecked: new Set(), numFrames: 7, dtEdited: 0.25 });
  const edited = markup(MotionCard, {});
  assert.match(edited, /<input min="1" max="500" step="1" type="number" value="7"\/>/);
  assert.match(edited, /<input min="0.001" step="0.05" type="number" value="0.25"\/>/);
  // Another project starts from the defaults.
  on("basic", "motion", { projectId: "other" });
  assert.equal(markup(MotionCard, {}).match(/<input type="checkbox" checked=""/g)?.length, 2);
  forgetMotionChoices();
});

test("an empty scene says nothing moves and offers no run button", () => {
  on("basic", "motion", { scene: { ...starter(false), actors: [] } as Scene });
  const html = markup(MotionCard, {});
  assert.ok(
    html.includes(
      "Nothing moves yet. Give the receiver a route above, or give an actor waypoints in Visual › Inspector › Trajectory.",
    ),
  );
  assert.doesNotMatch(html, /data-motion-run/);
});

test("Advanced on Motion renders the card without the motion:classic line and with the classic-choices note", () => {
  on("advanced", "motion");
  const html = gated();
  assert.match(html, /^<div class="ui-gate" style="display:contents"><div class="panel motion-card"/);
  assert.doesNotMatch(html, /adv-line/);
  assert.ok(
    html.includes(
      "This card runs without the Scenario playback card&#x27;s Sensing (ISAC) and Receiver motion choices; use that card for them.",
    ),
  );
  assert.ok(html.includes("8 points along each route") === false, "a scenario plan shows frames, not points");
});

test("Advanced on All renders no Motion card", () => {
  on("advanced", "all");
  assert.match(gated(), /^<div class="ui-gate" style="display:none">/);
  on("basic", "all");
  assert.match(gated(), /^<div class="ui-gate" style="display:contents">/, "Basic shows it on All");
  for (const tab of ["links", "coverage", "data"] as ResultsTab[]) {
    on("basic", tab);
    assert.match(gated(), /^<div class="ui-gate" style="display:none">/, tab);
  }
});

test("the motion:classic line reads 2 advanced cards", () => {
  on("basic", "motion");
  const html = markup(MotionCard, {});
  assert.ok(
    html.includes(
      '<button type="button" class="adv-line" aria-expanded="false" title="UE trajectory, Scenario playback. Shown for this session; the Basic / Advanced switch in the toolbar shows every option.">▸ 2 advanced cards<span class="adv-line-names">: UE trajectory, Scenario playback</span></button>',
    ),
  );
  // Revealed: the classic cards are on screen, so the note shows too.
  on("basic", "motion", { revealed: { "motion:classic": true } });
  const shown = markup(MotionCard, {});
  assert.match(shown, /aria-expanded="true"[^>]*>▾ 2 advanced cards/);
  assert.match(shown, /This card runs without the Scenario playback card/);
});

test("the component source wires the timing line, the run label and the blocked hint", () => {
  // The car unticked cannot be served from a static render (local state), so
  // a scene whose only motion is a routed receiver plans a scenario; the
  // trajectory variant is pinned in motionCard.test.ts. Here: Basic copy of
  // the timing line exists in the component source.
  const src = readFileSync(join(SRC, "components", "MotionCard.tsx"), "utf8");
  assert.match(src, /motionTimingLine\(classicShown \? "advanced" : uiLevel\)/);
  assert.match(src, /runButtonLabel\(plan\)/);
  assert.match(src, /blockedHint\(plan\.reason\)/);
});

test("receivers only (car unticked) in Basic: the trajectory run button and the Basic timing line", () => {
  on("basic", "motion");
  const html = markup(MotionCard, { initialUnchecked: ["car_001"] });
  assert.match(html, /<button type="button" class="primary" data-motion-run="">Simulate trajectory<\/button>/);
  assert.ok(html.includes('<p class="hint">8 points along each route (more options: Advanced).</p>'));
  assert.doesNotMatch(html, />Num frames</, "no scenario timing for a trajectory run");
  assert.equal(html.match(/<input type="checkbox" checked=""/g)?.length, 1, "rx_001 ticked, the car not");
});

test("receivers only in Advanced: the timing line names the UE trajectory card", () => {
  on("advanced", "motion");
  const html = markup(MotionCard, { initialUnchecked: ["car_001"] });
  assert.ok(html.includes('<p class="hint">8 points along each route (change it in the UE trajectory card).</p>'));
});

test("receivers only in Basic with the classic cards revealed: the timing line names the UE trajectory card", () => {
  on("basic", "motion", { revealed: { "motion:classic": true } });
  const html = markup(MotionCard, { initialUnchecked: ["car_001"] });
  assert.ok(html.includes('<p class="hint">8 points along each route (change it in the UE trajectory card).</p>'));
  assert.doesNotMatch(html, /more options: Advanced/);
});

test("mixed (rx_001 unticked, car ticked): a disabled run button and the mixed hint", () => {
  on("basic", "motion");
  const html = markup(MotionCard, { initialUnchecked: ["rx_001"] });
  assert.match(html, /<button type="button" class="primary" data-motion-run="" disabled="">Simulate scenario<\/button>/);
  assert.ok(
    html.includes(
      '<p class="hint">A scenario moves every receiver with a route and every actor with a trajectory together. ' +
        "Tick all of them, or tick only receivers to move them without the actors.</p>",
    ),
  );
});

test("none ticked: a disabled run button and the none hint", () => {
  on("basic", "motion");
  const html = markup(MotionCard, { initialUnchecked: ["rx_001", "car_001"] });
  assert.match(html, /<button type="button" class="primary" data-motion-run="" disabled="">Simulate scenario<\/button>/);
  assert.ok(html.includes('<p class="hint">Tick at least one receiver or actor.</p>'));
});

test("a scenario that owns the viewport gets a transport without a timer, and Clear moves focus first", () => {
  const scenario: ScenarioResultSet = {
    result_id: "scenario_1",
    kind: "scenario",
    backend: "mock",
    simulation_config_id: "default",
    created_at: null,
    frames: [0, 1, 2].map((i) => ({
      time_s: i * 0.5,
      actor_states: [],
      device_states: [],
      links: [{ tx_id: "tx_001", rx_id: "rx_001", rss_dbm: -70, path_gain_db: -100, sinr_db: 20, interference_dbm: null, rms_delay_spread_ns: 5, path_count: 3 }],
      paths: null,
      sensing: null,
    })),
    warnings: [],
    metadata: {},
  } as unknown as ScenarioResultSet;
  on("basic", "motion", { scenario, showScenario: true, scenarioFrame: 1 });
  const html = markup(MotionCard, {});
  // The glyph button is named Play / Pause for assistive technology.
  assert.match(html, /<button type="button" title="Play" aria-label="Play">▶<\/button>/);
  // The slider is read as the 1-based frame the text beside it shows.
  assert.match(html, /<input type="range" min="0" max="2" step="1" aria-label="Frame" aria-valuetext="2 of 3" value="1"\/>/);
  assert.match(html, />2 \/ 3</);
  assert.match(html, /<button type="button">Clear<\/button>/);
  assert.match(html, /<h4>Link metrics<\/h4>/);
  assert.match(html, /<td class="mono">-70\.0<\/td>/);
  const src = readFileSync(join(SRC, "components", "MotionCard.tsx"), "utf8");
  assert.doesNotMatch(src, /setInterval|setTimeout/, "the classic cards own the playback timers");
  // Both transports hand their remove action to the one Transport, whose
  // Clear moves focus first (behaviour: the Transport tests below).
  assert.match(src, /onBeforeClear=\{onBeforeClear\}\s*onClear=\{removeScenario\}/);
  assert.match(src, /onBeforeClear=\{onBeforeClear\}\s*onClear=\{removeTrajectory\}/);
  // Not owning the viewport (playback hidden): no transport.
  on("basic", "motion", { scenario, showScenario: false });
  assert.doesNotMatch(markup(MotionCard, {}), /Link metrics/);
});

/** A fake focusable control that records focus calls. */
function focusable(name: string, disabled: boolean, log: string[]) {
  return { disabled, focus: () => void log.push(name) };
}

test("Clear focuses the Simulate button, else the What moves? heading", () => {
  const log: string[] = [];
  focusAfterClear(focusable("run", false, log), focusable("heading", false, log));
  assert.deepEqual(log, ["run"]);
  focusAfterClear(focusable("run", true, log), focusable("heading", false, log));
  assert.deepEqual(log, ["run", "heading"], "a disabled run button does not take focus");
  focusAfterClear(null, focusable("heading", false, log));
  assert.deepEqual(log, ["run", "heading", "heading"], "no run button (nothing ticked)");
});

test("the Transport's Clear moves focus before it removes the result", () => {
  // Drive the rendered element's handlers (no DOM): Play is the first child
  // of the transport row, Clear the last.
  const calls: string[] = [];
  const el = Transport({
    playing: false,
    frame: 2,
    last: 2,
    onPlaying: (p) => calls.push(`playing:${p}`),
    onFrame: (f) => calls.push(`frame:${f}`),
    onBeforeClear: () => calls.push("focus"),
    onClear: () => calls.push("remove"),
  });
  type Kid = { props: { onClick?: () => void; children?: unknown } };
  const kids = (el.props as { children: Kid[] }).children;
  const clear = kids[kids.length - 1];
  assert.equal(clear.props.children, "Clear");
  clear.props.onClick?.();
  assert.deepEqual(calls, ["focus", "remove"]);
  kids[0].props.onClick?.();
  assert.deepEqual(calls.slice(2), ["frame:0", "playing:true"], "Play at the last frame restarts from frame 0");
});

test("App puts the gated Motion card first in the tab panel", () => {
  const app = readFileSync(join(SRC, "App.tsx"), "utf8");
  assert.match(
    app,
    /className="results-tabpanel"\s*>\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<MotionGate>\s*<MotionCard key=\{`mc-\$\{projectId\}`\} \/>\s*<\/MotionGate>\s*<SolverControls key=\{`sc-\$\{projectId\}`\} \/>/,
  );
});
