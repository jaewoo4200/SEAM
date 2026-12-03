/**
 * The viewport owner (utils/viewportOwner.ts): which clock positions the
 * devices, its label and panel, which devices it drives, and the store
 * adapter, which must agree with communicationRays (the rays the viewport
 * draws) in every state.
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { useAppStore } from "../store/appStore";
import type { AppState } from "../store/appStore";
import { communicationRaySource, motionViewActive, viewportMotion } from "../communicationRays";
import {
  backToSceneNotice,
  deleteRefusedNotice,
  drivenDeviceIds,
  drivenLine,
  motionActiveOf,
  motionSourceOf,
  movingDeviceIds,
  ownerFrom,
  ownerFromState,
  ownerInputFromState,
  ownerLabel,
  ownerPanel,
  viewportDeleteKey,
} from "../utils/viewportOwner";
import type { OwnerInput, ViewportOwner } from "../utils/viewportOwner";
import type {
  Actor,
  Device,
  PlaybackResultSet,
  Scene,
  ScenarioResultSet,
  TrajectoryResultSet,
  TrajectorySample,
  Vec3,
} from "../types/api";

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
    power_dbm: 30,
    antenna: { pattern: "iso", polarization: "cross", num_rows: 1, num_cols: 1 },
    color: "#2e9bff",
    ...over,
  };
}

const ROUTE = { waypoints: [[0, 0, 1.5], [10, 0, 1.5]] as Vec3[], dt_s: 1, speed_m_s: 2, mode: "once" as const };

function uav(over: Partial<Actor> = {}): Actor {
  return {
    id: "uav_001",
    name: "UAV",
    kind: "uav",
    shape: { type: "box", size_m: [0.5, 0.5, 0.25], mesh_ref: null },
    rf_material_id: null,
    position: [0, 0, 30],
    orientation_deg: [0, 0, 0],
    trajectory: { waypoints: [[0, 0, 30], [40, 0, 30]], dt_s: 1, speed_m_s: null, loop: false, mode: null },
    attached_device_ids: ["rx_003"],
    color: null,
    ...over,
  } as Actor;
}

/** tx_001, rx_001 (routed), rx_002 (fixed), rx_003 (rides uav_001). */
function scene(): Scene {
  return {
    scene_id: "s",
    prims: [],
    devices: [dev("tx_001"), dev("rx_001", { route: ROUTE }), dev("rx_002"), dev("rx_003")],
    actors: [uav()],
  } as unknown as Scene;
}

function scenarioResult(frames = 4): ScenarioResultSet {
  return {
    result_id: "sc",
    kind: "scenario",
    backend: "mock",
    simulation_config_id: "c",
    created_at: null,
    frames: Array.from({ length: frames }, (_, i) => ({
      time_s: i * 0.5,
      actor_states: [],
      device_states: [],
      links: [],
      paths: null,
    })),
    warnings: [],
    metadata: {},
  } as ScenarioResultSet;
}

function trajectoryResult(ueIds: string[], metadata: Record<string, unknown>, steps = 3): TrajectoryResultSet {
  const samples: TrajectorySample[] = [];
  for (let k = 0; k < steps; k++) {
    for (const ue_id of ueIds) {
      samples.push({ time_s: k, ue_id, position: [k, 0, 1.5], rss_dbm: null, path_gain_db: null,
        sinr_db: null, rms_delay_spread_ns: null, path_count: 0, strongest_delay_ns: null, paths: null });
    }
  }
  return { result_id: "tr", kind: "trajectory", backend: "mock", simulation_config_id: "c",
    created_at: null, ue_id: ueIds[0], samples, warnings: [], metadata };
}

function playbackResult(): PlaybackResultSet {
  return {
    result_id: "pb", kind: "playback", backend: "mock", simulation_config_id: "c", created_at: null,
    tx_id: "tx_001", rx_id: "rx_002", warnings: [], metadata: {},
    frames: [0, 1].map((index) => ({ index, time_s: index, rx_position: [index, 0, 1.5] as Vec3,
      beam_azimuth_deg: [], beam_power_dbm: [], best_beam_deg: null, rss_dbm: null,
      rss_coherent_dbm: null, tau_rms_ns: null, n_paths: 0, paths: [] })),
  } as PlaybackResultSet;
}

