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
import {
  TRAJECTORY_DEFAULT_POINTS,
  actorRowText,
  blockedHint,
  defaultReceiverRoute,
  defaultUeHeightM,
  drawTarget,
  drawableReceivers,
  dtDisplay,
  motionCardShown,
  motionDt,
  motionRows,
  planMotionRun,
  runButtonLabel,
  scenarioRunArgs,
} from "../utils/motionCard";
import { fitDtToMotion, scenarioReceiverMotionBody, trajectoryRunBody } from "../utils/motionPanels";
import type { Actor, Device, DeviceRoute, ResultSetRef, Scene, ScenarioResultSet } from "../types/api";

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

// ------------------------------------------------------- the Motion plan

function car(over: Partial<Actor> = {}): Actor {
  return {
    id: "car_001",
    name: "Sedan",
    kind: "car",
    shape: "box",
    rf_material_id: null,
    position: [0, 0, 0],
    orientation_deg: [0, 0, 0],
    trajectory: {
      waypoints: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 0]],
      dt_s: 1,
      speed_m_s: 5,
      loop: true,
      mode: "loop",
    },
    attached_device_ids: [],
    color: null,
    ...over,
  } as unknown as Actor;
}

/** The Starter shape: tx_001, rx_001 (routed or not), car_001 (5 waypoints, loop). */
function starter(routed: boolean, actors: Actor[] = [car()]): Scene {
  return {
    ...scene([
      dev("tx_001", { position: [0, 0, 10] }),
      dev("rx_001", { position: [10, 0, 1.5], ...(routed ? { route: ROUTE_A } : {}) }),
    ]),
    actors,
  } as Scene;
}

const plan = (s: Scene, unchecked: string[] = [], receiverRoute = "") =>
  planMotionRun({
    devices: s.devices,
    actors: s.actors,
    unchecked: new Set(unchecked),
    numFrames: 20,
    dtS: 0.1,
    followHeightM: 1.5,
    receiverRoute,
  });

test("What moves? lists routed receivers, then actors with at least 2 waypoints", () => {
  const s = starter(true, [car(), car({ id: "human_001", name: "Walker", trajectory: null }), car({
    id: "uav_001",
    name: "Drone",
    trajectory: { waypoints: [[0, 0, 30]], dt_s: 1, speed_m_s: null, loop: false, mode: null },
  } as Partial<Actor>)]);
  assert.deepEqual(motionRows(s), [
    { id: "rx_001", kind: "receiver", text: "rx_001 · 2 points · 30.0 m · 1.5 m/s · once" },
    { id: "car_001", kind: "actor", text: "car_001 (Sedan) · 5 waypoints · loop" },
  ]);
  assert.equal(
    actorRowText(car({ trajectory: { waypoints: [[0, 0, 0], [1, 0, 0]], dt_s: 1, speed_m_s: null, loop: false, mode: "pingpong" } } as Partial<Actor>)),
    "car_001 (Sedan) · 2 waypoints · ping-pong",
  );
  assert.equal(
    actorRowText(car({ trajectory: { waypoints: [[0, 0, 0], [1, 0, 0]], dt_s: 1, speed_m_s: null, loop: true, mode: null } } as Partial<Actor>)),
    "car_001 (Sedan) · 2 waypoints · loop",
    "a legacy loop flag without a mode reads loop",
  );
  assert.deepEqual(motionRows(null), []);
});

test("all ticked plans the scenario args equal to the Scenario card default", () => {
  const p = plan(starter(true));
  assert.equal(p.kind, "scenario");
  assert.ok(p.kind === "scenario");
  assert.equal(
    JSON.stringify(p.args),
    JSON.stringify(scenarioRunArgs({ numFrames: 20, dt: 0.1, receiverRoute: "", sensing: null })),
  );
  assert.equal(JSON.stringify(p.args), '{"num_frames":20,"dt_s":0.1,"include_paths":true,"sensing":null}');
});

