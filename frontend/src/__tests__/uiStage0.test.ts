/**
 * UI stage 0 quick wins: the pure helpers behind the radio-map legend label,
 * the default (collapsed) panel layout and "Reset panel layout".
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { radioMapMetricLabel } from "../utils/radioMapMetric";
import { DOCKABLE_PANELS, normalizePanelLayout } from "../panelLayout";

// ------------------------------------------------- item 1: legend label

test("the radio-map legend names every metric with its unit", () => {
  assert.deepEqual(radioMapMetricLabel("path_gain_db"), { name: "Path gain", unit: "dB", title: "Path gain (dB)" });
  assert.deepEqual(radioMapMetricLabel("rss_dbm"), { name: "RSS", unit: "dBm", title: "RSS (dBm)" });
  assert.deepEqual(radioMapMetricLabel("sinr_db"), { name: "SINR", unit: "dB", title: "SINR (dB)" });
});

test("an SINR map is never labelled path gain", () => {
  assert.notEqual(radioMapMetricLabel("sinr_db").name, "Path gain");
});

test("an unknown metric from a newer backend falls back to its raw key, not to path gain", () => {
  const label = radioMapMetricLabel("snr_db" as never);
  assert.equal(label.name, "snr_db");
  assert.equal(label.title, "snr_db");
});

// ------------------------------------------ item 2: start collapsed

const collapsedOf = (state: ReturnType<typeof normalizePanelLayout>) =>
  Object.fromEntries(Object.entries(state.layout).map(([id, p]) => [id, p.collapsed]));

test("a fresh profile opens Metrics and starts every other dock card collapsed", () => {
  assert.deepEqual(collapsedOf(normalizePanelLayout(null)), {
    metrics: false,
    trajectory: true,
    scenario: true,
    mlDataset: true,
    channel: true,
  });
});

test("a layout stored before collapse was persisted keeps every card expanded", () => {
  // stw.panelLayout.v1 as v0.1.18 writes it: dock + float, no collapsed field.
  const stored = {
    layout: Object.fromEntries(
      DOCKABLE_PANELS.map((d, i) => [d.id, { dock: i === 1 ? "float" : "right", float: { x: 400, y: 120, w: 380, h: 420 } }]),
    ),
    z: DOCKABLE_PANELS.map((d) => d.id),
  };
  const state = normalizePanelLayout(stored);
  for (const d of DOCKABLE_PANELS) assert.equal(state.layout[d.id].collapsed, false, d.id);
  assert.equal(state.layout.trajectory.dock, "float");
});

test("a stored collapsed flag survives normalization; junk falls back per rule", () => {
  const state = normalizePanelLayout({
    layout: {
      metrics: { dock: "right", collapsed: true },
      channel: { dock: "left", collapsed: false },
      scenario: { dock: "right", collapsed: "yes" },
    },
  });
  assert.equal(state.layout.metrics.collapsed, true);
  assert.equal(state.layout.channel.collapsed, false);
  // A stored entry with a non-boolean flag is an existing user's card: expanded.
  assert.equal(state.layout.scenario.collapsed, false);
  // A panel missing from storage is new to this profile: its default.
  assert.equal(state.layout.mlDataset.collapsed, true);
});
