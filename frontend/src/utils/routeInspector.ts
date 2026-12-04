/**
 * Pure parts of the inspector's Route section, the device-only
 * MotionPathEditor and the actor card's attach controls (blueprint 4.4).
 * DOM- and store-free so node tests can pin the texts and the rules.
 */
import type { Actor, Device, DeviceRoute, MotionMode, Scene, Vec3 } from "../types/api";
import type { UiLevel } from "../uiPrefs";
import {
  MOTION_MODE_LABEL,
  actorFlightRequest,
  routeDurationS,
  routeInsertRow,
  routeLengthM,
  routePreviewSpanS,
} from "./deviceRoute";

/** Title of the inspector section; the viewport banner names it as
 *  `Inspector › Route` (viewportOwner.ownerPanel). */
export const ROUTE_SECTION_TITLE = "Route";

/** Height above the clicked surface for drawn / picked / imported points. */
export const DEFAULT_ROUTE_HEIGHT_M = 1.5;

export const MODE_OPTIONS: readonly { value: MotionMode; label: string }[] = [
  { value: "once", label: "Once (stop at the end)" },
  { value: "loop", label: "Loop (jump back to the start)" },
  { value: "pingpong", label: "Ping-pong (back and forth)" },
];

export const START_ROW_HINT =
  "The start is the receiver's position. Drag the receiver or edit its Position to move the whole route.";
export const MIN_ROWS_HINT = "A route needs at least 2 points. Use Remove route to make the receiver fixed.";
export const PREVIEW_HINT =
  "Preview moves the marker only. For rays along the route use Results › UE trajectory.";

/** The preview hint per level (rename 10): Basic hides the UE trajectory
 *  card, so it names the Motion tab; Advanced keeps PREVIEW_HINT. */
export function previewHint(level: UiLevel): string {
  return level === "basic"
    ? "Preview moves the marker only. For rays along the route use Results › Motion."
    : PREVIEW_HINT;
}
export const FIXED_TEXT = "Fixed at its position.";
export const VELOCITY_FROM_ROUTE = "Comes from the route.";
export const NUMBER_ERROR = "Enter a number";
export const SPEED_ERROR = "Speed must be above 0 m/s";
export const DT_ERROR = "Time per step must be above 0 s";
export const NO_FLIGHT_LENGTH = "This flight path has no length.";

/** Rows are labelled `start, 2, 3, ...` (waypoint 1 is the start). */
export function rowLabel(i: number): string {
  return i === 0 ? "start" : String(i + 1);
}

/** `${n} points · ${len} m · one pass ${dur} s · ${mode}` */
export function routeSummary(r: DeviceRoute): string {
  const n = r.waypoints.length;
  return (
    `${n} points · ${routeLengthM(r).toFixed(1)} m · ` +
    `one pass ${routeDurationS(r).toFixed(1)} s · ${MOTION_MODE_LABEL[r.mode]}`
  );
}

/** "Orientation per waypoint: k set (from import)", or null without any. */
export function orientationNote(r: DeviceRoute): string | null {
  const k = r.orientations_deg?.filter((o) => o !== null).length ?? 0;
  return k > 0 ? `Orientation per waypoint: ${k} set (from import)` : null;
}

/** The route without per-waypoint orientations (key deleted). */
export function withoutOrientations(r: DeviceRoute): DeviceRoute {
  const next: DeviceRoute = { ...r };
  delete next.orientations_deg;
  return next;
}

// ------------------------------------------------------------ table rows

export interface RowButton {
  disabled: boolean;
  title: string;
}

export interface RowControls {
  /** X / Y / Z inputs editable (the start row is read-only). */
  editable: boolean;
  up: RowButton;
  down: RowButton;
  insert: RowButton;
  remove: RowButton;
}

/** Which row buttons work, and why not. Any swap that involves the start
 *  would replace it (move the receiver), so it is disabled with the start
 *  hint; removing is disabled at 2 points. */
