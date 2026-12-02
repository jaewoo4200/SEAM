/** Display name and unit of a radio-map metric (legend, results meta line).
 *  Pure, so the mapping is unit-tested: the legend once called an SINR map
 *  "Path gain" because only rss_dbm was special-cased (UX audit J4). */

import type { RadioMapResultSet } from "../types/api";

export type RadioMapMetric = RadioMapResultSet["metric"];

export interface RadioMapMetricLabel {
  /** Short name for a legend title, e.g. "SINR". */
  name: string;
  /** Unit for tick labels, e.g. "dB"; empty for an unknown metric. */
  unit: string;
  /** Name with unit, e.g. "SINR (dB)". */
  title: string;
}

const LABELS: Record<RadioMapMetric, { name: string; unit: string }> = {
  path_gain_db: { name: "Path gain", unit: "dB" },
  rss_dbm: { name: "RSS", unit: "dBm" },
  sinr_db: { name: "SINR", unit: "dB" },
};

export function radioMapMetricLabel(metric: RadioMapMetric): RadioMapMetricLabel {
  const hit = (LABELS as Record<string, { name: string; unit: string } | undefined>)[metric];
  // A metric added by a newer backend is shown by its key rather than
  // mislabelled as one of the known ones.
  if (!hit) return { name: String(metric), unit: "", title: String(metric) };
  return { ...hit, title: `${hit.name} (${hit.unit})` };
}
