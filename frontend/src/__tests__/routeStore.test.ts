/**
 * Receiver routes in the store: every user action is ONE scene save (one
 * undo step), the route invariant holds in the saved body, a route-free
 * scene saves exactly as before, and the three small fixes (attach an
 * existing receiver, actor flight request, dangling attached ids).
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { stubResponses } from "./storeNodeGlobals";
import type { CapturedRequest, StubRoute } from "./storeNodeGlobals";
import { useAppStore } from "../store/appStore";
import { validationDetailText } from "../api/client";
import type { AppState } from "../store/appStore";
import type { Actor, Device, DeviceRoute, Scene, ScenarioResultSet, Vec3 } from "../types/api";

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

const ROUTE: DeviceRoute = {
  waypoints: [
    [10, 0, 1.5],
    [30, 0, 1.5],
    [30, 20, 1.5],
  ],
  dt_s: 1,
  speed_m_s: 1.5,
  mode: "once",
};

function uav(over: Partial<Actor> = {}): Actor {
  return {
    id: "uav_001",
    name: "UAV",
    kind: "uav",
    shape: { type: "box", size_m: [0.5, 0.5, 0.25], mesh_ref: null },
    rf_material_id: null,
    position: [0, 0, 30],
    orientation_deg: [0, 0, 0],
    trajectory: null,
    attached_device_ids: ["rx_003"],
    color: null,
    ...over,
  } as Actor;
}

/** tx_001, rx_001 (routed), rx_002 (fixed), rx_003 (rides uav_001). */
function baseScene(): Scene {
  return {
    schema_version: "1",
    scene_id: "s",
    name: "s",
    environment: "outdoor",
    prims: [],
    devices: [
      dev("tx_001", { position: [0, 0, 10] }),
      dev("rx_001", { position: [10, 0, 1.5], route: ROUTE }),
      dev("rx_002", { position: [5, 5, 1.5] }),
      dev("rx_003", { position: [0, 0, 30.35] }),
    ],
    actors: [uav()],
    simulation_configs: [],
    result_sets: [],
  } as unknown as Scene;
}

function scenarioResult(): ScenarioResultSet {
  return {
    result_id: "sc", kind: "scenario", backend: "mock", simulation_config_id: "c", created_at: null,
    frames: [0, 1, 2].map((i) => ({ time_s: i, actor_states: [], device_states: [], links: [], paths: null })),
    warnings: [], metadata: {},
  } as ScenarioResultSet;
}

function arrange(over: Partial<AppState> = {}): void {
  useAppStore.setState({
    projectId: "p",
    scene: baseScene(),
    busy: null,
    error: null,
    notice: null,
    undoOffer: null,
    validation: null,
    mode: "visual",
    autoPaths: false,
    autoRadioMap: false,
    autoBeamforming: false,
    autoChannel: false,
    showPaths: true,
    pick: null,
    pickPoints: [],
    selectedDeviceId: null,
    selectedActorId: null,
    showScenario: false,
    scenario: null,
    scenarioPlaying: false,
    showTrajectoryRays: false,
    trajectory: null,
    showPlayback: false,
    playback: null,
    routePreview: null,
    dragPathPreview: null,
    ...over,
  });
}

const ECHO_PUT: StubRoute = { method: "PUT", match: /\/projects\/p\/scene$/, body: (b: unknown) => b };

function puts(seen: CapturedRequest[]): Scene[] {
  return seen.filter((r) => r.method === "PUT").map((r) => r.body as Scene);
}

function device(s: Scene, id: string): Device {
  const d = s.devices.find((x) => x.id === id);
  assert.ok(d, `${id} is not in the saved scene`);
  return d;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
}

const state = () => useAppStore.getState();

// ------------------------------------------------- byte identity, no routes

test("updateDevice on a route-free device sends today's body (no route key)", async () => {
  arrange();
  const seen = stubResponses([ECHO_PUT]);
  const before = baseScene();
  await state().updateDevice("rx_002", { position: [6, 5, 1.5] });
  const [body] = puts(seen);
  const expected = { ...before, devices: before.devices.map((d) => (d.id === "rx_002" ? { ...d, position: [6, 5, 1.5] } : d)) };
  assert.equal(JSON.stringify(body), JSON.stringify(expected));
  assert.equal("route" in device(body, "rx_002"), false);
});