test("with a loaded scenario carrying trajectory_result_id, the Motion plan's args equal the Scenario card's default args", () => {
  const s = { ...starter(true), result_sets: [TRAJ_REF] } as Scene;
  const route = defaultReceiverRoute(s, scenarioResult("trajectory_7"));
  const p = plan(s, [], route);
  assert.ok(p.kind === "scenario");
  assert.equal(
    JSON.stringify(p.args),
    JSON.stringify(scenarioRunArgs({ numFrames: 20, dt: 0.1, receiverRoute: "trajectory_7", sensing: null })),
  );
  assert.equal((p.args as { trajectory_result_id?: string }).trajectory_result_id, "trajectory_7");
});

test("Q2: every row ticked runs a scenario; a scene without actor rows and all receivers ticked too", () => {
  assert.equal(plan(starter(true)).kind, "scenario");
  assert.equal(plan(starter(true, [])).kind, "scenario", "no actor rows, all receivers ticked");
  assert.equal(plan(starter(false)).kind, "scenario", "only the car moves: every row ticked");
});

test("receivers only equals the TrajectorySection default routes body for the same scene", () => {
  const s = starter(true);
  const p = plan(s, ["car_001"]);
  assert.equal(p.kind, "trajectory");
  assert.ok(p.kind === "trajectory");
  // The UE trajectory card's routes-mode defaults (Num points 8, Follow
  // terrain off, Include fixed UEs off, UE height = first RX z).
  const classic = trajectoryRunBody({
    mode: "routes",
    devices: s.devices,
    includedIds: new Set(["rx_001"]),
    numPoints: 8,
    dtS: 0.1,
    start: [10, 0, 1.5],
    end: [40, 0, 1.5],
    followTerrain: false,
    followHeightM: 1.5,
    includeStaticRx: false,
  });
  assert.ok(classic);
  assert.equal(JSON.stringify(p.run.body), JSON.stringify(classic.body));
  assert.equal(p.run.body.num_points, TRAJECTORY_DEFAULT_POINTS);
  assert.equal(TRAJECTORY_DEFAULT_POINTS, 8);
});

test("receivers only on the Starter shape: the literal v0.1.19 routes body", () => {
  // Pinned literally, so a drift in either helper or in the UE trajectory
  // card's defaults (pinned in its source below) fails here.
  const p = plan(starter(true), ["car_001"]);
  assert.ok(p.kind === "trajectory");
  assert.equal(
    JSON.stringify(p.run.body),
    JSON.stringify({
      routes: [{ ue_id: "rx_001", waypoints: [[10, 0, 1.5], [40, 0, 1.5]] }],
      num_points: 8,
      dt_s: 20 / 7,
      follow_terrain: false,
      follow_height_m: 1.5,
      include_static_rx: false,
    }),
  );
});

test("the UE trajectory card's routes-mode defaults are the ones the Motion plan uses", () => {
  const src = readFileSync(join(SRC, "components", "results", "TrajectorySection.tsx"), "utf8");
  assert.match(src, /const \[numPoints, setNumPoints\] = useState\(8\);/);
  assert.match(src, /const \[followTerrainRoutes, setFollowTerrainRoutes\] = useState\(false\);/);
  assert.match(src, /const \[includeStaticRx, setIncludeStaticRx\] = useState\(false\);/);
  assert.match(src, /followTerrain: runMode === "routes" \? followTerrainRoutes : followTerrain,/);
  assert.match(src, /followHeightM: ueHeight,/);
  // UE height: the first RX's z rounded to cm, else 1.5 (defaultUeHeightM's rule).
  assert.match(
    src,
    /const z = firstRxPosition\(\)\[2\];\s*return Number\.isFinite\(z\) && z > 0 \? Math\.round\(z \* 100\) \/ 100 : 1\.5;/,
  );
});

