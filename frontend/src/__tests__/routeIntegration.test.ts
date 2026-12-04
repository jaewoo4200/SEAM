/**
 * Where the route phases meet (F1 store and helpers, F2 viewer and banner,
 * F3 inspector, F4 panels): the inspector's Preview drives the viewer's
 * marker and the banner with the same clock and span, and the panels, the
 * inspector and the scene tree name a route's mode with one word.
 * Run with `npm test` (esbuild bundle + node --test).
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { captureRequests } from "./storeNodeGlobals";
import { useAppStore } from "../store/appStore";
import type { AppState } from "../store/appStore";
import { clockDevicePoses } from "../utils/devicePose";
import { MOTION_MODE_LABEL, deviceBadges, routePositionAt, routePreviewSpanS } from "../utils/deviceRoute";
import { ownerFromState } from "../utils/viewportOwner";
import { ownerBannerText } from "../components/ViewportOwnerBanner";
import { commitInProject, flushDrafts, previewAdvance, previewSpanS, routeSummary } from "../utils/routeInspector";
import { routeRowText } from "../utils/motionPanels";
import { TrajectorySection } from "../components/ResultExplorer";
import type { Device, DeviceRoute, MotionMode, Scene } from "../types/api";
import { markup } from "./renderMarkup";

// UI overhaul stage 2: these tests pin v0.1.19 markup, which is the Advanced
// level on the All tab (the store starts Basic with empty storage).
Object.assign(useAppStore.getInitialState(), { uiLevel: "advanced", resultsTab: "all" });

/** 20 m at 2 m/s: 10 s for one pass. */
const PINGPONG: DeviceRoute = {
  waypoints: [
    [0, 0, 1.5],
    [20, 0, 1.5],
  ],
  dt_s: 1,
  speed_m_s: 2,
  mode: "pingpong",
};

function rx(id: string, route: DeviceRoute | null): Device {
  return {
    id,
    name: id,
    kind: "rx",
    position: route ? [...route.waypoints[0]] : [0, 0, 1.5],
    orientation_deg: [0, 0, 0],
    velocity_m_s: null,
    power_dbm: 30,
    antenna: { pattern: "iso", polarization: "cross", num_rows: 1, num_cols: 1 },
    color: "#2e9bff",
    ...(route ? { route } : {}),
  } as Device;
}

function scene(devices: Device[]): Scene {
  return { scene_id: "s", prims: [], devices, actors: [] } as unknown as Scene;
}

/** The viewer's clock poses for the store state, built as Devices builds them. */
function viewerPoses(s: AppState) {
  const devices = s.scene?.devices ?? [];
  const previewed = s.routePreview && devices.find((d) => d.id === s.routePreview?.deviceId);
  return clockDevicePoses({
    active: { scenario: false, trajectory: false, playback: false },
    scenario: null, scenarioFrame: 0, trajectory: null, trajFrame: 0, trajUeFrames: {},
    playback: null, playbackFrame: 0,
    preview: s.routePreview && previewed?.route
      ? { deviceId: previewed.id, timeS: s.routePreview.timeS, route: previewed.route } : null,
    deviceIds: devices.map((d) => d.id),
  });
}

test("the inspector's preview moves the viewer's marker and names it in the banner", () => {
  useAppStore.setState({ scene: scene([rx("rx_001", PINGPONG)]), routePreview: null });
  // The Route section's ▶ / slider call setRoutePreview.
  useAppStore.getState().setRoutePreview({ deviceId: "rx_001", timeS: 4 });
  const s = useAppStore.getState();
  assert.deepEqual(viewerPoses(s).get("rx_001"), [8, 0, 1.5]);
  const owner = ownerFromState(s);
  assert.equal(owner.kind, "preview");
  assert.equal(ownerBannerText(owner, s.scene), "Route preview · rx_001 · t = 4.0 / 20.0 s");
  // Back to scene (the banner's action) puts the marker back at its position.
  useAppStore.getState().backToScene();
  assert.equal(viewerPoses(useAppStore.getState()).size, 0);
});

