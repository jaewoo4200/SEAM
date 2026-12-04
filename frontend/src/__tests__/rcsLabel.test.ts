/**
 * rcsLabel: σ_M (rcs_dbsm) never stands alone for a TR 38.901 model-2
 * target; the label names the model and its peak. Run with `npm test`.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { modelPeakDbsm, rcsLabel, TR38901_MODEL2_PEAK_RCS_DBSM } from "../utils/rcsLabel";
import { TR38901_MODEL_TYPES, TR38901_NOMINAL_RCS_DBSM } from "../sensingDefaults";

test("model-2 human: σ_M with the model-1 mean wording and the model-2 peak", () => {
  const label = rcsLabel({
    model: "tr38901", object_type: "human", model_type: 2,
    rcs_dbsm: -1.37, rcs_model_peak_dbsm: 2.14,
  });
  assert.equal(label.text, "σ_M −1.37 (model 1 mean) · model 2 peak 2.14 dBsm");
  assert.match(label.title, /Predicting the echo level of a TR 38\.901 target/);
  assert.match(label.title, /mock backend .* use σ_M/);
});

test("a result stored before the field takes the peak from the tables", () => {
  const label = rcsLabel({ model: "tr38901", object_type: "vehicle-single-sp", model_type: 2,
    rcs_dbsm: 11.25 });
  assert.equal(label.text, "σ_M 11.25 (model 1 mean) · model 2 peak 21.26 dBsm");
});

test("model 1 says model 1 mean and no peak", () => {
  const label = rcsLabel({ model: "tr38901", object_type: "human", model_type: 1,
    rcs_dbsm: -1.37, rcs_model_peak_dbsm: -1.37 });
  assert.equal(label.text, "σ_M −1.37 dBsm (model 1 mean)");
  assert.doesNotMatch(label.text, /peak/);
});

test("unknown model type and constant targets", () => {
  assert.equal(
    rcsLabel({ model: "tr38901", object_type: "human", model_type: null, rcs_dbsm: -1.37 }).text,
    "σ_M −1.37 dBsm (model 1 mean)",
  );
  assert.equal(rcsLabel({ model: "constant", rcs_dbsm: 5 }).text, "5.00 dBsm");
  assert.equal(rcsLabel({ model: "constant", rcs_dbsm: null }).text, "0.00 dBsm");
});

test("modelPeakDbsm covers every defined pair and rejects the rest", () => {
  for (const [type, models] of Object.entries(TR38901_MODEL_TYPES)) {
    for (const m of models) {
      const peak = modelPeakDbsm(type, m);
      const expected =
        m === 1
          ? TR38901_NOMINAL_RCS_DBSM[type as keyof typeof TR38901_NOMINAL_RCS_DBSM]
          : TR38901_MODEL2_PEAK_RCS_DBSM[type as keyof typeof TR38901_MODEL2_PEAK_RCS_DBSM];
      assert.equal(peak, expected, `${type} m${m}`);
      assert.notEqual(peak, null);
    }
  }
  assert.equal(modelPeakDbsm("human", 2), 2.14);
  assert.equal(modelPeakDbsm("uav-small-size", 2), null);
  assert.equal(modelPeakDbsm("human", null), null);
  assert.equal(modelPeakDbsm(null, 2), null);
});

test("random components: the peak is the σ_S = 1 level and an echo can exceed it", () => {
  const m2 = rcsLabel({
    model: "tr38901", object_type: "human", model_type: 2,
    rcs_dbsm: -1.37, rcs_model_peak_dbsm: 2.14, random_components: true,
  });
  assert.equal(m2.text, "σ_M −1.37 (model 1 mean) · model 2 peak 2.14 dBsm + random σ_S");
  assert.doesNotMatch(m2.title, /at most/);
  assert.match(m2.title, /σ_S = 1/);
  assert.match(m2.title, /can exceed/);

  const m1 = rcsLabel({
    model: "tr38901", object_type: "human", model_type: 1,
    rcs_dbsm: -1.37, rcs_model_peak_dbsm: -1.37, random_components: true,
  });
  assert.equal(m1.text, "σ_M −1.37 dBsm (model 1 mean) + random σ_S");
  assert.doesNotMatch(m1.title, /no random components/);
  assert.match(m1.title, /per direction pair/);
});

test("without random components the peak is a bound and says σ_S = 1", () => {
  const m2 = rcsLabel({
    model: "tr38901", object_type: "human", model_type: 2,
    rcs_dbsm: -1.37, rcs_model_peak_dbsm: 2.14,
  });
  assert.match(m2.title, /at most 2\.14 dBsm/);
  assert.match(m2.title, /σ_S = 1/);
});