export function rowControls(i: number, n: number): RowControls {
  const start = i === 0;
  return {
    editable: !start,
    up:
      i <= 1
        ? { disabled: true, title: START_ROW_HINT }
        : { disabled: false, title: "Move this waypoint up (swap with the previous one)" },
    down:
      start
        ? { disabled: true, title: START_ROW_HINT }
        : i >= n - 1
          ? { disabled: true, title: "This is the last waypoint" }
          : { disabled: false, title: "Move this waypoint down (swap with the next one)" },
    insert: {
      disabled: false,
      title: "Insert a waypoint after this one (midpoint to the next; +2 m in X after the last)",
    },
    remove: start
      ? { disabled: true, title: START_ROW_HINT }
      : n <= 2
        ? { disabled: true, title: MIN_ROWS_HINT }
        : { disabled: false, title: "Remove waypoint" },
  };
}

/** Insert a waypoint after row i: the midpoint to the next, +2 m in X after
 *  the last (the actor editor's rule). */
export function insertAfter(r: DeviceRoute, i: number): DeviceRoute {
  const cur = r.waypoints[i];
  const nxt = r.waypoints[i + 1];
  const p: Vec3 = nxt
    ? [(cur[0] + nxt[0]) / 2, (cur[1] + nxt[1]) / 2, (cur[2] + nxt[2]) / 2]
    : [cur[0] + 2, cur[1], cur[2]];
  return routeInsertRow(r, i + 1, p);
}

// ---------------------------------------------------------------- drafts

/** Typed-but-not-committed field texts, keyed by `wpKey`, "dt" or "speed". */
export type RouteDrafts = Readonly<Record<string, string>>;

export function wpKey(i: number, axis: number): string {
  return `wp:${i}:${axis}`;
}

function parseNumber(raw: string): number | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * The route with every valid draft applied, or null when nothing changes.
 * An invalid draft is dropped (the field reverts) and named in `errors`.
 * The start row is read-only: a draft for it is ignored. A blank speed
 * means "paced by time per step" (speed_m_s null).
 */
export function applyRouteDrafts(
  route: DeviceRoute,
  drafts: RouteDrafts,
): { route: DeviceRoute | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  let waypoints = route.waypoints;
  let dt = route.dt_s;
  let speed = route.speed_m_s ?? null;
  for (const [key, raw] of Object.entries(drafts)) {
    if (key === "dt") {
      const v = parseNumber(raw);
      if (v === null) errors[key] = NUMBER_ERROR;
      else if (v <= 0) errors[key] = DT_ERROR;
      else dt = v;
    } else if (key === "speed") {
      if (raw.trim() === "") {
        speed = null;
        continue;
      }
      const v = parseNumber(raw);
      if (v === null) errors[key] = NUMBER_ERROR;
      else if (v <= 0) errors[key] = SPEED_ERROR;
      else speed = v;
    } else {
      const m = /^wp:(\d+):([012])$/.exec(key);
      if (!m) continue;
      const i = Number(m[1]);
      const axis = Number(m[2]);
      if (i === 0 || i >= waypoints.length) continue;
      const v = parseNumber(raw);
      if (v === null) {
        errors[key] = NUMBER_ERROR;
        continue;
      }
      if (v === waypoints[i][axis]) continue;
      waypoints = waypoints.map((w, k): Vec3 => {
        if (k !== i) return w;
        const next: Vec3 = [w[0], w[1], w[2]];
        next[axis] = v;
        return next;
      });
    }
  }
  const changed =
    waypoints !== route.waypoints || dt !== route.dt_s || speed !== (route.speed_m_s ?? null);
  if (!changed) return { route: null, errors };
  const next: DeviceRoute = { ...route, waypoints, dt_s: dt };
  if (speed === null) next.speed_m_s = null;
  else next.speed_m_s = speed;
  return { route: next, errors };
}

/** Commit the pending drafts (blur, Enter, unmount): calls `onCommit` once
 *  with the whole route when something changed; returns the errors. */
export function flushDrafts(
  route: DeviceRoute,
  drafts: RouteDrafts,
  onCommit: (next: DeviceRoute) => void,
): Record<string, string> {
  const { route: next, errors } = applyRouteDrafts(route, drafts);
  if (next) onCommit(next);
  return errors;
}

/** `onCommit` that saves only while the project the editor was rendered for
 *  is still open. A project switch resets the selection in the same store
 *  write that loads the new scene, so the editor's unmount commit would
 *  otherwise save a stale draft onto a same-named receiver of the new
 *  project. */
export function commitInProject(
  projectId: string | null,
  currentProjectId: () => string | null,
  onCommit: (next: DeviceRoute) => void,
): (next: DeviceRoute) => void {
  return (next) => {
    if (projectId !== null && currentProjectId() === projectId) onCommit(next);
  };
}