test("a plain device with a route added and then removed saves byte-equal to the original", async () => {
  arrange();
  const seen = stubResponses([ECHO_PUT]);
  const original = JSON.stringify(device(baseScene(), "rx_002"));
  await state().setDeviceRoute("rx_002", { ...ROUTE, waypoints: [[5, 5, 1.5], [9, 5, 1.5]] });
  await state().setDeviceRoute("rx_002", null);
  const bodies = puts(seen);
  assert.equal(bodies.length, 2);
  assert.equal(JSON.stringify(device(bodies[1], "rx_002")), original);
  assert.equal(state().notice, "Removed the route of rx_002; it is fixed at its position. Undo restores the route.");
});

// ----------------------------------------------------- one PUT per action

test("one PUT per route action", async () => {
  arrange();
  const seen = stubResponses([ECHO_PUT]);
  await state().setDeviceRoute("rx_002", { ...ROUTE, waypoints: [[1, 1, 1.5], [9, 5, 1.5]] });
  assert.equal(puts(seen).length, 1);
  // Adding a route puts the receiver at the route's start.
  assert.deepEqual(device(puts(seen)[0], "rx_002").position, [1, 1, 1.5]);
  assert.equal(state().notice, "Route of rx_002 saved");
  await state().setDeviceRoute("rx_002", { ...ROUTE, waypoints: [[1, 1, 1.5], [3, 5, 1.5]], mode: "loop" });
  assert.equal(puts(seen).length, 2);
  await state().setDeviceRoute("rx_002", null);
  assert.equal(puts(seen).length, 3);
  assert.equal(seen.filter((r) => r.method === "PUT" || r.method === "POST").length, 3);
});

test("adding a route to a device with a velocity names what it cleared", async () => {
  arrange({
    scene: { ...baseScene(), devices: baseScene().devices.map((d) => (d.id === "rx_002" ? { ...d, velocity_m_s: [1, 0, 0] as Vec3 } : d)) },
  });
  const seen = stubResponses([ECHO_PUT]);
  await state().setDeviceRoute("rx_002", { ...ROUTE, waypoints: [[5, 5, 1.5], [9, 5, 1.5]] });
  assert.equal(device(puts(seen)[0], "rx_002").velocity_m_s, null);
  assert.equal(
    state().notice,
    "Route of rx_002 saved; cleared its velocity (1, 0, 0). Undo restores it.",
  );
});

test("a transmitter or a rider gets the reason and no PUT", async () => {
  arrange();
  const seen = stubResponses([ECHO_PUT]);
  await state().setDeviceRoute("tx_001", ROUTE);
  assert.equal(state().notice, "Only receivers can follow a route.");
  await state().setDeviceRoute("rx_003", ROUTE);
  assert.equal(state().notice, "rx_003 rides uav_001. Detach it in uav_001's Attached devices to give it its own route.");
  assert.equal(puts(seen).length, 0);
});

test("a position move shifts the whole route in one PUT", async () => {
  arrange();
  const seen = stubResponses([ECHO_PUT]);
  await state().updateDevice("rx_001", { position: [12, 1, 1.5] });
  const bodies = puts(seen);
  assert.equal(bodies.length, 1);
  const d = device(bodies[0], "rx_001");
  assert.deepEqual(d.position, [12, 1, 1.5]);
  assert.deepEqual(d.route?.waypoints, [
    [12, 1, 1.5],
    [32, 1, 1.5],
    [32, 21, 1.5],
  ]);
});

test("duplicate shifts the route with the copy", async () => {
  arrange();
  const seen = stubResponses([ECHO_PUT]);
  await state().duplicateDevice("rx_001");
  const copy = device(puts(seen)[0], "rx_004");
  assert.deepEqual(copy.position, [15, 0, 1.5]);
  assert.deepEqual(copy.route?.waypoints, [
    [15, 0, 1.5],
    [35, 0, 1.5],
    [35, 20, 1.5],
  ]);
  // The source keeps its own route; a route-free copy has no route key.
  assert.deepEqual(device(puts(seen)[0], "rx_001").route, ROUTE);
  await state().duplicateDevice("rx_002");
  assert.equal("route" in device(puts(seen)[1], "rx_005"), false);
});

