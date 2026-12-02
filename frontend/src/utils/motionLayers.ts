/**
 * Which motion view (UE trajectory, scenario, playback) the viewport shows,
 * and what an undo / redo does to it. DOM- and store-free so node tests can
 * pin it; appStore re-exports `motionLayers`.
 */
import type { SceneChangeSummary } from "../types/api";

export type MotionSource = "static" | "trajectory" | "scenario" | "playback";

/** State patch that shows one motion view (or none: "static"). */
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
 * Every step replaces the scene, so preview poses and the rays traced for
 * them (`visualPosePaths`, a drag preview) belong to a scene that is gone.
 * A step that adds, removes or changes a device or actor also leaves the
 * motion views, as a viewport move does: a trajectory or playback view hides
 * the authored markers of its routed receivers and a scenario view draws
 * actors at frame poses, so a device or actor the step restored or moved
 * would otherwise not be shown where it now is. `refreshPaths` asks for an
 * Auto update of the rays (it runs only when Auto update is on).
 */
export function historyStepMotion(change: SceneChangeSummary) {
  const moved = entitiesChanged(change);
  return {
    patch: {
      visualPosePaths: null,
      dragPathPreview: null,
      ...(moved ? motionLayers("static") : {}),
    } as { visualPosePaths: null; dragPathPreview: null } & Partial<ReturnType<typeof motionLayers>>,
    refreshPaths: moved,
  };
}
