/**
 * Pure state -> request helpers of the two motion panels (blueprint 4.7):
 * the UE trajectory panel, which runs the scene's routed receivers or a
 * straight start -> end line, and the Scenario panel's receiver-motion
 * select, duration hint and "Fit to routes". Store- and DOM-free so node
 * tests pin the bodies the panels send.
 */
import { longestMotionS, routeLengthM, routeRunRequest } from "./deviceRoute";
import type { AppState } from "../store/appStore";
import type { Device, DeviceRoute, MotionMode, Scene, Vec3 } from "../types/api";

/** The body the store's simulateTrajectory takes (type-only import: no cycle). */
export type TrajectoryRunBody = Parameters<AppState["simulateTrajectory"]>[0];

/** What a UE trajectory run moves: the saved routes, or one straight line. */
export type TrajRunMode = "routes" | "straight";

/** A frame span this close to the longest pass counts as covering it. */
const SPAN_TOL_S = 1e-9;

// Same labels as the scene-tree badge (deviceRoute.ts keeps its map private).
const MODE_LABEL: Record<MotionMode, string> = {
  once: "once",
  loop: "loop",
  pingpong: "ping-pong",
};

/** Receivers of the scene that carry their own route, in scene order. */
export function routedReceivers(scene: Scene | null): (Device & { route: DeviceRoute })[] {
  return (scene?.devices ?? []).filter(
    (d): d is Device & { route: DeviceRoute } => d.kind === "rx" && !!d.route,
  );
}

/** The run the panel shows: the user's choice, scene routes by default when
 *  any exist, and the straight line when no receiver has a route. */
export function trajRunMode(choice: TrajRunMode | null, routedCount: number): TrajRunMode {
  if (routedCount === 0) return "straight";
  return choice ?? "routes";
}

/** `rx_001 · 3 points · 42.0 m · 1.5 m/s · once` */
export function routeRowText(d: Device & { route: DeviceRoute }): string {
  const r = d.route;
  const pace = r.speed_m_s != null ? `${r.speed_m_s} m/s` : `${r.dt_s} s per step`;
  return `${d.id} · ${r.waypoints.length} points · ${routeLengthM(r).toFixed(1)} m · ${pace} · ${MODE_LABEL[r.mode]}`;
}

export interface TrajectoryPanelState {
  mode: TrajRunMode;
  devices: Device[];
  includedIds: ReadonlySet<string>;
  numPoints: number;
  /** The panel's dt field (straight line only). */
  dtS: number;
  start: Vec3;
  end: Vec3;
  followTerrain: boolean;
  followHeightM: number;
  includeStaticRx: boolean;
}

/**
 * The body "Simulate trajectory" sends. Straight line: today's body
 * unchanged (no `ue_id`; the backend moves the first receiver). Scene
 * routes: the included routed receivers, dt from the routes' pace. Null
 * when a routes run has nothing to run.
 */
export function trajectoryRunBody(
  p: TrajectoryPanelState,
): { body: TrajectoryRunBody; dtS: number; notes: string[] } | null {
  if (p.mode === "straight") {
    return {
      body: {
        start_m: p.start,
        end_m: p.end,
        num_points: p.numPoints,
        dt_s: p.dtS,
        follow_terrain: p.followTerrain,
        follow_height_m: p.followHeightM,
      },
      dtS: p.dtS,
      notes: [],
    };
  }
  const req = routeRunRequest(p.devices, p.includedIds, p.numPoints);
  if (!req) return null;
  return {
    body: {
      routes: req.routes,
      num_points: p.numPoints,
      dt_s: req.dt_s,
      follow_terrain: p.followTerrain,
      follow_height_m: p.followHeightM,
      include_static_rx: p.includeStaticRx,
    },
    dtS: req.dt_s,
    notes: req.notes,
  };
}

/** The scenario body's receiver-motion part: nothing for "scene routes and
 *  actors" (the key is not sent), the result id for an override. */
export function scenarioReceiverMotionBody(trajectoryResultId: string): { trajectory_result_id?: string } {
  return trajectoryResultId ? { trajectory_result_id: trajectoryResultId } : {};
}

/** Time step that makes the last frame reach the end of the longest route or
 *  actor pass; null without motion or with a single frame. */
export function fitDtToMotion(scene: Scene | null, numFrames: number): number | null {
  const longest = scene ? longestMotionS(scene) : null;
  if (!longest || numFrames < 2) return null;
  return longest.seconds / (numFrames - 1);
}

/**
 * The Scenario panel's duration hint: shown when the longest route or actor
 * pass outlasts `(num_frames - 1) x dt`. `fitDtS` is the "Fit to routes"
 * time step (null when one frame cannot be fitted).
 */
export function scenarioDurationHint(
  scene: Scene | null,
  numFrames: number,
  dtS: number,
): { text: string; fitDtS: number | null } | null {
  const longest = scene ? longestMotionS(scene) : null;
  if (!longest) return null;
  const span = Math.max(numFrames - 1, 0) * dtS;
  if (longest.seconds <= span + SPAN_TOL_S) return null;
  const owner = scene?.devices.some((d) => d.id === longest.id) ? "route" : "path";
  return {
    text:
      `Scenario covers ${span.toFixed(1)} s; ${longest.id}'s ${owner} takes ` +
      `${longest.seconds.toFixed(1)} s (one pass).`,
    fitDtS: fitDtToMotion(scene, numFrames),
  };
}
