/**
 * UI overhaul stage 2: the hidden-knob rule (blueprint 1.3). Basic hides
 * knobs that are still sent; a chip names those whose value differs from
 * every accepted source (stored config, env overlay, matching preset).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { hiddenKnobsInUse } from "../utils/hiddenKnobs";
import type { HiddenKnobInput } from "../utils/hiddenKnobs";
import { defaultSimConfig, normalizeConfig, patchSolverConfig } from "../simConfig";
import { CONFIG_PRESETS } from "../configPresets";
import { ENV_PRESETS } from "../envPresets";
import type { SimulationConfig } from "../types/api";

function input(over: Partial<HiddenKnobInput> = {}): HiddenKnobInput {
  return {
    pathsConfig: defaultSimConfig(),
    radioMapConfig: defaultSimConfig(),
    storedConfigs: [],
    envOverlay: {},
    radioMapIntervalSec: null,
    liveMode: false,
    sendScreenshot: false,
    revealed: {},
    ...over,
  };
}

/** What applyConfigPreset does to one config. */
function withPreset(c: SimulationConfig, id: keyof typeof CONFIG_PRESETS): SimulationConfig {
  const p = CONFIG_PRESETS[id];
  return { ...c, ...p.config, radio_map: { ...c.radio_map, ...p.radioMap } };
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object") {
    for (const v of Object.values(o as object)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

test("fresh store defaults report nothing", () => {
  assert.deepEqual(hiddenKnobsInUse(input()), []);
});

test("a seed edit reports Seed once", () => {
  const seed = 7;
  assert.deepEqual(
    hiddenKnobsInUse(
      input({
        pathsConfig: { ...defaultSimConfig(), seed },
        radioMapConfig: { ...defaultSimConfig(), seed },
      }),
    ),
    ["Seed"],
  );
});

test("an engine choice reports Engine once", () => {
  assert.deepEqual(
    hiddenKnobsInUse(
      input({
        pathsConfig: { ...defaultSimConfig(), engine: "other" },
        radioMapConfig: { ...defaultSimConfig(), engine: "other" },
      }),
    ),
    ["Engine"],
  );
});

test("diffraction on in the radio map only reports Diffraction (radio map)", () => {
  assert.deepEqual(
    hiddenKnobsInUse(input({ radioMapConfig: { ...defaultSimConfig(), diffraction: true } })),
    ["Diffraction (radio map)"],
  );
});

test("names come in the table order with the paths name before its radio map twin", () => {
  assert.deepEqual(
    hiddenKnobsInUse(
      input({
        pathsConfig: { ...defaultSimConfig(), seed: 1, edge_diffraction: true, synthetic_array: false },
        radioMapConfig: { ...defaultSimConfig(), seed: 1, edge_diffraction: true },
        radioMapIntervalSec: 30,
      }),
    ),
    ["Seed", "Synthetic array", "Edge diffraction", "Edge diffraction (radio map)", "Radio map every"],
  );
});

test("a preset matches on its frequency, bandwidth and grid too, not on Accuracy", () => {
  // Defaults + Diffraction has the mechanism set of "28 GHz UAV A2G", but
  // not its 60 m radio-map height: the tick is the user's, so it is reported.
  const ticked = { ...defaultSimConfig(), diffraction: true };
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: ticked })), ["Diffraction"]);
  // A config equal to a preset's whole signature (bar Max depth / Samples) is
  // that preset: the visible Preset select names it, so the chip stays quiet.
  const campus = { ...defaultSimConfig(), scattering: true };
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: campus })), []);
});

test("an applied preset's own mechanisms are not reported", () => {
  const paths = withPreset(defaultSimConfig(), "urban_macro_35");
  const radioMap = withPreset(defaultSimConfig(), "urban_macro_35");
  assert.equal(paths.diffraction, true);
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: paths, radioMapConfig: radioMap })), []);
});

