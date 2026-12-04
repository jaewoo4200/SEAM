/**
 * The Motion card's plan (UI overhaul stage 6) and the request helpers it
 * shares with the Scenario playback card. Pure: no store (type-only import),
 * no DOM, so node tests pin the bodies both cards send.
 *
 * The Motion card builds no new request: all rows ticked runs the Scenario
 * card's default scenario, receivers only runs the UE trajectory card's
 * default routes run (blueprint section 8, Q2).
 */
import type { AppState } from "../store/appStore";
import type { Actor, Device, Scene, ScenarioResultSet, SensingTrackOptions } from "../types/api";
import type { ResultsTab, UiLevel } from "../uiPrefs";
import { clampNum } from "./clampNum";
import { MOTION_MODE_LABEL, riderActorId } from "./deviceRoute";
import {
  fitDtToMotion,
  routedReceivers,
  routeRowText,
  scenarioReceiverMotionBody,
  trajectoryRunBody,
} from "./motionPanels";

/** The arguments of the store's simulateScenario (type-only: no cycle). */
export type ScenarioArgs = Parameters<AppState["simulateScenario"]>[0];

/** The UE trajectory card's Num points default (its useState(8)). */
export const TRAJECTORY_DEFAULT_POINTS = 8;

/** The Scenario card's dt default (its useState(0.1)). */
const SCENARIO_DEFAULT_DT_S = 0.1;

/** The UE trajectory card's UE height fallback without a receiver. */
const DEFAULT_UE_HEIGHT_M = 1.5;

/** The Scenario card's default receiver motion when the user picked none:
 *  the loaded scenario's metadata.trajectory_result_id while that trajectory
 *  run is still listed in scene.result_sets, else "" (scene routes and
 *  actors). */
export function defaultReceiverRoute(scene: Scene | null, scenario: ScenarioResultSet | null): string {
  const routeId = scenario?.metadata.trajectory_result_id;
  if (!scene || typeof routeId !== "string" || routeId === "") return "";
  const listed = scene.result_sets.some((ref) => ref.kind === "trajectory" && ref.result_id === routeId);
  return listed ? routeId : "";
}

/** The body of "Simulate scenario": the Scenario card's inline object of
 *  v0.1.19, same content and key order (frames 1..500, dt >= 1 ms, paths
 *  always included, the trajectory override only when one is chosen). */
export function scenarioRunArgs(p: {
  numFrames: number;
  dt: number;
  receiverRoute: string;
  sensing: SensingTrackOptions | null;
}): ScenarioArgs {
  return {
    num_frames: Math.round(clampNum(p.numFrames, 1, 500, 20)),
    dt_s: clampNum(p.dt, 0.001, 1e6, 0.1),
    include_paths: true,
    ...scenarioReceiverMotionBody(p.receiverRoute),
    sensing: p.sensing,
  };
}

// ------------------------------------------------------------ What moves?

export interface MotionRow {
  id: string;
  kind: "receiver" | "actor";
  text: string;
}

/** Actors a scenario moves: a trajectory with at least two waypoints. */
function movingActors(actors: readonly Actor[]): Actor[] {
  return actors.filter((a) => a.trajectory !== null && a.trajectory.waypoints.length >= 2);
}

/** `car_001 (Sedan) · 5 waypoints · loop` */
export function actorRowText(a: Actor): string {
  const t = a.trajectory;
  const n = t?.waypoints.length ?? 0;
  const mode = t ? (t.mode ?? (t.loop ? "loop" : "once")) : "once";
  return `${a.id} (${a.name}) · ${n} waypoints · ${MOTION_MODE_LABEL[mode]}`;
}

/** The "What moves?" rows: routed receivers, then moving actors, in scene order. */
export function motionRows(scene: Scene | null): MotionRow[] {
  if (!scene) return [];
  return [
    ...routedReceivers(scene).map((d): MotionRow => ({ id: d.id, kind: "receiver", text: routeRowText(d) })),
    ...movingActors(scene.actors).map((a): MotionRow => ({ id: a.id, kind: "actor", text: actorRowText(a) })),
  ];
}

// ------------------------------------------------------------ the plan

export type MotionPlan =
  | { kind: "scenario"; args: ScenarioArgs }
  | { kind: "trajectory"; run: NonNullable<ReturnType<typeof trajectoryRunBody>> }
  | { kind: "blocked"; reason: "mixed" | "none" | "nothing" };

/**
 * The run for the ticked rows (section 8, Q2): every row ticked runs the
 * Scenario card's default scenario; every actor unticked and at least one
 * receiver ticked runs the UE trajectory card's default routes run for the
 * ticked receivers; any other mix has no request (no API can park an actor
 * or drop one routed receiver from a scenario).
 */
