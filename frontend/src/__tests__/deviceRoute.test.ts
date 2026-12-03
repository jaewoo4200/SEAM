/**
 * Receiver routes (Device.route): the pure helpers of utils/deviceRoute.ts.
 * The pacing mirror is pinned by the backend's shared fixture
 * (backend/tests/data/route_pacing_fixture.json, written by
 * test_device_route_runtime.py), so the route preview and the scenario clock
 * place a receiver at the same point.
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  NEW_ROUTE_SPEED_M_S,
  actorFlightRequest,
  deviceBadges,
  isRouted,
  longestMotionS,
  newRoute,
  riderActorId,
  routeBlockedReason,
  routeDurationS,
  routeInsertRow,
  routeLengthM,
  routePositionAt,
  routeRemoveRow,
  routeRunRequest,
  routeSetRow,
  routeSwapRows,
  routeWaypointWarnings,
  sceneWithoutDevices,
  shiftRoute,
  withDevicePatch,
} from "../utils/deviceRoute";
import type { Actor, Device, DeviceRoute, Scene, Vec3 } from "../types/api";

// The bundle runs from frontend/node_modules/.tmp/node-tests; node_modules may
// be a junction into another checkout, so locate the repo from the
// package.json npm ran (see solveActionLabels.test.ts).
const FRONTEND = process.env.npm_package_json
  ? dirname(process.env.npm_package_json)
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const FIXTURE = resolve(FRONTEND, "../backend/tests/data/route_pacing_fixture.json");

interface FixtureCase {
  name: string;
  route: DeviceRoute;
  times: number[];
  positions: Vec3[];
}

// ------------------------------------------------------------ fixtures

function rx(over: Partial<Device> = {}): Device {
  return {
    id: "rx_001",
    name: "Receiver",
    kind: "rx",
    position: [10, 0, 1.5],
    orientation_deg: [0, 0, 0],
    velocity_m_s: null,
    power_dbm: 30,
    antenna: { pattern: "iso", polarization: "cross", num_rows: 1, num_cols: 1 },
    color: "#2e9bff",
    ...over,
  };
}

function route(over: Partial<DeviceRoute> = {}): DeviceRoute {
  return {
    waypoints: [
      [10, 0, 1.5],
      [30, 0, 1.5],
      [30, 20, 1.5],
    ],
    dt_s: 1,
    speed_m_s: 1.5,
    mode: "once",
    ...over,
  };
}

function actor(over: Partial<Actor> = {}): Actor {
  return {
    id: "uav_001",
    name: "UAV",
    kind: "uav",
    shape: { type: "box", size_m: [0.5, 0.5, 0.25], mesh_ref: null },
    rf_material_id: null,
    position: [0, 0, 30],
    orientation_deg: [0, 0, 0],
    trajectory: null,
    attached_device_ids: [],
    color: null,
    ...over,
  } as Actor;
}

function scene(devices: Device[], actors: Actor[] = []): Scene {
  return { scene_id: "s", devices, actors, prims: [] } as unknown as Scene;
}

function close(actual: number[], expected: number[], tol: number, msg: string): void {
  assert.equal(actual.length, expected.length, msg);
  actual.forEach((v, k) => assert.ok(Math.abs(v - expected[k]) <= tol, `${msg}: axis ${k} ${v} != ${expected[k]}`));
}

// ------------------------------------------------- pacing (shared fixture)

test("routePositionAt matches the backend pacing fixture within its tolerance", () => {
  // Arrange
  const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as { tolerance_m: number; cases: FixtureCase[] };
  assert.ok(fixture.cases.length >= 6, `only ${fixture.cases.length} fixture cases`);
  for (const c of fixture.cases) {
    c.times.forEach((t, i) => {
      // Act
      const p = routePositionAt(c.route, t);
      // Assert
      close(p, c.positions[i], fixture.tolerance_m, `${c.name} t=${t}`);
    });
  }
});

test("length and one-pass duration follow speed, or time per step without a speed", () => {
  const r = route();
  assert.equal(routeLengthM(r), 40);
  assert.equal(routeDurationS(r), 40 / 1.5);
  assert.equal(routeDurationS({ ...r, speed_m_s: null }), 2);
  assert.equal(routeDurationS({ waypoints: r.waypoints, dt_s: 0.5 }), 1);
});

test("a new route starts at speed 1.5 m/s, once, and copies its points", () => {
  const pts: Vec3[] = [
    [1, 2, 3],
    [4, 5, 6],
  ];
  const r = newRoute(pts);
  assert.equal(NEW_ROUTE_SPEED_M_S, 1.5);
  assert.deepEqual(r, { waypoints: pts, dt_s: 1, speed_m_s: 1.5, mode: "once" });
  assert.notEqual(r.waypoints[0], pts[0]);
  // Orientations from an import are kept only when one of them is set.
  assert.equal(newRoute(pts, [null, null]).orientations_deg, undefined);
  assert.deepEqual(newRoute(pts, [[90, 0, 0], null]).orientations_deg, [[90, 0, 0], null]);
});

// ------------------------------------------------------- shifts and patches

test("shiftRoute moves every waypoint and sets the start exactly, even at large coordinates", () => {
  const origin: Vec3 = [320000.1, 4150000.3, 37.7];
  const r = route({ waypoints: [origin, [320010.7, 4150000.3, 37.7]], orientations_deg: [[1, 0, 0], null] });
  const start: Vec3 = [119143.852, 1052742.391, 1.713];
  const delta = [0, 1, 2].map((k) => start[k] - origin[k]) as Vec3;
  // The values must expose "origin + delta": on every axis it misses start.
  assert.ok([0, 1, 2].every((k) => origin[k] + delta[k] !== start[k]));
  const moved = shiftRoute(r, delta, start);
  assert.deepEqual(moved.waypoints[0], start);
  close(moved.waypoints[1], [320010.7 + delta[0], 4150000.3 + delta[1], 37.7 + delta[2]], 1e-6, "second waypoint");
  // The start is assigned, whatever the delta says.
  const off: Vec3 = [start[0] + 1e-7, start[1] + 1e-7, start[2] + 1e-7];
  assert.deepEqual(shiftRoute(r, delta, off).waypoints[0], off);
  assert.deepEqual(moved.orientations_deg, [[1, 0, 0], null]);
  assert.equal(moved.speed_m_s, r.speed_m_s);
});

test("a position patch of a routed receiver moves its whole route", () => {
  const d = rx({ route: route() });
  const { device, cleared } = withDevicePatch(d, { position: [12, 1, 1.5] });
  assert.deepEqual(device.position, [12, 1, 1.5]);
  assert.deepEqual(device.route?.waypoints, [
    [12, 1, 1.5],
    [32, 1, 1.5],
    [32, 21, 1.5],
  ]);
  assert.deepEqual(cleared, {});
});

test("a patch of a receiver without a route is a plain merge", () => {
  const d = rx();
  const { device } = withDevicePatch(d, { position: [1, 2, 3], power_dbm: 20 });
  assert.deepEqual(device, { ...d, position: [1, 2, 3], power_dbm: 20 });
  assert.equal("route" in device, false);
});

test("a route patch puts the receiver at the start and names the velocity and orientation it cleared", () => {
  const d = rx({ velocity_m_s: [1, 0, 0], orientation_deg: [10, 0, 0] });
  const r = route({ waypoints: [[0, 0, 1.5], [5, 0, 1.5]], orientations_deg: [[45, 0, 0], null] });
  const { device, cleared } = withDevicePatch(d, { route: r });
  assert.deepEqual(device.position, [0, 0, 1.5]);
  assert.deepEqual(device.orientation_deg, [45, 0, 0]);
  assert.equal(device.velocity_m_s, null);
  assert.deepEqual(cleared, { velocity: [1, 0, 0], orientation: [10, 0, 0] });
});

test("adding then removing a route gives back the same device, key for key", () => {
  const d = rx();
  delete (d as Partial<Device>).velocity_m_s; // a device saved before the field existed
  const added = withDevicePatch(d, { route: newRoute([d.position, [20, 0, 1.5]]) }).device;
  const removed = withDevicePatch(added, { route: null }).device;
  assert.equal(JSON.stringify(removed), JSON.stringify(d));
  assert.equal(withDevicePatch(added, { route: undefined }).device.route, undefined);
});

test("an orientation patch rewrites the route's first orientation when it has one", () => {
  const d = rx({ route: route({ orientations_deg: [[0, 0, 0], null, null] }) });
  const { device } = withDevicePatch(d, { orientation_deg: [30, 0, 0] });
  assert.deepEqual(device.route?.orientations_deg, [[30, 0, 0], null, null]);
});

test("a velocity patch of a routed receiver is dropped and reported", () => {
  const d = rx({ route: route() });
  const { device, cleared } = withDevicePatch(d, { velocity_m_s: [1, 1, 0] });
  assert.equal(device.velocity_m_s, null);
  assert.deepEqual(cleared, { velocity: [1, 1, 0] });
});

// --------------------------------------------------------------- row edits

test("inserting a row into an oriented route keeps orientations parallel", () => {
  const r = route({ orientations_deg: [[1, 0, 0], [2, 0, 0], null] });
  const next = routeInsertRow(r, 1, [20, 0, 1.5]);
  assert.equal(next.waypoints.length, 4);
  assert.deepEqual(next.waypoints[1], [20, 0, 1.5]);
  assert.deepEqual(next.orientations_deg, [[1, 0, 0], null, [2, 0, 0], null]);
  assert.equal(r.waypoints.length, 3, "the source route is not mutated");
});

test("removing, swapping and setting rows keep orientations parallel", () => {
  const r = route({ orientations_deg: [[1, 0, 0], [2, 0, 0], [3, 0, 0]] });
  assert.deepEqual(routeRemoveRow(r, 1).orientations_deg, [[1, 0, 0], [3, 0, 0]]);
  assert.deepEqual(routeRemoveRow(r, 1).waypoints, [r.waypoints[0], r.waypoints[2]]);
  const swapped = routeSwapRows(r, 1, 2);
  assert.deepEqual(swapped.waypoints, [r.waypoints[0], r.waypoints[2], r.waypoints[1]]);
  assert.deepEqual(swapped.orientations_deg, [[1, 0, 0], [3, 0, 0], [2, 0, 0]]);
  const set = routeSetRow(r, 2, [0, 0, 0]);
  assert.deepEqual(set.waypoints[2], [0, 0, 0]);
  assert.deepEqual(set.orientations_deg, r.orientations_deg);
  // Without orientations the key stays absent.
  assert.equal("orientations_deg" in routeInsertRow(route(), 1, [1, 1, 1]), false);
});

// ------------------------------------------------- scene-level helpers

test("removing devices strips their ids from every actor's attached devices", () => {
  const s = scene(
    [rx(), rx({ id: "rx_002" })],
    [actor({ attached_device_ids: ["rx_001", "rx_002"] }), actor({ id: "car_001", attached_device_ids: [] })],
  );
  const next = sceneWithoutDevices(s, new Set(["rx_002"]));
  assert.deepEqual(next.devices.map((d) => d.id), ["rx_001"]);
  assert.deepEqual(next.actors[0].attached_device_ids, ["rx_001"]);
  assert.equal(next.actors[1], s.actors[1], "an untouched actor keeps its identity");
});

test("riders and transmitters cannot follow a route; the reason says what to do", () => {
  const s = scene([rx(), rx({ id: "tx_001", kind: "tx" })], [actor({ attached_device_ids: ["rx_001"] })]);
  assert.equal(riderActorId(s, "rx_001"), "uav_001");
  assert.equal(riderActorId(s, "tx_001"), null);
  assert.equal(
    routeBlockedReason(s, s.devices[0]),
    "rx_001 rides uav_001. Detach it in uav_001's Attached devices to give it its own route.",
  );
  assert.equal(routeBlockedReason(s, s.devices[1]), "Only receivers can follow a route.");
  assert.equal(routeBlockedReason(scene([rx()]), rx()), null);
  assert.equal(isRouted(rx({ route: route() })), true);
  assert.equal(isRouted(rx()), false);
  assert.equal(isRouted(undefined), false);
});

test("waypoint warnings against scene bounds", () => {
  const r = route({ waypoints: [[0, 0, 1.5], [0, 0, -3], [500, 0, 1.5]] });
  const bounds = { min: [-100, -100, -1] as Vec3, max: [100, 100, 40] as Vec3 };
  assert.deepEqual(routeWaypointWarnings(r, bounds), [
    null,
    "below the ground (z -3.00 m < -1.00 m)",
    "outside the scene bounds",
  ]);
  assert.deepEqual(routeWaypointWarnings(r, null), [null, null, null]);
});

test("scene-tree badges name the route or the actor a receiver rides", () => {
  const routed = rx({ route: route() });
  assert.deepEqual(deviceBadges(routed, []), [
    { text: "route", title: "Follows its own route: 3 points, 40.0 m, once" },
  ]);
  assert.deepEqual(deviceBadges(rx(), [actor({ attached_device_ids: ["rx_001"] })]), [
    { text: "on uav_001", title: "Rides uav_001" },
  ]);
  assert.deepEqual(deviceBadges(rx(), []), []);
});

// ------------------------------------------------- UE trajectory run request

test("routeRunRequest of speed-paced routes takes dt from the longest route", () => {
  const a = rx({ route: route() }); // 40 m at 1.5 m/s
  const b = rx({ id: "rx_002", route: route({ waypoints: [[0, 0, 1.5], [10, 0, 1.5]], speed_m_s: 1 }) }); // 10 s
  const req = routeRunRequest([a, b], new Set(["rx_001", "rx_002"]), 9);
  assert.ok(req);
  assert.deepEqual(req.routes.map((r) => r.ue_id), ["rx_001", "rx_002"]);
  assert.deepEqual(req.routes[0].waypoints, a.route?.waypoints);
  assert.equal(req.dt_s, 40 / 1.5 / 8);
  assert.deepEqual(req.notes, [
    "Routes of different duration share one clock here (one pass in 26.7 s); a Scenario keeps each route's own pace.",
  ]);
});

test("routeRunRequest runs only the included receivers and names loop and uneven dt legs", () => {
  const a = rx({ route: route({ mode: "loop", speed_m_s: null }) }); // legs 20 m and 20 m
  const b = rx({ id: "rx_002", route: route({ waypoints: [[0, 0, 1.5], [10, 0, 1.5], [10, 1, 1.5]], speed_m_s: null }) });
  const onlyA = routeRunRequest([a, b], new Set(["rx_001"]), 5);
  assert.ok(onlyA);
  assert.deepEqual(onlyA.routes.map((r) => r.ue_id), ["rx_001"]);
  assert.equal(onlyA.dt_s, 2 / 4);
  assert.deepEqual(onlyA.notes, ["Loop and ping-pong routes run one pass here; a Scenario plays them in full."]);
  const both = routeRunRequest([a, b], new Set(["rx_001", "rx_002"]), 5);
  assert.ok(both);
  assert.ok(both.notes.includes(
    "Routes paced by time per step with legs of different length move at an even pace here; a Scenario keeps their per-step timing.",
  ));
  assert.equal(routeRunRequest([a, b], new Set(), 5), null);
  assert.equal(routeRunRequest([rx()], new Set(["rx_001"]), 5), null);
});

test("routeRunRequest carries a route's orientations", () => {
  const a = rx({ route: route({ orientations_deg: [[5, 0, 0], null, null] }) });
  const req = routeRunRequest([a], new Set(["rx_001"]), 4);
  assert.deepEqual(req?.routes[0].orientations_deg, [[5, 0, 0], null, null]);
});

test("longestMotionS covers routed receivers and actor paths", () => {
  const s = scene(
    [rx({ route: route() })],
    [actor({ trajectory: { waypoints: [[0, 0, 0], [10, 0, 0]], dt_s: 60, speed_m_s: null, loop: false, mode: null } })],
  );
  assert.deepEqual(longestMotionS(s), { id: "uav_001", seconds: 60 });
  assert.equal(longestMotionS(scene([rx()])), null);
});

// ------------------------------------- fix 5.2: "Simulate paths along trajectory"

test("an actor flight request flies the attached receiver at its mount offset", () => {
  const uav = actor({
    trajectory: { waypoints: [[0, 0, 30], [40, 0, 30]], dt_s: 1, speed_m_s: null, loop: false, mode: null },
    attached_device_ids: ["rx_001"],
  });
  const mounted = rx({ position: [0, 0, 30.35] });
  const req = actorFlightRequest(uav, mounted);
  assert.ok(req);
  assert.equal(req.routes[0].ue_id, "rx_001");
  close(req.routes[0].waypoints[0], [0, 0, 30.35], 1e-12, "start");
  close(req.routes[0].waypoints[1], [40, 0, 30.35], 1e-12, "end");
});

test("an actor flight request keeps the actor's time per step", () => {
  const uav = actor({
    trajectory: { waypoints: [[0, 0, 30], [40, 0, 30]], dt_s: 1, speed_m_s: null, loop: false, mode: null },
  });
  const req = actorFlightRequest(uav, rx({ position: [0, 0, 30.35] }));
  assert.ok(req);
  assert.equal(req.num_points, 12);
  // One pass takes 1 s (one dt step), not 11 steps of 1 s.
  assert.equal(req.dt_s * (req.num_points - 1), 1);
});

test("an actor flight request keeps the actor's speed", () => {
  const uav = actor({
    trajectory: { waypoints: [[0, 0, 30], [40, 0, 30], [40, 30, 30], [0, 30, 30], [0, 0, 30]], dt_s: 1, speed_m_s: 10, loop: false, mode: null },
  });
  const req = actorFlightRequest(uav, rx({ position: [0, 0, 30.35] }));
  assert.ok(req);
  assert.equal(req.num_points, 15);
  close([req.dt_s * (req.num_points - 1)], [14], 1e-12, "one pass of 140 m at 10 m/s");
  assert.equal(actorFlightRequest(actor({ trajectory: { waypoints: [[1, 1, 1], [1, 1, 1]], dt_s: 1, speed_m_s: null, loop: false, mode: null } }), rx()), null);
  assert.equal(actorFlightRequest(actor(), rx()), null);
});