test("apply a preset, then Accuracy Preview, reports nothing", () => {
  const preview = { num_samples: 100_000, max_depth: 2 };
  const paths = patchSolverConfig(withPreset(defaultSimConfig(), "indoor_lab_28"), preview);
  const radioMap = patchSolverConfig(withPreset(defaultSimConfig(), "indoor_lab_28"), preview);
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: paths, radioMapConfig: radioMap })), []);
});

test("a preset's mechanisms edited afterwards are reported", () => {
  const paths = { ...withPreset(defaultSimConfig(), "urban_macro_35"), edge_diffraction: true };
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: paths })), ["Edge diffraction"]);
});

// Accepted behaviour (review finding "stricter preset match", option b): a
// preset only accounts for its mechanisms while the config still carries the
// preset's whole signature. A later edit of a visible preset field (Cell size,
// Frequency) turns the visible Preset select to Custom, and the preset's
// non-default mechanisms are then reported as the hidden settings they are.
// Matching on the hidden keys alone would instead silence most single ticks
// from the defaults (Refraction = 60 GHz Indoor, Diffuse reflection = Outdoor
// Campus, Diffraction = UAV A2G), so a ticked box would be hidden silently.
test("a cell-size edit after a preset reports the preset's radio-map mechanisms", () => {
  const paths = withPreset(defaultSimConfig(), "urban_macro_35");
  const preset = withPreset(defaultSimConfig(), "urban_macro_35");
  const radioMap = { ...preset, radio_map: { ...preset.radio_map, cell_size_m: 1 } };
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: paths, radioMapConfig: radioMap })), [
    "Refraction (radio map)",
    "Diffraction (radio map)",
  ]);
});

test("a frequency edit after a preset reports the preset's mechanisms in both configs", () => {
  const frequency_hz = 3.6e9;
  const paths = { ...withPreset(defaultSimConfig(), "urban_macro_35"), frequency_hz };
  const radioMap = { ...withPreset(defaultSimConfig(), "urban_macro_35"), frequency_hz };
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: paths, radioMapConfig: radioMap })), [
    "Refraction",
    "Refraction (radio map)",
    "Diffraction",
    "Diffraction (radio map)",
  ]);
});

test("a single mechanism ticked on the defaults is reported even when a preset has the same mechanisms", () => {
  for (const [key, name] of [
    ["refraction", "Refraction"],
    ["diffraction", "Diffraction"],
  ] as const) {
    const paths = { ...defaultSimConfig(), [key]: true };
    assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: paths })), [name], key);
  }
});

test("a revealed group's names are not reported", () => {
  const knobs = input({
    pathsConfig: { ...defaultSimConfig(), seed: 3, diffraction: true },
    radioMapConfig: { ...defaultSimConfig(), seed: 3, diffraction: true },
    radioMapIntervalSec: 10,
    liveMode: true,
    sendScreenshot: true,
  });
  assert.deepEqual(hiddenKnobsInUse(knobs), [
    "Seed",
    "Diffraction",
    "Diffraction (radio map)",
    "Radio map every",
    "Live sync",
    "Attach viewport to AI",
  ]);
  assert.deepEqual(hiddenKnobsInUse({ ...knobs, revealed: { "solver:global": true } }), [
    "Diffraction",
    "Diffraction (radio map)",
    "Radio map every",
    "Live sync",
    "Attach viewport to AI",
  ]);
  assert.deepEqual(hiddenKnobsInUse({ ...knobs, revealed: { "solver:paths": true } }), [
    "Seed",
    "Diffraction (radio map)",
    "Radio map every",
    "Live sync",
    "Attach viewport to AI",
  ]);
  assert.deepEqual(hiddenKnobsInUse({ ...knobs, revealed: { "solver:radiomap": true } }), [
    "Seed",
    "Diffraction",
    "Live sync",
    "Attach viewport to AI",
  ]);
  assert.deepEqual(hiddenKnobsInUse({ ...knobs, revealed: { "solver:live": true } }), [
    "Seed",
    "Diffraction",
    "Diffraction (radio map)",
    "Radio map every",
  ]);
});

