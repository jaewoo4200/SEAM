/**
 * The seven steps of the "Getting started" checklist (UI overhaul stage 4).
 * Titles are also the `###` headings of the "First 10 minutes" guide, in the
 * same order and words (firstRunGuide.test.ts). Pure: no store, no DOM.
 *
 * A step is done once it is latched into `firstRun.done`: the store latches
 * `liveTicks` on every state change, and the event steps (material, motion,
 * import) are noted by the store actions that complete them.
 */

import type { FirstRunStepId } from "./uiPrefs";
import type { AppState } from "./store/appStore";

export type { FirstRunStepId };

export interface FirstRunStep {
  id: FirstRunStepId;
  title: string;
  /** One line shown under the first undone step only. */
  hint: string;
}

export const FIRST_RUN_STEPS: readonly FirstRunStep[] = [
  {
    id: "select",
    title: "Look around and select an object",
    hint: "Drag to orbit, scroll to zoom, click a building or a device.",
  },
  {
    id: "material",
    title: "Assign an RF material",
    hint: "Click a surface, pick a material row, press Assign to selection.",
  },
  { id: "paths", title: "Simulate paths", hint: "Press Simulate paths in the toolbar." },
  { id: "radio", title: "Simulate radio map", hint: "Press Simulate radio map in the Coverage tab." },
  { id: "channel", title: "Analyze a link", hint: "Press Analyze in Channel analysis." },
  {
    id: "motion",
    title: "Make the receiver move",
    hint: "Draw a route for the receiver, then Simulate scenario.",
  },
  {
    id: "import",
    title: "Import your own scene",
    hint: "Import an OpenStreetMap area or a Mitsuba XML file.",
  },
];

export type LiveTickState = Pick<
  AppState,
  "selection" | "selectedDeviceId" | "selectedActorId" | "pathResults" | "radioMap" | "channelResult"
>;

/** Steps that the current store state shows as done (the event-only steps
 *  material, motion and import never appear here). */
export function liveTicks(s: LiveTickState): FirstRunStepId[] {
  const out: FirstRunStepId[] = [];
  if (s.selection.length > 0 || s.selectedDeviceId || s.selectedActorId) out.push("select");
  if (s.pathResults !== null) out.push("paths");
  if (s.radioMap !== null) out.push("radio");
  if (s.channelResult !== null) out.push("channel");
  return out;
}
