/**
 * Review REACT-3 / REACT-4: a docked card names its collapse button after the
 * card, and tells its content whether the card body is visible (a collapsed
 * card stays mounted, so content such as the trajectory preview must ask).
 * Rendered with react-dom/server (no DOM needed). Run with `npm test`.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { PanelCard } from "../components/PanelHost";
import { useAppStore } from "../store/appStore";
import { markup } from "./renderMarkup";

// UI overhaul stage 2: these tests pin v0.1.19 markup, which is the Advanced
// level on the All tab (the store starts Basic with empty storage).
Object.assign(useAppStore.getInitialState(), { uiLevel: "advanced", resultsTab: "all" });

// Server rendering reads the store's INITIAL state (zustand getServerState),
// i.e. the fresh-profile layout: Metrics expanded, the other cards collapsed.
test("the dock-card collapse button names its card", () => {
  const scenario = { id: "scenario", title: "Scenario playback", render: () => "x" };
  assert.equal(useAppStore.getState().panelLayout.scenario.collapsed, true);
  assert.match(markup(PanelCard, { def: scenario }), /aria-label="Expand Scenario playback"/);
  const metrics = { id: "metrics", title: "Metrics dashboard", render: () => "x" };
  assert.equal(useAppStore.getState().panelLayout.metrics.collapsed, false);
  assert.match(markup(PanelCard, { def: metrics }), /aria-label="Collapse Metrics dashboard"/);
});

test("the collapse glyph is hidden from screen readers", () => {
  const def = { id: "channel", title: "Channel analysis", render: () => "x" };
  assert.match(markup(PanelCard, { def }), /<span aria-hidden="true">[▸▾]<\/span>/);
});