// --------------------------------------------------------- drawing a route

test("N clicks make N + 1 waypoints from the receiver", async () => {
  arrange({ selectedDeviceId: "rx_002" });
  const seen = stubResponses([ECHO_PUT]);
  state().drawDeviceRoute("rx_002", 1.5);
  const pick = state().pick;
  assert.ok(pick);
  assert.equal(pick.count, "multi");
  assert.equal(pick.minPoints, 1);
  assert.deepEqual(pick.anchor, [5, 5, 1.5]);
  assert.equal(pick.label, "Route for rx_002");
  state().addPickPoint([10, 5, 0]);
  state().addPickPoint([10, 10, 0]);
  state().finishPick();
  await settle();
  const bodies = puts(seen);
  assert.equal(bodies.length, 1);
  const d = device(bodies[0], "rx_002");
  assert.deepEqual(d.route?.waypoints, [
    [5, 5, 1.5],
    [10, 5, 1.5],
    [10, 10, 1.5],
  ]);
  assert.deepEqual(d.position, [5, 5, 1.5]);
  assert.equal(d.route?.speed_m_s, 1.5);
  assert.equal(state().selectedDeviceId, "rx_002");
});

test("one click is already a route; Finish with no click saves nothing", async () => {
  arrange();
  const seen = stubResponses([ECHO_PUT]);
  state().drawDeviceRoute("rx_002", 0);
  state().addPickPoint([10, 5, 1.5]);
  state().finishPick();
  await settle();
  assert.equal(device(puts(seen)[0], "rx_002").route?.waypoints.length, 2);
  state().drawDeviceRoute("rx_002", 0);
  state().finishPick();
  await settle();
  assert.equal(puts(seen).length, 1);
  assert.equal(state().notice, "Route not saved.");
});

test("cancel saves nothing", async () => {
  arrange({ selectedDeviceId: "rx_002" });
  const seen = stubResponses([ECHO_PUT]);
  state().drawDeviceRoute("rx_002", 1.5);
  state().addPickPoint([10, 5, 0]);
  state().cancelPick();
  await settle();
  assert.equal(puts(seen).length, 0);
  assert.equal(state().notice, "Route not saved.");
  assert.equal(state().selectedDeviceId, "rx_002");
});

test("other multi picks still need two points", () => {
  arrange();
  let done: Vec3[] | null = null;
  state().requestPick({ label: "x", count: "multi", heightOffset: 0, target: "surface", onComplete: (p) => (done = p) });
  state().addPickPoint([1, 1, 1]);
  state().finishPick();
  assert.equal(done, null);
  assert.equal(state().pick, null);
});

test("pick start and end moves the receiver to the start in one PUT", async () => {
  arrange();
  const seen = stubResponses([ECHO_PUT]);
  state().pickDeviceRouteStartEnd("rx_002", 1.5);
  assert.equal(state().pick?.label, "Start and end for rx_002 (the receiver moves to the start)");
  state().addPickPoint([20, 0, 0]);
  state().addPickPoint([40, 0, 0]);
  await settle();
  const bodies = puts(seen);
  assert.equal(bodies.length, 1);
  const d = device(bodies[0], "rx_002");
  assert.deepEqual(d.position, [20, 0, 1.5]);
  assert.deepEqual(d.route?.waypoints, [[20, 0, 1.5], [40, 0, 1.5]]);
  assert.equal(state().selectedDeviceId, "rx_002");
});

