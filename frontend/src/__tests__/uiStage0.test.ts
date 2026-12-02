/**
 * UI stage 0 quick wins: the pure helpers behind the radio-map legend label,
 * the default (collapsed) panel layout and "Reset panel layout".
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { radioMapMetricLabel } from "../utils/radioMapMetric";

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
