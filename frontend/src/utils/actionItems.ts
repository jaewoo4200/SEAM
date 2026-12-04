/**
 * The Actions ▾ menu items in the v0.1.19 order, with the four that Basic
 * hides behind the `toolbar:actions` line (blueprint 2.1). The toolbar maps
 * this list to its handlers, so the menu and the tests read one list.
 */

import type { UiLevel } from "../uiPrefs";

export interface ActionMeta {
  label: string;
  /** Hidden in Basic until the `toolbar:actions` line is revealed. */
  advanced?: true;
}

const ACTION_LIST = [
  { label: "Validate" },
  { label: "Compile RF" },
  { label: "Beamforming" },
  { label: "Sensing solve", advanced: true },
  { label: "Export RFData" },
  { label: "Channel dataset (.npz)" },
  { label: "Sensing dataset (.npz)", advanced: true },
  { label: "AODT export (parquet)", advanced: true },
  { label: "AODT import (parquet)", advanced: true },
  { label: "Delete project…" },
] as const satisfies readonly ActionMeta[];

/** One Actions ▾ label; the toolbar keys its handlers by it, so a label
 *  without a handler fails the type check. */
export type ActionLabel = (typeof ACTION_LIST)[number]["label"];

export const ACTION_META: readonly (ActionMeta & { label: ActionLabel })[] = ACTION_LIST;

/** Labels the menu shows, in order: every item in Advanced or once the
 *  `toolbar:actions` group is revealed, otherwise only the Basic ones. */
export function visibleActionLabels(level: UiLevel, revealed: Readonly<Record<string, true>>): string[] {
  const all = level === "advanced" || revealed["toolbar:actions"] === true;
  return ACTION_META.filter((m) => all || !m.advanced).map((m) => m.label);
}