test("an imported route replaces the receiver's route and keeps its orientations", async () => {
  arrange();
  const seen = stubResponses([
    ECHO_PUT,
    {
      method: "POST",
      match: "/import/trajectory",
      body: { ue_id: "rx_002", waypoints: [[1, 2, 1.5], [3, 4, 1.5]], orientations_deg: [[90, 0, 0], null], warnings: ["w1"] },
    },
  ]);
  await state().importDeviceRoute("rx_002", [{ x: 1, y: 2 }, { x: 3, y: 4 }], 1.5);
  const req = seen.find((r) => r.url.includes("/import/trajectory"));
  assert.deepEqual(req?.body, { ue_id: "rx_002", points: [{ x: 1, y: 2 }, { x: 3, y: 4 }], agl_m: 1.5 });
  const d = device(puts(seen)[0], "rx_002");
  assert.deepEqual(d.position, [1, 2, 1.5]);
  assert.deepEqual(d.orientation_deg, [90, 0, 0]);
  assert.deepEqual(d.route?.orientations_deg, [[90, 0, 0], null]);
  assert.match(state().notice ?? "", /^Route of rx_002 saved.* · ⚠ w1$/);
});

test("an import with fewer than 2 waypoints saves nothing", async () => {
  arrange();
  const seen = stubResponses([
    ECHO_PUT,
    { method: "POST", match: "/import/trajectory", body: { ue_id: "rx_002", waypoints: [[1, 2, 1.5]], warnings: [] } },
  ]);
  await state().importDeviceRoute("rx_002", { points: [{ x: 1, y: 2 }] }, 1.5);
  assert.equal(puts(seen).length, 0);
  assert.equal(state().error, "imported trajectory has fewer than 2 usable waypoints");
});

// ----------------------------------------------- fixes 5.1 and 5.3

test("moving an existing receiver onto the actor is one PUT and adds no device", async () => {
  arrange();
  const seen = stubResponses([ECHO_PUT]);
  await state().attachDeviceToActor("uav_001", "rx", "rx_002");
  const bodies = puts(seen);
  assert.equal(bodies.length, 1);
  assert.deepEqual(bodies[0].devices.map((d) => d.id), ["tx_001", "rx_001", "rx_002", "rx_003"]);
  assert.deepEqual(device(bodies[0], "rx_002").position, [0, 0, 30.35]);
  assert.deepEqual(bodies[0].actors[0].attached_device_ids, ["rx_003", "rx_002"]);
  assert.equal(state().notice, "Moved rx_002 onto uav_001. Undo puts it back.");
});

test("a routed receiver cannot be attached", async () => {
  arrange();
  const seen = stubResponses([ECHO_PUT]);
  await state().attachDeviceToActor("uav_001", "rx", "rx_001");
  assert.equal(puts(seen).length, 0);
  assert.equal(state().notice, "rx_001 follows its own route. Remove its route to attach it.");
});

test("+ Attach RX here without a receiver still creates one", async () => {
  arrange();
  const seen = stubResponses([ECHO_PUT]);
  await state().attachDeviceToActor("uav_001", "rx");
  assert.equal(puts(seen)[0].devices.length, 5);
});

test("delete strips attached ids", async () => {
  arrange();
  const seen = stubResponses([ECHO_PUT]);
  await state().deleteDevice("rx_003");
  const [body] = puts(seen);
  assert.equal(puts(seen).length, 1);
  assert.deepEqual(body.actors[0].attached_device_ids, []);
  assert.equal(body.devices.some((d) => d.id === "rx_003"), false);
});

test("clear strips attached ids", async () => {
  arrange();
  const seen = stubResponses([ECHO_PUT]);
  await state().clearDevices();
  const [body] = puts(seen);
  assert.deepEqual(body.devices, []);
  assert.deepEqual(body.actors[0].attached_device_ids, []);
});

// ------------------------------------------- clock-driven edits and preview

for (const autoPaths of [false, true]) {
  test(`a non-pose edit keeps the scenario view (Auto update ${autoPaths ? "on" : "off"})`, async () => {
    arrange({ mode: "results", showScenario: true, scenario: scenarioResult(), autoPaths });
    stubResponses([ECHO_PUT]);
    await state().updateDevice("rx_001", { power_dbm: 20 });
    assert.equal(state().showScenario, true);
    assert.equal(state().notice, "Updated rx_001");
    useAppStore.setState({ autoPaths: false });
  });

  test(`a pose edit of a driven device returns to the scene (Auto update ${autoPaths ? "on" : "off"})`, async () => {
    arrange({ mode: "results", showScenario: true, scenario: scenarioResult(), autoPaths });
    stubResponses([ECHO_PUT]);
    await state().updateDevice("rx_001", { position: [11, 0, 1.5] });
    assert.equal(state().showScenario, false);
    assert.equal(state().notice, "Saved rx_001. Back to the scene: the Scenario was moving rx_001.");
    useAppStore.setState({ autoPaths: false });
  });
}

