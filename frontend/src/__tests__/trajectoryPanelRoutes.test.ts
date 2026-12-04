/**
 * Phase F4 (blueprint 4.7): the UE trajectory panel runs the receivers'
 * saved routes, the Scenario panel's receiver-motion select, the duration
 * hint and Fit to routes.
 *
 * The request bodies are built by pure helpers (utils/motionPanels.ts) so
 * the panel's state -> body mapping is pinned here; the panels themselves
 * are rendered with react-dom/server (no DOM). Run with `npm test`.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { captureRequests } from "./storeNodeGlobals";
import { useAppStore } from "../store/appStore";
import type { AppState } from "../store/appStore";
import { ScenarioSection, TrajectorySection } from "../components/ResultExplorer";
import {
  fitDtToMotion,
  routedReceivers,
  routeRowText,
  scenarioDurationHint,
  scenarioReceiverMotionBody,
  trajectoryRunBody,
  trajRunMode,
} from "../utils/motionPanels";
import { trajPreviewFor, trajRunPreview } from "../utils/trajPreview";
import type { Device, DeviceRoute, Scene, Vec3 } from "../types/api";
import { markup } from "./renderMarkup";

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

/** 3 steps of 2 s: 6 s for one pass. */
const ROUTE_B: DeviceRoute = {
  waypoints: [
    [0, 10, 1.5],
    [0, 20, 1.5],
    [10, 20, 1.5],
    [10, 30, 1.5],
  ],
  dt_s: 2,
  speed_m_s: null,
  mode: "loop",
};

function scene(devices: Device[]): Scene {
  return {
    schema_version: "1",
    scene_id: "s",
    name: "s",
    environment: "outdoor",
    prims: [],
    devices,
    actors: [],
    simulation_configs: [],
    result_sets: [],
  } as unknown as Scene;
}

const routedScene = () =>
  scene([
    dev("tx_001", { position: [0, 0, 10] }),
    dev("rx_001", { position: [10, 0, 1.5], route: ROUTE_A }),
    dev("rx_002", { position: [5, 5, 1.5] }),
    dev("rx_003", { position: [0, 10, 1.5], route: ROUTE_B }),
  ]);

/** Server rendering reads zustand's server snapshot, the store's initial
 *  state object (this file's bundle only): arrange the panels' state there. */
function serveState(partial: Partial<AppState>): void {
  Object.assign(useAppStore.getInitialState(), partial);
}

// UI overhaul stage 2: these tests pin v0.1.19 markup, which is the Advanced
// level on the All tab (the store starts Basic with empty storage).
serveState({ uiLevel: "advanced", resultsTab: "all" });

const start: Vec3 = [0, 0, 1.5];
const end: Vec3 = [10, 0, 1.5];

// ------------------------------------------------------------ UE trajectory

test("routed receivers are the scene's receivers with a route", () => {
  assert.deepEqual(
    routedReceivers(routedScene()).map((d) => d.id),
    ["rx_001", "rx_003"],
  );
  assert.deepEqual(routedReceivers(null), []);
});

test("the run defaults to scene routes when any exist, else the straight line", () => {
  assert.equal(trajRunMode(null, 2), "routes");
  assert.equal(trajRunMode(null, 0), "straight");
  assert.equal(trajRunMode("straight", 2), "straight");
  // A remembered "routes" choice falls back once the last route is removed.
  assert.equal(trajRunMode("routes", 0), "straight");
});

test("the include checkbox decides which routes go into the body", () => {
  const devices = routedScene().devices;
  const panel = {
    devices,
    numPoints: 11,
    dtS: 0.1,
    start,
    end,
    followTerrain: false,
    followHeightM: 1.5,
    includeStaticRx: false,
  };
  const both = trajectoryRunBody({ ...panel, mode: "routes", includedIds: new Set(["rx_001", "rx_003"]) });
  assert.ok(both);
  assert.deepEqual(
    both.body.routes?.map((r) => r.ue_id),
    ["rx_001", "rx_003"],
  );
  // The time step comes from the routes' pace (longest pass / steps), not the dt field.
  assert.equal(both.body.dt_s, 20 / 10);
  assert.equal(both.dtS, 20 / 10);
  assert.deepEqual(Object.keys(both.body), [
    "routes",
    "num_points",
    "dt_s",
    "follow_terrain",
    "follow_height_m",
    "include_static_rx",
  ]);
  assert.ok(both.notes.some((n) => n.startsWith("Loop and ping-pong routes run one pass here")));

  const one = trajectoryRunBody({ ...panel, mode: "routes", includedIds: new Set(["rx_003"]) });
  assert.ok(one);
  assert.deepEqual(one.body.routes, [{ ue_id: "rx_003", waypoints: ROUTE_B.waypoints }]);
  assert.equal(one.body.dt_s, 6 / 10);

  assert.equal(trajectoryRunBody({ ...panel, mode: "routes", includedIds: new Set() }), null);
});