function state(over: Partial<AppState> = {}): AppState {
  return {
    ...useAppStore.getState(),
    projectId: "p",
    mode: "results",
    scene: scene(),
    showPaths: true,
    autoPaths: true,
    dragPathPreview: null,
    showScenario: false,
    scenario: null,
    scenarioFrame: 0,
    showPlayback: false,
    playback: null,
    playbackFrame: 0,
    showTrajectoryRays: false,
    trajPlaying: false,
    trajFrame: 0,
    trajUeFrames: {},
    trajectory: null,
    routePreview: null,
    sceneEpoch: 3,
    resultEpochs: { scenario: 3, trajectory: 3 },
    ...over,
  };
}

function input(over: Partial<OwnerInput> = {}): OwnerInput {
  return {
    scenario: false,
    trajectoryUeIds: null,
    playbackRxId: null,
    scenarioClock: null,
    playbackClock: null,
    trajectoryClock: null,
    preview: null,
    sceneDeviceIds: ["tx_001", "rx_001", "rx_002", "rx_003"],
    routedDeviceIds: ["rx_001"],
    ...over,
  };
}

const SCENARIO_CLOCK = { frame: 4, frames: 20, timeS: 2, stale: false };
const PLAYBACK_CLOCK = { frame: 0, frames: 2, stale: false };
const TRAJ_CLOCK = { step: 1, steps: 8, perReceiver: false, stale: false, runUeIds: ["rx_001"], staticIds: [] };

// ------------------------------------------------- precedence and labels

test("precedence: scenario, playback, trajectory, route preview, scene", () => {
  const all = input({
    scenario: true,
    scenarioClock: SCENARIO_CLOCK,
    playbackRxId: "rx_002",
    playbackClock: PLAYBACK_CLOCK,
    trajectoryUeIds: ["rx_001"],
    trajectoryClock: TRAJ_CLOCK,
    preview: { deviceId: "rx_001", timeS: 1, durationS: 5 },
  });
  assert.equal(ownerFrom(all).kind, "scenario");
  assert.equal(ownerFrom({ ...all, scenario: false }).kind, "playback");
  assert.equal(ownerFrom({ ...all, scenario: false, playbackClock: null }).kind, "trajectory");
  assert.equal(ownerFrom({ ...all, scenario: false, playbackClock: null, trajectoryUeIds: null }).kind, "preview");
  assert.equal(ownerFrom(input()).kind, "scene");
});

test("owner labels and the panels that control them", () => {
  const traj = (runUeIds: string[] | null, ueIds: string[], staticIds: string[] = []) =>
    ownerFrom(input({ trajectoryUeIds: ueIds, trajectoryClock: { ...TRAJ_CLOCK, runUeIds, staticIds } }));
  const rows: [ViewportOwner, string, string | null][] = [
    [{ kind: "scene" }, "Scene", null],
    [ownerFrom(input({ preview: { deviceId: "rx_001", timeS: 0, durationS: 5 } })), "Route preview", "Inspector › Route"],
    [ownerFrom(input({ scenario: true, scenarioClock: SCENARIO_CLOCK })), "Scenario", "Results › Scenario playback"],
    [ownerFrom(input({ playbackRxId: "rx_002", playbackClock: PLAYBACK_CLOCK })), "GT vs DT playback", "Results › GT vs DT playback"],
    [traj(["rx_001"], ["rx_001"]), "RX route playback", "Results › UE trajectory"],
    // Fixed receivers solved along a routes run do not make it "other".
    [traj(["rx_001", "rx_002"], ["rx_001", "rx_002"], ["rx_002"]), "RX route playback", "Results › UE trajectory"],
    [traj(null, ["rx_002"]), "Straight-line run", "Results › UE trajectory"],
    // An actor flight, an old run, or a PR #4 result.
    [traj(["rx_003"], ["rx_003"]), "Trajectory playback", "Results › UE trajectory"],
  ];
  for (const [owner, label, panel] of rows) {
    assert.equal(ownerLabel(owner), label);
    assert.equal(ownerPanel(owner), panel);
  }
});

