/**
 * Notice text after an undo or redo, built from the server's summary of the
 * authored difference (POST /scene/undo and /scene/redo, `change`). One press
 * must say what it did, e.g. "Undo: restored rx_002" or "Undo: changed
 * car_001", so a user never presses again blind.
 */

import type { EntityChange, SceneChangeSummary } from "../types/api";

export type HistoryDirection = "undo" | "redo";

/** Ids named per group before "and N more ...". */
export const NOTICE_ID_CAP = 3;

const KINDS: { key: "devices" | "actors" | "prims"; noun: string }[] = [
  { key: "devices", noun: "device" },
  { key: "actors", noun: "actor" },
  { key: "prims", noun: "prim" },
];

// added = present after the step (an undo of a deletion brings it back).
const VERBS: { ids: keyof EntityChange; count: keyof EntityChange; verb: string }[] = [
  { ids: "added", count: "added_count", verb: "restored" },
  { ids: "removed", count: "removed_count", verb: "removed" },
  { ids: "changed", count: "changed_count", verb: "changed" },
];

const FIELD_LABELS: Record<string, string> = {
  simulation_configs: "simulation settings",
  environment: "environment",
  name: "scene name",
  coordinate_system: "coordinate system",
  assets: "scene assets",
};

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function segment(verb: string, ids: string[], count: number, noun: string): string | null {
  const total = Math.max(count, ids.length);
  if (total === 0) return null;
  if (ids.length === 0) return `${verb} ${plural(total, noun)}`;
  const shown = ids.slice(0, NOTICE_ID_CAP);
  const rest = total - shown.length;
  return `${verb} ${shown.join(", ")}${rest > 0 ? ` and ${rest} more ${noun}${rest === 1 ? "" : "s"}` : ""}`;
}

function capitalized(direction: HistoryDirection): string {
  return direction === "undo" ? "Undo" : "Redo";
}

/** "Undo: restored rx_002; changed car_001" from a step's change summary. */
export function historyStepNotice(direction: HistoryDirection, change: SceneChangeSummary): string {
  const parts: string[] = [];
  for (const { key, noun } of KINDS) {
    const entity = change[key];
    if (!entity) continue;
    for (const { ids, count, verb } of VERBS) {
      const s = segment(verb, (entity[ids] as string[] | undefined) ?? [], (entity[count] as number | undefined) ?? 0, noun);
      if (s) parts.push(s);
    }
  }
  const fields = (change.fields_changed ?? []).map((f) => FIELD_LABELS[f] ?? f.replace(/_/g, " "));
  if (fields.length > 0) parts.push(`changed ${fields.join(", ")}`);
  const head = capitalized(direction);
  return parts.length > 0
    ? `${head}: ${parts.join("; ")}`
    : `${head}: done (no device, actor or prim changed)`;
}

/** The notice (not an error) when the server has no step left. */
export function nothingLeftNotice(direction: HistoryDirection): string {
  return `Nothing left to ${direction}`;
}
