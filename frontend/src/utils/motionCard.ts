/**
 * Request helpers shared by the Scenario playback card and the Motion card
 * (UI overhaul stage 6). Pure: no store (type-only import), no DOM, so node
 * tests pin the bodies both cards send.
 */
import type { AppState } from "../store/appStore";
import type { Scene, ScenarioResultSet, SensingTrackOptions } from "../types/api";
import { clampNum } from "./clampNum";
import { scenarioReceiverMotionBody } from "./motionPanels";

/** The arguments of the store's simulateScenario (type-only: no cycle). */
export type ScenarioArgs = Parameters<AppState["simulateScenario"]>[0];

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
