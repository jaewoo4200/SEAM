/**
 * The task tabs of the Results column (blueprint 1.4): labels, which tab a
 * solve selects, the home tab of every dock card, and the strip's arrow keys.
 * Pure: no store, no storage. The tab list and the per-level filter live in
 * uiPrefs.ts (the store needs them at load) and are re-exported here.
 */

import { RESULTS_TABS, tabsForLevel } from "./uiPrefs";
import type { ResultsTab, UiLevel } from "./uiPrefs";
import type { PanelId } from "./panelLayout";

export { RESULTS_TABS, tabsForLevel };
export type { ResultsTab };

/** A tab other than "All". */
export type TaskTab = Exclude<ResultsTab, "all">;

export const TAB_LABEL: Record<ResultsTab, string> = {
  links: "Links",
  coverage: "Coverage",
  motion: "Motion",
  sensing: "Sensing",
  data: "Data",
  all: "All",
};

export const TAB_TITLE: Record<ResultsTab, string> = {
  links: "Paths, beamforming, channel analysis and metrics of TX → RX links",
  coverage: "Radio maps: cell map, mesh map and comparisons",
  motion: "Moving receivers and actors along their routes and trajectories",
  sensing: "Sensing, ISAC trade-off, sensing coverage and detector curves",
  data: "ML datasets, exports, run history and A/B compare",
  all: "Every Results section in one column",
};

/** Result kinds whose solve selects a tab. */
export type ResultKindForTab =
  | "paths"
  | "channel"
  | "beamforming"
  | "radio_map"
  | "mesh_radio_map"
  | "trajectory"
  | "scenario"
  | "playback"
  | "sensing"
  | "isac"
  | "sensing_coverage";

export const KIND_TAB: Record<ResultKindForTab, TaskTab> = {
  paths: "links",
  channel: "links",
  beamforming: "links",
  radio_map: "coverage",
  mesh_radio_map: "coverage",
  trajectory: "motion",
  scenario: "motion",
  playback: "motion",
  sensing: "sensing",
  isac: "sensing",
  sensing_coverage: "sensing",
};

/** The tab that shows `target`: All stays All (the user chose every section),
 *  a tab the level does not offer leaves the current tab. */
export function tabForTarget(target: TaskTab, current: ResultsTab, level: UiLevel): ResultsTab {
  if (current === "all") return "all";
  return tabsForLevel(level).includes(target) ? target : current;
}

/** The tab after a user-started solve of `kind`. A result whose home tab the
 *  level does not offer (a sensing result in Basic) selects All from any tab,
 *  so its card is shown (blueprint 8.2 D1). Otherwise All and Data stay (A/B
 *  compare and Run history read every solve, so the pin A -> re-solve -> B
 *  loop stays put), and any other tab moves to the kind's tab. */
export function tabAfterSolve(kind: ResultKindForTab, current: ResultsTab, level: UiLevel): ResultsTab {
  if (!tabsForLevel(level).includes(KIND_TAB[kind])) return "all";
  if (current === "data") return "data";
  return tabForTarget(KIND_TAB[kind], current, level);
}

/** The tab a right-docked card shows on (its home); floats and left docks
 *  ignore tabs. */
export const PANEL_HOME_TAB: Record<PanelId, TaskTab> = {
  metrics: "links",
  channel: "links",
  trajectory: "motion",
  scenario: "motion",
  mlDataset: "data",
};

export function isPanelId(id: string): id is PanelId {
  return Object.prototype.hasOwnProperty.call(PANEL_HOME_TAB, id);
}

/** Docking a card right selects its home tab (unless on All), so docking never
 *  hides the card it moved. An unknown id keeps the tab. */
export function tabForDockedCard(id: string, current: ResultsTab, level: UiLevel): ResultsTab {
  return isPanelId(id) ? tabForTarget(PANEL_HOME_TAB[id], current, level) : current;
}

/** Viewport owners whose controls live in Results (ViewportOwnerBanner's
 *  "Open Results"). */
export type OwnerKindForTab = "scenario" | "trajectory" | "playback" | "preview";

export const OWNER_KIND_TAB: Record<OwnerKindForTab, TaskTab> = {
  scenario: "motion",
  trajectory: "motion",
  playback: "motion",
  preview: "motion",
};

/** The tab "Open Results" selects for a viewport owner: its tab, or All when
 *  the user is on All. Unlike a solve it leaves Data, because the user asked
 *  to see the owner's controls. */
export function tabForOwner(kind: OwnerKindForTab, current: ResultsTab, level: UiLevel): ResultsTab {
  return tabForTarget(OWNER_KIND_TAB[kind], current, level);
}

/** Arrow / Home / End navigation over the visible tabs (wrapping); null for
 *  any other key. */
export function tabForKey(tabs: readonly ResultsTab[], current: ResultsTab, key: string): ResultsTab | null {
  if (tabs.length === 0) return null;
  const i = tabs.indexOf(current);
  switch (key) {
    case "ArrowRight":
      return tabs[(i + 1) % tabs.length];
    case "ArrowLeft":
      return tabs[i <= 0 ? tabs.length - 1 : i - 1];
    case "Home":
      return tabs[0];
    case "End":
      return tabs[tabs.length - 1];
    default:
      return null;
  }
}
