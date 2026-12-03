/**
 * The viewport owner banner and the pick banner (components/ViewportOwnerBanner.tsx):
 * texts per owner, the Back to scene action, the driven-device line, the
 * Visual chip, the multi-pick Finish button, and the store adapter
 * communicationRays.viewportOwner, whose owner must match the rays the
 * viewport draws (communicationRaySource).
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { markup } from "./renderMarkup";
import { useAppStore } from "../store/appStore";
import type { AppState } from "../store/appStore";
import { communicationRaySource, viewportOwner } from "../communicationRays";
import {
  OwnerBannerView,
  PickBannerView,
  ownerBannerText,
  pickBannerText,
  visualChipOwner,
} from "../components/ViewportOwnerBanner";
import type { ViewportOwner } from "../utils/viewportOwner";
import type {
  Device,
  PlaybackResultSet,
  Scene,
  ScenarioResultSet,
  TrajectoryResultSet,
  TrajectorySample,
  Vec3,
} from "../types/api";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

// ------------------------------------------------------------ fixtures

const ROUTE = { waypoints: [[0, 0, 1.5], [10, 0, 1.5]] as Vec3[], dt_s: 1, speed_m_s: 2, mode: "once" as const };

function dev(id: string, over: Partial<Device> = {}): Device {
  return {
    id, name: id, kind: id.startsWith("tx") ? "tx" : "rx", position: [0, 0, 1.5],
    orientation_deg: [0, 0, 0], power_dbm: 30,
    antenna: { pattern: "iso", polarization: "cross", num_rows: 1, num_cols: 1 }, color: "#2e9bff",
    ...over,
  } as Device;
}

/** tx_001, rx_001 (routed), rx_002 (fixed). */
function scene(): Scene {
  return {
    scene_id: "s", prims: [], actors: [],
    devices: [dev("tx_001"), dev("rx_001", { route: ROUTE }), dev("rx_002")],
  } as unknown as Scene;
}

function scenarioResult(frames = 4): ScenarioResultSet {
  return {
    result_id: "sc", kind: "scenario", backend: "mock", simulation_config_id: "c", created_at: null,
    warnings: [], metadata: {},
    frames: Array.from({ length: frames }, (_, i) => ({
      time_s: i * 0.5, actor_states: [], device_states: [], links: [], paths: null,
    })),
  } as unknown as ScenarioResultSet;
}

function trajectoryResult(ueIds: string[], metadata: Record<string, unknown>, steps = 3): TrajectoryResultSet {
  const samples: TrajectorySample[] = [];
  for (let k = 0; k < steps; k++) {
    for (const ue_id of ueIds) {
      samples.push({ time_s: k, ue_id, position: [k, 0, 1.5], rss_dbm: null, path_gain_db: null,
        sinr_db: null, rms_delay_spread_ns: null, path_count: 0, strongest_delay_ns: null, paths: null });
    }
  }
  return { result_id: "tr", kind: "trajectory", backend: "mock", simulation_config_id: "c",
    created_at: null, ue_id: ueIds[0], samples, warnings: [], metadata };
}

function playbackResult(): PlaybackResultSet {
  return {
    result_id: "pb", kind: "playback", backend: "mock", simulation_config_id: "c", created_at: null,
    tx_id: "tx_001", rx_id: "rx_002", warnings: [], metadata: {},
    frames: [0, 1].map((index) => ({ index, time_s: index, rx_position: [index, 0, 1.5] as Vec3,
      beam_azimuth_deg: [], beam_power_dbm: [], best_beam_deg: null, rss_dbm: null,
      rss_coherent_dbm: null, tau_rms_ns: null, n_paths: 0, paths: [] })),
  } as PlaybackResultSet;
}

function state(over: Partial<AppState> = {}): AppState {
  return {
    ...useAppStore.getState(),
    projectId: "p", mode: "results", scene: scene(), showPaths: true, autoPaths: true,
    dragPathPreview: null, showScenario: false, scenario: null, scenarioFrame: 0,
    showPlayback: false, playback: null, playbackFrame: 0, showTrajectoryRays: false,
    trajPlaying: false, trajFrame: 0, trajUeFrames: {}, trajectory: null, routePreview: null,
    sceneEpoch: 3, resultEpochs: { scenario: 3, trajectory: 3 },
    ...over,
  };
}

function traj(over: Partial<Extract<ViewportOwner, { kind: "trajectory" }>> = {}): ViewportOwner {
  return { kind: "trajectory", run: "routes", ueIds: ["rx_001"], missingIds: [], staticIds: [],
    step: 1, steps: 8, perReceiver: false, stale: false, ...over };
}

