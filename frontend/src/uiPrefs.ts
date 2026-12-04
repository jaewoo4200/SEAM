/**
 * Per-viewer view preferences of the UI overhaul (blueprint 1.1): the
 * interface level (Basic / Advanced), the selected Results tab and the
 * first-run checklist state. They live in localStorage only, never in the
 * scene, the project or a request (P4).
 *
 * "Decide once": the store calls `loadUiPrefs()` at module evaluation, before
 * App renders and before `usePanelSize` writes `stw.panelWidths`. A browser
 * that already holds any `stw.*` / `seam.*` key has used SEAM Studio before
 * and is decided Advanced (the v0.1.19 screen); only a fresh profile starts
 * Basic. The decision is written at once, so it never flips on a later load.
 */

export type UiLevel = "basic" | "advanced";
export type ResultsTab = "links" | "coverage" | "motion" | "sensing" | "data" | "all";

/** Steps of the first-run checklist (stage 4 gives them titles and hints). */
export type FirstRunStepId = "select" | "material" | "paths" | "radio" | "channel" | "motion" | "import";
export const FIRST_RUN_STEP_IDS: readonly FirstRunStepId[] = [
  "select",
  "material",
  "paths",
  "radio",
  "channel",
  "motion",
  "import",
];

export interface FirstRunState {
  v: 1;
  dismissed: boolean;
  collapsed: boolean;
  done: FirstRunStepId[];
}

export const UI_LEVEL_KEY = "stw.uiLevel.v1";
export const RESULTS_TAB_KEY = "stw.resultsTab.v1";
export const FIRST_RUN_KEY = "stw.firstRun.v1";

/** Every Results tab in strip order ("all" last). */
export const RESULTS_TABS: readonly ResultsTab[] = ["links", "coverage", "motion", "sensing", "data", "all"];

/** Key prefixes that mark a browser which has opened SEAM Studio before. */
const KNOWN_PREFIXES = ["stw.", "seam."] as const;

/** Minimal storage surface (tests pass a fake). */
export interface PrefStorage {
  readonly length: number;
  key(i: number): string | null;
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

/** The tabs a level offers, in strip order: Basic has no Sensing tab. */
export function tabsForLevel(level: UiLevel): ResultsTab[] {
  return level === "basic" ? RESULTS_TABS.filter((t) => t !== "sensing") : [...RESULTS_TABS];
}

function isUiLevel(v: unknown): v is UiLevel {
  return v === "basic" || v === "advanced";
}

function isResultsTab(v: unknown): v is ResultsTab {
  return typeof v === "string" && (RESULTS_TABS as readonly string[]).includes(v);
}

/** True only when the storage is readable, holds no key starting with "stw."
 *  or "seam.", and the browser is not automated. A null or throwing storage
 *  is NOT fresh (no evidence of a beginner; the v0.1.19 screen is the safe
 *  default, and a Basic decision could never persist).
 *  `automated` = navigator.webdriver === true (puppeteer, figure and
 *  verification scripts). Must be called BEFORE any key of this module is
 *  written. */
export function isFreshProfile(storage: PrefStorage | null, automated: boolean): boolean {
  if (automated || !storage) return false;
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k !== null && KNOWN_PREFIXES.some((p) => k.startsWith(p))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Stored "basic"/"advanced" wins; otherwise fresh -> "basic", else "advanced". */
export function decideUiLevel(stored: string | null, fresh: boolean): UiLevel {
  if (isUiLevel(stored)) return stored;
  return fresh ? "basic" : "advanced";
}

/** Stored tab wins when valid and allowed for the level (tabsForLevel);
 *  otherwise "all" for advanced, "links" for basic. */
export function initialResultsTab(level: UiLevel, stored: string | null): ResultsTab {
  if (isResultsTab(stored) && tabsForLevel(level).includes(stored)) return stored;
  return level === "advanced" ? "all" : "links";
}

function defaultFirstRun(fresh: boolean): FirstRunState {
  return { v: 1, dismissed: !fresh, collapsed: false, done: [] };
}

/** Stored JSON wins when it parses to a valid FirstRunState (unknown step ids
 *  dropped); otherwise fresh -> {v:1, dismissed:false, collapsed:false, done:[]},
 *  else -> {v:1, dismissed:true, collapsed:false, done:[]}. */
export function decideFirstRun(stored: string | null, fresh: boolean): FirstRunState {
  if (stored === null) return defaultFirstRun(fresh);
  let raw: unknown;
  try {
    raw = JSON.parse(stored);
  } catch {
    return defaultFirstRun(fresh);
  }
  if (typeof raw !== "object" || raw === null) return defaultFirstRun(fresh);
  const r = raw as Record<string, unknown>;
  if (r.v !== 1 || typeof r.dismissed !== "boolean" || typeof r.collapsed !== "boolean" || !Array.isArray(r.done)) {
    return defaultFirstRun(fresh);
  }
  const known = r.done.filter((id): id is FirstRunStepId =>
    (FIRST_RUN_STEP_IDS as readonly unknown[]).includes(id),
  );
  return { v: 1, dismissed: r.dismissed, collapsed: r.collapsed, done: Array.from(new Set(known)) };
}

/** window.localStorage, or null when there is none or touching it throws. */
function browserStorage(): PrefStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function browserAutomated(): boolean {
  return typeof navigator !== "undefined" && navigator.webdriver === true;
}

function readKey(storage: PrefStorage | null, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function writeKey(storage: PrefStorage | null, key: string, value: string): void {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    /* Optional preference: a blocked storage keeps the in-memory decision. */
  }
}

/** Reads storage once and returns the decisions; writes UI_LEVEL_KEY and
 *  FIRST_RUN_KEY when they were absent (the "decide once" write). Never
 *  throws. `fresh` is returned for the project-order rule of stage 5. */
export function loadUiPrefs(
  storage: PrefStorage | null = browserStorage(),
  automated: boolean = browserAutomated(),
): { uiLevel: UiLevel; resultsTab: ResultsTab; firstRun: FirstRunState; fresh: boolean } {
  const fresh = isFreshProfile(storage, automated);
  const storedLevel = readKey(storage, UI_LEVEL_KEY);
  const storedFirstRun = readKey(storage, FIRST_RUN_KEY);
  const uiLevel = decideUiLevel(storedLevel, fresh);
  const resultsTab = initialResultsTab(uiLevel, readKey(storage, RESULTS_TAB_KEY));
  const firstRun = decideFirstRun(storedFirstRun, fresh);
  if (!isUiLevel(storedLevel)) writeKey(storage, UI_LEVEL_KEY, uiLevel);
  if (storedFirstRun === null) writeKey(storage, FIRST_RUN_KEY, JSON.stringify(firstRun));
  return { uiLevel, resultsTab, firstRun, fresh };
}

/** Persist the level (swallows storage errors). */
export function saveUiLevel(level: UiLevel): void {
  writeKey(browserStorage(), UI_LEVEL_KEY, level);
}

/** Persist the Results tab (swallows storage errors). */
export function saveResultsTab(tab: ResultsTab): void {
  writeKey(browserStorage(), RESULTS_TAB_KEY, tab);
}

/** Persist the checklist state (swallows storage errors). */
export function saveFirstRun(s: FirstRunState): void {
  writeKey(browserStorage(), FIRST_RUN_KEY, JSON.stringify(s));
}
