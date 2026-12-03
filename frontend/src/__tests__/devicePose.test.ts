/**
 * Where the viewport draws each device (utils/devicePose.ts): one marker per
 * device, positioned by the active clock (scenario, UE trajectory, GT vs DT
 * playback, route preview) and by the drag preview, with the dashed route
 * moving together with its receiver.
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { clockDevicePoses, devicePoseOf, routeDrawOffset } from "../utils/devicePose";
import type { ClockPoseInput } from "../utils/devicePose";
import { routePositionAt } from "../utils/deviceRoute";
import type {
  Device,
  DeviceRoute,
  PlaybackResultSet,
  ScenarioResultSet,
  TrajectoryResultSet,
  TrajectorySample,
  Vec3,
} from "../types/api";

const ROUTE: DeviceRoute = { waypoints: [[0, 0, 1.5], [10, 0, 1.5]], dt_s: 1, speed_m_s: 2, mode: "once" };

function dev(id: string, over: Partial<Device> = {}): Device {
  return {
    id,
    name: id,
    kind: id.startsWith("tx") ? "tx" : "rx",
    position: [0, 0, 1.5],
    orientation_deg: [0, 0, 0],
    power_dbm: 30,
    antenna: { pattern: "iso", polarization: "cross", num_rows: 1, num_cols: 1 },
    color: "#2e9bff",
    ...over,
  } as Device;
}

function scenario(): ScenarioResultSet {
  return {
    result_id: "sc", kind: "scenario", backend: "mock", simulation_config_id: "c", created_at: null,
    warnings: [], metadata: {},
    frames: [0, 1].map((i) => ({
      time_s: i,
      actor_states: [],
      device_states: [{ id: "rx_001", position: [i * 2, 0, 1.5] as Vec3, orientation_deg: [0, 0, 0] as Vec3 }],
      links: [],
      paths: null,
    })),
  } as unknown as ScenarioResultSet;
}

function trajectory(ueIds: string[], steps = 3): TrajectoryResultSet {
  const samples: TrajectorySample[] = [];
  for (let k = 0; k < steps; k++) {
    ueIds.forEach((ue_id, j) => samples.push({ time_s: k, ue_id, position: [k, j * 10, 1.5],
      rss_dbm: null, path_gain_db: null, sinr_db: null, rms_delay_spread_ns: null, path_count: 0,
      strongest_delay_ns: null, paths: null }));
  }
  return { result_id: "tr", kind: "trajectory", backend: "mock", simulation_config_id: "c",
    created_at: null, ue_id: ueIds[0], samples, warnings: [], metadata: {} };
}

function playback(rxId = "rx_002"): PlaybackResultSet {
  return {
    result_id: "pb", kind: "playback", backend: "mock", simulation_config_id: "c", created_at: null,
    tx_id: "tx_001", rx_id: rxId, warnings: [], metadata: {},
    frames: [0, 1].map((index) => ({ index, time_s: index, rx_position: [index, 5, 1.5] as Vec3,
      beam_azimuth_deg: [], beam_power_dbm: [], best_beam_deg: null, rss_dbm: null,
      rss_coherent_dbm: null, tau_rms_ns: null, n_paths: 0, paths: [] })),
  } as PlaybackResultSet;
}

function input(over: Partial<ClockPoseInput> = {}): ClockPoseInput {
  return {
    active: { scenario: false, trajectory: false, playback: false },
    scenario: null,
    scenarioFrame: 0,
    trajectory: null,
    trajFrame: 0,
    trajUeFrames: {},
    playback: null,
    playbackFrame: 0,
    preview: null,
    deviceIds: ["tx_001", "rx_001", "rx_002"],
    ...over,
  };
}

test("the scene view positions no device by a clock", () => {
  assert.equal(clockDevicePoses(input()).size, 0);
});

test("a scenario positions the devices of its frame; the others stay authored", () => {
  const poses = clockDevicePoses(input({
    active: { scenario: true, trajectory: false, playback: false },
    scenario: scenario(),
    scenarioFrame: 1,
  }));
  assert.deepEqual([...poses], [["rx_001", [2, 0, 1.5]]]);
  // The frame index is clamped like the overlays clamp it.
  const late = clockDevicePoses(input({
    active: { scenario: true, trajectory: false, playback: false }, scenario: scenario(), scenarioFrame: 9,
  }));
  assert.deepEqual(late.get("rx_001"), [2, 0, 1.5]);
});

test("a trajectory run moves each scene receiver it sampled, per-receiver scrub included", () => {
  const poses = clockDevicePoses(input({
    active: { scenario: false, trajectory: true, playback: false },
    trajectory: trajectory(["rx_001", "rx_002", "rx_009"]),
    trajFrame: 1,
    trajUeFrames: { rx_002: 2 },
  }));
  assert.deepEqual(poses.get("rx_001"), [1, 0, 1.5]);
  assert.deepEqual(poses.get("rx_002"), [2, 10, 1.5]);
  // A sample id that is not a scene device has no scene marker to move.
  assert.equal(poses.has("rx_009"), false);
  assert.equal(poses.size, 2);
});

test("GT vs DT playback moves its scene receiver only", () => {
  const on = { scenario: false, trajectory: false, playback: true };
  const poses = clockDevicePoses(input({ active: on, playback: playback(), playbackFrame: 1 }));
  assert.deepEqual([...poses], [["rx_002", [1, 5, 1.5]]]);
  assert.equal(clockDevicePoses(input({ active: on, playback: playback("rx_ext") })).size, 0);
});

test("a route preview places its receiver on the route, but only while no clock view is drawn", () => {
  const preview = { deviceId: "rx_001", timeS: 2, route: ROUTE };
  assert.deepEqual(clockDevicePoses(input({ preview })).get("rx_001"), routePositionAt(ROUTE, 2));
  assert.deepEqual(clockDevicePoses(input({ preview })).get("rx_001"), [4, 0, 1.5]);
  const withPlayback = clockDevicePoses(input({
    preview, active: { scenario: false, trajectory: false, playback: true }, playback: playback(),
  }));
  assert.equal(withPlayback.has("rx_001"), false);
  // A preview of a device that left the scene draws nothing.
  assert.equal(clockDevicePoses(input({ preview: { ...preview, deviceId: "rx_gone" } })).size, 0);
});

test("a clock pose wins over the drag preview, which wins over the authored position", () => {
  const d = dev("rx_001", { position: [1, 1, 1.5] });
  const clock = new Map<string, Vec3>([["rx_001", [7, 7, 1.5]]]);
  assert.deepEqual(devicePoseOf(d, clock, [3, 3, 1.5]), [7, 7, 1.5]);
  assert.deepEqual(devicePoseOf(d, new Map(), [3, 3, 1.5]), [3, 3, 1.5]);
  assert.deepEqual(devicePoseOf(d, new Map(), null), [1, 1, 1.5]);
});

test("path offset follows the drag preview", () => {
  const routed = dev("rx_001", { position: [0, 0, 1.5], route: ROUTE });
  assert.deepEqual(routeDrawOffset(routed, null), [0, 0, 0]);
  assert.deepEqual(routeDrawOffset(routed, [2, -1, 2]), [2, -1, 0.5]);
  // A fixed receiver has no path to move.
  assert.deepEqual(routeDrawOffset(dev("rx_002"), [2, -1, 2]), [0, 0, 0]);
});
