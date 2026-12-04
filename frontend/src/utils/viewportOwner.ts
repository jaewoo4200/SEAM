/**
 * Who positions the devices in the viewport right now (the "viewport owner"):
 * the authored scene, a solve-free route preview, or a clock (scenario,
 * measurement playback, UE trajectory). The banner names it, the gizmo and
 * the viewport Delete key stay off for the devices it drives, and an edit of
 * a driven device returns to the scene with a notice.
 *
 * Store-free (type imports only) so the store and App.tsx can value-import
 * it without a cycle; communicationRays.ts value-imports the store.
 * `ownerFromState` mirrors communicationRays.communicationRaySource /
 * motionViewActive (a node test pins the two against each other).
 */
import type {
  PlaybackResultSet,
  Scene,
  ScenarioResultSet,
  TrajectoryResultSet,
} from "../types/api";
import { trajectorySteps, trajectoryUeIds } from "../trajectoryUtils";
import { routePreviewSpanS } from "./deviceRoute";
import type { ViewportMotion } from "./motionLayers";
import { deleteKeyTarget } from "./sceneShortcuts";
import type { UiLevel } from "../uiPrefs";
import type { DeleteKeyInput, DeleteTarget } from "./sceneShortcuts";

export type TrajectoryRun = "routes" | "straight" | "other";

export type ViewportOwner =
  | { kind: "scene" }
  // durationS: the preview clock's span (deviceRoute.routePreviewSpanS; a
  // ping-pong route goes there and back).
  | { kind: "preview"; deviceId: string; timeS: number; durationS: number }
  | { kind: "scenario"; frame: number; frames: number; timeS: number; stale: boolean }
  | { kind: "playback"; rxId: string | null; frame: number; frames: number; stale: boolean }
  | {
      kind: "trajectory";
      run: TrajectoryRun;
      ueIds: string[];
      /** Sample ids that are no longer scene devices. */
      missingIds: string[];
      /** Sample ids solved at a fixed position (include_static_rx). */
      staticIds: string[];
      step: number;
      steps: number;
      perReceiver: boolean;
      stale: boolean;
    };

/** What `ownerFrom` reads: the active motion view plus its clock. A clock is
 *  set only while its view is drawn. */
export interface OwnerInput extends ViewportMotion {
  scenarioClock: { frame: number; frames: number; timeS: number; stale: boolean } | null;
  playbackClock: { frame: number; frames: number; stale: boolean } | null;
  trajectoryClock: {
    step: number;
    steps: number;
    perReceiver: boolean;
    stale: boolean;
    /** metadata.ue_ids of the run (absent for a straight start → end run). */
    runUeIds: string[] | null;
    /** metadata.static_rx_ids of the run. */
    staticIds: string[];
  } | null;
  preview: { deviceId: string; timeS: number; durationS: number } | null;
  sceneDeviceIds: string[];
  routedDeviceIds: string[];
}

/** Precedence: scenario, playback, trajectory, route preview, scene. */
export function ownerFrom(input: OwnerInput): ViewportOwner {
  if (input.scenario && input.scenarioClock) return { kind: "scenario", ...input.scenarioClock };
  if (input.playbackClock) return { kind: "playback", rxId: input.playbackRxId, ...input.playbackClock };
  const traj = input.trajectoryClock;
  if (input.trajectoryUeIds && traj) {
    const ueIds = input.trajectoryUeIds;
    const scene = new Set(input.sceneDeviceIds);
    const routed = new Set(input.routedDeviceIds);
    const moving = ueIds.filter((id) => !traj.staticIds.includes(id));
    const run: TrajectoryRun = traj.runUeIds === null
      ? "straight"
      : moving.length > 0 && moving.every((id) => routed.has(id)) ? "routes" : "other";
    return {
      kind: "trajectory",
      run,
      ueIds,
      missingIds: ueIds.filter((id) => !scene.has(id)),
      staticIds: traj.staticIds.filter((id) => ueIds.includes(id)),
      step: traj.step,
      steps: traj.steps,
      perReceiver: traj.perReceiver,
      stale: traj.stale,
    };
  }
  if (input.preview) return { kind: "preview", ...input.preview };
  return { kind: "scene" };
}

export function ownerLabel(o: ViewportOwner): string {
  switch (o.kind) {
    case "scene":
      return "Scene";
    case "preview":
      return "Route preview";
    case "scenario":
      return "Scenario";
    case "playback":
      return "GT vs DT playback";
    case "trajectory":
      return o.run === "routes" ? "RX route playback"
        : o.run === "straight" ? "Straight-line run" : "Trajectory playback";
  }
}

/** Where the owner is controlled (`<tab> › <panel title>`); null for the scene.
 *  Basic hides the UE trajectory and Scenario playback cards, so it names the
 *  Motion tab for both (rename 9); Advanced names the PanelHost titles. */
