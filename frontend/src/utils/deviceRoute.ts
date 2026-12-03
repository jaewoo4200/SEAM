/**
 * Receiver routes (Device.route): pure helpers shared by the store, the
 * inspector, the scene tree, the viewer and the UE trajectory panel.
 * DOM- and store-free so node tests can pin them.
 *
 * The invariant every editor keeps: a routed receiver's `position` is its
 * route's first waypoint ("the start"), set exactly after every shift, its
 * `velocity_m_s` is null (the route gives the velocity) and, when the route
 * carries a first orientation, `orientation_deg` equals it. PUT /scene
 * refuses a scene that breaks it.
 */
import type {
  Actor,
  Device,
  DeviceRoute,
  MotionMode,
  Scene,
  SceneBounds,
  UERoute,
  Vec3,
} from "../types/api";

/** Speed of a route drawn or picked in the UI (a walking pace). */
export const NEW_ROUTE_SPEED_M_S = 1.5;
/** Time per step of a new route (used only once its speed is cleared). */
export const NEW_ROUTE_DT_S = 1;

/** Anything paced like a route: DeviceRoute or ActorTrajectory. */
interface Paced {
  waypoints: Vec3[];
  dt_s: number;
  speed_m_s?: number | null;
  mode?: MotionMode | null;
  loop?: boolean;
}

/** The one word for a route's mode in short texts (scene-tree badge,
 *  inspector summary, UE trajectory panel row). */
export const MOTION_MODE_LABEL: Readonly<Record<MotionMode, string>> = {
  once: "once",
  loop: "loop",
  pingpong: "ping-pong",
};

