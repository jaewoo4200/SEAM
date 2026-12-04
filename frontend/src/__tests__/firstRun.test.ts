/**
 * UI overhaul stage 4: the first-run checklist's steps, how they tick and how
 * the checklist state is kept (blueprint 1.1 FirstRunState, stage 4).
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { stubResponses } from "./storeNodeGlobals";
import { useAppStore } from "../store/appStore";
import { FIRST_RUN_STEPS, liveTicks, planTab, showMePlan } from "../firstRunSteps";
import type { LiveTickState } from "../firstRunSteps";
import { FIRST_RUN_KEY, FIRST_RUN_STEP_IDS, decideFirstRun } from "../uiPrefs";
import type { FirstRunState } from "../uiPrefs";
import type { Actor, Device, Scene } from "../types/api";

const state = () => useAppStore.getState();

function resetFirstRun(partial: Partial<FirstRunState> = {}): void {
  useAppStore.setState({ firstRun: { v: 1, dismissed: false, collapsed: false, done: [], ...partial } });
  localStorage.removeItem(FIRST_RUN_KEY);
}

function stored(): FirstRunState | null {
  const raw = localStorage.getItem(FIRST_RUN_KEY);
  return raw === null ? null : (JSON.parse(raw) as FirstRunState);
}

test("steps are the seven titles in order", () => {
  assert.deepEqual(
    FIRST_RUN_STEPS.map((s) => s.title),
    [
      "Look around and select an object",
      "Assign an RF material",
      "Simulate paths",
      "Simulate radio map",
      "Analyze a link",
      "Make the receiver move",
      "Import your own scene",
    ],
  );
  assert.deepEqual(
    FIRST_RUN_STEPS.map((s) => s.id),
    [...FIRST_RUN_STEP_IDS],
    "the ids are the stored ids of uiPrefs, in order",
  );
});

test("every step has a hint", () => {
  const hints = Object.fromEntries(FIRST_RUN_STEPS.map((s) => [s.id, s.hint]));
  assert.deepEqual(hints, {
    select: "Drag to orbit, scroll to zoom, click a building or a device.",
    material: "Click a surface, pick a material row, press Assign to selection.",
    paths: "Press Simulate paths in the toolbar.",
    radio: "Press Simulate radio map in the Coverage tab.",
    channel: "Press Analyze in Channel analysis.",
    motion: "Draw a route for the receiver, then Simulate scenario.",
    import: "Import an OpenStreetMap area or a Mitsuba XML file.",
  });
});

test("liveTicks maps store state to steps", () => {
  const empty: LiveTickState = {
    selection: [],
    selectedDeviceId: null,
    selectedActorId: null,
    pathResults: null,
    radioMap: null,
    channelResult: null,
  };
  assert.deepEqual(liveTicks(empty), []);
  assert.deepEqual(liveTicks({ ...empty, selection: ["prim_1"] }), ["select"]);
  assert.deepEqual(liveTicks({ ...empty, selectedDeviceId: "rx_001" }), ["select"]);
  assert.deepEqual(liveTicks({ ...empty, selectedActorId: "car_001" }), ["select"]);
  const all = {
    ...empty,
    pathResults: {},
    radioMap: {},
    channelResult: {},
  } as unknown as LiveTickState;
  assert.deepEqual(liveTicks(all), ["paths", "radio", "channel"]);
});

test("noteFirstRun latches once and persists", () => {
  resetFirstRun();
  state().noteFirstRun("import");
  state().noteFirstRun("import");
  assert.deepEqual(state().firstRun.done, ["import"]);
  assert.deepEqual(stored()?.done, ["import"]);
});

test("the store latches live ticks into done on a state change", () => {
  resetFirstRun();
  useAppStore.setState({ selectedDeviceId: "rx_001" });
  assert.deepEqual(state().firstRun.done, ["select"]);
  assert.deepEqual(stored()?.done, ["select"]);
  useAppStore.setState({ selectedDeviceId: null });
  assert.deepEqual(state().firstRun.done, ["select"], "a latched step stays done");
});

test("the latch runs after the change is delivered: a later subscriber sees each change once, in order", () => {
  resetFirstRun();
  useAppStore.setState({ pathResults: null });
  const calls: { paths: [unknown, unknown]; done: [string[], string[]] }[] = [];
  const unsubscribe = useAppStore.subscribe((s, prev) => {
    calls.push({ paths: [prev.pathResults, s.pathResults], done: [prev.firstRun.done, s.firstRun.done] });
  });
  try {
    const result = { result_id: "paths_1" } as unknown as NonNullable<ReturnType<typeof state>["pathResults"]>;
    useAppStore.setState({ pathResults: result });
    assert.equal(calls.length, 2, "one call for the result, one for the latch");
    assert.deepEqual(calls[0].paths, [null, result], "the first call shows the result arriving");
    assert.deepEqual(calls[0].done, [[], []], "the first call does not see the latch yet");
    assert.deepEqual(calls[1].paths, [result, result]);
    assert.deepEqual(calls[1].done, [[], ["paths"]], "the second call shows the latch, once");
  } finally {
    unsubscribe();
    useAppStore.setState({ pathResults: null });
  }
});

test("dismiss and collapse are saved; reopening expands the card", () => {
  resetFirstRun();
  state().setFirstRunCollapsed(true);
  assert.equal(stored()?.collapsed, true);
  state().setFirstRunDismissed(true);
  assert.equal(state().firstRun.dismissed, true);
  assert.equal(stored()?.dismissed, true);
  state().setFirstRunDismissed(false);
  assert.deepEqual(
    { dismissed: state().firstRun.dismissed, collapsed: state().firstRun.collapsed },
    { dismissed: false, collapsed: false },
  );
  assert.equal(stored()?.collapsed, false);
});

test("a dismissed card stays dismissed after reload decisions", () => {
  resetFirstRun();
  state().noteFirstRun("paths");
  state().setFirstRunDismissed(true);
  const raw = localStorage.getItem(FIRST_RUN_KEY);
  // A later load reads the stored state, even on a profile that looks fresh.
  assert.deepEqual(decideFirstRun(raw, true), { v: 1, dismissed: true, collapsed: false, done: ["paths"] });
  assert.deepEqual(decideFirstRun(raw, false), { v: 1, dismissed: true, collapsed: false, done: ["paths"] });
});

// ---------------------------------------------------- event-ticked steps

function dev(id: string, routed = false): Device {
  return {
    id,
    name: id,
    kind: id.startsWith("tx") ? "tx" : "rx",
    position: [0, 0, 1.5],
    orientation_deg: [0, 0, 0],
    power_dbm: 30,
    antenna: { pattern: "iso", polarization: "cross", num_rows: 1, num_cols: 1 },
    color: "#2e9bff",
    ...(routed
      ? { route: { waypoints: [[0, 0, 1.5], [10, 0, 1.5]], dt_s: 1, speed_m_s: 1.5, mode: "once" } }
      : {}),
  } as Device;
}

function car(attached: string[] = []): Actor {
  return {
    id: "car_001",
    name: "car_001",
    kind: "car",
    shape: "box",
    rf_material_id: null,
    position: [0, 0, 0],
    orientation_deg: [0, 0, 0],
    trajectory: { waypoints: [[0, 0, 0], [20, 0, 0]], dt_s: 1, speed_m_s: 5, loop: false, mode: "once" },
    attached_device_ids: attached,
    color: null,
  } as unknown as Actor;
}

function scene(devices: Device[], actors: Actor[] = []): Scene {
  return {
    scene_id: "s",
    prims: [],
    actors,
    devices,
    simulation_configs: [],
    result_sets: [],
  } as unknown as Scene;
}

const SCENARIO = {
  result_id: "scenario_1",
  kind: "scenario",
  backend: "mock",
  warnings: [],
  metadata: {},
  frames: [{ t_s: 0, paths: [] }],
};

function arrange(s: Scene) {
  useAppStore.setState({ projectId: "p", busy: null, error: null, scene: s, mode: "visual" });
  resetFirstRun();
  return stubResponses([
    { method: "POST", match: "/projects/p/simulate/scenario", body: SCENARIO },
    { method: "GET", match: /\/projects\/p\/scene\/history$/, body: { depth: 0, redo_depth: 0 } },
    { method: "GET", match: /\/projects\/p\/scene$/, body: () => useAppStore.getState().scene },
  ]);
}

test("a scenario run with no routed receiver does not tick motion; a run with a routed receiver does", async () => {
  const seen = arrange(scene([dev("tx_001"), dev("rx_001")], [car()]));
  await state().simulateScenario({ num_frames: 4, dt_s: 0.1, include_paths: true });
  assert.ok(seen.some((r) => r.method === "POST" && r.url.endsWith("/simulate/scenario")), "the run was sent");
  assert.equal(state().error, null);
  assert.equal(state().firstRun.done.includes("motion"), false, "only the car moved");

  arrange(scene([dev("tx_001"), dev("rx_001", true)]));
  await state().simulateScenario({ num_frames: 4, dt_s: 0.1, include_paths: true });
  assert.equal(state().error, null);
  assert.ok(state().firstRun.done.includes("motion"));
  assert.ok(stored()?.done.includes("motion"));
});

test("a scenario run ticks motion when the receiver rides an actor with a trajectory", async () => {
  arrange(scene([dev("tx_001"), dev("rx_001")], [car(["rx_001"])]));
  await state().simulateScenario({ num_frames: 4, dt_s: 0.1, include_paths: true });
  assert.equal(state().error, null);
  assert.ok(state().firstRun.done.includes("motion"), "the car carried the receiver");

  arrange(scene([dev("tx_001"), dev("rx_001")], [car(["tx_001"])]));
  await state().simulateScenario({ num_frames: 4, dt_s: 0.1, include_paths: true });
  assert.equal(state().firstRun.done.includes("motion"), false, "the car carried only the transmitter");
});

test("a failed scenario run does not tick motion", async () => {
  arrange(scene([dev("tx_001"), dev("rx_001", true)]));
  stubResponses([]);
  await state().simulateScenario({ num_frames: 4, dt_s: 0.1, include_paths: true });
  assert.notEqual(state().error, null);
  assert.equal(state().firstRun.done.includes("motion"), false);
});

// --------------------- solve steps tick from solves, not restored results (D3)

test("liveTicks skips results the predicate calls restored", () => {
  const paths = {};
  const radio = {};
  const channel = {};
  const s = {
    selection: [],
    selectedDeviceId: null,
    selectedActorId: null,
    pathResults: paths,
    radioMap: radio,
    channelResult: channel,
  } as unknown as LiveTickState;
  assert.deepEqual(liveTicks(s, (r) => r === paths || r === channel), ["radio"]);
  assert.deepEqual(liveTicks(s, () => false), ["paths", "radio", "channel"]);
});

const STORED_PATHS = {
  result_id: "paths_stored",
  kind: "paths",
  backend: "mock",
  simulation_config_id: "default",
  created_at: null,
  warnings: [],
  metadata: {},
  paths: [],
};
const STORED_RADIO = { result_id: "rm_stored", backend: "mock", warnings: [] };
const STORED_CHANNEL = { result_id: "ch_stored", links: [] };

/** openProject starts a 45 s AI-status refresh interval; unref it so the
 *  test process can exit (each test file runs in its own process). */
