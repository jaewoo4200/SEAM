/**
 * Texts that name a card or a tab, per level (UI overhaul, blueprint section
 * 0). Basic hides the UE trajectory and Scenario playback cards, so its texts
 * name the Motion tab; Advanced keeps the v0.1.19 text or the listed rename.
 * Pure.
 */
import type { UiLevel } from "../uiPrefs";
import { TRAJECTORY_DEFAULT_POINTS } from "./motionCard";

/** The Motion card's timing line for a receivers-only (trajectory) run. */
export function motionTimingLine(level: UiLevel): string {
  return level === "basic"
    ? `${TRAJECTORY_DEFAULT_POINTS} points along each route (more options: Advanced).`
    : `${TRAJECTORY_DEFAULT_POINTS} points along each route (change it in the UE trajectory card).`;
}