const noop = () => {};

function bannerHtml(owner: ViewportOwner, over: Partial<Parameters<typeof OwnerBannerView>[0]> = {}): string {
  return markup(OwnerBannerView, {
    owner, scene: scene(), drivenLine: null, visualTip: false, chipOwner: null,
    onBackToScene: noop, onOpenResults: noop, ...over,
  });
}

// ---------------------------------------------------------------- texts

test("banner text names each owner with its clock", () => {
  const sc = scene();
  assert.equal(ownerBannerText({ kind: "scene" }, sc), "Scene");
  assert.equal(
    ownerBannerText({ kind: "scenario", frame: 4, frames: 20, timeS: 2, stale: false }, sc),
    "Scenario · frame 5 / 20 · t = 2.00 s",
  );
  assert.equal(
    ownerBannerText({ kind: "scenario", frame: 0, frames: 2, timeS: 0, stale: true }, sc),
    "Scenario · frame 1 / 2 · t = 0.00 s · stale",
  );
  assert.equal(
    ownerBannerText({ kind: "playback", rxId: "rx_002", frame: 1, frames: 2, stale: false }, sc),
    "GT vs DT playback · rx_002 · frame 2 / 2",
  );
  assert.equal(
    ownerBannerText({ kind: "preview", deviceId: "rx_001", timeS: 1.25, durationS: 5 }, sc),
    "Route preview · rx_001 · t = 1.3 / 5.0 s",
  );
  assert.equal(ownerBannerText(traj(), sc), "RX route playback · rx_001 · step 2 / 8");
});

test("trajectory banner suffixes: scrub, missing receivers, stale, straight run over a routed receiver", () => {
  const sc = scene();
  assert.equal(
    ownerBannerText(traj({ ueIds: ["rx_001", "rx_009"], missingIds: ["rx_009"], run: "other",
      perReceiver: true, stale: true }), sc),
    "Trajectory playback · rx_001, rx_009 · step 2 / 8 · per-receiver scrub · rx_009 is no longer in the scene · stale",
  );
  assert.equal(
    ownerBannerText(traj({ run: "straight" }), sc),
    "Straight-line run · rx_001 · step 2 / 8 · rx_001 (not its saved route)",
  );
  assert.equal(
    ownerBannerText(traj({ run: "straight", ueIds: ["rx_002"] }), sc),
    "Straight-line run · rx_002 · step 2 / 8",
  );
});

// --------------------------------------------------------------- markup

test("the scene banner is muted and offers no action", () => {
  const html = bannerHtml({ kind: "scene" });
  assert.match(html, /class="owner-banner muted"/);
  assert.match(html, />Scene</);
  assert.doesNotMatch(html, /Back to scene/);
});

test("a clock owner offers Back to scene and names the panel that controls it", () => {
  const html = bannerHtml({ kind: "scenario", frame: 4, frames: 20, timeS: 2, stale: false });
  assert.match(html, /class="owner-banner"/);
  assert.match(html, /Scenario · frame 5 \/ 20 · t = 2.00 s/);
  assert.match(html, /\(Results › Scenario playback\)/);
  assert.match(html, /<button[^>]*>Back to scene<\/button>/);
});