function unrefIntervals(): void {
  const g = globalThis as unknown as { setInterval: typeof setInterval; __unrefPatched?: true };
  if (g.__unrefPatched) return;
  const original = g.setInterval;
  g.setInterval = ((fn: () => void, ms?: number) => {
    const t = original(fn, ms);
    (t as unknown as { unref?: () => void }).unref?.();
    return t;
  }) as typeof setInterval;
  g.__unrefPatched = true;
}

/** A project "q" whose scene lists stored paths, radio-map and channel
 *  results; every GET the open makes is answered. With `solves`, a paths
 *  solve is answered too (without it, an auto rerun the open may start fails
 *  quietly, so the open alone is what the test sees). */
function arrangeStoredProject(solves = false) {
  unrefIntervals();
  // Results of an earlier test would latch on the next set(); start clean.
  if (!solves) useAppStore.setState({ pathResults: null, radioMap: null, channelResult: null });
  const sceneQ = {
    ...scene([dev("tx_001"), dev("rx_001")]),
    result_sets: [
      { kind: "paths", result_id: "paths_stored" },
      { kind: "radio_map", result_id: "rm_stored" },
      { kind: "channel", result_id: "ch_stored" },
    ],
  };
  return stubResponses([
    { method: "GET", match: /\/projects\/q\/scene$/, body: sceneQ },
    { method: "GET", match: "/projects/q/rf/materials", body: { materials: [] } },
    { method: "GET", match: "/projects/q/results/paths", body: STORED_PATHS },
    { method: "GET", match: "/projects/q/results/radio-map", body: STORED_RADIO },
    { method: "GET", match: "/projects/q/results/channel", body: STORED_CHANNEL },
    ...(solves
      ? [{ method: "POST", match: "/projects/q/simulate/paths", body: { ...STORED_PATHS, result_id: "paths_new" } }]
      : []),
    { method: "GET", match: "/projects/q/sensors", status: 404, body: { detail: "no sensor data" } },
    { method: "GET", match: /\/projects\/q\/scene\/history$/, body: { depth: 0, redo_depth: 0 } },
  ]);
}

