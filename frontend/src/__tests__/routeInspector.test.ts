/**
 * The inspector's Route section, the device-only MotionPathEditor, the actor
 * card's attach controls and the scene-tree badges (blueprint 4.4, 4.5 and
 * the UI side of fixes 5.1 / 5.2). Components are rendered with
 * react-dom/server (no DOM); the rules they follow are pure helpers in
 * utils/routeInspector.ts.
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { markup } from "./renderMarkup";
import { RouteSectionView } from "../components/DeviceRouteSection";
import type { RouteSectionProps } from "../components/DeviceRouteSection";
import MotionPathEditor from "../components/MotionPathEditor";
import { AttachReceiverSelect } from "../components/AttachReceiverSelect";
import { DeviceBadges } from "../components/SceneTree";
import {
  DT_ERROR,
  FIXED_TEXT,
  MIN_ROWS_HINT,
  NEW_RECEIVER,
  NO_FLIGHT_LENGTH,
  NUMBER_ERROR,
  PREVIEW_HINT,
  ROUTE_SECTION_TITLE,
  SPEED_ERROR,
  START_ROW_HINT,
  applyRouteDrafts,
  attachChoices,
  attachInPlaceState,
  flightButton,
  flushDrafts,
  flushThenPick,
  insertAfter,
  moveOntoTitle,
  orientationNote,
  previewAdvance,
  previewSpanS,
  routeSummary,
  rowControls,
  rowLabel,
  withoutOrientations,
  wpKey,
} from "../utils/routeInspector";
import { actorFlightRequest } from "../utils/deviceRoute";
import { ownerFrom, ownerPanel } from "../utils/viewportOwner";
import type { OwnerInput } from "../utils/viewportOwner";
import type { Actor, Device, DeviceRoute, Scene } from "../types/api";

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
  speed_m_s: 2,
  mode: "once",
};

const TWO: DeviceRoute = { waypoints: [[10, 0, 1.5], [20, 0, 1.5]], dt_s: 1, speed_m_s: 1.5, mode: "once" };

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
function scene(): Scene {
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

const noop = () => {};

function sectionProps(device: Device, over: Partial<RouteSectionProps> = {}): RouteSectionProps {
  return {
    device,
    scene: scene(),
    bounds: null,
    disabled: false,
    heightM: "1.5",
    preview: null,
    highlightIndex: null,
    onHeight: noop,
    onHighlight: noop,
    onDraw: noop,
    onPickStartEnd: noop,
    onImport: noop,
    onCommit: noop,
    onRemove: noop,
    onPickWaypoint: noop,
    onClearOrientations: noop,
    onPlay: noop,
    onPause: noop,
    onScrub: noop,
    ...over,
  };
}

/** Attributes of the first <tag ...> whose markup contains `marker`. */
function tagWith(html: string, tag: string, marker: string): string {
  const re = new RegExp(`<${tag}\\b[^>]*>`, "g");
  for (const m of html.matchAll(re)) if (m[0].includes(marker)) return m[0];
  throw new Error(`no <${tag}> with ${marker}`);
}

