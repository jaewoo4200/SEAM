/** The Motion card's local choices (unticked rows, Num frames, an edited dt)
 *  across an unmount.
 *
 * App renders the card only in `case "results"`, so leaving Results for
 * another mode tab unmounts it. As with sectionOpenMemory, this module-level
 * map keeps the choices per project for the session; a reload starts again
 * from the defaults (nothing is persisted, nothing reaches a request until
 * the user presses Simulate).
 */

import type { Scene } from "../types/api";

export interface MotionChoices {
  readonly unchecked: ReadonlySet<string>;
  readonly numFrames: number;
  /** null until the user edits dt (then dt follows the longest pass). */
  readonly dtEdited: number | null;
}

const byProject = new Map<string, MotionChoices>();

/** The choices last made on `projectId`'s Motion card in this session. */
export function rememberedMotionChoices(projectId: string | null): MotionChoices | undefined {
  return projectId ? byProject.get(projectId) : undefined;
}

/** Record the card's choices for `projectId`. */
export function rememberMotionChoices(projectId: string | null, choices: MotionChoices): void {
  if (projectId) byProject.set(projectId, choices);
}

/** `choices` without the unticked ids that are not in `presentIds` (the
 *  scene's device and actor ids); the same object when nothing drops. A
 *  device or actor added later under a deleted id then starts ticked, as
 *  every new row does. Pure. */
export function pruneMotionChoices(choices: MotionChoices, presentIds: ReadonlySet<string> | null): MotionChoices {
  if (presentIds === null) return choices;
  const kept = [...choices.unchecked].filter((id) => presentIds.has(id));
  if (kept.length === choices.unchecked.size) return choices;
  return { ...choices, unchecked: new Set(kept) };
}

/** The ids of the scene's devices and actors; null without a scene (then
 *  nothing is pruned: a project that is still opening keeps its choices). */
export function sceneEntityIds(scene: Scene | null): ReadonlySet<string> | null {
  if (!scene) return null;
  return new Set([...scene.devices.map((d) => d.id), ...scene.actors.map((a) => a.id)]);
}

/** Drop from `projectId`'s remembered choices the ids that left its scene
 *  (the store calls it after a device or actor is removed). */
export function forgetRemovedMotionRows(projectId: string | null, presentIds: ReadonlySet<string> | null): void {
  const saved = rememberedMotionChoices(projectId);
  if (projectId && saved) byProject.set(projectId, pruneMotionChoices(saved, presentIds));
}

/** Forget every project's choices (tests). */
export function forgetMotionChoices(): void {
  byProject.clear();
}