test("every Results panel an owner names is a real panel title", () => {
  const host = readFileSync(join(SRC, "components", "PanelHost.tsx"), "utf8");
  const playback = readFileSync(join(SRC, "components", "PlaybackPanel.tsx"), "utf8");
  const owners: ViewportOwner[] = [
    ownerFrom(input({ scenario: true, scenarioClock: SCENARIO_CLOCK })),
    ownerFrom(input({ playbackRxId: "rx_002", playbackClock: PLAYBACK_CLOCK })),
    ownerFrom(input({ trajectoryUeIds: ["rx_001"], trajectoryClock: TRAJ_CLOCK })),
  ];
  for (const o of owners) {
    const panel = ownerPanel(o);
    assert.ok(panel?.startsWith("Results › "), String(panel));
    const title = String(panel).slice("Results › ".length);
    assert.ok(
      host.includes(`title: "${title}"`) || playback.includes(`>${title}<`),
      `no panel is titled "${title}"`,
    );
  }
});

test("a trajectory owner names receivers that left the scene", () => {
  const o = ownerFrom(input({ trajectoryUeIds: ["rx_001", "rx_009"], trajectoryClock: TRAJ_CLOCK }));
  assert.equal(o.kind, "trajectory");
  if (o.kind === "trajectory") assert.deepEqual(o.missingIds, ["rx_009"]);
});

// ------------------------------------------------------ driven / moving

test("a scenario drives every device; only routed receivers and riders move", () => {
  const s = scene();
  const o = ownerFrom(input({ scenario: true, scenarioClock: SCENARIO_CLOCK }));
  assert.deepEqual([...drivenDeviceIds(o, s)].sort(), ["rx_001", "rx_002", "rx_003", "tx_001"]);
  assert.deepEqual([...movingDeviceIds(o, s)].sort(), ["rx_001", "rx_003"]);
  assert.equal(drivenLine(o, "rx_001", s), "rx_001 moves with the Scenario. Back to scene to move or delete it here.");
  assert.equal(drivenLine(o, "tx_001", s), "The Scenario is showing frame poses. Back to scene to move or delete tx_001.");
});

test("playback, trajectory and preview drive only their own receivers", () => {
  const s = scene();
  const pb = ownerFrom(input({ playbackRxId: "rx_002", playbackClock: PLAYBACK_CLOCK }));
  assert.deepEqual([...drivenDeviceIds(pb, s)], ["rx_002"]);
  const tr = ownerFrom(input({
    trajectoryUeIds: ["rx_001", "rx_002"],
    trajectoryClock: { ...TRAJ_CLOCK, runUeIds: ["rx_001", "rx_002"], staticIds: ["rx_002"] },
  }));
  assert.deepEqual([...drivenDeviceIds(tr, s)], ["rx_001", "rx_002"]);
  assert.deepEqual([...movingDeviceIds(tr, s)], ["rx_001"]);
  assert.equal(drivenLine(tr, "rx_001", s), "rx_001 moves with the RX route playback. Back to scene to move or delete it here.");
  assert.equal(drivenLine(tr, "tx_001", s), null);
  const pv = ownerFrom(input({ preview: { deviceId: "rx_001", timeS: 1, durationS: 5 } }));
  assert.deepEqual([...movingDeviceIds(pv, s)], ["rx_001"]);
  assert.deepEqual([...drivenDeviceIds({ kind: "scene" }, s)], []);
});

test("notices of a refused Delete and of an edit that returns to the scene", () => {
  const o = ownerFrom(input({ preview: { deviceId: "rx_001", timeS: 1, durationS: 5 } }));
  assert.equal(
    deleteRefusedNotice(o, { kind: "device", id: "rx_001" }, scene()),
    "rx_001 is moving with the Route preview. Back to scene to delete it here, or delete it in the scene tree.",
  );
  assert.equal(backToSceneNotice(o, "rx_001"), "Saved rx_001. Back to the scene: the Route preview was moving rx_001.");
});

// ------------------------------------------------------- store adapter

test("stale after a scene edit", () => {
  const sc = state({ showScenario: true, scenario: scenarioResult(), scenarioFrame: 2 });
  const fresh = ownerFromState(sc);
  assert.deepEqual(fresh, { kind: "scenario", frame: 2, frames: 4, timeS: 1, stale: false });
  const edited = ownerFromState({ ...sc, sceneEpoch: 4 });
  assert.equal(edited.kind === "scenario" && edited.stale, true);
});

test("a route preview owns the viewport only while no motion view is drawn and the device keeps its route", () => {
  const pv = state({ routePreview: { deviceId: "rx_001", timeS: 2 } });
  assert.deepEqual(ownerFromState(pv), { kind: "preview", deviceId: "rx_001", timeS: 2, durationS: 5 });
  const withScenario = { ...pv, showScenario: true, scenario: scenarioResult() };
  assert.equal(ownerFromState(withScenario).kind, "scenario");
  const lost = { ...pv, routePreview: { deviceId: "rx_002", timeS: 2 } };
  assert.equal(ownerFromState(lost).kind, "scene");
});