const esc = (s: string) => s.replace(/'/g, "&#x27;");

// ------------------------------------------------------- Route section

test("a receiver riding an actor shows why it has no route, and no controls", () => {
  const html = markup(RouteSectionView, sectionProps(scene().devices[3]));
  assert.match(html, /rx_003 rides uav_001\. Detach it in uav_001&#x27;s Attached devices/);
  assert.doesNotMatch(html, /Draw from here/);
  assert.doesNotMatch(html, /Pick start and end/);
});

test("a fixed receiver offers draw, start and end, import and the height", () => {
  const html = markup(RouteSectionView, sectionProps(scene().devices[2]));
  assert.ok(html.includes(FIXED_TEXT));
  for (const verb of ["Draw from here", "Pick start and end", "Import JSON…", "Height above surface (m)"]) {
    assert.ok(html.includes(verb), verb);
  }
  assert.match(tagWith(html, "input", 'value="1.5"'), /type="number"/);
  assert.doesNotMatch(html, /Remove route/);
});

test("a routed receiver shows its summary, the table, preview and Remove route", () => {
  const html = markup(RouteSectionView, sectionProps(scene().devices[1]));
  assert.ok(html.includes("3 points · 40.0 m · one pass 20.0 s · once"));
  for (const verb of ["⌖ Pick waypoint", "+ Waypoint", "Redraw from here", "Remove route", "▶"]) {
    assert.ok(html.includes(verb), verb);
  }
  assert.ok(html.includes(esc(PREVIEW_HINT)));
  assert.match(tagWith(html, "input", 'type="range"'), /max="20"/);
  assert.doesNotMatch(html, /Fixed at its position/);
});

test("the summary counts points, length, one pass and the mode", () => {
  assert.equal(routeSummary(ROUTE), "3 points · 40.0 m · one pass 20.0 s · once");
  assert.equal(
    routeSummary({ ...ROUTE, speed_m_s: null, dt_s: 2, mode: "pingpong" }),
    "3 points · 40.0 m · one pass 4.0 s · ping-pong",
  );
});

test("imported orientations are named and can be cleared", () => {
  const oriented: DeviceRoute = { ...ROUTE, orientations_deg: [[0, 0, 0], null, [90, 0, 0]] };
  assert.equal(orientationNote(oriented), "Orientation per waypoint: 2 set (from import)");
  assert.equal(orientationNote(ROUTE), null);
  const cleared = withoutOrientations(oriented);
  assert.ok(!("orientations_deg" in cleared));
  const html = markup(RouteSectionView, sectionProps(dev("rx_001", { position: [10, 0, 1.5], route: oriented })));
  assert.ok(html.includes("Orientation per waypoint: 2 set (from import)"));
  assert.ok(html.includes("Clear orientations"));
});

test("the banner names the Route section as the preview's panel", () => {
  const preview = ownerFrom({ preview: { deviceId: "rx_001", timeS: 0, durationS: 5 } } as unknown as OwnerInput);
  assert.equal(ownerPanel(preview), `Inspector › ${ROUTE_SECTION_TITLE}`);
});

// ------------------------------------------------------ MotionPathEditor

function editor(route: DeviceRoute, over: Record<string, unknown> = {}): string {
  return markup(MotionPathEditor, {
    route,
    disabled: false,
    highlightIndex: null,
    onHighlight: noop,
    onCommit: noop,
    onPickWaypoint: noop,
    ...over,
  });
}

test("rows read start, 2, 3 and the start row is read-only", () => {
  assert.deepEqual([0, 1, 2].map(rowLabel), ["start", "2", "3"]);
  const html = editor(ROUTE);
  assert.match(html, />start</);
  assert.match(html, />2</);
  assert.match(html, />3</);
  for (const axis of [0, 1, 2]) {
    assert.match(tagWith(html, "input", `data-wp="0:${axis}"`), /disabled=""/);
    assert.doesNotMatch(tagWith(html, "input", `data-wp="1:${axis}"`), /disabled=""/);
  }
  assert.ok(html.includes(esc(START_ROW_HINT)));
});

test("the start's up, down and remove are disabled with the start hint", () => {
  const c = rowControls(0, 3);
  assert.equal(c.editable, false);
  for (const b of [c.up, c.down, c.remove]) assert.deepEqual(b, { disabled: true, title: START_ROW_HINT });
  assert.equal(c.insert.disabled, false);
  const html = editor(ROUTE);
  const up = tagWith(html, "button", 'data-row="0:up"');
  assert.match(up, /disabled=""/);
  assert.ok(up.includes(esc(START_ROW_HINT)));
  assert.match(tagWith(html, "button", 'data-row="0:remove"'), /disabled=""/);
});

test("row 2 cannot move up (it would replace the start)", () => {
  assert.deepEqual(rowControls(1, 3).up, { disabled: true, title: START_ROW_HINT });
  assert.equal(rowControls(1, 3).remove.disabled, false);
  assert.equal(rowControls(2, 3).up.disabled, false);
  assert.equal(rowControls(2, 3).down.disabled, true);
});

test("a 2-point route cannot lose a row", () => {
  assert.deepEqual(rowControls(1, 2).remove, { disabled: true, title: MIN_ROWS_HINT });
  const remove = tagWith(editor(TWO), "button", 'data-row="1:remove"');
  assert.match(remove, /disabled=""/);
  assert.ok(remove.includes(MIN_ROWS_HINT));
});

test("the mode select offers the three labelled modes", () => {
  const html = editor(ROUTE);
  for (const label of ["Once (stop at the end)", "Loop (jump back to the start)", "Ping-pong (back and forth)"]) {
    assert.ok(html.includes(label), label);
  }
});

test("insert after a row: midpoint to the next, +2 m in X after the last", () => {
  assert.deepEqual(insertAfter(ROUTE, 0).waypoints[1], [20, 0, 1.5]);
  assert.deepEqual(insertAfter(ROUTE, 2).waypoints[3], [32, 20, 1.5]);
  const oriented: DeviceRoute = { ...ROUTE, orientations_deg: [[0, 0, 0], null, null] };
  assert.deepEqual(insertAfter(oriented, 0).orientations_deg, [[0, 0, 0], null, null, null]);
});

// ---------------------------------------------------------------- drafts

test("drafts commit as one whole route; invalid ones revert with a message", () => {
  const { route, errors } = applyRouteDrafts(ROUTE, { [wpKey(1, 1)]: "4", speed: "3" });
  assert.deepEqual(route?.waypoints[1], [30, 4, 1.5]);
  assert.equal(route?.speed_m_s, 3);
  assert.deepEqual(route?.waypoints[0], ROUTE.waypoints[0]);
  assert.deepEqual(errors, {});

  const bad = applyRouteDrafts(ROUTE, { [wpKey(2, 0)]: "abc", speed: "0", dt: "-1" });
  assert.equal(bad.route, null);
  assert.deepEqual(bad.errors, { [wpKey(2, 0)]: NUMBER_ERROR, speed: SPEED_ERROR, dt: DT_ERROR });
});

test("a blank speed paces the route by time per step", () => {
  const { route } = applyRouteDrafts(ROUTE, { speed: "", dt: "2" });
  assert.equal(route?.speed_m_s, null);
  assert.equal(route?.dt_s, 2);
});

test("a draft for the start row or an unchanged value saves nothing", () => {
  assert.equal(applyRouteDrafts(ROUTE, { [wpKey(0, 0)]: "99" }).route, null);
  assert.equal(applyRouteDrafts(ROUTE, { [wpKey(1, 0)]: "30" }).route, null);
  let calls = 0;
  flushDrafts(ROUTE, {}, () => calls++);
  assert.equal(calls, 0);
});

test("draft commits before a pick", () => {
  const order: string[] = [];
  let saved: DeviceRoute | null = null;
  flushThenPick(
    ROUTE,
    { [wpKey(2, 2)]: "3" },
    (r) => {
      order.push("commit");
      saved = r;
    },
    () => order.push("pick"),
  );
  assert.deepEqual(order, ["commit", "pick"]);
  assert.deepEqual(saved!.waypoints[2], [30, 20, 3]);
});

// --------------------------------------------------------------- preview

test("preview: once stops at the end, loop and ping-pong wrap", () => {
  assert.equal(previewSpanS(ROUTE), 20);
  assert.deepEqual(previewAdvance(ROUTE, 19.95, 0.1), { timeS: 20, done: true });
  const loop: DeviceRoute = { ...ROUTE, mode: "loop" };
  const t = previewAdvance(loop, 19.95, 0.1);
  assert.equal(t.done, false);
  assert.ok(Math.abs(t.timeS - 0.05) < 1e-9);
  const pp: DeviceRoute = { ...ROUTE, mode: "pingpong" };
  assert.equal(previewSpanS(pp), 40);
  assert.equal(previewAdvance(pp, 20, 1).timeS, 21);
});

// ---------------------------------------------------- actor attach (5.1)

test("the receiver select lists free receivers, routed ones disabled, then New receiver", () => {
  const choices = attachChoices(scene());
  assert.deepEqual(
    choices.map((c) => [c.value, c.label, c.disabled]),
    [
      ["rx_001", "rx_001 (has a route)", true],
      ["rx_002", "rx_002", false],
      [NEW_RECEIVER, "New receiver", false],
    ],
  );
});

test("Move onto actor is disabled until a receiver is chosen", () => {
  const s = scene();
  const html = markup(AttachReceiverSelect, { actor: s.actors[0], scene: s, disabled: false, onAttach: noop });
  assert.match(html, /Choose receiver…/);
  assert.match(html, /<button disabled="" title="Choose a receiver first">Move onto actor<\/button>/);
  assert.match(tagWith(html, "option", 'value="rx_001"'), /disabled=""/);
  assert.equal(moveOntoTitle(s.actors[0], ""), "Choose a receiver first");
  assert.equal(moveOntoTitle(s.actors[0], "rx_002"), "Moves it to (0, 0, 30.35) on uav_001");
});

test("a routed receiver cannot be attached in place; an attached one can be detached", () => {
  const routed = scene().devices[1];
  assert.deepEqual(attachInPlaceState(routed, false), {
    disabled: true,
    title: "rx_001 follows its own route. Remove its route to attach it.",
  });
  assert.equal(attachInPlaceState(routed, true).disabled, false);
  assert.equal(attachInPlaceState(scene().devices[2], false).disabled, false);
});

// ------------------------------------------------------ actor flight (5.2)

test("the flight button flies the receiver at its mount offset, or says why not", () => {
  const rx = dev("rx_003", { position: [0, 0, 30.35] });
  const flying = uav({ trajectory: { waypoints: [[0, 0, 30], [40, 0, 30]], dt_s: 1, speed_m_s: null, loop: false, mode: "once" } });
  const ok = flightButton(flying, rx);
  assert.equal(ok.disabled, false);
  assert.deepEqual(ok.request, actorFlightRequest(flying, rx));
  assert.ok(Math.abs(ok.request!.routes[0].waypoints[0][2] - 30.35) < 1e-9);

  const still = uav({ trajectory: { waypoints: [[0, 0, 30], [0, 0, 30]], dt_s: 1, speed_m_s: null, loop: false, mode: "once" } });
  assert.deepEqual(
    [flightButton(still, rx).disabled, flightButton(still, rx).title],
    [true, NO_FLIGHT_LENGTH],
  );
  assert.equal(flightButton(flying, undefined).disabled, true);
});

// ------------------------------------------------------------ tree badges

test("the scene tree badges a routed receiver and a rider", () => {
  const s = scene();
  const routed = markup(DeviceBadges, { device: s.devices[1], actors: s.actors });
  assert.match(routed, />route</);
  assert.match(routed, /title="Follows its own route: 3 points, 40\.0 m, once"/);
  const rider = markup(DeviceBadges, { device: s.devices[3], actors: s.actors });
  assert.match(rider, />on uav_001</);
  assert.match(rider, /title="Rides uav_001"/);
  assert.equal(markup(DeviceBadges, { device: s.devices[2], actors: s.actors }), "");
});