test("results restored by openProject tick no step; a later paths solve does (D3)", async () => {
  arrangeStoredProject();
  resetFirstRun();
  useAppStore.setState({ busy: null, error: null });
  await state().openProject("q");
  assert.equal(state().projectId, "q");
  assert.equal(state().pathResults?.result_id, "paths_stored", "the stored paths were restored");
  assert.equal(state().radioMap?.result_id, "rm_stored");
  assert.equal(state().channelResult?.result_id, "ch_stored");
  assert.deepEqual(state().firstRun.done, [], "restored results tick nothing");

  // A later unrelated change does not latch the restored results either.
  useAppStore.setState({ notice: "x" });
  assert.deepEqual(state().firstRun.done, []);

  arrangeStoredProject(true);
  useAppStore.setState({ autoPaths: false });
  await state().simulatePaths();
  assert.equal(state().error, null);
  assert.equal(state().pathResults?.result_id, "paths_new");
  assert.deepEqual(state().firstRun.done, ["paths"], "a solve in this browser ticks paths");
});

test("an automatic paths rerun ticks paths (D3)", async () => {
  arrangeStoredProject();
  resetFirstRun();
  useAppStore.setState({ busy: null, error: null });
  await state().openProject("q");
  assert.deepEqual(state().firstRun.done, []);
  arrangeStoredProject(true);
  useAppStore.setState({ autoPaths: true });
  await state().simulatePaths(true);
  assert.equal(state().pathResults?.result_id, "paths_new", "the auto rerun's result arrived");
  assert.ok(state().firstRun.done.includes("paths"));
});

