/**
 * PR #4 must-fix 2: the solver's candidate budget (max_num_paths_per_src) and
 * the returned-path limit (max_returned_paths_per_tx) are two separate knobs.
 * A stored budget is never reset, an unset limit is never sent, and an
 * untouched stored config round-trips with the same keys and values, so its
 * config_snapshot / sim_config_hash stay those of v0.1.16 and v0.1.17.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  defaultSimConfig,
  frameRaysRequest,
  normalizeConfig,
  patchSolverConfig,
  sameSolverConfig,
} from "../simConfig";
import type { SimulationConfig } from "../types/api";

const LIMIT_KEY = "max_returned_paths_per_tx";

/** A config as the v0.1.16 / v0.1.17 backend stores it in scene.seam.json:
 *  every SimulationConfig field except the ones left out while unset. */
function storedV0116(): SimulationConfig {
  return {
    id: "default",
    name: "Default",
    backend: "auto",
    engine: null,
    frequency_hz: 28e9,
    max_depth: 3,
    tx_ids: null,
    rx_ids: null,
    los: true,
    reflection: true,
    scattering: false,
    refraction: false,
    diffraction: false,
    edge_diffraction: false,
    diffraction_lit_region: false,
    synthetic_array: true,
    seed: 42,
    num_samples: 1_000_000,
    max_num_paths_per_src: 2_000,
    bandwidth_hz: 100e6,
    noise_figure_db: 7.0,
    atmospheric_absorption: false,
    absorption_db_per_km: null,
    radio_map: {
      cell_size_m: 2.0,
      height_m: 1.5,
      metric: "path_gain_db",
      center_xy: null,
      size_xy: null,
    },
  };
}

/** Same keys and values, key order aside (the backend re-orders on PUT). */
function assertSameJson(actual: object, expected: object) {
  const sorted = (o: object) => JSON.parse(JSON.stringify(o, Object.keys(o).sort()));
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
  assert.deepEqual(actual, expected);
  assert.deepEqual(sorted(actual), sorted(expected));
}

test("a stored config without the returned limit keeps its candidate budget and gets no limit", () => {
  // Arrange
  const stored = storedV0116();
  // Act
  const out = normalizeConfig(stored);
  // Assert
  assert.equal(out.max_num_paths_per_src, 2_000);
  assert.equal(LIMIT_KEY in out, false);
});

test("a stored config with the returned limit keeps both values", () => {
  const stored = { ...storedV0116(), max_num_paths_per_src: 50_000, max_returned_paths_per_tx: 25 };
  const out = normalizeConfig(stored);
  assert.equal(out.max_num_paths_per_src, 50_000);
  assert.equal(out.max_returned_paths_per_tx, 25);
});

test("an untouched stored config round-trips to the keys and values that were stored", () => {
  const plain = storedV0116();
  assertSameJson(normalizeConfig(plain), plain);
  const limited = { ...storedV0116(), max_returned_paths_per_tx: 10 };
  assertSameJson(normalizeConfig(limited), limited);
  const deterministic = { ...storedV0116(), deterministic: true };
  assertSameJson(normalizeConfig(deterministic), deterministic);
  // Opening twice (open, pick a stored config, save) changes nothing either.
  assertSameJson(normalizeConfig(normalizeConfig(plain)), plain);
});

test("a stored null limit is dropped like an absent one", () => {
  const out = normalizeConfig({ ...storedV0116(), max_returned_paths_per_tx: null });
  assert.equal(LIMIT_KEY in out, false);
  assertSameJson(out, storedV0116());
});

test("the request body of a default GUI run carries no returned limit", () => {
  // The store sends pathsConfig inline: defaultSimConfig() for a fresh
  // project, normalizeConfig(stored) after open / pick.
  for (const config of [defaultSimConfig(), normalizeConfig(storedV0116()), normalizeConfig(null)]) {
    const body = JSON.parse(JSON.stringify({ config }));
    assert.equal(LIMIT_KEY in body.config, false);
    assert.equal(body.config.max_num_paths_per_src > 0, true);
  }
  assert.equal(defaultSimConfig().max_num_paths_per_src, 1_000_000);
});

test("clearing the returned limit in the panel removes the key instead of sending null", () => {
  const set = patchSolverConfig(defaultSimConfig(), { max_returned_paths_per_tx: 5 });
  assert.equal(set.max_returned_paths_per_tx, 5);
  const cleared = patchSolverConfig(set, { max_returned_paths_per_tx: null });
  assert.equal(LIMIT_KEY in cleared, false);
  assertSameJson(cleared, defaultSimConfig());
  // Editing the candidate budget leaves the limit alone, and never mutates.
  const budget = patchSolverConfig(set, { max_num_paths_per_src: 300 });
  assert.equal(budget.max_num_paths_per_src, 300);
  assert.equal(budget.max_returned_paths_per_tx, 5);
  assert.equal(set.max_num_paths_per_src, 1_000_000);
});

test("frame-rays asks for a limit only when one is set", () => {
  assert.deepEqual(frameRaysRequest(defaultSimConfig()), {});
  assert.deepEqual(
    frameRaysRequest({ ...defaultSimConfig(), max_returned_paths_per_tx: 7 }),
    { max_returned_paths_per_tx: 7 },
  );
});

test("sameSolverConfig tells configs apart that differ in the budget or the limit", () => {
  const base = storedV0116();
  assert.equal(sameSolverConfig(base, normalizeConfig(base)), true);
  assert.equal(sameSolverConfig({ ...base, max_num_paths_per_src: 3_000 }, base), false);
  assert.equal(sameSolverConfig({ ...base, max_returned_paths_per_tx: 10 }, base), false);
  assert.equal(
    sameSolverConfig({ ...base, max_returned_paths_per_tx: 10 }, { ...base, max_returned_paths_per_tx: 11 }),
    false,
  );
  // A limit equal to the stored budget is still a limit the stored config lacks.
  assert.equal(sameSolverConfig({ ...base, max_returned_paths_per_tx: 2_000 }, base), false);
  assert.equal(sameSolverConfig({ ...base, max_returned_paths_per_tx: null }, base), true);
});

test("deterministic keeps its master behaviour next to the path limits", () => {
  const base = storedV0116();
  assert.equal("deterministic" in normalizeConfig({ ...base, deterministic: false }), false);
  assert.equal(normalizeConfig({ ...base, deterministic: true }).deterministic, true);
  assert.equal(sameSolverConfig({ ...base, deterministic: true }, base), false);
  const both = normalizeConfig({ ...base, deterministic: true, max_returned_paths_per_tx: 4 });
  assert.equal(both.deterministic, true);
  assert.equal(both.max_returned_paths_per_tx, 4);
  assert.equal(both.max_num_paths_per_src, 2_000);
});
