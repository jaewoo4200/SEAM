/**
 * Which project the first load opens (UI overhaul stage 5). Pure.
 *
 * - The remembered project (`stw.lastProject.v1`) wins whenever it is listed.
 * - A fresh profile (uiPrefs `isFreshProfile`) then prefers the Starter, the
 *   scene of the "First 10 minutes" guide, then the Sample Demo.
 * - An existing profile (also an automated or storage-blocked browser) keeps
 *   the v0.1.19 order: the Sample Demo, then the first project.
 */

export const STARTER_PROJECT_ID = "starter";
export const SAMPLE_DEMO_PROJECT_ID = "sample_demo";

export function preferredProjectId(
  projects: readonly { project_id: string }[],
  lastId: string | null,
  fresh: boolean,
): string | null {
  const has = (id: string) => projects.some((p) => p.project_id === id);
  if (lastId && has(lastId)) return lastId;
  if (fresh && has(STARTER_PROJECT_ID)) return STARTER_PROJECT_ID;
  if (has(SAMPLE_DEMO_PROJECT_ID)) return SAMPLE_DEMO_PROJECT_ID;
  return projects[0]?.project_id ?? null;
}