test("Run history Load of a stored result does not tick (not a solve) (D3)", async () => {
  arrangeStoredProject();
  resetFirstRun();
  useAppStore.setState({ projectId: "q", busy: null, error: null, pathResults: null });
  await state().activateResult({ kind: "paths", result_id: "paths_stored" } as never);
  assert.equal(state().pathResults?.result_id, "paths_stored");
  assert.deepEqual(state().firstRun.done, []);
});

test("opening a project never unticks a latched step (D3)", async () => {
  arrangeStoredProject();
  resetFirstRun({ done: ["paths", "radio"] });
  useAppStore.setState({ busy: null, error: null });
  await state().openProject("q");
  assert.deepEqual(state().firstRun.done, ["paths", "radio"]);
});

test("the refresh after Prune results re-reads stored results and ticks nothing (D3)", async () => {
  arrangeStoredProject();
  resetFirstRun();
  useAppStore.setState({ projectId: "q", busy: null, error: null, pathResults: null, radioMap: null });
  await state().refreshAfterPrune("q", 2);
  assert.equal(state().pathResults?.result_id, "paths_stored", "the stored paths were re-read");
  assert.equal(state().radioMap?.result_id, "rm_stored", "the stored radio map was re-read");
  assert.equal(state().notice, "Pruned 2 result file(s)");
  assert.deepEqual(state().firstRun.done, [], "a prune refresh is not a solve");
});

