/**
 * The single table of what Basic hides (blueprint 1.2): one entry per group,
 * with the noun and the names its "N advanced options" line shows and the
 * gate parts written at the call sites (`<Advanced group=… part={n}>`).
 * A line and the hidden-settings chip use the same name for a knob.
 */

import type { ResultsTab } from "./uiPrefs";

export type AdvancedGroupId =
  | "solver:global"
  | "solver:paths"
  | "solver:radiomap"
  | "solver:live"
  | "results:research"
  | "results:exports"
  | "channel:live"
  | "channel:advanced"
  | "scenario:sensing"
  | "toolbar:actions"
  | "motion:classic"
  | "metrics:exports";

export type Noun = "option" | "section" | "card" | "action";

export interface AdvancedGroup {
  noun: Noun;
  /** Every name in display order. A call site passes a filtered list when a
   *  name's control would not render (Engine, GT vs DT playback). */
  names: string[];
  /** Gate parts (1-based) written at the call sites; [] when the group hides
   *  by filtering (Actions menu) or by the dock card (Motion). */
  parts: number[];
}

/** The mechanism checkboxes of Paths and Radio map, in panel order. */
const MECHANISM_NAMES = [
  "Line of sight",
  "Specular reflection",
  "Diffuse reflection",
  "Refraction",
  "Diffraction",
  "Edge diffraction",
  "Lit-region diffraction",
];

export const ADVANCED_GROUPS: Record<AdvancedGroupId, AdvancedGroup> = {
  "solver:global": { noun: "option", names: ["Engine", "Seed"], parts: [1, 2] },
  "solver:paths": {
    noun: "option",
    names: [
      "Max depth",
      "Samples / it (log 10)",
      "Candidate paths / source",
      "Keep paths / TX",
      "Synthetic array",
      "Deterministic",
      ...MECHANISM_NAMES,
      "Atmospheric absorption",
    ],
    parts: [1, 2],
  },
  "solver:radiomap": {
    noun: "option",
    names: ["Radio map every", "Max depth", "Samples / it (log 10)", ...MECHANISM_NAMES, "Atmospheric absorption"],
    parts: [1, 2, 3],
  },
  "solver:live": { noun: "section", names: ["Live & AI"], parts: [1] },
  "results:research": {
    noun: "section",
    names: [
      "Radio-map altitude sweep",
      "ISAC trade-off",
      "Sensing coverage",
      "Detector (Pd curve)",
      "GT vs DT playback",
      "A/B radio-map compare",
    ],
    parts: [1, 2, 3, 4, 5, 6],
  },
  "results:exports": { noun: "option", names: ["Sensing dataset"], parts: [1] },
  "channel:live": {
    noun: "option",
    names: ["CFR points", "Frequency (GHz)", "Bandwidth (MHz)", "TX power (dBm)", "Noise figure (dB)", "SCS (kHz)"],
    parts: [1, 2],
  },
  "channel:advanced": {
    noun: "section",
    names: ["Channel sweep", "Doppler-time spectrogram", "Flight-log validation"],
    parts: [1],
  },
  // Part 2 is the Retrack button in the Simulate scenario row.
  "scenario:sensing": { noun: "option", names: ["Sensing (ISAC)"], parts: [1, 2] },
  "toolbar:actions": {
    noun: "action",
    names: ["Sensing solve", "Sensing dataset (.npz)", "AODT export (parquet)", "AODT import (parquet)"],
    parts: [],
  },
  "motion:classic": { noun: "card", names: ["UE trajectory", "Scenario playback"], parts: [] },
  // Hides by a context in the Metrics dashboard (charts.tsx), not by a gate:
  // each figure's PNG / SVG / CSV buttons, so Links stays <= 52 after the
  // checklist (decision Q13). Export all (CSV) stays in Basic.
  "metrics:exports": { noun: "option", names: ["Figure export (PNG / SVG / CSV)"], parts: [] },
};

/** The Results tab of each `results:research` section (stage 3). The line
 *  names only the sections of the current tab, and every name on All. */
export const RESEARCH_TAB: Record<string, Exclude<ResultsTab, "all">> = {
  "Radio-map altitude sweep": "coverage",
  "ISAC trade-off": "sensing",
  "Sensing coverage": "sensing",
  "Detector (Pd curve)": "sensing",
  "GT vs DT playback": "motion",
  "A/B radio-map compare": "coverage",
};

/** `{N} advanced {noun(s)}`, singular when N is 1. */
export function advancedLineText(n: number, noun: Noun): string {
  return `${n} advanced ${noun}${n === 1 ? "" : "s"}`;
}

/** The first three names joined with ", ", plus ", …" when there are more. */
export function namesPreview(names: string[]): string {
  const head = names.slice(0, 3).join(", ");
  return names.length > 3 ? `${head}, …` : head;
}
