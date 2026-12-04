/**
 * The Motion card's own wiring, driven through the element tree it returns
 * (no DOM): the handlers the card hands to its checkboxes, its Num frames /
 * dt fields and its transport. `cardTree` calls MotionCard as a function
 * inside a probe component, so its hooks run during a static render and the
 * returned elements keep the card's closures and refs.
 */

import "./storeNodeGlobals";
import { stubResponses } from "./storeNodeGlobals";
import type { StubRoute } from "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ReactElement, ReactNode, RefObject } from "react";

import { useAppStore } from "../store/appStore";
import type { AppState } from "../store/appStore";
import MotionCard from "../components/MotionCard";
import type { Actor, Device, DeviceRoute, Scene } from "../types/api";
import { markup } from "./renderMarkup";
import { forgetMotionChoices, pruneMotionChoices, rememberMotionChoices, rememberedMotionChoices } from "../utils/motionChoices";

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
    [40, 0, 1.5],
  ],
  dt_s: 1,
  speed_m_s: 1.5,
  mode: "once",
};

const CAR = {
  id: "car_001",
  name: "Sedan",
  kind: "car",
  shape: { type: "box", size_m: [4.5, 1.8, 1.5], mesh_ref: null },
  rf_material_id: null,
  position: [0, 0, 0],
  orientation_deg: [0, 0, 0],
  trajectory: { waypoints: [[0, 0, 0], [10, 0, 0], [0, 0, 0]], dt_s: 1, loop: true, mode: "loop" },
  attached_device_ids: [],
  color: null,
} as unknown as Actor;

function scene(): Scene {
  return {
    schema_version: "1",
    scene_id: "p",
    name: "p",
    environment: "outdoor",
    prims: [],
    devices: [dev("tx_001", { position: [0, 0, 10] }), dev("rx_001", { route: ROUTE }), dev("rx_002", { route: ROUTE })],
    actors: [CAR],
    simulation_configs: [],
    result_sets: [],
  } as unknown as Scene;
}

function arrange(over: Partial<AppState> = {}): void {
  const s: Partial<AppState> = {
    mode: "results",
    uiLevel: "basic",
    resultsTab: "motion",
    revealed: {},
    projectId: "p",
    busy: null,
    error: null,
    notice: null,
    scene: scene(),
    scenario: null,
    trajectory: null,
    showScenario: false,
    showTrajectoryRays: false,
    selectedDeviceId: null,
    selectedActorId: null,
    autoPaths: false,
    ...over,
  };
  // The static render reads the initial state; the actions read the live one.
  Object.assign(useAppStore.getInitialState(), s);
  useAppStore.setState(s);
}

type El = ReactElement<Record<string, unknown>> & { ref?: unknown; key: string | null };

/** The elements MotionCard returns, with the card's hooks run once. */
function cardTree(): El {
  let tree: El | null = null;
  function Probe() {
    tree = MotionCard({}) as El;
    return null;
  }
  markup(Probe, {});
  assert.ok(tree, "the card rendered");
  return tree;
}