test("the trajectory adapter reads run kind, step and per-receiver scrub from the result", () => {
  const t = trajectoryResult(["rx_001"], { ue_ids: ["rx_001"] }, 5);
  const o = ownerFromState(state({ showTrajectoryRays: true, trajectory: t, trajFrame: 9, trajUeFrames: { rx_001: 2 } }));
  assert.deepEqual(o, { kind: "trajectory", run: "routes", ueIds: ["rx_001"], missingIds: [], staticIds: [],
    step: 4, steps: 5, perReceiver: true, stale: false });
  const straight = ownerFromState(state({ showTrajectoryRays: true, trajectory: trajectoryResult(["rx_002"], {}) }));
  assert.equal(straight.kind === "trajectory" && straight.run, "straight");
});

test("the adapter agrees with communicationRays in every view state", () => {
  const results = {
    scenario: [null, scenarioResult(), scenarioResult(0)],
    playback: [null, playbackResult()],
    trajectory: [null, trajectoryResult(["rx_001"], { ue_ids: ["rx_001"] })],
  };
  let checked = 0;
  for (const mode of ["results", "visual", "rf"] as const)
    for (const showPaths of [true, false])
      for (const autoPaths of [true, false])
        for (const drag of [false, true])
          for (const scenario of results.scenario)
            for (const showScenario of [false, true])
              for (const playback of results.playback)
                for (const showPlayback of [false, true])
                  for (const trajectory of results.trajectory)
                    for (const trajMotion of [{}, { showTrajectoryRays: true }, { trajFrame: 2 }, { trajUeFrames: { rx_001: 1 } }]) {
                      const s = state({
                        mode, showPaths, autoPaths, scenario, showScenario, playback, showPlayback, trajectory,
                        ...trajMotion,
                        dragPathPreview: drag ? ({ project: "p" } as AppState["dragPathPreview"]) : null,
                      });
                      assert.equal(motionSourceOf(s), communicationRaySource(s));
                      assert.deepEqual(motionActiveOf(s), motionViewActive(s));
                      const own = ownerInputFromState(s);
                      const ref = viewportMotion(s);
                      assert.deepEqual(
                        { scenario: own.scenario, trajectoryUeIds: own.trajectoryUeIds, playbackRxId: own.playbackRxId },
                        ref,
                      );
                      checked++;
                    }
  assert.ok(checked > 1000);
});

// ------------------------------------------------- the viewport Delete key

test("a viewport Delete of a driven device is refused with a notice; the scene tree still deletes", () => {
  const key = {
    key: "Delete", mode: "visual" as const, target: "viewport" as const, dialogOpen: false,
    hasModifier: false, repeat: false, selectedDeviceId: "rx_001", selectedActorId: null,
  };
  const preview = ownerFrom(input({ preview: { deviceId: "rx_001", timeS: 1, durationS: 5 } }));
  assert.deepEqual(viewportDeleteKey(key, preview, false, scene()), {
    target: null,
    notice: "rx_001 is moving with the Route preview. Back to scene to delete it here, or delete it in the scene tree.",
  });
  assert.deepEqual(viewportDeleteKey({ ...key, target: "scene-tree" }, preview, false, scene()), {
    target: { kind: "device", id: "rx_001" },
    notice: null,
  });
  // Another device than the previewed one deletes as before.
  assert.deepEqual(viewportDeleteKey({ ...key, selectedDeviceId: "rx_002" }, preview, false, scene()).target, { kind: "device", id: "rx_002" });
  const scenario = ownerFrom(input({ scenario: true, scenarioClock: SCENARIO_CLOCK }));
  assert.equal(viewportDeleteKey(key, scenario, true, scene()).notice?.startsWith("rx_001 is moving with the Scenario."), true);
  // A key that would not delete anyway (Backspace) says nothing.
  assert.deepEqual(viewportDeleteKey({ ...key, key: "Backspace" }, scenario, true, scene()), { target: null, notice: null });
  assert.deepEqual(viewportDeleteKey(key, { kind: "scene" }, false, scene()), { target: { kind: "device", id: "rx_001" }, notice: null });
});