test("Q2: an unticked actor with something else ticked runs a trajectory only when every actor is unticked", () => {
  const two = starter(true, [car(), car({ id: "uav_001", name: "Drone" })]);
  assert.equal(plan(two, ["car_001"]).kind, "blocked", "one actor still ticked");
  assert.ok(plan(two, ["car_001"]).kind === "blocked" && (plan(two, ["car_001"]) as { reason: string }).reason === "mixed");
  assert.equal(plan(two, ["car_001", "uav_001"]).kind, "trajectory");
});

test("Q2: on the Starter, unticking rx_001 while the car stays ticked is mixed", () => {
  const p = plan(starter(true), ["rx_001"]);
  assert.deepEqual(p, { kind: "blocked", reason: "mixed" });
});

test("nothing ticked is blocked as none; a scene with nothing moving is blocked as nothing", () => {
  assert.deepEqual(plan(starter(true), ["rx_001", "car_001"]), { kind: "blocked", reason: "none" });
  assert.deepEqual(plan(starter(false, [])), { kind: "blocked", reason: "nothing" });
});

test("two routed receivers ticked without actors name the receiver count", () => {
  const s = {
    ...scene([
      dev("tx_001"),
      dev("rx_001", { route: ROUTE_A }),
      dev("rx_002", { route: ROUTE_A }),
    ]),
    actors: [car()],
  } as Scene;
  const p = plan(s, ["car_001"]);
  assert.ok(p.kind === "trajectory");
  assert.equal(runButtonLabel(p), "Simulate trajectory (2 receivers)");
  assert.equal(runButtonLabel(plan(starter(true), ["car_001"])), "Simulate trajectory");
  assert.equal(runButtonLabel(plan(starter(true))), "Simulate scenario");
  assert.equal(blockedHint("none"), "Tick at least one receiver or actor.");
  assert.equal(
    blockedHint("mixed"),
    "A scenario moves every receiver with a route and every actor with a trajectory together. " +
      "Tick all of them, or tick only receivers to move them without the actors.",
  );
});

test("dtDisplay shows a fitted dt with at most 3 decimals (the request keeps the full value)", () => {
  assert.equal(dtDisplay(20 / 19), "1.053");
  assert.equal(dtDisplay(2), "2");
  assert.equal(dtDisplay(0.1), "0.1");
  assert.equal(dtDisplay(20 / 7), "2.857");
  assert.equal(dtDisplay(0.0123456), "0.0123", "a small step keeps 3 significant digits");
  assert.equal(dtDisplay(123.45678), "123.457");
});

test("the dt default follows fitDtToMotion until edited", () => {
  const s = starter(true, []);
  // rx_001's route takes 20 s; 20 frames -> 20 / 19 s per frame.
  assert.equal(motionDt(null, s, 20), fitDtToMotion(s, 20));
  assert.equal(motionDt(null, s, 20), 20 / 19);
  assert.equal(motionDt(null, s, 11), 2);
  assert.equal(motionDt(0.25, s, 20), 0.25, "after an edit, the user's value");
  assert.equal(motionDt(null, starter(false, []), 20), 0.1, "nothing moves: the Scenario card's 0.1 s");
  assert.equal(motionDt(null, s, 1), 0.1, "one frame cannot be fitted");
});

test("the UE height default is the first receiver's height, rounded, else 1.5", () => {
  assert.equal(defaultUeHeightM(starter(true)), 1.5);
  assert.equal(defaultUeHeightM(scene([dev("rx_001", { position: [0, 0, 2.345] })])), 2.35);
  assert.equal(defaultUeHeightM(scene([dev("tx_001")])), 1.5);
  assert.equal(defaultUeHeightM(scene([dev("rx_001", { position: [0, 0, 0] })])), 1.5);
  assert.equal(defaultUeHeightM(null), 1.5);
});

