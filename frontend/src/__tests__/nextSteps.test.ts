/**
 * UI overhaul stage 5: the Basic-only "Next steps" card for a scene without a
 * TX or an RX (blueprint stage 5, exact copy). The pure view decides the lead
 * and the rows; the component renders it in Basic only.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { useAppStore } from "../store/appStore";
import type { AppState } from "../store/appStore";
import NextStepsCard from "../components/NextStepsCard";
import { focusAfterRow, nextStepsView } from "../utils/nextSteps";
import type { NextStepsSession } from "../utils/nextSteps";
import type { Device, PathResultSet, Prim, Scene } from "../types/api";
import { markup } from "./renderMarkup";
import { device } from "./fixtures/sampleDemoDevices";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

const TX = device("tx_001", "tx", [0, 0, 10]);
const RX = device("rx_001", "rx", [10, 0, 1.5]);

function mesh(id: string, material: string | null): Prim {
  return {
    id,
    name: id,
    type: "mesh_primitive",
    parent_id: null,
    semantic_tags: [],
    mesh_ref: null,
    transform: {},
    visual: null,
    rf: { material_id: material },
  } as unknown as Prim;
}

function scene(devices: Device[], prims: Prim[] = [mesh("/ground", "itu_concrete")]): Scene {
  return {
    scene_id: "p",
    name: "p",
    prims,
    actors: [],
    devices,
    simulation_configs: [],
    result_sets: [],
  } as unknown as Scene;
}

const OPEN: NextStepsSession = { projectId: "p", shownFor: null, closed: null };
const PATHS = { result_id: "paths_1", paths: [] } as unknown as PathResultSet;

const rowIds = (v: ReturnType<typeof nextStepsView>) => v?.rows.map((r) => r.id);

test("no TX and no RX: both rows and a disabled Simulate paths", () => {
  const v = nextStepsView(scene([]), null, OPEN);
  assert.equal(v?.lead, "This scene has no transmitter and no receiver yet.");
  assert.deepEqual(rowIds(v), ["tx", "rx", "simulate"]);
  assert.deepEqual(v?.rows[0], { id: "tx", text: "Add a transmitter.", button: "+TX", title: "Add transmitter" });
  assert.deepEqual(v?.rows[1], { id: "rx", text: "Add a receiver.", button: "+RX", title: "Add receiver" });
  assert.deepEqual(v?.rows[2], {
    id: "simulate",
    text: "Then run a first solve.",
    button: "Simulate paths",
    title: "Add a TX and an RX first",
  });
  assert.equal(v?.canSimulate, false);
});

test("no TX only, no RX only", () => {
  const noTx = nextStepsView(scene([RX]), null, OPEN);
  assert.equal(noTx?.lead, "This scene has no transmitter yet.");
  assert.deepEqual(rowIds(noTx), ["tx", "simulate"]);
  const noRx = nextStepsView(scene([TX]), null, OPEN);
  assert.equal(noRx?.lead, "This scene has no receiver yet.");
  assert.deepEqual(rowIds(noRx), ["rx", "simulate"]);
});

test("a mesh prim without an RF material adds the materials row first", () => {
  const v = nextStepsView(scene([], [mesh("/ground", "itu_concrete"), mesh("/b01", null)]), null, OPEN);
  assert.deepEqual(rowIds(v), ["materials", "tx", "rx", "simulate"]);
  assert.deepEqual(v?.rows[0], {
    id: "materials",
    text: "Some geometry has no RF material: rays pass through it (Sionna).",
    button: "Open RF Materials",
  });
});

test("a scene with a TX and an RX shows no card unless it was shown this session", () => {
  assert.equal(nextStepsView(scene([TX, RX]), null, OPEN), null);
  const shown = nextStepsView(scene([TX, RX]), null, { ...OPEN, shownFor: "p" });
  assert.equal(shown?.lead, "Ready for a first run.");
  assert.deepEqual(rowIds(shown), ["simulate"]);
  assert.equal(shown?.canSimulate, true);
  assert.equal(shown?.rows[0].title, undefined);
  assert.equal(nextStepsView(scene([TX, RX]), PATHS, { ...OPEN, shownFor: "p" }), null, "a path result closes it");
  assert.equal(nextStepsView(scene([TX, RX]), null, { ...OPEN, shownFor: "other" }), null, "another project's flag");
});

test("closed for this project hides it; no project or no scene shows nothing", () => {
  assert.equal(nextStepsView(scene([]), null, { ...OPEN, closed: "p" }), null);
  assert.notEqual(nextStepsView(scene([]), null, { ...OPEN, closed: "other" }), null);
  assert.equal(nextStepsView(scene([]), null, { ...OPEN, projectId: null }), null);
  assert.equal(nextStepsView(null, null, OPEN), null);
  assert.notEqual(nextStepsView(scene([RX]), PATHS, OPEN), null, "a 0-path result with a missing TX keeps it");
});

test("focus after +TX goes to the +RX row, else Simulate paths (blueprint 1.5)", () => {
  const both = nextStepsView(scene([]), null, OPEN)?.rows ?? [];
  assert.equal(focusAfterRow(both, "tx"), "rx");
  assert.equal(focusAfterRow(both, "rx"), "simulate");
  const txOnly = nextStepsView(scene([RX]), null, OPEN)?.rows ?? [];
  assert.equal(focusAfterRow(txOnly, "tx"), "simulate");
});

// ------------------------------------------------------------------- markup

function card(level: "basic" | "advanced", devices: Device[], extra: Partial<AppState> = {}): string {
  Object.assign(useAppStore.getInitialState(), {
    projectId: "p",
    scene: scene(devices),
    pathResults: null,
    uiLevel: level,
    busy: null,
    nextStepsFor: null,
    nextStepsClosed: null,
    ...extra,
  } satisfies Partial<AppState>);
  return markup(NextStepsCard, {});
}

test("Basic markup: title, close, lead and the row buttons", () => {
  const html = card("basic", []);
  assert.match(html, /^<section class="next-steps" aria-labelledby="next-steps-title">/);
  assert.match(html, /<strong id="next-steps-title">Next steps<\/strong>/);
  assert.match(html, /<button type="button" aria-label="Close Next steps"[^>]*>×<\/button>/);
  assert.match(html, /This scene has no transmitter and no receiver yet\./);
  assert.match(html, /Add a transmitter\.[^]*<button type="button" title="Add transmitter" data-next-step="tx">\+TX<\/button>/);
  assert.match(html, /Add a receiver\.[^]*<button type="button" title="Add receiver" data-next-step="rx">\+RX<\/button>/);
  assert.match(
    html,
    /Then run a first solve\.[^]*<button type="button" title="Add a TX and an RX first" data-next-step="simulate" disabled="">Simulate paths<\/button>/,
  );
});

test("Basic markup: Simulate paths is disabled while busy", () => {
  const html = card("basic", [TX, RX], { nextStepsFor: "p", busy: "Opening p…" });
  assert.match(html, /Ready for a first run\./);
  assert.match(html, /<button type="button" data-next-step="simulate" disabled="">Simulate paths<\/button>/);
  const idle = card("basic", [TX, RX], { nextStepsFor: "p" });
  assert.match(idle, /<button type="button" data-next-step="simulate">Simulate paths<\/button>/);
});

test("Advanced renders nothing", () => {
  assert.equal(card("advanced", []), "");
  assert.equal(card("basic", [TX, RX]), "", "Basic with both kinds and no session flag");
});

test("store: marking the card shown and closing it are per project", () => {
  const s = () => useAppStore.getState();
  useAppStore.setState({ nextStepsFor: null, nextStepsClosed: null });
  s().markNextStepsShown("p");
  assert.equal(s().nextStepsFor, "p");
  s().closeNextSteps("p");
  assert.equal(s().nextStepsClosed, "p");
  assert.equal(localStorage.getItem("stw.nextSteps.v1"), null, "session state only, never persisted");
});

test("a path result from before the card showed does not close it after +TX / +RX", () => {
  // The project had a solve; then its devices were deleted. The card shows
  // (missing devices) and remembers that result; +TX and +RX keep it up, so
  // Simulate paths can take focus. Only a newer result closes it.
  const s = () => useAppStore.getState();
  useAppStore.setState({ projectId: "p", nextStepsFor: null, nextStepsClosed: null, nextStepsWith: null });
  s().markNextStepsShown("p", PATHS);
  assert.equal(s().nextStepsFor, "p");
  assert.equal(s().nextStepsWith, PATHS);
  const session = { ...OPEN, shownFor: s().nextStepsFor, shownWith: s().nextStepsWith };
  const ready = nextStepsView(scene([TX, RX]), PATHS, session);
  assert.equal(ready?.lead, "Ready for a first run.");
  assert.deepEqual(rowIds(ready), ["simulate"]);
  const NEWER = { result_id: "paths_2", paths: [] } as unknown as PathResultSet;
  assert.equal(nextStepsView(scene([TX, RX]), NEWER, session), null, "the first solve after it closes it");
  assert.equal(nextStepsView(scene([TX, RX]), null, session)?.lead, "Ready for a first run.", "results removed");
});

test("Basic markup: the card stays with an older path result it was shown with", () => {
  const html = card("basic", [TX, RX], { nextStepsFor: "p", nextStepsWith: PATHS, pathResults: PATHS });
  assert.match(html, /Ready for a first run\./);
  assert.match(html, /<button type="button" data-next-step="simulate">Simulate paths<\/button>/);
});

test("the card records the result it shows with while a TX or an RX is missing", () => {
  // The effect runs only in a browser; its rule is pinned here.
  const src = readFileSync(join(SRC, "components", "NextStepsCard.tsx"), "utf8");
  assert.match(src, /const missingShown = view !== null && !view\.canSimulate;/);
  assert.match(src, /if \(missingShown && projectId\) markShown\(projectId, pathResults\);/);
});
