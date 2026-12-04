/**
 * Q13 (Links <= 52 after the checklist): in Basic the Metrics dashboard keeps
 * its figures but hides their per-figure PNG / SVG / CSV buttons behind one
 * "1 advanced option" line (P6); Export all (CSV) stays. Advanced renders the
 * v0.1.19 markup (no line, no style on the buttons' span).
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement, useRef } from "react";

import { useAppStore } from "../store/appStore";
import type { AppState } from "../store/appStore";
import MetricsPanel from "../components/MetricsPanel";
import { ChartFrame } from "../charts";
import type { ChannelAnalysisResult } from "../types/api";
import { markup } from "./renderMarkup";

function serveState(partial: Partial<AppState>): void {
  Object.assign(useAppStore.getInitialState(), partial);
}

const RESULT: ChannelAnalysisResult = {
  tx_id: "tx_001",
  rx_id: "rx_001",
  backend: "mock",
  frequency_hz: 3.5e9,
  bandwidth_hz: 100e6,
  distance_3d_m: 20,
  rss_dbm: -60,
  rt_path_loss_db: 80,
  snr_db: 30,
  shannon_capacity_mbps: 500,
  num_paths: 2,
  k_factor_db: 5,
  mean_delay_ns: 10,
  rms_delay_spread_ns: 3,
  coherence_bandwidth_mhz: 60,
  cir: [
    { delay_ns: 66, power_dbm: -60, phase_rad: 0, path_type: "los" } as never,
    { delay_ns: 80, power_dbm: -70, phase_rad: 0, path_type: "reflection" } as never,
  ],
  cfr_freq_offset_hz: [-1e6, 0, 1e6],
  cfr_mag_db: [-80, -79, -81],
  pl_models: [],
  warnings: [],
  metadata: {},
};

const ACTIONS_SPAN = /<span class="chart-frame-actions"( style="display:none")?>/g;

test("Basic hides each figure's PNG / SVG / CSV behind one advanced line and keeps Export all", () => {
  serveState({ uiLevel: "basic", revealed: {}, channelResult: RESULT, trajectory: null, scenario: null });
  const html = markup(MetricsPanel, {});
  const spans = [...html.matchAll(ACTIONS_SPAN)];
  assert.ok(spans.length >= 2, "the figures render");
  for (const m of spans) assert.equal(m[1], ' style="display:none"');
  assert.match(html, />Export all \(CSV\)</);
  assert.match(html, /class="adv-line" aria-expanded="false"/);
  assert.match(html, /1 advanced option<span class="adv-line-names">: Figure export \(PNG \/ SVG \/ CSV\)/);
});

test("Basic with the line revealed shows the figure buttons", () => {
  serveState({ uiLevel: "basic", revealed: { "metrics:exports": true }, channelResult: RESULT });
  const html = markup(MetricsPanel, {});
  const spans = [...html.matchAll(ACTIONS_SPAN)];
  assert.ok(spans.length >= 2);
  for (const m of spans) assert.equal(m[1], undefined);
  assert.match(html, /class="adv-line" aria-expanded="true"/);
});

test("Advanced renders the figure buttons with no line (v0.1.19 markup)", () => {
  serveState({ uiLevel: "advanced", revealed: {}, channelResult: RESULT });
  const html = markup(MetricsPanel, {});
  const spans = [...html.matchAll(ACTIONS_SPAN)];
  assert.ok(spans.length >= 2);
  for (const m of spans) assert.equal(m[1], undefined);
  assert.doesNotMatch(html, /adv-line/);
  assert.match(html, />PNG<\/button>/);
});

test("a ChartFrame outside the Metrics dashboard always shows its buttons", () => {
  serveState({ uiLevel: "basic", revealed: {} });
  function Frame() {
    const ref = useRef<SVGSVGElement>(null);
    return createElement(ChartFrame, { title: "t", name: "n", svgRef: ref, onCsv: () => {}, children: null });
  }
  const html = markup(Frame, {});
  assert.match(html, /<span class="chart-frame-actions"><button/);
  assert.equal(html.match(/<button/g)?.length, 3);
});