test("absorption on with an α value reports Atmospheric absorption once", () => {
  const paths = { ...defaultSimConfig(), atmospheric_absorption: true, absorption_db_per_km: 0.1 };
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: paths })), ["Atmospheric absorption"]);
  // α alone (absorption off again, the value kept) is the same knob.
  const alphaOnly = { ...defaultSimConfig(), absorption_db_per_km: 0.1 };
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: alphaOnly })), ["Atmospheric absorption"]);
});

test("the indoor env overlay refraction is not reported", () => {
  const overlay = ENV_PRESETS.indoor.paths;
  const paths = { ...defaultSimConfig(), ...overlay };
  const radioMap = { ...defaultSimConfig(), ...overlay, max_depth: 4 };
  assert.equal(paths.refraction, true);
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: paths, radioMapConfig: radioMap, envOverlay: overlay })), []);
  // Without the overlay the same refraction is a deviation.
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: paths, radioMapConfig: radioMap })), [
    "Refraction",
    "Refraction (radio map)",
  ]);
});

test("a loaded stored config is its own baseline", () => {
  const stored = normalizeConfig({
    ...defaultSimConfig(),
    id: "sensing_fr1",
    name: "Sensing demo (3.5 GHz)",
    seed: 11,
    diffraction: true,
    deterministic: true,
    synthetic_array: false,
  });
  const other = normalizeConfig(defaultSimConfig());
  const knobs = input({ pathsConfig: stored, radioMapConfig: stored, storedConfigs: [other, stored] });
  assert.deepEqual(hiddenKnobsInUse(knobs), []);
  // The same live values against the default stored config are deviations.
  const asDefault = { ...stored, id: "default" };
  assert.deepEqual(
    hiddenKnobsInUse(input({ pathsConfig: asDefault, radioMapConfig: asDefault, storedConfigs: [other, stored] })),
    [
      "Seed",
      "Synthetic array",
      "Synthetic array (radio map)",
      "Deterministic",
      "Deterministic (radio map)",
      "Diffraction",
      "Diffraction (radio map)",
    ],
  );
});

test("max_returned_paths_per_tx set reports Keep paths / TX", () => {
  const paths = patchSolverConfig(defaultSimConfig(), { max_returned_paths_per_tx: 50 });
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: paths })), ["Keep paths / TX"]);
  const cleared = patchSolverConfig(paths, { max_returned_paths_per_tx: null });
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: cleared })), []);
});

test("candidate paths and deterministic edits are reported", () => {
  const paths = { ...defaultSimConfig(), max_num_paths_per_src: 10_000, deterministic: true };
  assert.deepEqual(hiddenKnobsInUse(input({ pathsConfig: paths })), ["Candidate paths / source", "Deterministic"]);
});

test("radio map every, Live sync and Attach viewport to AI are reported", () => {
  assert.deepEqual(hiddenKnobsInUse(input({ radioMapIntervalSec: 60 })), ["Radio map every"]);
  assert.deepEqual(hiddenKnobsInUse(input({ liveMode: true })), ["Live sync"]);
  assert.deepEqual(hiddenKnobsInUse(input({ sendScreenshot: true })), ["Attach viewport to AI"]);
});

test("the input configs are not mutated", () => {
  const knobs = deepFreeze(
    input({
      pathsConfig: { ...defaultSimConfig(), seed: 9, deterministic: true },
      radioMapConfig: { ...defaultSimConfig(), diffraction: true },
      storedConfigs: [normalizeConfig(defaultSimConfig())],
      envOverlay: { ...ENV_PRESETS.outdoor.paths },
      revealed: {},
    }),
  );
  const snapshot = JSON.stringify(knobs);
  assert.deepEqual(hiddenKnobsInUse(knobs), ["Seed", "Deterministic", "Diffraction (radio map)"]);
  assert.equal(JSON.stringify(knobs), snapshot);
});
