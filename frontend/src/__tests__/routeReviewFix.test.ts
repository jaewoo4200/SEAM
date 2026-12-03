/**
 * Review fixes of feat/device-route (route-review-ux findings UX-1..UX-9).
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { markup } from "./renderMarkup";
import { OwnerBannerView } from "../components/ViewportOwnerBanner";
import MotionPathEditor from "../components/MotionPathEditor";

import { pickFinishesOnEnter } from "../utils/sceneShortcuts";
import type { KeyTargetLike } from "../utils/sceneShortcuts";
import { deleteRefusedNotice, viewportDeleteKey } from "../utils/viewportOwner";
import type { ViewportOwner } from "../utils/viewportOwner";
import type { Device, Scene, Vec3 } from "../types/api";
import { useAppStore } from "../store/appStore";
import { motionLayers } from "../utils/motionLayers";
import { trajectoryStepS } from "../trajectoryUtils";
import { deviceDragPose, routeDrawOffset } from "../utils/devicePose";
import type { TrajectoryResultSet, TrajectorySample } from "../types/api";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

const ROUTE = { waypoints: [[0, 0, 1.5], [10, 0, 1.5]] as Vec3[], dt_s: 1, speed_m_s: 2, mode: "once" as const };

function dev(id: string, over: Partial<Device> = {}): Device {
  return {
    id,
    name: id,
    kind: id.startsWith("tx") ? "tx" : "rx",
    position: [0, 0, 1.5],
    orientation_deg: [0, 0, 0],
    power_dbm: 30,
    antenna: { pattern: "iso", polarization: "cross", num_rows: 1, num_cols: 1 },
    color: "#2e9bff",
    ...over,
  };
}

function scene(): Scene {
  return {
    scene_id: "s",
    prims: [],
    devices: [dev("tx_001"), dev("rx_001", { route: ROUTE })],
    actors: [],
  } as unknown as Scene;
}

function el(tagName: string, matches: string[] = [], editable = false): KeyTargetLike {
  return {
    tagName,
    isContentEditable: editable,
    closest: (selector: string) =>
      selector
        .split(",")
        .map((s) => s.trim())
        .some((s) => matches.includes(s))
        ? {}
        : null,
  };
}

// ------------------------------------------------ UX-1: Enter during a pick

test("Enter finishes a multi pick only when no field or control has the focus", () => {
  // A free Enter (page body, the 3D canvas) means the banner's Finish.
  assert.equal(pickFinishesOnEnter(null), true);
  assert.equal(pickFinishesOnEnter(el("BODY")), true);
  assert.equal(pickFinishesOnEnter(el("CANVAS", ['[data-delete-scope="viewport"]'])), true);
  // A focused button (the banner's x "Discard the points") activates itself.
  assert.equal(pickFinishesOnEnter(el("BUTTON", ["button"])), false);
  assert.equal(pickFinishesOnEnter(el("SPAN", ['[role="button"]'])), false);
  // Fields keep their own Enter.
  assert.equal(pickFinishesOnEnter(el("INPUT")), false);
  assert.equal(pickFinishesOnEnter(el("select")), false);
  assert.equal(pickFinishesOnEnter(el("DIV", [], true)), false);
});

// ------------------------------- UX-3: a refused Delete of a static device

test("a refused viewport Delete says 'moving' only for a device that moves", () => {
  const scenario: ViewportOwner = { kind: "scenario", frame: 4, frames: 20, timeS: 2, stale: false };
  const s = scene();
  assert.equal(
    deleteRefusedNotice(scenario, { kind: "device", id: "rx_001" }, s),
    "rx_001 is moving with the Scenario. Back to scene to delete it here, or delete it in the scene tree.",
  );
  // The fixed TX: the banner says the scenario shows frame poses, so does the notice.
  assert.equal(
    deleteRefusedNotice(scenario, { kind: "device", id: "tx_001" }, s),
    "The Scenario is showing frame poses. Back to scene to delete tx_001 here, or delete it in the scene tree.",
  );
  const key = {
    key: "Delete", mode: "visual" as const, target: "viewport" as const, dialogOpen: false,
    hasModifier: false, repeat: false, selectedDeviceId: "tx_001", selectedActorId: null,
  };
  assert.equal(
    viewportDeleteKey(key, scenario, true, s).notice,
    "The Scenario is showing frame poses. Back to scene to delete tx_001 here, or delete it in the scene tree.",
  );
  // An actor in a scenario is shown at its frame pose too.
  assert.equal(
    viewportDeleteKey({ ...key, selectedDeviceId: null, selectedActorId: "car_001" }, scenario, true, s).notice,
    "The Scenario is showing frame poses. Back to scene to delete car_001 here, or delete it in the scene tree.",
  );
});

// --------------------- UX-5: a clock view started after a paused preview

test("showing a clock view ends the route preview, so the next start leaves the clock", () => {
  assert.equal(motionLayers("trajectory").routePreview, null);
  assert.equal(motionLayers("scenario").routePreview, null);
  assert.equal(motionLayers("playback").routePreview, null);
  assert.equal("routePreview" in motionLayers("static"), false);

  useAppStore.setState({ scene: scene(), routePreview: null, ...motionLayers("static") });
  const st = () => useAppStore.getState();
  st().setRoutePreview({ deviceId: "rx_001", timeS: 3 });
  // Results > UE trajectory: play a run that contains rx_001.
  useAppStore.setState({ ...motionLayers("trajectory"), trajPlaying: true });
  assert.equal(st().routePreview, null);
  // Back in Visual, press the play button of rx_001's Route again.
  st().setRoutePreview({ deviceId: "rx_001", timeS: 0.1 });
  assert.equal(st().showTrajectoryRays, false);
  assert.equal(st().trajPlaying, false);
  assert.deepEqual(st().routePreview, { deviceId: "rx_001", timeS: 0.1 });
});

// ------------------------- UX-9: playback pace from the played result

function sample(ue_id: string, time_s: number): TrajectorySample {
  return {
    time_s, ue_id, position: [0, 0, 1.5], rss_dbm: null, path_gain_db: null, sinr_db: null,
    rms_delay_spread_ns: null, path_count: 0, strongest_delay_ns: null,
  } as TrajectorySample;
}

function traj(samples: TrajectorySample[]): TrajectoryResultSet {
  return { samples } as unknown as TrajectoryResultSet;
}

test("the playback step is the played result's own sample time step", () => {
  // Two receivers, step-major, dt 2.105 s: the panel's include boxes or point
  // count do not change how fast the stored run replays.
  const two = traj([sample("rx_001", 0), sample("rx_002", 0), sample("rx_001", 2.105), sample("rx_002", 2.105)]);
  assert.equal(trajectoryStepS(two), 2.105);
  // Nothing to read: one step, no result, or a non-increasing time.
  assert.equal(trajectoryStepS(traj([sample("rx_001", 0)])), null);
  assert.equal(trajectoryStepS(null), null);
  assert.equal(trajectoryStepS(traj([sample("rx_001", 1), sample("rx_001", 1)])), null);
});

// ------------------------- UX-6 / UX-8: the owner banner's live region and place

const noop = () => {};
const SCENARIO: ViewportOwner = { kind: "scenario", frame: 4, frames: 20, timeS: 2, stale: false };

function bannerHtml(owner: ViewportOwner, besidePanel = false): string {
  return markup(OwnerBannerView, {
    owner, scene: scene(), drivenLine: null, visualTip: false, chipOwner: null,
    onBackToScene: noop, onOpenResults: noop, besidePanel,
  });
}

test("the banner's live region holds only the owner's name, not the ticking clock or the buttons", () => {
  const html = bannerHtml(SCENARIO);
  const live = [...html.matchAll(/role="status"[^>]*>([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(live, ["Viewport: Scenario"]);
  assert.doesNotMatch(html, /<div[^>]*class="owner-banner"[^>]*role="status"/);
  // The clock text stays visible.
  assert.match(html, /Scenario · frame 5 \/ 20 · t = 2.00 s/);
  const preview = bannerHtml({ kind: "preview", deviceId: "rx_001", timeS: 1.25, durationS: 5 });
  assert.deepEqual([...preview.matchAll(/role="status"[^>]*>([^<]*)</g)].map((m) => m[1]), ["Viewport: Route preview"]);
});

test("the banner moves beside an open viewport panel or shortcut legend", () => {
  assert.match(bannerHtml(SCENARIO, true), /class="owner-banner beside-panel"/);
  assert.match(bannerHtml(SCENARIO), /class="owner-banner"/);
  const css = readFileSync(join(SRC, "index.css"), "utf8");
  const px = (sel: string, prop: string): number => {
    const rule = css.match(new RegExp(sel.replace(/\./g, "\\.") + "\\s*\\{[^}]*\\}"))?.[0] ?? "";
    return Number(rule.match(new RegExp(`(?:^|[\\s;{])${prop}:\\s*(\\d+)px`))?.[1] ?? NaN);
  };
  const panelRight = px(".viewport-panel", "left") + px(".viewport-panel", "width");
  assert.equal(px(".hotkey-legend", "left") + px(".hotkey-legend", "width"), panelRight);
  assert.ok(px(".owner-banner.beside-panel", "left") > panelRight, "banner clears the 236 px panels");
});

// ------------------------------- UX-7: names of the waypoint fields

test("every waypoint field is named by its row and axis", () => {
  const html = markup(MotionPathEditor, {
    route: { ...ROUTE, waypoints: [[0, 0, 1.5], [10, 0, 1.5], [10, 5, 1.5]] as Vec3[] },
    disabled: false, highlightIndex: null, onHighlight: noop, onCommit: noop, onPickWaypoint: noop,
  });
  for (const [i, row] of [[0, "start"], [1, "2"], [2, "3"]] as const) {
    ["X", "Y", "Z"].forEach((axis, k) => {
      const tag = html.match(new RegExp(`<input[^>]*data-wp="${i}:${k}"[^>]*>`))?.[0] ?? "";
      assert.ok(tag.includes(`aria-label="Waypoint ${row} ${axis} (m)"`), tag);
    });
  }
});

// ------------------- UX-4: the dashed route follows a drag with Auto update off

test("a routed receiver's drag pose comes from the gizmo when no ray preview runs", () => {
  const rx = dev("rx_001", { route: ROUTE });
  const live = { id: "rx_001", position: [3, 4, 1.5] as Vec3 };
  // Auto update off or Paths hidden: no preview move, the gizmo's live pose.
  assert.deepEqual(deviceDragPose(rx, null, undefined, live), [3, 4, 1.5]);
  assert.deepEqual(routeDrawOffset(rx, deviceDragPose(rx, null, undefined, live)), [3, 4, 0]);
  // The ray preview's move wins when it runs; another device's drag is not ours.
  const move = { kind: "device" as const, id: "rx_001", position: [1, 1, 1.5] as Vec3 };
  assert.deepEqual(deviceDragPose(rx, move, undefined, live), [1, 1, 1.5]);
  assert.equal(deviceDragPose(rx, null, undefined, { id: "rx_002", position: [9, 9, 9] }), null);
  assert.equal(deviceDragPose(rx, null, undefined, null), null);
  // A rider follows its dragged actor by the actor's delta.
  const actorMove = { kind: "actor" as const, id: "uav_001", position: [10, 0, 30] as Vec3 };
  const actor = { position: [0, 0, 30] as Vec3, attached_device_ids: ["rx_001"] };
  assert.deepEqual(deviceDragPose(rx, actorMove, actor, null), [10, 0, 1.5]);
});
