/**
 * Beginner-readable messages (UI overhaul). Pure.
 *
 * - `friendlyMessage`: the error toast shows a friendly sentence followed by
 *   the raw backend text in brackets, at both levels. The store's `error`
 *   string is unchanged; App.tsx maps it at display time.
 * - `pathsSolveMessage` / `radioMapSolveMessage`: a manual solve that comes
 *   back empty because devices are missing ends in an error toast (it stays)
 *   instead of a success-styled notice. Every other case keeps the v0.1.19
 *   notice text.
 */

import type { Device, PathResultSet, RadioMapResultSet } from "../types/api";

interface FriendlyRow {
  raw: string;
  /** Prefix match when true, exact otherwise. */
  prefix: boolean;
  friendly: string;
}

/** Tried in order; the first match wins. */
const FRIENDLY_ROWS: readonly FriendlyRow[] = [
  {
    raw: "scene has no receiver to move along a trajectory",
    prefix: false,
    friendly: "This scene has no receiver to move. Add one with +RX in the scene tree.",
  },
  {
    raw: "scene has no transmitter",
    prefix: true,
    friendly: "This scene has no transmitter. Add one with +TX in the scene tree, then try again.",
  },
  {
    raw: "scene has no receiver",
    prefix: true,
    friendly: "This scene has no receiver. Add one with +RX in the scene tree, then try again.",
  },
  {
    raw: "sensing needs at least one tx and one rx device",
    prefix: true,
    friendly: "Sensing needs a TX and an RX. Add them with +TX and +RX in the scene tree.",
  },
  {
    raw: "scene needs at least one tx and one rx",
    prefix: false,
    friendly: "This needs a TX and an RX. Add them with +TX and +RX in the scene tree.",
  },
];

/** `${friendly} (${raw})` for a known backend message, `raw` otherwise. */
export function friendlyMessage(raw: string): string {
  const row = FRIENDLY_ROWS.find((r) => (r.prefix ? raw.startsWith(r.raw) : raw === r.raw));
  return row ? `${row.friendly} (${raw})` : raw;
}

/** Backend warning of a paths solve that found no tx/rx pair (mock and Sionna). */
export const NO_MATCHING_DEVICES_WARNING = "scene has no matching tx/rx devices; no paths computed";
/** Its start, which is all the Sionna subprocess-engine path emits. */
const NO_MATCHING_DEVICES_PREFIX = "scene has no matching tx/rx devices";
/** Backend warning of a mock radio map on a scene without a transmitter. */
export const EMPTY_RADIO_MAP_WARNING = "no transmitters in scene; radio map is empty";
/** Start of the Sionna backend's graceful-degradation warning for the same
 *  case (sionna_backend.py wraps "scene has no transmitters; cannot compute a
 *  radio map" into "sionna radio map failed: …; see logs"). */
export const SIONNA_EMPTY_RADIO_MAP_PREFIX = "sionna radio map failed: scene has no transmitters";

/** 0 paths on a scene without a TX or an RX (an error toast that stays). */
export const NO_PATHS_NEEDS_TX_RX =
  "No paths: the scene needs at least one TX and one RX. Add them with +TX and +RX in the scene tree.";
/** An empty radio map on a scene without a TX (manual solves only). */
export const EMPTY_RADIO_MAP_NO_TX =
  "Empty radio map: the scene has no transmitter. Add one with +TX in the scene tree.";

export type SolveMessage = { error: string } | { notice: string };

/** `{ error: null }` when `error` is one of these two missing-device texts and the
 *  scene now has the devices it asked for, `{}` otherwise: a fixed cause must
 *  not outlive the next solve, while every other error still survives
 *  unrelated actions as in v0.1.19. Spread it before the solve message so a
 *  new missing-device error wins. */
export function clearResolvedDeviceError(error: string | null, devices: readonly Device[]): { error?: null } {
  const hasTx = devices.some((d) => d.kind === "tx");
  const hasRx = devices.some((d) => d.kind === "rx");
  const resolved = (error === NO_PATHS_NEEDS_TX_RX && hasTx && hasRx) || (error === EMPTY_RADIO_MAP_NO_TX && hasTx);
  return resolved ? { error: null } : {};
}

/** Message of a manual paths solve. The error applies only when the result
 *  has 0 paths, carries the no-matching-devices warning and the scene has no
 *  tx or no rx; when both kinds exist (the config's tx_ids / rx_ids select
 *  none) the v0.1.19 notice is kept. */
export function pathsSolveMessage(result: PathResultSet, devices: readonly Device[]): SolveMessage {
  const missing = !devices.some((d) => d.kind === "tx") || !devices.some((d) => d.kind === "rx");
  if (result.paths.length === 0 && (result.warnings ?? []).some((w) => w.startsWith(NO_MATCHING_DEVICES_PREFIX)) && missing) {
    return { error: NO_PATHS_NEEDS_TX_RX };
  }
  return { notice: `Simulated ${result.paths.length} path(s) via ${result.backend} backend` };
}

/** Message of a radio-map solve. The error applies only to a manual solve
 *  whose result carries the mock or Sionna no-transmitter warning on a scene
 *  with no tx; when it has one (the config's tx_ids select none), and on an
 *  automatic or periodic rerun, the v0.1.19 notice is kept. */
export function radioMapSolveMessage(
  result: RadioMapResultSet,
  devices: readonly Device[],
  automatic = false,
): SolveMessage {
  const noTx = !devices.some((d) => d.kind === "tx");
  const empty = (result.warnings ?? []).some(
    (w) => w === EMPTY_RADIO_MAP_WARNING || w.startsWith(SIONNA_EMPTY_RADIO_MAP_PREFIX),
  );
  if (empty && noTx && !automatic) return { error: EMPTY_RADIO_MAP_NO_TX };
  return { notice: `Radio map computed via ${result.backend} backend` };
}