test("a user-confirmed material assignment ticks material", async () => {
  useAppStore.setState({
    projectId: "p",
    busy: null,
    error: null,
    scene: scene([dev("tx_001")]),
    autoPaths: false,
    autoBeamforming: false,
    autoChannel: false,
    autoRadioMap: false,
  });
  resetFirstRun();
  stubResponses([
    {
      method: "POST",
      match: "/projects/p/rf/assign",
      body: { updated_prim_ids: ["prim_1"], skipped_prim_ids: [], warnings: [] },
    },
    { method: "GET", match: /\/projects\/p\/scene\/history$/, body: { depth: 0, redo_depth: 0 } },
    { method: "GET", match: /\/projects\/p\/scene$/, body: () => useAppStore.getState().scene },
  ]);
  await state().assignMaterial({
    prim_ids: ["prim_1"],
    rf_material_id: "itu_concrete",
    assignment_status: "user_confirmed",
    sources: ["user"],
  });
  assert.equal(state().error, null);
  assert.ok(state().firstRun.done.includes("material"));
});

// ------------------------------------------------------------- Show me

test("showMePlan for paths opens solver:Paths on Links", () => {
  assert.deepEqual(showMePlan("paths", "basic", "coverage", false), {
    mode: "results",
    tab: "links",
    openSection: "solver:Paths",
    target: "solver:Paths",
  });
  assert.deepEqual(showMePlan("radio", "basic", "links", false), {
    mode: "results",
    tab: "coverage",
    openSection: "solver:Radio map",
    target: "solver:Radio map",
  });
});

test("planTab keeps All when the user is on All", () => {
  assert.equal(planTab("all", "links", "basic"), "all");
  assert.equal(planTab("all", "coverage", "advanced"), "all");
  assert.equal(planTab("data", "links", "basic"), "links", "unlike a solve, Show me leaves Data");
  assert.equal(planTab("links", "sensing", "basic"), "links", "a tab the level lacks keeps the current tab");
  assert.equal(showMePlan("paths", "advanced", "all", false).tab, "all");
});

test("showMePlan for the other steps: mode, panel and target", () => {
  assert.deepEqual(showMePlan("select", "basic", "links", false), { mode: "visual", target: "viewer" });
  assert.deepEqual(showMePlan("material", "basic", "links", false), { mode: "rf", target: "rf:library" });
  assert.deepEqual(showMePlan("channel", "basic", "motion", false), {
    mode: "results",
    tab: "links",
    expandPanel: "channel",
    openSection: "channel:Channel analysis",
    target: "channel:Channel analysis",
  });
  assert.deepEqual(showMePlan("import", "advanced", "all", false), { importOpen: true, target: "toolbar:import" });
});

test("showMePlan for motion targets the route row when no RX has a route", () => {
  const plan = showMePlan("motion", "basic", "links", false);
  assert.equal(plan.mode, "results");
  assert.equal(plan.tab, "motion");
  assert.equal(plan.target, "motion-card:route");
  assert.equal(showMePlan("motion", "basic", "links", true).target, "motion-card");
  assert.equal(showMePlan("motion", "advanced", "coverage", true).target, "motion-card");
  // Until the Motion card exists (stage 6), Show me lands on the Scenario
  // playback card instead of on nothing.
  assert.deepEqual(plan.fallback, { target: "dock:scenario", expandPanel: "scenario" });
});

test("showMePlan for motion in Advanced on All targets dock:scenario", () => {
  assert.deepEqual(showMePlan("motion", "advanced", "all", true), {
    mode: "results",
    tab: "all",
    expandPanel: "scenario",
    target: "dock:scenario",
  });
  assert.equal(showMePlan("motion", "basic", "all", false).target, "motion-card:route", "Basic on All shows the Motion card");
});

test("every step has a Show me plan with a target", () => {
  for (const s of FIRST_RUN_STEPS) {
    for (const level of ["basic", "advanced"] as const) {
      for (const tab of ["links", "all"] as const) {
        assert.ok(showMePlan(s.id, level, tab, false).target.length > 0, `${s.id} ${level} ${tab}`);
      }
    }
  }
});
