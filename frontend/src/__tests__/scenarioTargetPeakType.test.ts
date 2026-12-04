/**
 * The scenario run summary (metadata.sensing.targets[id]) carries
 * rcs_model_peak_dbsm for a TR 38.901 target, as the single sensing
 * summary does. The hand-written type must declare it: `npm run build`
 * (tsc -b) rejects the literal below otherwise. Run with `npm test`.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import type { ScenarioSensingTargetSummary } from "../types/api";

test("ScenarioSensingTargetSummary declares rcs_model_peak_dbsm", () => {
  const stats: ScenarioSensingTargetSummary = {
    frames: 3,
    detected_frames: 3,
    detection_rate: 1,
    link_detection_rate: 1,
    frames_ge3_links: 0,
    frames_ge3_links_rate: 0,
    ok_frames: 0,
    median_position_error_m: null,
    p90_position_error_m: null,
    median_velocity_error_m_s: null,
    median_gdop: null,
    rcs_model_peak_dbsm: 2.14,
  };
  assert.equal(stats.rcs_model_peak_dbsm, 2.14);
});
