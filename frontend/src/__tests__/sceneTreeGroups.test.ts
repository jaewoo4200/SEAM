/**
 * UI overhaul stage 5, rule T: in Basic the scene tree groups co-located
 * sensing receivers under one collapsed "Sensing sites (n)" row; Advanced
 * keeps the v0.1.19 flat device list (blueprint 2.5 and stage 5).
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { useAppStore } from "../store/appStore";
import type { AppState } from "../store/appStore";
import type { UiLevel } from "../uiPrefs";
import SceneTree from "../components/SceneTree";
import { deviceGroups, nextSensingOpen, sensingOpenOnLevel } from "../utils/sensingSites";
import type { Scene } from "../types/api";
import { markup } from "./renderMarkup";
import { SAMPLE_DEMO_DEVICES } from "./fixtures/sampleDemoDevices";

const ids = (ds: { id: string }[]) => ds.map((d) => d.id);

test("Basic splits the co-located receivers off, in scene order", () => {
  const g = deviceGroups(SAMPLE_DEMO_DEVICES, "basic", null);
  assert.deepEqual(ids(g.rows), ["tx_001", "rx_001", "tx_002", "tx_003"]);
  assert.deepEqual(ids(g.sensing), ["tx_001_rx", "tx_002_rx", "tx_003_rx"]);
  assert.equal(g.sensingSelected, false);
  assert.equal(deviceGroups(SAMPLE_DEMO_DEVICES, "basic", "tx_002_rx").sensingSelected, true);
  assert.equal(deviceGroups(SAMPLE_DEMO_DEVICES, "basic", "rx_001").sensingSelected, false);
});

test("Advanced keeps the flat v0.1.19 list", () => {
  const g = deviceGroups(SAMPLE_DEMO_DEVICES, "advanced", "tx_002_rx");
  assert.deepEqual(ids(g.rows), ids(SAMPLE_DEMO_DEVICES));
  assert.deepEqual(g.sensing, []);
  assert.equal(g.sensingSelected, false);
});

test("selecting a grouped device opens the group; deselecting does not collapse the group", () => {
  const grouped = new Set(["tx_001_rx", "tx_002_rx"]);
  assert.equal(nextSensingOpen(false, null, "tx_001_rx", grouped), true, "selection opens");
  assert.equal(nextSensingOpen(false, null, "rx_001", grouped), false, "another device does not");
  assert.equal(nextSensingOpen(true, "tx_001_rx", null, grouped), true, "deselecting does not collapse the group");
  assert.equal(nextSensingOpen(true, "tx_001_rx", "rx_001", grouped), true, "selecting elsewhere does not collapse");
  assert.equal(nextSensingOpen(false, "tx_001_rx", "tx_001_rx", grouped), false, "an unchanged selection keeps a user collapse");
});

test("switching to Basic with a grouped device selected opens the group (review fix U-5F)", () => {
  assert.equal(sensingOpenOnLevel(false, "advanced", "basic", true), true, "Advanced -> Basic, grouped selection");
  assert.equal(sensingOpenOnLevel(false, "advanced", "basic", false), false, "no grouped selection: stays collapsed");
  assert.equal(sensingOpenOnLevel(false, "basic", "basic", true), false, "no level change keeps a user collapse");
  assert.equal(sensingOpenOnLevel(true, "basic", "advanced", false), true, "leaving Basic never collapses");
});

// ------------------------------------------------------------------- markup

function tree(level: UiLevel, devices = SAMPLE_DEMO_DEVICES, selectedDeviceId: string | null = null): string {
  const scene = {
    scene_id: "sample_demo",
    name: "Sample Demo",
    prims: [],
    actors: [],
    devices,
    simulation_configs: [],
    result_sets: [],
  } as unknown as Scene;
  Object.assign(useAppStore.getInitialState(), {
    scene,
    projectId: "sample_demo",
    uiLevel: level,
    selectedDeviceId,
    busy: null,
  } satisfies Partial<AppState>);
  return markup(SceneTree, {});
}

const names = (html: string) => [...html.matchAll(/<span class="tree-name">([^<]*)<\/span>/g)].map((m) => m[1]);

test("Basic markup: a collapsed Sensing sites (3) row after the other devices", () => {
  const html = tree("basic");
  const row = /<button[^>]*class="tree-row sensing-sites-row"[^>]*>/.exec(html)?.[0] ?? "";
  assert.ok(row, "the group row is a button");
  assert.match(row, /aria-expanded="false"/);
  assert.match(row, /type="button"/);
  assert.match(row, /title="Receivers placed at a transmitter, used for sensing. Not needed for a first link."/);
  assert.match(html, /<span class="caret" aria-hidden="true">▸<\/span><span>Sensing sites \(3\)<\/span><\/button>/);
  assert.deepEqual(names(html), ["tx_001", "rx_001", "tx_002", "tx_003"], "grouped rows are not shown collapsed");
  assert.ok(html.indexOf("tx_003</span>") < html.indexOf("Sensing sites"), "group row after the other rows");
  assert.ok(html.indexOf("Sensing sites") < html.indexOf(">Actors<"), "and before Actors");
});

test("Basic markup: a selected grouped device opens the group", () => {
  const html = tree("basic", SAMPLE_DEMO_DEVICES, "tx_002_rx");
  assert.match(html, /class="tree-row sensing-sites-row"[^>]*aria-expanded="true"|aria-expanded="true"[^>]*class="tree-row sensing-sites-row"/);
  assert.match(html, /<span class="caret" aria-hidden="true">▾<\/span><span>Sensing sites \(3\)<\/span><\/button>/);
  assert.deepEqual(names(html), ["tx_001", "rx_001", "tx_002", "tx_003", "tx_001_rx", "tx_002_rx", "tx_003_rx"]);
});

test("Advanced markup: the flat list, no group row", () => {
  const html = tree("advanced");
  assert.doesNotMatch(html, /Sensing sites/);
  assert.deepEqual(names(html), ids(SAMPLE_DEMO_DEVICES));
});

test("Basic markup without co-located receivers has no group row", () => {
  const html = tree("basic", SAMPLE_DEMO_DEVICES.slice(0, 2));
  assert.doesNotMatch(html, /Sensing sites/);
  assert.deepEqual(names(html), ["tx_001", "rx_001"]);
});

test("the Devices +TX button is the focus target tree:add-tx at both levels", () => {
  for (const level of ["basic", "advanced"] as const) {
    const html = tree(level);
    const btn = /<button[^>]*data-seam-target="tree:add-tx"[^>]*>\+TX<\/button>/.exec(html);
    assert.ok(btn, `${level}: +TX carries the target`);
    assert.match(btn[0], /title="Add transmitter"/);
  }
});
