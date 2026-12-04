/**
 * What the Basic-only "Next steps" card says (UI overhaul). Pure.
 *
 * The card is visible when a project is open, it was not closed for that
 * project this session, and either the scene has no TX or no RX, or the card
 * was already shown for this project this session and no newer path result
 * exists than the one it was shown with (so it stays up after +TX / +RX until
 * the first solve, also when an older result of the project is still loaded).
 */

import type { PathResultSet, Scene } from "../types/api";
import { SIMULATE_PATHS_LABEL } from "./solveActionLabels";

/** Session-only card state (store `nextStepsFor` / `nextStepsClosed`). */
export interface NextStepsSession {
  projectId: string | null;
  /** Project the card was shown for this session. */
  shownFor: string | null;
  /** Project whose card the user closed this session. */
  closed: string | null;
  /** The path result loaded while the card last showed with a TX or an RX
   *  missing (an older solve); it does not close the card. */
  shownWith?: PathResultSet | null;
}

export type NextStepRowId = "materials" | "tx" | "rx" | "simulate";

export interface NextStepRow {
  id: NextStepRowId;
  text: string;
  button: string;
  title?: string;
}

export interface NextStepsView {
  lead: string;
  rows: NextStepRow[];
  /** Both a TX and an RX exist (the component also disables it while busy). */
  canSimulate: boolean;
}

export const NEXT_STEPS_TITLE = "Next steps";

function lead(hasTx: boolean, hasRx: boolean): string {
  if (!hasTx && !hasRx) return "This scene has no transmitter and no receiver yet.";
  if (!hasTx) return "This scene has no transmitter yet.";
  if (!hasRx) return "This scene has no receiver yet.";
  return "Ready for a first run.";
}

export function nextStepsView(
  scene: Scene | null,
  pathResults: PathResultSet | null,
  session: NextStepsSession,
): NextStepsView | null {
  const pid = session.projectId;
  if (!pid || !scene || session.closed === pid) return null;
  const hasTx = scene.devices.some((d) => d.kind === "tx");
  const hasRx = scene.devices.some((d) => d.kind === "rx");
  const missing = !hasTx || !hasRx;
  const noNewerResult = pathResults === null || pathResults === session.shownWith;
  if (!missing && !(session.shownFor === pid && noNewerResult)) return null;

  const rows: NextStepRow[] = [];
  if (scene.prims.some((p) => p.type === "mesh_primitive" && !p.rf?.material_id)) {
    rows.push({
      id: "materials",
      text: "Some geometry has no RF material: rays pass through it (Sionna).",
      button: "Open RF Materials",
    });
  }
  if (!hasTx) rows.push({ id: "tx", text: "Add a transmitter.", button: "+TX", title: "Add transmitter" });
  if (!hasRx) rows.push({ id: "rx", text: "Add a receiver.", button: "+RX", title: "Add receiver" });
  rows.push({
    id: "simulate",
    text: "Then run a first solve.",
    button: SIMULATE_PATHS_LABEL,
    ...(missing && { title: "Add a TX and an RX first" }),
  });
  return { lead: lead(hasTx, hasRx), rows, canSimulate: !missing };
}

/** The row whose button takes focus after `id`'s button removes its row:
 *  the next TX/RX row, else Simulate paths. */
export function focusAfterRow(rows: readonly NextStepRow[], id: NextStepRowId): NextStepRowId {
  const after = rows.slice(rows.findIndex((r) => r.id === id) + 1);
  return after.find((r) => r.id === "rx" || r.id === "simulate")?.id ?? "simulate";
}