export function ownerPanel(o: ViewportOwner, level: UiLevel = "advanced"): string | null {
  switch (o.kind) {
    case "scene":
      return null;
    case "preview":
      return "Inspector › Route";
    case "scenario":
      return level === "basic" ? "Results › Motion" : "Results › Scenario playback";
    case "playback":
      return "Results › GT vs DT playback";
    case "trajectory":
      return level === "basic" ? "Results › Motion" : "Results › UE trajectory";
  }
}

function sceneIds(scene: Scene | null): Set<string> {
  return new Set((scene?.devices ?? []).map((d) => d.id));
}

/** Ids the active clock positions: no gizmo, no viewport Delete. */
export function drivenDeviceIds(o: ViewportOwner, scene: Scene | null): Set<string> {
  const ids = sceneIds(scene);
  switch (o.kind) {
    case "scene":
      return new Set();
    case "preview":
      return new Set(ids.has(o.deviceId) ? [o.deviceId] : []);
    case "scenario":
      return ids;
    case "playback":
      return new Set(o.rxId !== null && ids.has(o.rxId) ? [o.rxId] : []);
    case "trajectory":
      return new Set(o.ueIds.filter((id) => ids.has(id)));
  }
}

/** Ids that actually move under the owner: routed receivers and actor riders
 *  in a scenario, the moving samples of a trajectory run, the playback
 *  receiver, the previewed receiver. */
export function movingDeviceIds(o: ViewportOwner, scene: Scene | null): Set<string> {
  if (o.kind !== "scenario") {
    const driven = drivenDeviceIds(o, scene);
    if (o.kind === "trajectory") for (const id of o.staticIds) driven.delete(id);
    return driven;
  }
  const ids = sceneIds(scene);
  const moving = new Set<string>();
  for (const d of scene?.devices ?? []) if (d.kind === "rx" && d.route) moving.add(d.id);
  for (const a of scene?.actors ?? []) {
    if (!a.trajectory || a.trajectory.waypoints.length < 2) continue;
    for (const id of a.attached_device_ids) if (ids.has(id)) moving.add(id);
  }
  return moving;
}

/** The banner's second line for the selected device, or null when the owner
 *  does not drive it. */
export function drivenLine(o: ViewportOwner, id: string, scene: Scene | null): string | null {
  if (movingDeviceIds(o, scene).has(id)) {
    return `${id} moves with the ${ownerLabel(o)}. Back to scene to move or delete it here.`;
  }
  if (drivenDeviceIds(o, scene).has(id)) {
    return `The ${ownerLabel(o)} is showing frame poses. Back to scene to move or delete ${id}.`;
  }
  return null;
}

/** Notice of a viewport Delete refused because the owner draws `target`.
 *  Like drivenLine, it says "moving" only for a device that moves under the
 *  owner; a driven but static device, or an actor, is shown at its frame pose. */
export function deleteRefusedNotice(
  o: ViewportOwner,
  target: { kind: "device" | "actor"; id: string },
  scene: Scene | null,
): string {
  const tail = "or delete it in the scene tree.";
  if (target.kind === "device" && movingDeviceIds(o, scene).has(target.id)) {
    return `${target.id} is moving with the ${ownerLabel(o)}. Back to scene to delete it here, ${tail}`;
  }
  return `The ${ownerLabel(o)} is showing frame poses. Back to scene to delete ${target.id} here, ${tail}`;
}

/**
 * The Delete key with the clock rule: the viewport does not delete a device
 * or actor the owner drives (`motionDriven`: utils/motionLayers
 * selectionHiddenInViewport; a route preview drives its receiver too). When
 * that rule alone stops a delete, `notice` says why and where to delete
 * instead. The scene tree still deletes.
 */
export function viewportDeleteKey(
  input: Omit<DeleteKeyInput, "selectionHiddenInViewport">,
  owner: ViewportOwner,
  motionDriven: boolean,
  scene: Scene | null,
): { target: DeleteTarget; notice: string | null } {
  const driven = motionDriven || (owner.kind === "preview" && input.selectedDeviceId === owner.deviceId);
  const target = deleteKeyTarget({ ...input, selectionHiddenInViewport: driven });
  if (target || !driven) return { target, notice: null };
  const refused = deleteKeyTarget({ ...input, selectionHiddenInViewport: false });
  return { target: null, notice: refused ? deleteRefusedNotice(owner, refused, scene) : null };
}

/** Notice after a pose or route edit of a device the owner was driving. */
export function backToSceneNotice(o: ViewportOwner, id: string): string {
  return `Saved ${id}. Back to the scene: the ${ownerLabel(o)} was moving ${id}.`;
}

// ------------------------------------------------- adapter from store state