test("a route preview starts from the static view and Back to scene ends it", () => {
  arrange({ mode: "results", showScenario: true, scenario: scenarioResult(), scenarioPlaying: true });
  state().setRoutePreview({ deviceId: "rx_001", timeS: 1 });
  assert.equal(state().showScenario, false);
  assert.equal(state().scenarioPlaying, false);
  assert.deepEqual(state().routePreview, { deviceId: "rx_001", timeS: 1 });
  state().setRoutePreview({ deviceId: "rx_001", timeS: 2 });
  assert.equal(state().routePreview?.timeS, 2);
  useAppStore.setState({ showScenario: true });
  state().backToScene();
  assert.equal(state().routePreview, null);
  assert.equal(state().showScenario, false);
});

test("a scene edit and removing the route end the preview", async () => {
  arrange();
  stubResponses([ECHO_PUT]);
  state().setRoutePreview({ deviceId: "rx_001", timeS: 1 });
  await state().updateDevice("rx_002", { power_dbm: 10 });
  assert.equal(state().routePreview, null);
  state().setRoutePreview({ deviceId: "rx_001", timeS: 1 });
  await state().setDeviceRoute("rx_001", null);
  assert.equal(state().routePreview, null);
});

test("simulate waits for pending saves", async () => {
  arrange();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const seen = stubResponses([{ ...ECHO_PUT, gate }]);
  const edit = state().updateDevice("rx_002", { power_dbm: 20 });
  const solve = state().simulateScenario({ num_frames: 3, dt_s: 1, include_paths: false });
  await settle();
  assert.equal(seen.some((r) => r.url.includes("/simulate/scenario")), false, "sent before the save answered");
  release();
  await Promise.all([edit, solve]);
  const putAt = seen.findIndex((r) => r.method === "PUT");
  const postAt = seen.findIndex((r) => r.url.includes("/simulate/scenario"));
  assert.ok(putAt >= 0 && postAt > putAt);
});

// ------------------------------------------------- API error messages

test("a validation 422 reads as its first message, prefixed with the device index", () => {
  const body = { devices: [{ id: "tx_001" }, { id: "rx_002" }] };
  const detail = [
    { type: "value_error", loc: ["body", "devices", 1, "route"], msg: "Value error, a route needs at least 2 waypoints (got 1): add a second point" },
    { type: "value_error", loc: ["body", "devices", 0], msg: "other" },
  ];
  assert.equal(validationDetailText(detail, body), "devices[1]: a route needs at least 2 waypoints (got 1): add a second point");
  // A scene-level rule already names the receiver: no prefix.
  const scene = [{ loc: ["body"], msg: "Value error, rx_002 is a transmitter; only receivers can follow a route." }];
  assert.equal(validationDetailText(scene, body), "rx_002 is a transmitter; only receivers can follow a route.");
  const named = [{ loc: ["body", "devices", 1, "route"], msg: "Value error, rx_002 starts here" }];
  assert.equal(validationDetailText(named, body), "rx_002 starts here");
  assert.equal(validationDetailText("plain", body), null);
  assert.equal(validationDetailText({ message: "m" }, body), null);
});

test("a refused route save shows the backend's message", async () => {
  arrange();
  stubResponses([
    {
      method: "PUT",
      match: /\/projects\/p\/scene$/,
      status: 422,
      body: { detail: [{ loc: ["body", "devices", 2, "route"], msg: "Value error, route has no length: all its waypoints are at the same point. Move one of them, or remove the route to keep the receiver fixed." }] },
    },
  ]);
  await state().setDeviceRoute("rx_002", { ...ROUTE, waypoints: [[5, 5, 1.5], [5, 5, 1.5]] });
  assert.equal(
    state().error,
    "devices[2]: route has no length: all its waypoints are at the same point. Move one of them, or remove the route to keep the receiver fixed.",
  );
  assert.equal("route" in device(state().scene as Scene, "rx_002"), false, "the local scene keeps the saved state");
});
