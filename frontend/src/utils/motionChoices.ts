/** The Motion card's local choices (unticked rows, Num frames, an edited dt)
 *  across an unmount.
 *
 * App renders the card only in `case "results"`, so leaving Results for
 * another mode tab unmounts it. As with sectionOpenMemory, this module-level
 * map keeps the choices per project for the session; a reload starts again
 * from the defaults (nothing is persisted, nothing reaches a request until
 * the user presses Simulate).
 */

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

/** Forget every project's choices (tests). */
export function forgetMotionChoices(): void {
  byProject.clear();
}