test("the Motion gate shows on Motion in both levels and on All only in Basic", () => {
  assert.equal(motionCardShown("motion", "basic"), true);
  assert.equal(motionCardShown("motion", "advanced"), true);
  assert.equal(motionCardShown("all", "basic"), true);
  assert.equal(motionCardShown("all", "advanced"), false, "Advanced + All stays v0.1.19");
  for (const tab of ["links", "coverage", "data", "sensing"] as const) {
    assert.equal(motionCardShown(tab, "basic"), false);
    assert.equal(motionCardShown(tab, "advanced"), false);
  }
});

test("drawable receivers exclude riders; the draw target is the pick, else the first without a route", () => {
  const s = {
    ...scene([dev("tx_001"), dev("rx_001", { route: ROUTE_A }), dev("rx_002"), dev("rx_003")]),
    actors: [car({ attached_device_ids: ["rx_003"] })],
  } as Scene;
  assert.deepEqual(drawableReceivers(s).map((d) => d.id), ["rx_001", "rx_002"]);
  assert.equal(drawTarget(drawableReceivers(s), ""), "rx_002");
  assert.equal(drawTarget(drawableReceivers(s), "rx_001"), "rx_001");
  assert.equal(drawTarget(drawableReceivers(s), "rx_003"), "rx_002", "a rider cannot be picked");
  assert.equal(drawTarget([], ""), "");
});

// ----------------------------------- through the store: same POST bodies

async function postBody(fragment: string, send: () => Promise<void>): Promise<CapturedRequest> {
  const seen = captureRequests();
  await send();
  const hit = seen.find((r) => r.method === "POST" && r.url.includes(fragment));
  assert.ok(hit, `no POST ${fragment}`);
  return hit;
}

test("through the store, the scenario POST body of the Motion plan equals the Scenario card's for the same state", async () => {
  const s = { ...starter(true), result_sets: [TRAJ_REF] } as Scene;
  const loaded = scenarioResult("trajectory_7");
  useAppStore.setState({ projectId: "p_fixed", scene: s, scenario: loaded, busy: null, error: null });
  // The Scenario card's default (no user pick, no sensing), as ScenarioSection builds it.
  const card = await postBody("/simulate/scenario", () =>
    useAppStore.getState().simulateScenario(
      scenarioRunArgs({ numFrames: 20, dt: 0.1, receiverRoute: defaultReceiverRoute(s, loaded), sensing: null }),
    ),
  );
  useAppStore.setState({ busy: null, error: null });
  const p = plan(s, [], defaultReceiverRoute(s, loaded));
  assert.ok(p.kind === "scenario");
  const motion = await postBody("/simulate/scenario", () => useAppStore.getState().simulateScenario(p.args));
  assert.equal(JSON.stringify(motion.body), JSON.stringify(card.body));
  assert.equal(motion.url, card.url);
  assert.equal((motion.body as { trajectory_result_id?: string }).trajectory_result_id, "trajectory_7");
});

test("through the store, the trajectory POST body of the Motion plan equals the UE trajectory card's default routes run", async () => {
  const s = starter(true);
  useAppStore.setState({ projectId: "p_fixed", scene: s, scenario: null, busy: null, error: null });
  const classic = trajectoryRunBody({
    mode: "routes",
    devices: s.devices,
    includedIds: new Set(["rx_001"]),
    numPoints: 8,
    dtS: 0.1,
    start: [10, 0, 1.5],
    end: [40, 0, 1.5],
    followTerrain: false,
    followHeightM: 1.5,
    includeStaticRx: false,
  });
  assert.ok(classic);
  const card = await postBody("/simulate/trajectory", () => useAppStore.getState().simulateTrajectory(classic.body));
  useAppStore.setState({ busy: null, error: null });
  const p = plan(s, ["car_001"]);
  assert.ok(p.kind === "trajectory");
  const motion = await postBody("/simulate/trajectory", () => useAppStore.getState().simulateTrajectory(p.run.body));
  assert.equal(JSON.stringify(motion.body), JSON.stringify(card.body));
  assert.equal((motion.body as { num_points: number }).num_points, 8);
  assert.equal((motion.body as { include_static_rx: boolean }).include_static_rx, false);
});