function dist(a: Vec3, b: Vec3): number {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

function copy(v: Vec3): Vec3 {
  return [v[0], v[1], v[2]];
}

function segmentLengths(r: { waypoints: Vec3[] }): number[] {
  return r.waypoints.slice(1).map((w, k) => dist(r.waypoints[k], w));
}

function resolvedMode(r: Paced): MotionMode {
  return r.mode ?? (r.loop ? "loop" : "once");
}

/** Length of the polyline through the waypoints [m]. */
export function routeLengthM(r: { waypoints: Vec3[] }): number {
  return segmentLengths(r).reduce((a, b) => a + b, 0);
}

/** Time of one pass from the first waypoint to the last [s]. */
export function routeDurationS(r: { waypoints: Vec3[]; dt_s: number; speed_m_s?: number | null }): number {
  if (r.speed_m_s == null) return r.dt_s * Math.max(r.waypoints.length - 1, 0);
  return routeLengthM(r) / r.speed_m_s;
}

/** Length of a route preview's clock: one pass; a ping-pong route goes
 *  there and back (the inspector slider and the banner's "t = a / b s"). */
export function routePreviewSpanS(r: { waypoints: Vec3[]; dt_s: number; speed_m_s?: number | null; mode: MotionMode }): number {
  const pass = routeDurationS(r);
  return r.mode === "pingpong" ? 2 * pass : pass;
}

// ------------------------------------------------ pacing (scenario mirror)

/** Python's float `%` (the result takes the divisor's sign). */
function pyMod(u: number, span: number): number {
  const m = u % span;
  return m !== 0 && m < 0 !== span < 0 ? m + span : m;
}

/** scenario._wrap_progress */
function wrapProgress(u: number, span: number, mode: MotionMode): number {
  if (mode === "once") return Math.max(0, Math.min(u, span));
  if (mode === "loop") return pyMod(u, span);
  const period = 2 * span;
  const phase = pyMod(u, period);
  return phase <= span ? phase : period - phase;
}

/** scenario._param_at_distance: zero-length legs are crossed instantly. */
function paramAtDistance(lengths: number[], d: number): number {
  let acc = 0;
  for (let k = 0; k < lengths.length; k++) {
    const seg = lengths[k];
    if (seg > 0 && d <= acc + seg) return k + (d - acc) / seg;
    acc += seg;
  }
  return lengths.length;
}

/** scenario._trajectory_param: waypoint parameter s in [0, n - 1]. */
function pacingParam(r: Paced, timeS: number): number {
  const n = r.waypoints.length;
  if (n <= 1) return 0;
  const mode = resolvedMode(r);
  if (r.speed_m_s == null) return wrapProgress(timeS / r.dt_s, n - 1, mode);
  const lengths = segmentLengths(r);
  const total = lengths.reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  return paramAtDistance(lengths, wrapProgress(timeS * r.speed_m_s, total, mode));
}

/** TS mirror of scenario.path_position_at (pinned by
 *  backend/tests/data/route_pacing_fixture.json): where the receiver is at
 *  `timeS` on the scenario clock. */
export function routePositionAt(r: Paced, timeS: number): Vec3 {
  const n = r.waypoints.length;
  if (n === 0) return [0, 0, 0];
  if (n === 1) return copy(r.waypoints[0]);
  const s = pacingParam(r, timeS);
  const i = Math.max(0, Math.min(Math.floor(s), n - 2));
  const frac = s - i;
  const a = r.waypoints[i];
  const b = r.waypoints[i + 1];
  return [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * frac) as Vec3;
}

// ----------------------------------------------------------- route edits

/** Route moved by `delta`, waypoint 1 set exactly to `start`; orientations kept. */
export function shiftRoute(r: DeviceRoute, delta: Vec3, start: Vec3): DeviceRoute {
  const moved = r.waypoints.slice(1).map((w): Vec3 => [w[0] + delta[0], w[1] + delta[1], w[2] + delta[2]]);
  return { ...r, waypoints: [copy(start), ...moved] };
}

/** A route as the UI creates it: speed 1.5 m/s, dt 1 s, once. Orientations
 *  (from an import) are kept only when at least one is set. */
export function newRoute(waypoints: Vec3[], orientations?: (Vec3 | null)[] | null): DeviceRoute {
  const route: DeviceRoute = {
    waypoints: waypoints.map(copy),
    dt_s: NEW_ROUTE_DT_S,
    speed_m_s: NEW_ROUTE_SPEED_M_S,
    mode: "once",
  };
  if (orientations && orientations.some((o) => o !== null)) {
    route.orientations_deg = orientations.map((o) => (o ? copy(o) : null));
  }
  return route;
}

/** What a device patch discarded to keep the route invariant (for the notice). */
export interface ClearedPose {
  velocity?: Vec3;
  orientation?: Vec3;
}

function sameVec(a: Vec3, b: Vec3): boolean {
  return a.every((v, k) => Math.abs(v - b[k]) <= 1e-9);
}

/**
 * Device after a patch, keeping the route invariant:
 * - a position patch of a routed receiver shifts the whole route (start = new position);
 * - an orientation patch rewrites the route's first orientation when it has one;
 * - a route patch puts the receiver at the start, takes its orientation from
 *   the route's first orientation when set, and clears an authored velocity;
 * - `route: null` (or undefined) deletes the key, so the device dumps as
 *   before it had a route.
 * Returns what it discarded (an authored velocity or orientation).
 */
export function withDevicePatch(d: Device, patch: Partial<Device>): { device: Device; cleared: ClearedPose } {
  const next: Device = { ...d, ...patch };
  const cleared: ClearedPose = {};
  if ("route" in patch) {
    const r = patch.route;
    if (r == null) {
      delete next.route;
      return { device: next, cleared };
    }
    next.position = copy(r.waypoints[0]);
    const o0 = r.orientations_deg?.[0] ?? null;
    if (o0 !== null) {
      if (!sameVec(next.orientation_deg, o0)) cleared.orientation = copy(next.orientation_deg);
      next.orientation_deg = copy(o0);
    }
  } else if (next.route) {
    if (patch.position) {
      const delta: Vec3 = [0, 1, 2].map((k) => patch.position![k] - d.position[k]) as Vec3;
      next.route = shiftRoute(next.route, delta, patch.position);
    }
    const orientations = next.route.orientations_deg;
    if (patch.orientation_deg && orientations && orientations[0] != null) {
      next.route = { ...next.route, orientations_deg: [copy(patch.orientation_deg), ...orientations.slice(1)] };
    }
  }
  if (next.route && next.velocity_m_s != null) {
    cleared.velocity = copy(next.velocity_m_s);
    next.velocity_m_s = null;
  }
  return { device: next, cleared };
}

// ------------------------------------------------ row edits (inspector)

function withRows(r: DeviceRoute, waypoints: Vec3[], orientations: (Vec3 | null)[] | null): DeviceRoute {
  const next: DeviceRoute = { ...r, waypoints };
  if (orientations) next.orientations_deg = orientations;
  return next;
}

function orientationRows(r: DeviceRoute): (Vec3 | null)[] | null {
  return r.orientations_deg ? [...r.orientations_deg] : null;
}

/** Insert waypoint `p` at index `at` (a new row has no orientation). */
export function routeInsertRow(r: DeviceRoute, at: number, p: Vec3): DeviceRoute {
  const waypoints = [...r.waypoints];
  waypoints.splice(at, 0, copy(p));
  const orientations = orientationRows(r);
  orientations?.splice(at, 0, null);
  return withRows(r, waypoints, orientations);
}

export function routeRemoveRow(r: DeviceRoute, i: number): DeviceRoute {
  const orientations = orientationRows(r);
  orientations?.splice(i, 1);
  return withRows(r, r.waypoints.filter((_, k) => k !== i), orientations);
}

export function routeSwapRows(r: DeviceRoute, i: number, j: number): DeviceRoute {
  const waypoints = [...r.waypoints];
  [waypoints[i], waypoints[j]] = [waypoints[j], waypoints[i]];
  const orientations = orientationRows(r);
  if (orientations) [orientations[i], orientations[j]] = [orientations[j], orientations[i]];
  return withRows(r, waypoints, orientations);
}

export function routeSetRow(r: DeviceRoute, i: number, p: Vec3): DeviceRoute {
  return withRows(r, r.waypoints.map((w, k) => (k === i ? copy(p) : w)), orientationRows(r));
}

// ------------------------------------------------------ scene helpers

/** Scene without these devices; their ids leave every actor's attached
 *  devices in the same save (an id left behind used to dangle). */
export function sceneWithoutDevices(scene: Scene, ids: ReadonlySet<string>): Scene {
  const actors = scene.actors.map((a) =>
    a.attached_device_ids.some((id) => ids.has(id))
      ? { ...a, attached_device_ids: a.attached_device_ids.filter((id) => !ids.has(id)) }
      : a,
  );
  return { ...scene, devices: scene.devices.filter((d) => !ids.has(d.id)), actors };
}

export function isRouted(d: Device | undefined): boolean {
  return !!d?.route;
}

/** The actor a device rides (is attached to), or null. */
export function riderActorId(scene: Scene, deviceId: string): string | null {
  return scene.actors.find((a) => a.attached_device_ids.includes(deviceId))?.id ?? null;
}

/** Why this device cannot get a route, or null when it can. */
export function routeBlockedReason(scene: Scene, d: Device): string | null {
  if (d.kind !== "rx") return "Only receivers can follow a route.";
  const actorId = riderActorId(scene, d.id);
  if (actorId) {
    return `${d.id} rides ${actorId}. Detach it in ${actorId}'s Attached devices to give it its own route.`;
  }
  return null;
}

/** Per waypoint: an amber warning, or null. Advisory only (no rejection). */
export function routeWaypointWarnings(r: DeviceRoute, bounds: SceneBounds | null): (string | null)[] {
  return r.waypoints.map((w) => {
    if (!bounds) return null;
    const minZ = bounds.min[2];
    if (w[2] < minZ - 1e-6) return `below the ground (z ${w[2].toFixed(2)} m < ${minZ.toFixed(2)} m)`;
    const outside = [0, 1].some((k) => w[k] < bounds.min[k] - 1e-6 || w[k] > bounds.max[k] + 1e-6);
    return outside ? "outside the scene bounds" : null;
  });
}

function hasOrientations(r: DeviceRoute): boolean {
  return r.orientations_deg?.some((o) => o !== null) ?? false;
}

const DURATION_TOL_S = 1e-6;

/**
 * UE trajectory request body parts for the routed receivers included in a
 * run. The service resamples every route to `numPoints` equal arc-length
 * steps on one clock, so `dt_s` makes the longest route take its own
 * one-pass time; `notes` name what the run cannot reproduce. Null when no
 * included receiver has a route (or fewer than 2 points are asked for).
 */
export function routeRunRequest(
  devices: Device[],
  includedIds: ReadonlySet<string>,
  numPoints: number,
): { routes: UERoute[]; dt_s: number; notes: string[] } | null {
  const included = devices.filter(
    (d): d is Device & { route: DeviceRoute } => d.kind === "rx" && !!d.route && includedIds.has(d.id),
  );
  if (included.length === 0 || numPoints < 2) return null;
  const routes: UERoute[] = included.map((d) => ({
    ue_id: d.id,
    waypoints: d.route.waypoints.map(copy),
    ...(hasOrientations(d.route) ? { orientations_deg: d.route.orientations_deg } : {}),
  }));
  const durations = included.map((d) => routeDurationS(d.route));
  const pass = Math.max(...durations);
  const notes: string[] = [];
  if (included.some((d) => d.route.mode !== "once")) {
    notes.push("Loop and ping-pong routes run one pass here; a Scenario plays them in full.");
  }
  if (durations.some((s) => Math.abs(s - pass) > DURATION_TOL_S)) {
    notes.push(
      `Routes of different duration share one clock here (one pass in ${pass.toFixed(1)} s); ` +
        "a Scenario keeps each route's own pace.",
    );
  }
  const unevenDtLegs = included.some((d) => {
    if (d.route.speed_m_s != null) return false;
    const legs = segmentLengths(d.route);
    return legs.some((l) => Math.abs(l - legs[0]) > 1e-6);
  });
  if (unevenDtLegs) {
    notes.push(
      "Routes paced by time per step with legs of different length move at an even pace here; " +
        "a Scenario keeps their per-step timing.",
    );
  }
  return { routes, dt_s: pass / (numPoints - 1), notes };
}

/** Longest one-pass duration of routed receivers and actor paths (the
 *  Scenario duration hint and its Fit button). Null when nothing moves. */
export function longestMotionS(scene: Scene): { id: string; seconds: number } | null {
  let best: { id: string; seconds: number } | null = null;
  const consider = (id: string, seconds: number) => {
    if (seconds > 0 && Number.isFinite(seconds) && (!best || seconds > best.seconds)) best = { id, seconds };
  };
  for (const d of scene.devices) if (d.kind === "rx" && d.route) consider(d.id, routeDurationS(d.route));
  for (const a of scene.actors) {
    if (a.trajectory && a.trajectory.waypoints.length >= 2) consider(a.id, routeDurationS(a.trajectory));
  }
  return best;
}

/**
 * Request of "Simulate paths along trajectory" for an actor's attached
 * receiver: the receiver flies the actor's path at its mount offset
 * (`rx.position - actor.position`, the scenario's rule), and one pass takes
 * the actor's own time (dt per waypoint, or length / speed). Null when the
 * flight path has no length.
 */
export function actorFlightRequest(
  actor: Actor,
  rx: Device,
): { routes: UERoute[]; num_points: number; dt_s: number } | null {
  const traj = actor.trajectory;
  if (!traj || traj.waypoints.length < 2 || routeLengthM(traj) <= 0) return null;
  const offset = [0, 1, 2].map((k) => rx.position[k] - actor.position[k]);
  const num_points = Math.min(48, Math.max(12, traj.waypoints.length * 3));
  return {
    routes: [{ ue_id: rx.id, waypoints: traj.waypoints.map((w) => w.map((c, k) => c + offset[k])) }],
    num_points,
    dt_s: routeDurationS(traj) / (num_points - 1),
  };
}

/** Scene-tree badges of a device (route, or the actor it rides). */
export function deviceBadges(d: Device, actors: Actor[]): { text: string; title: string }[] {
  if (d.route) {
    const n = d.route.waypoints.length;
    const len = routeLengthM(d.route);
    return [{ text: "route", title: `Follows its own route: ${n} points, ${len.toFixed(1)} m, ${MOTION_MODE_LABEL[d.route.mode]}` }];
  }
  const actor = actors.find((a) => a.attached_device_ids.includes(d.id));
  return actor ? [{ text: `on ${actor.id}`, title: `Rides ${actor.id}` }] : [];
}