/** A pick clears the selection and unmounts the inspector, so a typed but
 *  uncommitted value is saved first, then the pick is armed. */
export function flushThenPick(
  route: DeviceRoute,
  drafts: RouteDrafts,
  onCommit: (next: DeviceRoute) => void,
  onPick: () => void,
): Record<string, string> {
  const errors = flushDrafts(route, drafts, onCommit);
  onPick();
  return errors;
}

// --------------------------------------------------------------- preview

/** Length of the preview slider: one pass, a ping-pong goes there and back. */
export function previewSpanS(r: DeviceRoute): number {
  return routePreviewSpanS(r);
}

/** Next preview time after `stepS`: a once route stops at its end, loop and
 *  ping-pong wrap around their span. */
export function previewAdvance(r: DeviceRoute, timeS: number, stepS: number): { timeS: number; done: boolean } {
  const span = previewSpanS(r);
  if (!(span > 0)) return { timeS: 0, done: true };
  const t = timeS + stepS;
  if (r.mode === "once") return t >= span ? { timeS: span, done: true } : { timeS: t, done: false };
  return { timeS: t % span, done: false };
}

// ---------------------------------------------------------- actor attach

export const NEW_RECEIVER = "__new_receiver__";

export interface AttachChoice {
  value: string;
  label: string;
  disabled: boolean;
}

/** Options of the actor card's receiver select: free receivers (not routed,
 *  riding no actor), routed receivers disabled, then "New receiver". */
export function attachChoices(scene: Scene): AttachChoice[] {
  const riding = new Set(scene.actors.flatMap((a) => a.attached_device_ids));
  const choices: AttachChoice[] = [];
  for (const d of scene.devices) {
    if (d.kind !== "rx" || riding.has(d.id)) continue;
    choices.push(
      d.route
        ? { value: d.id, label: `${d.id} (has a route)`, disabled: true }
        : { value: d.id, label: d.name && d.name !== d.id ? `${d.id} · ${d.name}` : d.id, disabled: false },
    );
  }
  choices.push({ value: NEW_RECEIVER, label: "New receiver", disabled: false });
  return choices;
}

/** Where a receiver attached to this actor is mounted (the store's rule). */
export function actorMount(actor: Actor): Vec3 {
  return [actor.position[0], actor.position[1], actor.position[2] + actor.shape.size_m[2] + 0.1];
}

function fmt(v: number): string {
  return String(Number(v.toFixed(2)));
}

/** Title of the `Move onto actor` button for the current choice. */
export function moveOntoTitle(actor: Actor, choice: string): string {
  if (!choice) return "Choose a receiver first";
  if (choice === NEW_RECEIVER) {
    return "Create a receiver on top of this actor. It follows the actor and takes part in path simulation.";
  }
  const [x, y, z] = actorMount(actor);
  return `Moves it to (${fmt(x)}, ${fmt(y)}, ${fmt(z)}) on ${actor.id}`;
}

/** The "Attach in place" checkbox of one device: a routed receiver cannot be
 *  attached (one that is attached anyway can still be detached). */
export function attachInPlaceState(d: Device, attached: boolean): { disabled: boolean; title: string | undefined } {
  if (d.route && !attached) {
    return { disabled: true, title: `${d.id} follows its own route. Remove its route to attach it.` };
  }
  return { disabled: false, title: undefined };
}

// --------------------------------------------------------- actor flight

/** The actor's "⚡ Simulate paths along trajectory" button (fix 5.2). */
export function flightButton(
  actor: Actor,
  attachedRx: Device | undefined,
): { disabled: boolean; title: string; request: ReturnType<typeof actorFlightRequest> } {
  if (!attachedRx) {
    return {
      disabled: true,
      title:
        "Attach an RX to this actor first (Attached devices → Move onto actor) — rays terminate at " +
        "antennas, so the attached RX is what flies the path",
      request: null,
    };
  }
  const request = actorFlightRequest(actor, attachedRx);
  if (!request) return { disabled: true, title: NO_FLIGHT_LENGTH, request };
  return {
    disabled: false,
    title: `Solve TX→RX paths at each step along this flight path (UE: ${attachedRx.id}, at its mount offset)`,
    request,
  };
}
