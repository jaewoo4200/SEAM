/**
 * UI overhaul stage 6: in Basic the right-docked UE trajectory and Scenario
 * playback cards sit behind the motion:classic line of the Motion card
 * (PanelCard levelHidden: display:none plus PanelVisibleContext false, no
 * remount); floated and left-docked cards stay visible.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";

import { useAppStore } from "../store/appStore";
import type { AppState } from "../store/appStore";
import { FloatingLayer, PanelCard } from "../components/PanelHost";
import { usePanelVisible } from "../components/panelVisibility";
import type { PanelPlacement } from "../panelLayout";
import type { Actor, Device, DeviceRoute, Scene } from "../types/api";
import type { ResultsTab, UiLevel } from "../uiPrefs";
import { markup } from "./renderMarkup";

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

// ------------------------------------- classic cards behind motion:classic

function VisibilityProbe() {
  return createElement("i", null, usePanelVisible() ? "visible" : "hidden");
}

function layoutWith(id: string, placement: Partial<PanelPlacement>): Record<string, PanelPlacement> {
  const layout = { ...useAppStore.getInitialState().panelLayout };
  layout[id] = { ...layout[id], collapsed: false, ...placement };
  return layout;
}

const scenarioDef = { id: "scenario", title: "Scenario playback", render: () => createElement(VisibilityProbe) };
const trajectoryDef = { id: "trajectory", title: "UE trajectory", render: () => createElement(VisibilityProbe) };

test("PanelCard hides the scenario card in Basic and provides PanelVisibleContext false", () => {
  for (const def of [scenarioDef, trajectoryDef]) {
    on("basic", "motion", { panelLayout: layoutWith(def.id, { dock: "right" }) });
    const html = markup(PanelCard, { def });
    assert.match(html, /^<div class="dock-card" style="display:none"><div class="dock-card-header">/, def.id);
    assert.match(html, /<i>hidden<\/i>/, def.id);
    // Still mounted: the header and the body are in the markup.
    assert.ok(html.includes(`aria-label="Collapse ${def.title}"`));
    // Revealed: visible again.
    on("basic", "motion", { panelLayout: layoutWith(def.id, { dock: "right" }), revealed: { "motion:classic": true } });
    const revealed = markup(PanelCard, { def });
    assert.match(revealed, /^<div class="dock-card"><div class="dock-card-header">/);
    assert.match(revealed, /<i>visible<\/i>/);
    // Advanced: unchanged.
    on("advanced", "motion", { panelLayout: layoutWith(def.id, { dock: "right" }) });
    assert.match(markup(PanelCard, { def }), /^<div class="dock-card"><div class="dock-card-header">[\s\S]*<i>visible<\/i>/);
  }
  // Other cards are not level-hidden.
  const metricsDef = { id: "metrics", title: "Metrics dashboard", render: () => createElement(VisibilityProbe) };
  on("basic", "all", { panelLayout: layoutWith("metrics", { dock: "right" }) });
  assert.match(markup(PanelCard, { def: metricsDef }), /<i>visible<\/i>/);
});

test("a left-docked scenario card stays visible in Basic", () => {
  on("basic", "links", { panelLayout: layoutWith("scenario", { dock: "left" }) });
  const html = markup(PanelCard, { def: scenarioDef });
  assert.match(html, /^<div class="dock-card"><div class="dock-card-header">/);
  assert.match(html, /<i>visible<\/i>/);
});

test("a floated scenario card stays visible in Basic", () => {
  on("basic", "links", { panelLayout: layoutWith("scenario", { dock: "float" }) });
  const html = markup(FloatingLayer, {});
  assert.match(html, /^<div class="floating-layer"><div class="floating-window"/);
  assert.match(html, /<span>Scenario playback<\/span>/);
  // The window and its body carry no hiding style (gates inside the card may).
  const shell = html.slice(0, html.indexOf('<div class="fw-body"') + '<div class="fw-body"'.length + 1);
  assert.doesNotMatch(shell, /display:none/);
  assert.match(html, /<div class="fw-body">/);
});
