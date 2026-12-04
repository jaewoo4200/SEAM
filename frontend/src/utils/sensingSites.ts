/**
 * Co-located sensing receivers and the Basic scene tree's "Sensing sites"
 * group (UI overhaul stage 5, rule T). Pure.
 *
 * A receiver within COLOCATED_SENSING_RX_M of any transmitter is a sensing
 * receiver (monostatic / TRP), the backend's own rule
 * (services/sensing.py COLOCATED_SENSING_RX_M). Transmitters are never grouped:
 * on the Sample Demo tx_001 is both the comms TX and a TRP.
 */

import type { Device } from "../types/api";
import type { UiLevel } from "../uiPrefs";

export const COLOCATED_SENSING_RX_M = 1.0;

/** Ids of the rx devices within COLOCATED_SENSING_RX_M (Euclidean, on
 *  `position`) of any tx device. */
export function colocatedSensingRxIds(devices: readonly Device[]): Set<string> {
  const txs = devices.filter((d) => d.kind === "tx");
  const ids = new Set<string>();
  for (const d of devices) {
    if (d.kind !== "rx") continue;
    const near = txs.some((t) => {
      const dx = d.position[0] - t.position[0];
      const dy = d.position[1] - t.position[1];
      const dz = d.position[2] - t.position[2];
      return Math.hypot(dx, dy, dz) <= COLOCATED_SENSING_RX_M;
    });
    if (near) ids.add(d.id);
  }
  return ids;
}

export interface DeviceGroups {
  /** Rows shown directly under Devices, in scene order. */
  rows: Device[];
  /** Rows under the "Sensing sites" group (Basic only), in scene order. */
  sensing: Device[];
  /** The selected device is one of `sensing`. */
  sensingSelected: boolean;
}

/** Basic: co-located receivers go to `sensing`. Advanced: the flat list. */
export function deviceGroups(devices: readonly Device[], level: UiLevel, selectedId: string | null): DeviceGroups {
  if (level !== "basic") return { rows: [...devices], sensing: [], sensingSelected: false };
  const grouped = colocatedSensingRxIds(devices);
  return {
    rows: devices.filter((d) => !grouped.has(d.id)),
    sensing: devices.filter((d) => grouped.has(d.id)),
    sensingSelected: selectedId !== null && grouped.has(selectedId),
  };
}

/** The group opens when the selection changes to a grouped device and closes
 *  only on a user toggle: a deselect never collapses it (a focused row must
 *  not disappear, blueprint 1.5). */
export function nextSensingOpen(
  open: boolean,
  prevSelectedId: string | null,
  nextSelectedId: string | null,
  groupedIds: ReadonlySet<string>,
): boolean {
  if (open) return true;
  return nextSelectedId !== prevSelectedId && nextSelectedId !== null && groupedIds.has(nextSelectedId);
}

/** A level switch into Basic while a grouped device is selected opens the
 *  group too, so the selected (and maybe focused) row is not hidden; no
 *  level change and leaving Basic never collapse it. */
export function sensingOpenOnLevel(
  open: boolean,
  prevLevel: UiLevel,
  nextLevel: UiLevel,
  sensingSelected: boolean,
): boolean {
  if (open) return true;
  return prevLevel !== "basic" && nextLevel === "basic" && sensingSelected;
}
