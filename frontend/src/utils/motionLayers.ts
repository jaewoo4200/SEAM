/**
 * Which motion view (UE trajectory, scenario, playback) the viewport shows,
 * and what an undo / redo does to it. DOM- and store-free so node tests can
 * pin it; appStore re-exports `motionLayers`.
 */
import type { SceneChangeSummary } from "../types/api";

export type MotionSource = "static" | "trajectory" | "scenario" | "playback";

/** State patch that shows one motion view (or none: "static"). Showing a
 *  clock view also ends the route preview (one owner at a time): a paused
 *  preview left behind would otherwise count as running, and its next start
 *  for the same receiver would not leave the clock view. */
export function motionLayers(source: MotionSource) {
  const trajectory = source === "trajectory";
  const scenario = source === "scenario";
  const playback = source === "playback";
  return {
    showTrajectoryRays: trajectory,
    showScenario: scenario,
    showPlayback: playback,
    ...(!trajectory && { trajPlaying: false, trajFrame: 0, trajUeFrames: {} }),
    ...(!scenario && { scenarioPlaying: false }),
    ...(!playback && { playbackPlaying: false }),
    ...(source !== "static" && { routePreview: null }),
  };
}

function entitiesChanged(change: SceneChangeSummary): boolean {
  return [change.devices, change.actors].some(
    (c) => c.added_count + c.removed_count + c.changed_count > 0,
  );
}

/**
 * The motion part of applying an undo / redo step.
 *
 * Every step replaces the scene, so a drag preview belongs to a scene that
 * is gone. A step that adds, removes or changes a device or actor also drops
 * the rays traced for the previous poses (`visualPosePaths`) and leaves the
 * motion views, as a viewport move does: a trajectory or playback view hides
 * the authored markers of its routed receivers and a scenario view draws
 * actors at frame poses, so a device or actor the step restored or moved
 * would otherwise not be shown where it now is. `refreshPaths` asks for an
 * Auto update of the rays (it runs only when Auto update is on). Any other
 * step (prims, configs, fields) keeps the pose rays and the motion view, as
 * the forward edit did: no poses changed and nothing would retrace them.
 * (The motion view draws the clock-driven devices at clock poses, with no
 * gizmo and no viewport Delete.)
 */
export function historyStepMotion(change: SceneChangeSummary) {
  return sceneChangeMotion(entitiesChanged(change));
}

/**
 * The motion part of deleting devices or actors (scene tree, Delete key,
 * Clear): the same as an undo that removes them. The motion views draw
 * their receivers and actors at clock poses from the result, so they would
 * keep posing the deleted ones; pose rays may run from or to them.
 */
export function deletionMotion() {
  return sceneChangeMotion(true);
}

function sceneChangeMotion(moved: boolean) {
  return {
    patch: {
      dragPathPreview: null,
      ...(moved ? { visualPosePaths: null, ...motionLayers("static") } : {}),
    } as { dragPathPreview: null; visualPosePaths?: null } & Partial<ReturnType<typeof motionLayers>>,
    refreshPaths: moved,
  };
}

/** Which devices the active motion view positions by its clock (the motion
 *  view draws these at clock poses; no gizmo, no viewport Delete).
 *  communicationRays.viewportMotion reads it from the store. */
export interface ViewportMotion {
  /** Scenario view: frame poses replace every device and actor marker. */
  scenario: boolean;
  /** UE trajectory view: the receivers of its samples. */
  trajectoryUeIds: string[] | null;
  /** Playback view: its receiver. */
  playbackRxId: string | null;
}

/** True when the active clock positions the selected device or actor: the
 *  motion view draws it at its clock pose, with no gizmo and no viewport
 *  Delete. The scene tree still shows the selection and can delete it.
 *  (The name predates single markers: the device used to be hidden.) */
export function selectionHiddenInViewport(
  view: ViewportMotion,
  selection: { selectedDeviceId: string | null; selectedActorId: string | null },
): boolean {
  const { selectedDeviceId: device, selectedActorId: actor } = selection;
  if (view.scenario) return device !== null || actor !== null;
  if (device === null) return false;
  return (view.trajectoryUeIds?.includes(device) ?? false) || view.playbackRxId === device;
}

/** New name of `selectionHiddenInViewport` (same function): the selection
 *  is drawn, but a clock drives it. */
export const selectionDrivenByClock = selectionHiddenInViewport;
