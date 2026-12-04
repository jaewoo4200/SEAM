/**
 * The seven steps of the "Getting started" checklist (UI overhaul stage 4).
 * Titles are also the `###` headings of the "First 10 minutes" guide, in the
 * same order and words (firstRunGuide.test.ts). Pure: no store, no DOM.
 *
 * A step is done once it is latched into `firstRun.done`: the store latches
 * `liveTicks` on every state change, and the event steps (material, motion,
 * import) are noted by the store actions that complete them.
 */

import type { FirstRunStepId, ResultsTab, UiLevel } from "./uiPrefs";
import type { AppState, Mode } from "./store/appStore";
import type { PanelId } from "./panelLayout";
import { tabForTarget } from "./resultsTabs";
import type { TaskTab } from "./resultsTabs";
import { routedReceivers } from "./utils/motionPanels";
import type { Scene } from "./types/api";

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
 *  material, motion and import never appear here). A result for which
 *  `isRestored` is true (loaded from disk when a project opened, or by Run
 *  history Load) ticks nothing: only a solve that finishes in this browser
 *  ticks paths, radio and channel (blueprint 8.2 D3). */
export function liveTicks(
  s: LiveTickState,
  isRestored: (result: object) => boolean = () => false,
): FirstRunStepId[] {
  const out: FirstRunStepId[] = [];
  const solved = (r: object | null) => r !== null && !isRestored(r);
  if (s.selection.length > 0 || s.selectedDeviceId || s.selectedActorId) out.push("select");
  if (solved(s.pathResults)) out.push("paths");
  if (solved(s.radioMap)) out.push("radio");
  if (solved(s.channelResult)) out.push("channel");
  return out;
}

/** Whether a scenario run on `scene` moves a receiver, which ticks the
 *  motion step: a receiver with its own route, or one attached to an actor
 *  with a trajectory (a scenario moves attached devices with their actor).
 *  Moving only the car, or a car that carries only a TX, does not count. */
export function scenarioMovesReceiver(scene: Scene | null): boolean {
  if (!scene) return false;
  if (routedReceivers(scene).length > 0) return true;
  const receivers = new Set(scene.devices.filter((d) => d.kind === "rx").map((d) => d.id));
  return scene.actors.some((a) => a.trajectory !== null && a.attached_device_ids.some((id) => receivers.has(id)));
}

/** A second target for when the first is not on screen: the Motion card
 *  (stage 6) may not exist, so the motion step falls back to the Scenario
 *  playback card, expanded. */
export interface ShowMeFallback {
  target: string;
  expandPanel?: PanelId;
}

/** What Show me does for a step (applied by utils/showMe.ts): switch mode
 *  and tab, expand a dock card, open a section, open the import popover,
 *  then scroll to and focus the first visible `[data-seam-target=target]`.
 *  No mode means the mode stays (the import popover lives in the toolbar). */
export interface ShowMePlan {
  mode?: Mode;
  tab?: ResultsTab;
  openSection?: string;
  expandPanel?: PanelId;
  importOpen?: true;
  target: string;
  fallback?: ShowMeFallback;
}

/** The tab Show me selects: never off All, and only a tab the level offers
 *  (else the current tab). Unlike a solve, it does leave Data. */
export function planTab(current: ResultsTab, target: TaskTab, level: UiLevel): ResultsTab {
  return tabForTarget(target, current, level);
}

/** Show me for step `id`. `anyRoutedRx`: some receiver of the scene has a
 *  route (the motion step then points at the Motion card itself, otherwise
 *  at its route row). */
export function showMePlan(
  id: FirstRunStepId,
  level: UiLevel,
  currentTab: ResultsTab,
  anyRoutedRx: boolean,
): ShowMePlan {
  switch (id) {
    case "select":
      return { mode: "visual", target: "viewer" };
    case "material":
      return { mode: "rf", target: "rf:library" };
    case "paths":
      return {
        mode: "results",
        tab: planTab(currentTab, "links", level),
        openSection: "solver:Paths",
        target: "solver:Paths",
      };
    case "radio":
      return {
        mode: "results",
        tab: planTab(currentTab, "coverage", level),
        openSection: "solver:Radio map",
        target: "solver:Radio map",
      };
    case "channel":
      return {
        mode: "results",
        tab: planTab(currentTab, "links", level),
        expandPanel: "channel",
        openSection: "channel:Channel analysis",
        target: "channel:Channel analysis",
      };
    case "motion":
      // Advanced + All never shows the Motion card (P1): the classic
      // Scenario playback card is where a scenario runs there.
      if (level === "advanced" && currentTab === "all") {
        return { mode: "results", tab: "all", expandPanel: "scenario", target: "dock:scenario" };
      }
      return {
        mode: "results",
        tab: planTab(currentTab, "motion", level),
        target: anyRoutedRx ? "motion-card" : "motion-card:route",
        fallback: { target: "dock:scenario", expandPanel: "scenario" },
      };
    case "import":
      return { importOpen: true, target: "toolbar:import" };
  }
}
