/**
 * UI overhaul stage 6: texts that name a card or tab depend on the level
 * (blueprint section 0, renames 1, 2, 9, 10, 11). Basic names the Motion tab,
 * because Basic hides the UE trajectory and Scenario playback cards; Advanced
 * keeps the v0.1.19 text or the listed rename.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ADVANCED_GROUPS } from "../advancedGroups";
import { ownerPanel } from "../utils/viewportOwner";
import type { ViewportOwner } from "../utils/viewportOwner";
import { PREVIEW_HINT, previewHint } from "../utils/routeInspector";
import { actorFlightHint, exportsEmptyHint, metricsTrajectoryHint, motionTimingLine } from "../utils/levelCopy";
import type { UiLevel } from "../uiPrefs";
import { OwnerBannerView } from "../components/ViewportOwnerBanner";
import { markup } from "./renderMarkup";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

const SCENARIO: ViewportOwner = { kind: "scenario", frame: 0, frames: 4, timeS: 0, stale: false };
const TRAJECTORY: ViewportOwner = {
  kind: "trajectory",
  run: "routes",
  ueIds: ["rx_001"],
  missingIds: [],
  staticIds: [],
  step: 0,
  steps: 8,
  perReceiver: false,
  stale: false,
};
const PLAYBACK: ViewportOwner = { kind: "playback", rxId: null, frame: 0, frames: 4, stale: false };
const PREVIEW: ViewportOwner = { kind: "preview", deviceId: "rx_001", timeS: 0, durationS: 5 };

test("ownerPanel in Basic returns Results › Motion and in Advanced the PanelHost titles", () => {
  assert.equal(ownerPanel(SCENARIO, "basic"), "Results › Motion");
  assert.equal(ownerPanel(TRAJECTORY, "basic"), "Results › Motion");
  assert.equal(ownerPanel(SCENARIO, "advanced"), "Results › Scenario playback");
  assert.equal(ownerPanel(TRAJECTORY, "advanced"), "Results › UE trajectory");
  // Without a level: the Advanced (v0.1.19) text.
  assert.equal(ownerPanel(SCENARIO), "Results › Scenario playback");
  assert.equal(ownerPanel(TRAJECTORY), "Results › UE trajectory");
  // Owners the rename does not cover keep their panel at both levels.
  for (const level of ["basic", "advanced"] as UiLevel[]) {
    assert.equal(ownerPanel(PLAYBACK, level), "Results › GT vs DT playback");
    assert.equal(ownerPanel(PREVIEW, level), "Inspector › Route");
    assert.equal(ownerPanel({ kind: "scene" }, level), null);
  }
  const host = readFileSync(join(SRC, "components", "PanelHost.tsx"), "utf8");
  assert.ok(host.includes('title: "Scenario playback"') && host.includes('title: "UE trajectory"'));
});

/** Basic texts that name where to go. */
function basicTexts(): string[] {
  return [
    previewHint("basic"),
    actorFlightHint("basic"),
    metricsTrajectoryHint("basic"),
    exportsEmptyHint(false),
    motionTimingLine("basic"),
    ownerPanel(SCENARIO, "basic") ?? "",
    ownerPanel(TRAJECTORY, "basic") ?? "",
  ];
}

test("previewHint, the actor hint, the Metrics hint and the Exports empty hint in Basic name no card, section or action listed in ADVANCED_GROUPS", () => {
  const names = Object.values(ADVANCED_GROUPS).flatMap((g) => g.names);
  for (const text of basicTexts()) {
    for (const name of names) {
      assert.ok(!text.includes(name), `Basic text "${text}" names the hidden "${name}"`);
    }
  }
});

test("the Advanced variants equal the v0.1.19 strings or the listed renames", () => {
  // Rename 10: Advanced unchanged, PREVIEW_HINT stays the Advanced text.
  assert.equal(previewHint("advanced"), "Preview moves the marker only. For rays along the route use Results › UE trajectory.");
  assert.equal(PREVIEW_HINT, previewHint("advanced"));
  assert.equal(previewHint("basic"), "Preview moves the marker only. For rays along the route use Results › Motion.");
  // Rename 1 (both levels changed: the v0.1.19 text was wrong).
  assert.equal(actorFlightHint("advanced"), "Animates in Results › UE trajectory.");
  assert.equal(actorFlightHint("basic"), "Animates in Results › Motion.");
  // Rename 2 (both levels changed: there is no "Trajectory panel").
  assert.equal(
    metricsTrajectoryHint("advanced"),
    "Simulate a trajectory (UE trajectory card) to plot RSS / SNR / delay spread over time.",
  );
  assert.equal(
    metricsTrajectoryHint("basic"),
    "Simulate a trajectory (Results › Motion) to plot RSS / SNR / delay spread over time.",
  );
  // Rename 11 (stage 2): Advanced unchanged.
  assert.equal(
    exportsEmptyHint(true),
    "Run Export RFData, Channel dataset (.npz) or Sensing dataset (.npz) from Actions ▾; the exported files are listed here.",
  );
  assert.equal(
    exportsEmptyHint(false),
    "Run Export RFData or Channel dataset (.npz) from Actions ▾; the exported files are listed here.",
  );
  // The Motion card's trajectory timing line.
  assert.equal(motionTimingLine("advanced"), "8 points along each route (change it in the UE trajectory card).");
  assert.equal(motionTimingLine("basic"), "8 points along each route (more options: Advanced).");
});

test("the banner names Results › Motion in Basic and the card in Advanced", () => {
  const props = {
    owner: SCENARIO,
    scene: null,
    drivenLine: null,
    visualTip: false,
    chipOwner: null,
    onBackToScene: () => undefined,
    onOpenResults: () => undefined,
  };
  assert.match(markup(OwnerBannerView, { ...props, level: "basic" }), /\(Results › Motion\)/);
  assert.match(markup(OwnerBannerView, { ...props, level: "advanced" }), /\(Results › Scenario playback\)/);
  assert.match(markup(OwnerBannerView, props), /\(Results › Scenario playback\)/, "no level: Advanced");
});

test("the sites use the level-dependent texts", () => {
  const inspector = readFileSync(join(SRC, "components", "InspectorPanel.tsx"), "utf8");
  assert.doesNotMatch(inspector, /Animates in Results → Scenario playback\./);
  assert.match(inspector, /actorFlightHint\(uiLevel\)/);
  const metrics = readFileSync(join(SRC, "components", "MetricsPanel.tsx"), "utf8");
  assert.doesNotMatch(metrics, /Trajectory panel/);
  assert.match(metrics, /metricsTrajectoryHint\(uiLevel\)/);
  const route = readFileSync(join(SRC, "components", "DeviceRouteSection.tsx"), "utf8");
  assert.match(route, /previewHint\(p\.uiLevel \?\? "advanced"\)/);
  assert.match(route, /<RouteSectionView\s+uiLevel=\{uiLevel\}/);
  const exportsSrc = readFileSync(join(SRC, "components", "results", "ExportsSection.tsx"), "utf8");
  assert.match(exportsSrc, /exportsEmptyHint\(sensingActionShown\)/);
  const banner = readFileSync(join(SRC, "components", "ViewportOwnerBanner.tsx"), "utf8");
  assert.match(banner, /ownerPanel\(p\.owner, p\.level\)/);
});
