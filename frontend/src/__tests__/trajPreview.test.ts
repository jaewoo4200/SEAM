/**
 * Review REACT-3: the UE trajectory card stays mounted while collapsed (audit
 * B3), so it must not draw its dashed preview in the viewport then: the
 * card that owns the line is not visible.
 * Rendered with react-dom/server (no DOM needed). Run with `npm test`.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";

import { PanelCard } from "../components/PanelHost";
import { usePanelVisible } from "../components/panelVisibility";
import { trajPreviewFor } from "../utils/trajPreview";
import type { Vec3 } from "../types/api";
import { useAppStore } from "../store/appStore";
import { markup } from "./renderMarkup";

// UI overhaul stage 2: these tests pin v0.1.19 markup, which is the Advanced
// level on the All tab (the store starts Basic with empty storage).
Object.assign(useAppStore.getInitialState(), { uiLevel: "advanced", resultsTab: "all" });

const start: Vec3 = [0, 0, 1.5];
const end: Vec3 = [10, 0, 1.5];

test("a hidden trajectory card publishes no preview", () => {
  assert.equal(trajPreviewFor(false, [], start, end), null);
  assert.equal(trajPreviewFor(false, [{ waypoints: [start, end, start] }], start, end), null);
});

test("a visible card previews the last drawn route, else the start-end segment", () => {
  assert.deepEqual(trajPreviewFor(true, [], start, end), [start, end]);
  const a: Vec3[] = [end, start];
  const b: Vec3[] = [start, [5, 5, 1.5], end];
  assert.deepEqual(trajPreviewFor(true, [{ waypoints: a }, { waypoints: b }], start, end), b);
});

function VisibilityProbe() {
  return createElement("i", null, usePanelVisible() ? "visible" : "hidden");
}

// Server rendering reads the store's initial (fresh-profile) layout:
// UE trajectory collapsed, Metrics expanded.
test("a dock card tells its content whether its body is visible", () => {
  const trajectory = { id: "trajectory", title: "UE trajectory", render: () => createElement(VisibilityProbe) };
  assert.match(markup(PanelCard, { def: trajectory }), /<i>hidden<\/i>/);
  const metrics = { id: "metrics", title: "Metrics dashboard", render: () => createElement(VisibilityProbe) };
  assert.match(markup(PanelCard, { def: metrics }), /<i>visible<\/i>/);
});

test("content outside a dock card (a floating window) counts as visible", () => {
  assert.match(markup(VisibilityProbe, {}), /<i>visible<\/i>/);
});
