/**
 * UI overhaul stage 6: the Motion card's plan and the request bodies it
 * sends. The card builds its scenario body with the same helper as the
 * Scenario playback card (scenarioRunArgs) and its trajectory body with the
 * UE trajectory card's routes-mode defaults, so for the same store state both
 * cards send the same POST bodies (checked through the store with captured
 * requests).
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { captureRequests } from "./storeNodeGlobals";
import type { CapturedRequest } from "./storeNodeGlobals";
import { useAppStore } from "../store/appStore";
import { BASE_BODIES } from "./fixtures/payloadBodies";
import { defaultReceiverRoute, scenarioRunArgs } from "../utils/motionCard";
import { scenarioReceiverMotionBody } from "../utils/motionPanels";
import type { Device, DeviceRoute, ResultSetRef, Scene, ScenarioResultSet } from "../types/api";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

// ------------------------------------------------------------ fixtures

function dev(id: string, over: Partial<Device> = {}): Device {
  return {
    id,
    name: id,
    kind: id.startsWith("tx") ? "tx" : "rx",
    position: [0, 0, 1.5],
    orientation_deg: [0, 0, 0],
    velocity_m_s: null,
    power_dbm: 30,
    antenna: { pattern: "iso", polarization: "cross", num_rows: 1, num_cols: 1 },
    color: "#2e9bff",
    ...over,
  };
}

/** 30 m at 1.5 m/s: 20 s for one pass. */
const ROUTE_A: DeviceRoute = {
  waypoints: [
    [10, 0, 1.5],
    [40, 0, 1.5],
  ],
  dt_s: 1,
  speed_m_s: 1.5,
  mode: "once",
};

function scene(devices: Device[], resultSets: ResultSetRef[] = []): Scene {
  return {
    schema_version: "1",
    scene_id: "s",
    name: "s",
    environment: "outdoor",
    prims: [],
    devices,
    actors: [],
    simulation_configs: [],
    result_sets: resultSets,
  } as unknown as Scene;
}

const TRAJ_REF = { kind: "trajectory", result_id: "trajectory_7", label: null } as unknown as ResultSetRef;

function scenarioResult(trajectoryResultId: string | null): ScenarioResultSet {
  return {
    result_id: "scenario_1",
    kind: "scenario",
    backend: "mock",
    simulation_config_id: "default",
    created_at: null,
    frames: [],
    warnings: [],
    metadata: trajectoryResultId ? { trajectory_result_id: trajectoryResultId } : {},
  };
}

// ------------------------------------------------- scenarioRunArgs (refactor)

test("scenarioRunArgs with the Scenario card's defaults equals the v0.1.19 object, key order included", () => {
  const args = scenarioRunArgs({ numFrames: 20, dt: 0.1, receiverRoute: "", sensing: null });
  const v0119 = { num_frames: 20, dt_s: 0.1, include_paths: true, ...scenarioReceiverMotionBody(""), sensing: null };
  assert.equal(JSON.stringify(args), JSON.stringify(v0119));
  assert.equal(JSON.stringify(args), '{"num_frames":20,"dt_s":0.1,"include_paths":true,"sensing":null}');
});

test("scenarioRunArgs clamps like the Scenario card and adds the override and the sensing object", () => {
  const sensing = { enabled: true, threshold_db: 13 } as never;
  const args = scenarioRunArgs({ numFrames: 900.4, dt: 0, receiverRoute: "trajectory_7", sensing });
  assert.equal(
    JSON.stringify(args),
    JSON.stringify({ num_frames: 500, dt_s: 0.001, include_paths: true, trajectory_result_id: "trajectory_7", sensing }),
  );
});

test("defaultReceiverRoute returns the loaded scenario's listed trajectory_result_id, and \"\" when that run is gone", () => {
  const listed = scene([dev("tx_001"), dev("rx_001")], [TRAJ_REF]);
  assert.equal(defaultReceiverRoute(listed, scenarioResult("trajectory_7")), "trajectory_7");
  assert.equal(defaultReceiverRoute(scene([dev("rx_001")]), scenarioResult("trajectory_7")), "", "the run is gone");
  assert.equal(defaultReceiverRoute(listed, scenarioResult(null)), "");
  assert.equal(defaultReceiverRoute(listed, null), "");
  assert.equal(defaultReceiverRoute(null, scenarioResult("trajectory_7")), "");
});

test("scenarioRunArgs with the fixture inputs reproduces the pinned scenario body", async () => {
  // The payloadIdentity fixture state (its scenario request) through the helper.
  const s = useAppStore.getState();
  s.setPathsConfig({ frequency_hz: 28e9, bandwidth_hz: 400e6, max_depth: 4, seed: 7 });
  useAppStore.setState({ projectId: "p_fixed", busy: null, error: null });
  const seen = captureRequests();
  const args = scenarioRunArgs({ numFrames: 12, dt: 0.5, receiverRoute: "trajectory_fixed", sensing: null });
  await useAppStore.getState().simulateScenario(args);
  const hit = seen.find((r) => r.method === "POST" && r.url.includes("/simulate/scenario"));
  assert.ok(hit, "the scenario POST was sent");
  const base = (BASE_BODIES as Record<string, CapturedRequest>).scenario;
  assert.equal(JSON.stringify(hit.body), JSON.stringify(base.body));
  assert.equal(hit.url, base.url);
});

test("the Scenario playback card builds its body with scenarioRunArgs and its default route with defaultReceiverRoute", () => {
  const src = readFileSync(join(SRC, "components", "results", "ScenarioSection.tsx"), "utf8");
  assert.match(src, /simulateScenario\(\s*scenarioRunArgs\(\{/);
  assert.match(src, /defaultReceiverRoute\(scene, scenario\)/);
  assert.doesNotMatch(src, /include_paths: true/, "the inline body moved to scenarioRunArgs");
});

export { ROUTE_A };