test("the straight-line body is byte-identical to today's", () => {
  const built = trajectoryRunBody({
    mode: "straight",
    devices: routedScene().devices,
    includedIds: new Set(["rx_001"]),
    numPoints: 8,
    dtS: 0.1,
    start,
    end,
    followTerrain: true,
    followHeightM: 1.7,
    includeStaticRx: true,
  });
  assert.ok(built);
  // Today's literal (ResultExplorer before F4), key order included.
  const today = { start_m: start, end_m: end, num_points: 8, dt_s: 0.1, follow_terrain: true, follow_height_m: 1.7 };
  assert.equal(JSON.stringify(built.body), JSON.stringify(today));
  assert.equal(built.dtS, 0.1);
  assert.deepEqual(built.notes, []);
});

test("the straight-line body goes out unchanged through the store", async () => {
  useAppStore.setState({ projectId: "p_fixed", scene: routedScene(), busy: null, error: null });
  const built = trajectoryRunBody({
    mode: "straight",
    devices: routedScene().devices,
    includedIds: new Set(),
    numPoints: 8,
    dtS: 0.1,
    start,
    end,
    followTerrain: false,
    followHeightM: 1.5,
    includeStaticRx: false,
  });
  assert.ok(built);
  const seen = captureRequests();
  await useAppStore.getState().simulateTrajectory(built.body);
  const post = seen.find((r) => r.method === "POST" && r.url.includes("/simulate/trajectory"));
  assert.ok(post, `no trajectory POST (saw ${seen.map((r) => r.url).join(", ")})`);
  const body = post.body as Record<string, unknown>;
  for (const [k, v] of Object.entries({ start_m: start, end_m: end, num_points: 8, dt_s: 0.1, follow_terrain: false, follow_height_m: 1.5 })) {
    assert.deepEqual(body[k], v, k);
  }
  // As today: the store fills the multi-UE and single-UE keys with null.
  assert.equal(body.routes, null);
  assert.equal(body.ue_id, null);
  assert.equal("include_static_rx" in body, false);
});

test("a route row names points, length, pace and mode", () => {
  const [a, b] = routedReceivers(routedScene());
  assert.equal(routeRowText(a), "rx_001 · 2 points · 30.0 m · 1.5 m/s · once");
  assert.equal(routeRowText(b), "rx_003 · 4 points · 30.0 m · 2 s per step · loop");
  const pp = { ...dev("rx_009"), route: { ...ROUTE_A, mode: "pingpong" as const } };
  assert.match(routeRowText(pp), /· ping-pong$/);
});

test("the run preview: none for scene routes, the segment for the straight line", () => {
  assert.equal(trajRunPreview(true, "routes", start, end), null);
  assert.deepEqual(trajRunPreview(true, "straight", start, end), [start, end]);
  assert.equal(trajRunPreview(false, "straight", start, end), null);
  // The existing helper keeps its cases.
  assert.deepEqual(trajPreviewFor(true, [], start, end), [start, end]);
});