/** The store fields the owner reads (AppState satisfies it structurally). */
export interface OwnerState {
  mode: string;
  projectId: string | null;
  showPaths: boolean;
  autoPaths: boolean;
  dragPathPreview: { project: string } | null;
  showScenario: boolean;
  scenario: ScenarioResultSet | null;
  scenarioFrame: number;
  showPlayback: boolean;
  playback: PlaybackResultSet | null;
  playbackFrame: number;
  showTrajectoryRays: boolean;
  trajPlaying: boolean;
  trajFrame: number;
  trajUeFrames: Record<string, number>;
  trajectory: TrajectoryResultSet | null;
  scene: Scene | null;
  routePreview: { deviceId: string; timeS: number } | null;
  sceneEpoch: number;
  resultEpochs: { scenario?: number; trajectory?: number };
}

/** Mirror of communicationRays.communicationRaySource. */
export function motionSourceOf(s: OwnerState): "paths" | "scenario" | "playback" | "trajectory" {
  const dragPreview = s.dragPathPreview && s.dragPathPreview.project === s.projectId && s.autoPaths &&
    s.showPaths && (s.mode === "visual" || s.mode === "results");
  if (dragPreview) return "paths";
  if (s.showScenario && s.scenario?.frames.length) return "scenario";
  if (s.showPlayback && s.playback?.frames.length) return "playback";
  const moving = s.showTrajectoryRays || s.trajPlaying || s.trajFrame > 0 ||
    Object.keys(s.trajUeFrames).length > 0;
  return moving && s.trajectory?.samples.length ? "trajectory" : "paths";
}

/** Mirror of communicationRays.motionViewActive: Results always, Visual
 *  while Paths are shown with Auto update on. */
export function motionActiveOf(s: OwnerState): { scenario: boolean; trajectory: boolean; playback: boolean } {
  const inMotionView = s.mode === "results" || (s.mode === "visual" && s.showPaths && s.autoPaths);
  const source = motionSourceOf(s);
  return {
    scenario: inMotionView && source === "scenario",
    trajectory: inMotionView && source === "trajectory" && s.trajectory !== null,
    playback: inMotionView && source === "playback" && s.playback !== null,
  };
}

function stale(at: number | undefined, sceneEpoch: number): boolean {
  return at !== undefined && at !== sceneEpoch;
}

function stringList(v: unknown): string[] | null {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null;
}

export function ownerInputFromState(s: OwnerState): OwnerInput {
  const active = motionActiveOf(s);
  const devices = s.scene?.devices ?? [];
  const clamp = (i: number, n: number) => Math.max(0, Math.min(n - 1, i));
  let scenarioClock: OwnerInput["scenarioClock"] = null;
  if (active.scenario && s.scenario) {
    const frames = s.scenario.frames.length;
    const frame = clamp(s.scenarioFrame, frames);
    scenarioClock = { frame, frames, timeS: s.scenario.frames[frame]?.time_s ?? 0,
      stale: stale(s.resultEpochs.scenario, s.sceneEpoch) };
  }
  let playbackClock: OwnerInput["playbackClock"] = null;
  if (active.playback && s.playback) {
    const frames = s.playback.frames.length;
    // A playback pack has no scene epoch (it is built from measurements).
    playbackClock = { frame: clamp(s.playbackFrame, frames), frames, stale: false };
  }
  let trajectoryClock: OwnerInput["trajectoryClock"] = null;
  if (active.trajectory && s.trajectory) {
    const steps = trajectorySteps(s.trajectory);
    trajectoryClock = {
      step: clamp(s.trajFrame, steps),
      steps,
      perReceiver: Object.keys(s.trajUeFrames).length > 0,
      stale: stale(s.resultEpochs.trajectory, s.sceneEpoch),
      runUeIds: stringList(s.trajectory.metadata?.ue_ids),
      staticIds: stringList(s.trajectory.metadata?.static_rx_ids) ?? [],
    };
  }
  let preview: OwnerInput["preview"] = null;
  const previewed = s.routePreview && devices.find((d) => d.id === s.routePreview?.deviceId);
  if (s.routePreview && previewed && previewed.route) {
    preview = { deviceId: previewed.id, timeS: s.routePreview.timeS, durationS: routePreviewSpanS(previewed.route) };
  }
  return {
    scenario: active.scenario,
    trajectoryUeIds: active.trajectory ? trajectoryUeIds(s.trajectory) : null,
    playbackRxId: active.playback ? s.playback?.rx_id ?? null : null,
    scenarioClock,
    playbackClock,
    trajectoryClock,
    preview,
    sceneDeviceIds: devices.map((d) => d.id),
    routedDeviceIds: devices.filter((d) => d.kind === "rx" && d.route).map((d) => d.id),
  };
}

export function ownerFromState(s: OwnerState): ViewportOwner {
  return ownerFrom(ownerInputFromState(s));
}
