/**
 * UI overhaul, the missing-device errors: a manual paths solve that returns no
 * paths because the scene lacks a TX or an RX, and a manual radio-map solve
 * on a scene without a transmitter, end in an error toast that stays instead
 * of a success-styled notice. Every other case keeps the v0.1.19 notice, and
 * the result is stored as before.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { stubResponses } from "./storeNodeGlobals";
import { useAppStore } from "../store/appStore";
import {
  EMPTY_RADIO_MAP_NO_TX,
  EMPTY_RADIO_MAP_WARNING,
  NO_MATCHING_DEVICES_WARNING,
  NO_PATHS_NEEDS_TX_RX,
} from "../utils/friendlyErrors";
import type { Device, PathResultSet, RadioMapResultSet, Scene } from "../types/api";
import { device } from "./fixtures/sampleDemoDevices";

const state = () => useAppStore.getState();

const TX = device("tx_001", "tx", [0, 0, 10]);
const RX = device("rx_001", "rx", [10, 0, 1.5]);

function paths(n: number, warnings: string[]): PathResultSet {
  return {
    result_id: "paths_1",
    kind: "paths",
    backend: "mock",
    simulation_config_id: "default",
    created_at: null,
    warnings,
    metadata: {},
    paths: Array.from({ length: n }, (_, i) => ({ path_id: `p${i}`, tx_id: "tx_001", rx_id: "rx_001" })),
  } as unknown as PathResultSet;
}

function radioMap(warnings: string[]): RadioMapResultSet {
  return { result_id: "rm_1", backend: "mock", warnings } as unknown as RadioMapResultSet;
}

function arrange(devices: Device[], pathAnswer: PathResultSet, mapAnswer = radioMap([])) {
  const scene = {
    scene_id: "p",
    prims: [],
    actors: [],
    devices,
    simulation_configs: [],
    result_sets: [],
  } as unknown as Scene;
  useAppStore.setState({
    projectId: "p",
    busy: null,
    error: null,
    notice: null,
    scene,
    pathResults: null,
    radioMap: null,
    mode: "visual",
    autoPaths: false,
  });
  return stubResponses([
    { method: "POST", match: "/projects/p/simulate/paths", body: pathAnswer },
    { method: "POST", match: "/projects/p/simulate/radio-map", body: mapAnswer },
    { method: "GET", match: /\/projects\/p\/scene\/history$/, body: { depth: 0, redo_depth: 0 } },
    { method: "GET", match: /\/projects\/p\/scene$/, body: () => useAppStore.getState().scene },
  ]);
}

test("the exact missing-device texts", () => {
  assert.equal(
    NO_PATHS_NEEDS_TX_RX,
    "No paths: the scene needs at least one TX and one RX. Add them with +TX and +RX in the scene tree.",
  );
  assert.equal(EMPTY_RADIO_MAP_NO_TX, "Empty radio map: the scene has no transmitter. Add one with +TX in the scene tree.");
  assert.equal(NO_MATCHING_DEVICES_WARNING, "scene has no matching tx/rx devices; no paths computed");
  assert.equal(EMPTY_RADIO_MAP_WARNING, "no transmitters in scene; radio map is empty");
});

test("0 paths with the warning on a scene without rx: error is the no-TX/RX paths text", async () => {
  arrange([TX], paths(0, [NO_MATCHING_DEVICES_WARNING]));
  await state().simulatePaths();
  assert.equal(state().error, NO_PATHS_NEEDS_TX_RX);
  assert.equal(state().notice, null);
  assert.equal(state().pathResults?.result_id, "paths_1", "the result is stored as before");
  assert.equal(state().mode, "results");
});

test("same answer on a scene without tx: the no-TX/RX paths text", async () => {
  arrange([RX], paths(0, [NO_MATCHING_DEVICES_WARNING]));
  await state().simulatePaths();
  assert.equal(state().error, NO_PATHS_NEEDS_TX_RX);
});

test("same answer on a scene with tx and rx: the v0.1.19 notice", async () => {
  arrange([TX, RX], paths(0, [NO_MATCHING_DEVICES_WARNING]));
  await state().simulatePaths();
  assert.equal(state().error, null);
  assert.equal(state().notice, "Simulated 0 path(s) via mock backend");
});

test("with paths: Simulated N path(s) via mock backend", async () => {
  arrange([TX, RX], paths(3, []));
  await state().simulatePaths();
  assert.equal(state().error, null);
  assert.equal(state().notice, "Simulated 3 path(s) via mock backend");
});

test("0 paths without the warning keeps the notice even on a scene without rx", async () => {
  arrange([TX], paths(0, []));
  await state().simulatePaths();
  assert.equal(state().error, null);
  assert.equal(state().notice, "Simulated 0 path(s) via mock backend");
});

test("radio map with the empty warning: error is the no-TX radio-map text", async () => {
  arrange([], paths(0, []), radioMap([EMPTY_RADIO_MAP_WARNING]));
  await state().simulateRadioMap();
  assert.equal(state().error, EMPTY_RADIO_MAP_NO_TX);
  assert.equal(state().notice, null);
  assert.equal(state().radioMap?.result_id, "rm_1", "the result is stored as before");
});

test("radio map without the warning: the v0.1.19 notice", async () => {
  arrange([TX], paths(0, []), radioMap(["something else"]));
  await state().simulateRadioMap();
  assert.equal(state().error, null);
  assert.equal(state().notice, "Radio map computed via mock backend");
});

// Review fix U-5F: the Sionna backend (the `auto` default when installed)
// wraps its "no transmitters" error into a graceful-degradation warning.
const SIONNA_EMPTY_MAP =
  "sionna radio map failed: scene has no transmitters; cannot compute a radio map; see logs";

test("radio map with the Sionna no-transmitter warning on a scene without tx: the no-TX radio-map text", async () => {
  arrange([RX], paths(0, []), radioMap([SIONNA_EMPTY_MAP]));
  await state().simulateRadioMap();
  assert.equal(state().error, EMPTY_RADIO_MAP_NO_TX);
  assert.equal(state().notice, null);
});

test("radio map with the empty warning on a scene that has a tx (tx_ids select none): the v0.1.19 notice", async () => {
  arrange([TX, RX], paths(0, []), radioMap([EMPTY_RADIO_MAP_WARNING]));
  await state().simulateRadioMap();
  assert.equal(state().error, null);
  assert.equal(state().notice, "Radio map computed via mock backend");
});

test("an automatic or periodic radio-map rerun keeps the v0.1.19 notice (the no-TX radio-map error is manual only)", async () => {
  arrange([], paths(0, []), radioMap([EMPTY_RADIO_MAP_WARNING]));
  await state().simulateRadioMap(true);
  assert.equal(state().error, null);
  assert.equal(state().notice, "Radio map computed via mock backend");
  assert.equal(state().radioMap?.result_id, "rm_1", "the result is stored as before");
});

test("the subprocess-engine warning without the '; no paths computed' suffix: the no-TX/RX paths text", async () => {
  arrange([TX], paths(0, ["scene has no matching tx/rx devices"]));
  await state().simulatePaths();
  assert.equal(state().error, NO_PATHS_NEEDS_TX_RX);
  assert.equal(state().notice, null);
});

// Review fix U-5F: a missing-device error whose cause the user has fixed must not
// outlive the next successful solve (the store clears `error` only on
// dismiss, and the toast shows an error before a notice). Every other error
// still survives unrelated actions, as in v0.1.19.

test("after +RX, a solve with paths clears the stale no-TX/RX paths error and shows the notice", async () => {
  arrange([TX, RX], paths(3, []));
  useAppStore.setState({ error: NO_PATHS_NEEDS_TX_RX });
  await state().simulatePaths();
  assert.equal(state().error, null);
  assert.equal(state().notice, "Simulated 3 path(s) via mock backend");
});

test("a paths solve on a scene with tx and rx also clears a stale no-TX radio-map error", async () => {
  arrange([TX, RX], paths(3, []));
  useAppStore.setState({ error: EMPTY_RADIO_MAP_NO_TX });
  await state().simulatePaths();
  assert.equal(state().error, null);
});

test("after +TX, a radio map clears the stale no-TX radio-map error", async () => {
  arrange([TX], paths(0, []), radioMap([]));
  useAppStore.setState({ error: EMPTY_RADIO_MAP_NO_TX });
  await state().simulateRadioMap();
  assert.equal(state().error, null);
  assert.equal(state().notice, "Radio map computed via mock backend");
});

test("a radio map on a scene still without rx keeps the no-TX/RX paths error", async () => {
  arrange([TX], paths(0, []), radioMap([]));
  useAppStore.setState({ error: NO_PATHS_NEEDS_TX_RX });
  await state().simulateRadioMap();
  assert.equal(state().error, NO_PATHS_NEEDS_TX_RX);
});

test("an unrelated error survives a successful solve, as in v0.1.19", async () => {
  arrange([TX, RX], paths(3, []), radioMap([]));
  useAppStore.setState({ error: "HTTP 500: boom" });
  await state().simulatePaths();
  assert.equal(state().error, "HTTP 500: boom");
  await state().simulateRadioMap();
  assert.equal(state().error, "HTTP 500: boom");
});
