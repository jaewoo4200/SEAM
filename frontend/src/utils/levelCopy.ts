/**
 * Texts that name a card or a tab, per level (UI overhaul, blueprint section
 * 0). Basic hides the UE trajectory and Scenario playback cards, so its texts
 * name the Motion tab; Advanced keeps the v0.1.19 text or the listed rename.
 * Pure.
 */
import type { UiLevel } from "../uiPrefs";
import { TRAJECTORY_DEFAULT_POINTS } from "./motionCard";

/** Under the actor inspector's "Simulate paths along trajectory" (rename 1):
 *  the run is a trajectory, so it plays in the UE trajectory card (the
 *  v0.1.19 text named Scenario playback); Basic names the Motion tab. */
export function actorFlightHint(level: UiLevel): string {
  return level === "basic" ? "Animates in Results › Motion." : "Animates in Results › UE trajectory.";
}

/** The Metrics dashboard's empty trajectory figure (rename 2). */
export function metricsTrajectoryHint(level: UiLevel): string {
  const where = level === "basic" ? "Results › Motion" : "UE trajectory card";
  return `Simulate a trajectory (${where}) to plot RSS / SNR / delay spread over time.`;
}

/** The Exports empty hint (rename 11, stage 2): Basic leaves out the Sensing
 *  dataset action until the Actions ▾ line is revealed. */
export function exportsEmptyHint(sensingActionShown: boolean): string {
  return sensingActionShown
    ? "Run Export RFData, Channel dataset (.npz) or Sensing dataset (.npz) from Actions ▾; the exported files are listed here."
    : "Run Export RFData or Channel dataset (.npz) from Actions ▾; the exported files are listed here.";
}

/** The Motion card's timing line for a receivers-only (trajectory) run. */
export function motionTimingLine(level: UiLevel): string {
  return level === "basic"
    ? `${TRAJECTORY_DEFAULT_POINTS} points along each route (more options: Advanced).`
    : `${TRAJECTORY_DEFAULT_POINTS} points along each route (change it in the UE trajectory card).`;
}