export function planMotionRun(input: {
  devices: Device[];
  actors: Actor[];
  unchecked: ReadonlySet<string>;
  numFrames: number;
  dtS: number;
  followHeightM: number;
  receiverRoute: string;
}): MotionPlan {
  const receivers = input.devices.filter((d) => d.kind === "rx" && !!d.route).map((d) => d.id);
  const actors = movingActors(input.actors).map((a) => a.id);
  if (receivers.length + actors.length === 0) return { kind: "blocked", reason: "nothing" };
  const ticked = (id: string) => !input.unchecked.has(id);
  const tickedReceivers = receivers.filter(ticked);
  const tickedActors = actors.filter(ticked);
  if (tickedReceivers.length + tickedActors.length === 0) return { kind: "blocked", reason: "none" };
  if (tickedReceivers.length === receivers.length && tickedActors.length === actors.length) {
    return {
      kind: "scenario",
      args: scenarioRunArgs({
        numFrames: input.numFrames,
        dt: input.dtS,
        receiverRoute: input.receiverRoute,
        sensing: null,
      }),
    };
  }
  if (tickedActors.length > 0) return { kind: "blocked", reason: "mixed" };
  // The UE trajectory card's routes-mode defaults; start, end and dt are not
  // used by a routes run.
  const run = trajectoryRunBody({
    mode: "routes",
    devices: input.devices,
    includedIds: new Set(tickedReceivers),
    numPoints: TRAJECTORY_DEFAULT_POINTS,
    dtS: input.dtS,
    start: [0, 0, 0],
    end: [0, 0, 0],
    followTerrain: false,
    followHeightM: input.followHeightM,
    includeStaticRx: false,
  });
  return run ? { kind: "trajectory", run } : { kind: "blocked", reason: "none" };
}

/** The run button's text; a blocked plan keeps the scenario text (disabled). */
export function runButtonLabel(plan: MotionPlan): string {
  if (plan.kind !== "trajectory") return "Simulate scenario";
  const n = plan.run.body.routes?.length ?? 0;
  return n > 1 ? `Simulate trajectory (${n} receivers)` : "Simulate trajectory";
}

export function blockedHint(reason: "mixed" | "none"): string {
  return reason === "none"
    ? "Tick at least one receiver or actor."
    : "A scenario moves every receiver with a route and every actor with a trajectory together. " +
        "Tick all of them, or tick only receivers to move them without the actors.";
}

/** The card's dt: while not edited, the step that makes the frames cover one
 *  full pass of the longest route or actor path (else the Scenario card's
 *  0.1 s); after an edit, the user's value. */
export function motionDt(edited: number | null, scene: Scene | null, numFrames: number): number {
  if (edited !== null) return edited;
  return fitDtToMotion(scene, numFrames) ?? SCENARIO_DEFAULT_DT_S;
}

/** How the dt field shows a value it did not get from typing (the fitted
 *  default, Fit to routes): at most 3 decimals, at least 3 significant
 *  digits for a step under 0.1 s. Display only: the request sends the full
 *  value, like the Scenario card after Fit to routes. */
export function dtDisplay(v: number): string {
  return String(Number(Math.abs(v) >= 0.1 ? v.toFixed(3) : v.toPrecision(3)));
}

/** The UE trajectory card's UE height default: the first receiver's height,
 *  rounded to cm, else 1.5 m. */
export function defaultUeHeightM(scene: Scene | null): number {
  const z = scene?.devices.find((d) => d.kind === "rx")?.position[2];
  return z !== undefined && Number.isFinite(z) && z > 0 ? Math.round(z * 100) / 100 : DEFAULT_UE_HEIGHT_M;
}

/** Where the Motion card shows: the Motion tab in both levels, and All in
 *  Basic only, so Advanced + All stays the v0.1.19 column (section 8, Q1). */
export function motionCardShown(tab: ResultsTab, level: UiLevel): boolean {
  return tab === "motion" || (tab === "all" && level === "basic");
}

// ------------------------------------------------------------ route row

/** Receivers a route can be drawn for: not riding an actor. */
export function drawableReceivers(scene: Scene | null): Device[] {
  if (!scene) return [];
  return scene.devices.filter((d) => d.kind === "rx" && riderActorId(scene, d.id) === null);
}

/** The receiver the route row draws or imports for: the user's pick while it
 *  is drawable, else the first without a route, else the first (the UE
 *  trajectory card's rule). */
export function drawTarget(drawable: readonly Device[], picked: string): string {
  if (drawable.some((d) => d.id === picked)) return picked;
  return (drawable.find((d) => !d.route) ?? drawable[0])?.id ?? "";
}