test("the panel lists scene routes with an include checkbox and no remove button", () => {
  serveState({ projectId: "p", scene: routedScene(), busy: null, trajectory: null });
  const html = markup(TrajectorySection, {});
  assert.match(html, /Scene routes \(2 receivers\)/);
  assert.match(html, /Straight line start → end \(not saved\)/);
  assert.match(html, /rx_001 · 2 points · 30\.0 m · 1\.5 m\/s · once/);
  assert.match(html, /title="Include in this run"/);
  assert.match(html, /Edit in Visual/);
  // Num points 8 (the panel default): 20 s over 7 steps.
  assert.match(html, /Time step 2\.857 s \(from the routes(&#x27;|')? pace\)/);
  assert.match(html, /Drapes the routes at solve time; a Scenario uses the stored waypoints\./);
  assert.match(html, /Draw from here/);
  assert.doesNotMatch(html, /Remove this route/);
});

test("without routes the panel offers the straight line and names the receiver it moves", () => {
  serveState({
    projectId: "p",
    scene: scene([dev("tx_001"), dev("rx_001", { position: [3, 0, 1.5] })]),
    busy: null,
    trajectory: null,
  });
  const html = markup(TrajectorySection, {});
  assert.match(html, /Moves rx_001 \(the first receiver\)/);
  assert.doesNotMatch(html, /It has a saved route; this run ignores it\./);
  assert.match(html, /Pick start → end in viewport/);
});

test("the straight line warns when the receiver it moves has a saved route", () => {
  serveState({
    projectId: "p",
    scene: scene([dev("rx_001", { position: [10, 0, 1.5], route: ROUTE_A })]),
    busy: null,
    trajectory: null,
  });
  // The radio defaults to scene routes; the straight-line option still says what it would do.
  const html = markup(TrajectorySection, {});
  assert.match(html, /Scene routes \(1 receiver\)/);
  assert.match(html, /Moves rx_001 \(the first receiver\)\. It has a saved route; this run ignores it\./);
});

// ------------------------------------------------------------ Scenario

test("the scenario select keeps the body: no key for scene routes, the id for an override", () => {
  assert.deepEqual(scenarioReceiverMotionBody(""), {});
  assert.deepEqual(scenarioReceiverMotionBody("trajectory_fixed"), { trajectory_result_id: "trajectory_fixed" });
  // Spread in the same place as before, the scenario body keeps its key order.
  const body = { num_frames: 12, dt_s: 0.5, include_paths: true, ...scenarioReceiverMotionBody("trajectory_fixed"), sensing: null };
  assert.deepEqual(Object.keys(body), ["num_frames", "dt_s", "include_paths", "trajectory_result_id", "sensing"]);
});

test("the duration hint appears when a route outlasts the scenario", () => {
  const s = routedScene();
  // 20 frames x 0.1 s cover 1.9 s; rx_001's route takes 20 s.
  const hint = scenarioDurationHint(s, 20, 0.1);
  assert.ok(hint);
  assert.equal(hint.text, "Scenario covers 1.9 s; rx_001's route takes 20.0 s (one pass).");
  assert.equal(hint.fitDtS, 20 / 19);
  // Long enough: no hint.
  assert.equal(scenarioDurationHint(s, 21, 1), null);
  // No routes and no actor paths: no hint.
  assert.equal(scenarioDurationHint(scene([dev("rx_001")]), 20, 0.1), null);
  // One frame cannot be fitted by a time step.
  const single = scenarioDurationHint(s, 1, 0.1);
  assert.ok(single);
  assert.equal(single.fitDtS, null);
});

test("Fit to routes sets dt so the last frame reaches the end of the longest pass", () => {
  const s = routedScene();
  const fitted = fitDtToMotion(s, 20);
  assert.equal(fitted, 20 / 19);
  assert.equal(scenarioDurationHint(s, 20, fitted as number), null);
  assert.equal(fitDtToMotion(s, 1), null);
  assert.equal(fitDtToMotion(scene([dev("rx_001")]), 20), null);
});

test("the Scenario panel shows the receiver-motion hint, the duration hint and Fit", () => {
  serveState({ projectId: "p", scene: routedScene(), busy: null, scenario: null });
  const html = markup(ScenarioSection, {});
  assert.match(
    html,
    /Receivers with a route move along it on the scenario clock\. A trajectory result replaces the routes of the receivers it contains\./,
  );
  assert.match(html, /Scenario covers 1\.9 s; rx_001(&#x27;|')s route takes 20\.0 s \(one pass\)\./);
  assert.match(html, /Fit to routes/);
});

test("the Scenario select offers scene routes by default and each trajectory as an override", () => {
  const s = routedScene();
  s.result_sets = [
    { result_id: "trajectory_a", kind: "trajectory", label: null } as unknown as Scene["result_sets"][number],
  ];
  serveState({ projectId: "p", scene: s, busy: null, scenario: null });
  const html = markup(ScenarioSection, {});
  assert.match(html, /Receiver motion/);
  assert.match(html, /<option value="" selected="">Scene routes and actors \(default\)<\/option>/);
  assert.match(html, /Override with trajectory trajectory_a/);
  assert.doesNotMatch(html, /Actors only/);
});