test("the banner uses its own clickable class, never the pass-through viewer-banner", () => {
  const html = bannerHtml(traj());
  assert.doesNotMatch(html, /viewer-banner/);
  const css = readFileSync(join(SRC, "index.css"), "utf8");
  const rule = css.match(/\.owner-banner\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(rule, /pointer-events:\s*auto/);
});

test("the selected driven device gets a second line", () => {
  const html = bannerHtml(traj(), { drivenLine: "rx_001 moves with the RX route playback. Back to scene to move or delete it here." });
  assert.match(html, /class="owner-banner-line"[^>]*>rx_001 moves with the RX route playback\./);
});

test("in Visual the banner says an edit ends the view", () => {
  const html = bannerHtml(traj(), { visualTip: true });
  assert.match(html, /title="Moving or editing a device ends this view \(Auto update\)\."/);
  assert.doesNotMatch(bannerHtml(traj()), /ends this view/);
});

test("Visual chip: a clock shown only in Results offers Open Results and Back to scene", () => {
  const chip: ViewportOwner = { kind: "scenario", frame: 0, frames: 2, timeS: 0, stale: false };
  const html = bannerHtml({ kind: "scene" }, { chipOwner: chip });
  assert.match(html, /Scenario is shown in Results/);
  assert.match(html, /<button[^>]*>Open Results<\/button>/);
  assert.match(html, /<button[^>]*>Back to scene<\/button>/);
});

test("visualChipOwner: only in Visual, only when the clock is not drawn there", () => {
  const scenarioOn = { showScenario: true, scenario: scenarioResult() };
  // Auto update off: Visual draws the scene, Results draws the scenario.
  const hidden = state({ ...scenarioOn, mode: "visual", autoPaths: false });
  assert.equal(viewportOwner(hidden).kind, "scene");
  assert.equal(visualChipOwner(hidden)?.kind, "scenario");
  // Auto update on: Visual draws it itself, so no chip.
  assert.equal(visualChipOwner(state({ ...scenarioOn, mode: "visual" })), null);
  // Results: never a chip.
  assert.equal(visualChipOwner(state({ ...scenarioOn })), null);
  // Nothing playing: no chip.
  assert.equal(visualChipOwner(state({ mode: "visual", autoPaths: false })), null);
});

// ------------------------------------------------------------ pick banner

test("multi picks say how to save and discard, with a Finish button", () => {
  const pick = { label: "Route for rx_001", count: "multi" as const, minPoints: 1 };
  assert.equal(pickBannerText(pick, 2), "Route for rx_001 · 2 points · Enter or Esc saves · × discards");
  const html = markup(PickBannerView, { pick, points: 2, onFinish: noop, onDiscard: noop });
  assert.match(html, /<button[^>]*>Finish \(2\)<\/button>/);
  assert.doesNotMatch(html, /<button[^>]*disabled=""[^>]*>Finish/);
  const none = markup(PickBannerView, { pick, points: 0, onFinish: noop, onDiscard: noop });
  assert.match(none, /<button[^>]*disabled=""[^>]*>Finish \(0\)<\/button>/);
  // Default minimum of a multi pick is 2 points.
  const one = markup(PickBannerView, { pick: { label: "Waypoints", count: "multi" }, points: 1,
    onFinish: noop, onDiscard: noop });
  assert.match(one, /<button[^>]*disabled=""[^>]*>Finish \(1\)<\/button>/);
});

test("fixed-count picks keep their text and have no Finish button", () => {
  const html = markup(PickBannerView, { pick: { label: "Trajectory start → end", count: 2 }, points: 1,
    onFinish: noop, onDiscard: noop });
  assert.match(html, /Click to place: <strong>Trajectory start → end<\/strong> \(1\/2\)/);
  assert.match(html, /orbit freely, Esc cancels/);
  assert.doesNotMatch(html, /Finish/);
  assert.match(html, /class="viewer-banner pick-banner"/);
});

test("the pick banner and its buttons take clicks", () => {
  const css = readFileSync(join(SRC, "index.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)];
  const clickable = (selector: string) => rules.some(([, sel, body]) =>
    sel.split(",").map((s) => s.trim()).includes(selector) && /pointer-events:\s*auto/.test(body));
  // .viewer-banner sets pointer-events: none; the pick banner must undo it.
  assert.ok(clickable(".pick-banner"), "a .pick-banner rule sets pointer-events: auto");
  assert.ok(clickable(".pick-banner button"), "a .pick-banner button rule sets pointer-events: auto");
});

// --------------------------------------------- the store adapter

test("owner precedence equals communicationRaySource", () => {
  const cases: Partial<AppState>[] = [
    {},
    { showScenario: true, scenario: scenarioResult() },
    { showPlayback: true, playback: playbackResult() },
    { showTrajectoryRays: true, trajectory: trajectoryResult(["rx_001"], { ue_ids: ["rx_001"] }) },
    { showScenario: true, scenario: scenarioResult(), showPlayback: true, playback: playbackResult() },
    { showPlayback: true, playback: playbackResult(), trajFrame: 2,
      trajectory: trajectoryResult(["rx_001"], { ue_ids: ["rx_001"] }) },
    { routePreview: { deviceId: "rx_001", timeS: 1 } },
  ];
  const kindOf: Record<string, string> = { paths: "scene", scenario: "scenario", playback: "playback",
    trajectory: "trajectory" };
  for (const over of cases) {
    const s = state(over);
    const owner = viewportOwner(s).kind;
    const expected = kindOf[communicationRaySource(s)];
    // A route preview owns the viewport only where no clock does.
    assert.equal(owner === "preview" ? "scene" : owner, expected, JSON.stringify(Object.keys(over)));
  }
});