function walk(node: ReactNode, visit: (el: El) => void): void {
  if (Array.isArray(node)) {
    for (const n of node) walk(n, visit);
    return;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return;
  const el = node as El;
  visit(el);
  walk(el.props.children as ReactNode, visit);
}

function find(tree: El, pred: (el: El) => boolean, what: string): El {
  let hit: El | null = null;
  walk(tree, (el) => {
    if (!hit && pred(el)) hit = el;
  });
  assert.ok(hit, `no ${what} in the card`);
  return hit;
}

/** The checkbox of the What moves? row `id`. */
function checkbox(tree: El, id: string): El {
  const row = find(tree, (el) => el.type === "li" && el.key === id, `row ${id}`);
  return find(row, (el) => el.type === "input" && el.props.type === "checkbox", `checkbox of ${id}`);
}

const fakeFocusable = (name: string, disabled: boolean, log: string[]) => ({ disabled, focus: () => void log.push(name) });

test("the card hands its transport a Clear that focuses its Simulate button, else its What moves? heading", () => {
  arrange();
  const tree = cardTree();
  const transport = find(tree, (el) => typeof el.props.onBeforeClear === "function", "transport");
  const run = find(tree, (el) => el.props["data-motion-run"] === "", "Simulate button");
  const heading = find(tree, (el) => el.type === "h4" && el.props.children === "What moves?", "What moves? heading");
  const log: string[] = [];
  (run.ref as RefObject<unknown> & { current: unknown }).current = fakeFocusable("run", false, log);
  (heading.ref as RefObject<unknown> & { current: unknown }).current = fakeFocusable("heading", false, log);
  (transport.props.onBeforeClear as () => void)();
  assert.deepEqual(log, ["run"]);
  (run.ref as { current: unknown }).current = fakeFocusable("run", true, log);
  (transport.props.onBeforeClear as () => void)();
  assert.deepEqual(log, ["run", "heading"], "a disabled Simulate button does not take focus");
});

test("ticking, Num frames and dt are remembered for the project as soon as they change", () => {
  forgetMotionChoices();
  arrange();
  const tree = cardTree();
  const change = (el: El, v: unknown) => (el.props.onChange as (v: unknown) => void)(v);
  change(checkbox(tree, "car_001"), { target: { checked: false } });
  assert.deepEqual([...(rememberedMotionChoices("p")?.unchecked ?? [])], ["car_001"]);
  change(checkbox(tree, "rx_002"), { target: { checked: false } });
  change(checkbox(tree, "car_001"), { target: { checked: true } });
  assert.deepEqual([...(rememberedMotionChoices("p")?.unchecked ?? [])], ["rx_002"], "each change builds on the last");
  change(find(tree, (el) => el.props.max === 500, "Num frames"), 12);
  change(find(tree, (el) => typeof el.props.display === "function", "dt"), 0.3);
  const saved = rememberedMotionChoices("p");
  assert.equal(saved?.numFrames, 12);
  assert.equal(saved?.dtEdited, 0.3);
  assert.deepEqual([...(saved?.unchecked ?? [])], ["rx_002"]);
  assert.equal(rememberedMotionChoices("other"), undefined, "another project keeps its defaults");
  forgetMotionChoices();
});

test("pruneMotionChoices drops unticked ids that left the scene and keeps the rest", () => {
  const choices = { unchecked: new Set(["rx_001", "car_001"]), numFrames: 9, dtEdited: 0.2 };
  assert.equal(pruneMotionChoices(choices, new Set(["rx_001", "car_001", "tx_001"])), choices, "nothing to drop: same object");
  const pruned = pruneMotionChoices(choices, new Set(["car_001"]));
  assert.deepEqual([...pruned.unchecked], ["car_001"]);
  assert.equal(pruned.numFrames, 9);
  assert.equal(pruned.dtEdited, 0.2);
  assert.deepEqual([...choices.unchecked], ["rx_001", "car_001"], "the input is not mutated");
});

const ECHO_PUT: StubRoute = { method: "PUT", match: /\/projects\/p\/scene$/, body: (b: unknown) => b };

test("deleting an unticked receiver or actor forgets its tick, so a re-used id starts ticked", async () => {
  forgetMotionChoices();
  arrange({ mode: "visual" });
  rememberMotionChoices("p", { unchecked: new Set(["rx_001", "rx_002", "car_001"]), numFrames: 12, dtEdited: null });
  stubResponses([ECHO_PUT]);
  await useAppStore.getState().deleteDevice("rx_001");
  assert.deepEqual([...(rememberedMotionChoices("p")?.unchecked ?? [])], ["rx_002", "car_001"]);
  await useAppStore.getState().deleteActor("car_001");
  assert.deepEqual([...(rememberedMotionChoices("p")?.unchecked ?? [])], ["rx_002"]);
  assert.equal(rememberedMotionChoices("p")?.numFrames, 12, "the other choices stay");
  forgetMotionChoices();
});

test("a card that mounts drops the ticks of ids that are no longer in the scene", () => {
  // gone_001 was unticked and then removed (by an undo, say) while the card
  // was away; the card does not carry it on, so a later device or actor with
  // that id starts ticked.
  forgetMotionChoices();
  arrange();
  rememberMotionChoices("p", { unchecked: new Set(["rx_002", "gone_001"]), numFrames: 20, dtEdited: null });
  const tree = cardTree();
  assert.equal(checkbox(tree, "rx_002").props.checked, false);
  (checkbox(tree, "car_001").props.onChange as (e: unknown) => void)({ target: { checked: false } });
  assert.deepEqual([...(rememberedMotionChoices("p")?.unchecked ?? [])], ["rx_002", "car_001"]);
  forgetMotionChoices();
});