test("a ping-pong preview's way back stays within the banner's duration", () => {
  useAppStore.setState({ scene: scene([rx("rx_001", PINGPONG)]), routePreview: null });
  // The inspector clock in the second half: on the way back.
  const t = previewAdvance(PINGPONG, 14.9, 0.1).timeS;
  useAppStore.getState().setRoutePreview({ deviceId: "rx_001", timeS: t });
  const s = useAppStore.getState();
  const [x] = viewerPoses(s).get("rx_001") ?? [NaN];
  assert.ok(Math.abs(x - 10) < 1e-9, `x = ${x}`);
  const owner = ownerFromState(s);
  assert.ok(owner.kind === "preview" && owner.timeS <= owner.durationS);
  assert.equal(ownerBannerText(owner, s.scene), "Route preview · rx_001 · t = 15.0 / 20.0 s");
  useAppStore.getState().backToScene();
});

test("the banner's preview duration is the inspector slider's span for every mode", () => {
  for (const mode of ["once", "loop", "pingpong"] as MotionMode[]) {
    const route = { ...PINGPONG, mode };
    useAppStore.setState({ scene: scene([rx("rx_001", route)]), routePreview: { deviceId: "rx_001", timeS: 0 } });
    const owner = ownerFromState(useAppStore.getState());
    assert.ok(owner.kind === "preview");
    assert.equal(owner.durationS, previewSpanS(route), mode);
    assert.equal(routePreviewSpanS(route), mode === "pingpong" ? 20 : 10, mode);
  }
  useAppStore.setState({ routePreview: null });
});

test("the tree badge, the inspector summary and the panel row name each mode the same", () => {
  for (const mode of ["once", "loop", "pingpong"] as MotionMode[]) {
    const d = rx("rx_001", { ...PINGPONG, mode }) as Device & { route: DeviceRoute };
    const word = MOTION_MODE_LABEL[mode];
    assert.ok(routeSummary(d.route).endsWith(` · ${word}`), routeSummary(d.route));
    assert.ok(routeRowText(d).endsWith(` · ${word}`), routeRowText(d));
    assert.ok(deviceBadges(d, [])[0].title.endsWith(`, ${word}`), deviceBadges(d, [])[0].title);
  }
  assert.equal(MOTION_MODE_LABEL.pingpong, "ping-pong");
});

test("the panel's import button is named like the inspector's", () => {
  Object.assign(useAppStore.getInitialState(), {
    projectId: "p",
    scene: scene([rx("rx_001", PINGPONG)]),
    busy: null,
    trajectory: null,
  });
  const html = markup(TrajectorySection, {});
  assert.match(html, /Import JSON…/);
  assert.match(html, /Draw from here/);
});

test("the marker of a ping-pong preview follows the TS pacing mirror on the way back", () => {
  // routePositionAt is pinned to the backend by route_pacing_fixture.json.
  assert.deepEqual(routePositionAt(PINGPONG, 15), [10, 0, 1.5]);
  assert.deepEqual(routePositionAt(PINGPONG, 20), [0, 0, 1.5]);
});

test("moving a rider onto another actor names where to detach it, as the Route section does", async () => {
  const seen = captureRequests();
  const actor = (id: string, attached: string[]) => ({
    id, name: id, kind: "uav", shape: { type: "box", size_m: [0.5, 0.5, 0.25], mesh_ref: null },
    rf_material_id: null, position: [0, 0, 30], orientation_deg: [0, 0, 0], trajectory: null,
    attached_device_ids: attached, color: null,
  });
  useAppStore.setState({
    projectId: "p",
    notice: null,
    scene: { ...scene([rx("rx_003", null)]), actors: [actor("uav_001", ["rx_003"]), actor("uav_002", [])] } as unknown as Scene,
  });
  await useAppStore.getState().attachDeviceToActor("uav_002", "rx", "rx_003");
  assert.equal(seen.length, 0);
  assert.equal(useAppStore.getState().notice,
    "rx_003 rides uav_001. Detach it in uav_001's Attached devices first.");
});

test("a route draft committed after a project switch is dropped", () => {
  let open: string | null = "p1";
  const saved: DeviceRoute[] = [];
  const commit = commitInProject("p1", () => open, (r) => saved.push(r));
  // The unmount flush of a typed draft while p1 is open saves it.
  flushDrafts(PINGPONG, { "wp:1:0": "30" }, commit);
  assert.equal(saved.length, 1);
  // The same flush after the store opened p2 (same write that unmounts the editor).
  open = "p2";
  flushDrafts(PINGPONG, { "wp:1:0": "40" }, commit);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].waypoints[1][0], 30);
});
