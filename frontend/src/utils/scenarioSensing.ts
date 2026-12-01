/**
 * Read helpers for sensing-over-time scenario results (frame.sensing +
 * metadata.sensing). Everything returns empty / null for scenarios run
 * without sensing, so callers can gate their UI on the result alone.
 */

import { MAX_RETRACK_DETECTIONS } from "../types/api";
import type {
  AssociationMethod,
  FusionOptions,
  RayPath,
  RetrackDetection,
  RetrackMeta,
  ScenarioResultSet,
  ScenarioSensingSummary,
  SensingDetection,
  TargetEstimate,
  TieBreak,
  Vec3,
} from "../types/api";

/** metadata.sensing when it has the run-summary shape, else null. */
export function scenarioSensingSummary(
  s: ScenarioResultSet | null | undefined,
): ScenarioSensingSummary | null {
  const raw = s?.metadata?.["sensing"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Partial<ScenarioSensingSummary>;
  if (!Array.isArray(r.target_ids) || !r.targets || typeof r.targets !== "object") return null;
  return r as ScenarioSensingSummary;
}

// Keyed on the result object: the viewer layer and the legend share one
// array per loaded scenario, so the Doppler scale stays stable across frames.
const echoCache = new WeakMap<ScenarioResultSet, RayPath[]>();

/** Every frame's target echoes (target_id set), in frame order. */
export function scenarioEchoes(s: ScenarioResultSet | null | undefined): RayPath[] {
  if (!s) return [];
  const hit = echoCache.get(s);
  if (hit) return hit;
  const out: RayPath[] = [];
  for (const f of s.frames) {
    for (const p of f.sensing?.echoes ?? []) if (p.target_id != null) out.push(p);
  }
  echoCache.set(s, out);
  return out;
}

function frameEstimate(
  s: ScenarioResultSet,
  frameIdx: number,
  targetId: string,
): TargetEstimate | undefined {
  return s.frames[frameIdx]?.sensing?.estimates.find((e) => e.target_id === targetId);
}

/** Estimated track of one target over frames 0..upToFrame: ok-frame
 *  position_est points, split into a new segment wherever a frame is not ok. */
export function estimateTrackSegments(
  s: ScenarioResultSet,
  targetId: string,
  upToFrame: number,
): Vec3[][] {
  const segments: Vec3[][] = [];
  let current: Vec3[] = [];
  const last = Math.min(upToFrame, s.frames.length - 1);
  for (let i = 0; i <= last; i++) {
    const e = frameEstimate(s, i, targetId);
    if (e && e.status === "ok" && e.position_est) {
      current.push(e.position_est);
    } else if (current.length > 0) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

export interface TrackSegment {
  points: Vec3[];
  /** Every edge of this run ends in a coasting (prediction-only) frame. */
  dashed: boolean;
}

/** EKF track of one target over frames 0..upToFrame through track_position.
 *  An edge into a coasting frame is dashed; none / lost (or a missing state)
 *  break the line, and an init starts a new track (not joined to the old). */
export function filteredTrackSegments(
  s: ScenarioResultSet,
  targetId: string,
  upToFrame: number,
): TrackSegment[] {
  const out: TrackSegment[] = [];
  let cur: TrackSegment | null = null;
  const flush = () => {
    if (cur && cur.points.length > 1) out.push(cur);
    cur = null;
  };
  const last = Math.min(upToFrame, s.frames.length - 1);
  for (let i = 0; i <= last; i++) {
    const e = frameEstimate(s, i, targetId);
    const st = e?.track_status;
    const pos = e?.track_position;
    if (!pos || st == null || st === "none" || st === "lost") {
      flush();
      continue;
    }
    if (st === "init" || cur === null) {
      flush();
      cur = { points: [pos], dashed: st === "coasting" };
      continue;
    }
    const dashed = st === "coasting";
    const c: TrackSegment = cur;
    if (c.dashed === dashed || c.points.length === 1) {
      c.dashed = dashed;
      c.points.push(pos);
    } else {
      const prev = c.points[c.points.length - 1];
      flush();
      cur = { points: [prev, pos], dashed };
    }
  }
  flush();
  return out;
}

/** True when any frame of the run carries an EKF track state. */
export function scenarioHasTracking(s: ScenarioResultSet | null | undefined): boolean {
  return !!s?.frames.some((f) =>
    f.sensing?.estimates.some((e) => e.track_status != null),
  );
}

/** True target positions (cuboid centers) over frames 0..upToFrame. */
export function trueTrack(s: ScenarioResultSet, targetId: string, upToFrame: number): Vec3[] {
  const out: Vec3[] = [];
  const last = Math.min(upToFrame, s.frames.length - 1);
  for (let i = 0; i <= last; i++) {
    const e = frameEstimate(s, i, targetId);
    if (e) out.push(e.position_true);
  }
  return out;
}

function pct(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? "—" : `${Math.round(v * 100)}%`;
}

function meters(v: number | null | undefined, digits = 2): string {
  return v == null || !Number.isFinite(v) ? "—" : `${v.toFixed(digits)} m`;
}

/** " · EKF med 0.30 m" when the run tracked, else "". */
function trackSuffix(sum: ScenarioSensingSummary): string {
  return "median_track_position_error_m" in sum
    ? ` · EKF med ${meters(sum.median_track_position_error_m)}`
    : "";
}

/** Compact run-row chip: "det 98% · ≥3 links 97% · med 0.41 m". */
export function formatSensingChip(sum: ScenarioSensingSummary): string {
  return (
    `det ${pct(sum.detection_rate)} · ≥3 links ${pct(sum.frames_ge3_links_rate)}` +
    ` · med ${meters(sum.median_position_error_m)}` +
    trackSuffix(sum)
  );
}

/** metadata.retrack of a retrack result (#28), else null. */
export function retrackMeta(s: ScenarioResultSet | null | undefined): RetrackMeta | null {
  const raw = s?.metadata?.["retrack"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Partial<RetrackMeta>;
  return typeof r.source_result_id === "string" ? (r as RetrackMeta) : null;
}

/** sensing_retrack.MAX_RETRACK_ROWS_PER_LINK: rows per (frame, link). */
export const MAX_RETRACK_ROWS_PER_LINK = 1024;
/** schemas/sensing.py DetectionOptions.max_detections_per_link default. */
const DEFAULT_MAX_DETECTIONS_PER_LINK = 256;

const linkKey = (d: { tx_id: string; rx_id: string }) => `${d.tx_id}\u0000${d.rx_id}`;
const mod = (a: number, n: number) => ((a % n) + n) % n;

/** Positions (ascending) of the truth-blind subset of one frame's stored
 *  CFAR detections: per link, the first `cap` in stored order (the rule of
 *  sensing_detection.truth_blind_indices; the later ones were kept only
 *  because a truth-built oracle gate held them). */
export function truthBlindIndices(
  detections: readonly SensingDetection[],
  cap: number,
): number[] {
  if (!(cap >= 1)) throw new Error(`max_detections_per_link must be >= 1, got ${cap}`);
  const seen = new Map<string, number>();
  const keep: number[] = [];
  detections.forEach((d, i) => {
    const k = linkKey(d);
    const n = seen.get(k) ?? 0;
    if (n < cap) keep.push(i);
    seen.set(k, n + 1);
  });
  return keep;
}

/** Distinct circular offsets within `radius` cells mod `length`. */
function circularOffsets(radius: number, length: number): number[] {
  const out = new Set<number>();
  for (let o = -radius; o <= radius; o++) out.add(mod(o, length));
  return [...out];
}

/** Positions (ascending) of the detections that are local maxima of their
 *  link's map (sensing_detection.local_peak_indices): no other detection of
 *  the link within `radius` cells in delay (mod kPad) and Doppler (mod nPad)
 *  ranks higher by (statistic, earlier index). */
export function localPeakIndices(
  detections: readonly SensingDetection[],
  radius: number,
  kPad: number,
  nPad: number,
): number[] {
  const byLink = new Map<string, number[]>();
  detections.forEach((d, i) => {
    const k = linkKey(d);
    const list = byLink.get(k);
    if (list) list.push(i);
    else byLink.set(k, [i]);
  });
  const du = circularOffsets(radius, kPad);
  const dv = circularOffsets(radius, nPad);
  const keep: number[] = [];
  for (const members of byLink.values()) {
    const cell = (i: number) =>
      mod(detections[i].cell_nu, nPad) * kPad + mod(detections[i].cell_tau, kPad);
    // Higher statistic wins; a tie goes to the earlier detection.
    const beats = (a: number, b: number) =>
      detections[a].statistic > detections[b].statistic ||
      (detections[a].statistic === detections[b].statistic && a < b);
    const best = new Map<number, number>();
    for (const i of members) {
      const c = cell(i);
      const cur = best.get(c);
      if (cur === undefined || beats(i, cur)) best.set(c, i);
    }
    for (const i of members) {
      const u = mod(detections[i].cell_tau, kPad);
      const v = mod(detections[i].cell_nu, nPad);
      const beaten = dv.some((ov) =>
        du.some((ou) => {
          const j = best.get(mod(v + ov, nPad) * kPad + mod(u + ou, kPad));
          return j !== undefined && j !== i && beats(j, i);
        }),
      );
      if (!beaten) keep.push(i);
    }
  }
  return keep.sort((a, b) => a - b);
}

/** The rows of POST .../retrack, or why the loaded run cannot give them. */
export type RetrackPlan =
  | { rows: RetrackDetection[]; blocked: null }
  | { rows: null; blocked: string };

const blocked = (reason: string): RetrackPlan => ({ rows: null, blocked: reason });

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** The CFAR map layout and stored-list cap of a run (metadata.sensing), or
 *  null for a threshold run; a string when a CFAR run lacks the layout. */
function cfarLayout(
  s: ScenarioResultSet,
): { radius: number; kPad: number; nPad: number; cap: number } | string | null {
  const meta = asRecord(s.metadata?.["sensing"]);
  const detection = asRecord(meta?.["detection"]);
  const hasDetections = s.frames.some((f) => f.sensing?.detections != null);
  if (detection?.["mode"] !== "cfar" && !hasDetections) return null;
  const map = asRecord(detection?.["map"]);
  const shape = map?.["shape"];
  const zeroPad = map?.["zero_pad"];
  if (!Array.isArray(shape) || shape.length !== 2 || typeof zeroPad !== "number") {
    return "its CFAR detection metadata lacks the map shape / zero_pad needed to find the map peaks";
  }
  const stored = asRecord(detection?.["stored_selection"]);
  const optsDet = asRecord(asRecord(meta?.["options"])?.["detection"]);
  const cap =
    (stored?.["max_detections_per_link"] as number | undefined) ??
    (optsDet?.["max_detections_per_link"] as number | undefined) ??
    DEFAULT_MAX_DETECTIONS_PER_LINK;
  return { radius: zeroPad, nPad: Number(shape[0]), kPad: Number(shape[1]), cap };
}

/** Rows of the run's own association measurements (stored nn / gnn / jpda),
 *  with their evaluation origins as labels. */
function associationRows(s: ScenarioResultSet): RetrackDetection[] {
  const rows: RetrackDetection[] = [];
  s.frames.forEach((f, i) => {
    for (const m of f.sensing?.association?.measurements ?? []) {
      const origin = m.origin ?? null;
      rows.push({
        frame_index: i,
        tx_id: m.tx_id,
        rx_id: m.rx_id,
        range_sum_m: m.range_sum_m,
        doppler_hz: m.doppler_hz ?? null,
        snr_db: m.snr_db ?? null,
        ...(origin
          ? {
              target_id: origin.replace(/^multipath:/, ""),
              multipath: origin.startsWith("multipath:"),
            }
          : {}),
      });
    }
  });
  return rows;
}

/** Rows of the detected link reports with their labels (oracle replay; the
 *  truth-free input of a threshold run, whose estimated SNR is the true one). */
function linkRows(s: ScenarioResultSet): RetrackDetection[] {
  const rows: RetrackDetection[] = [];
  s.frames.forEach((f, i) => {
    for (const r of f.sensing?.links ?? []) {
      if (!r.detected || r.measured_range_m == null) continue;
      rows.push({
        frame_index: i,
        tx_id: r.tx_id,
        rx_id: r.rx_id,
        range_sum_m: r.measured_range_m,
        doppler_hz: r.measured_doppler_hz,
        snr_db: r.snr_db,
        target_id: r.target_id,
        multipath: r.multipath,
      });
    }
  });
  return rows;
}

/** Unlabelled rows of a CFAR run's truth-blind map peaks, R from snr_est_db
 *  (the live nn / gnn / jpda input; the server labels them by its truth gate
 *  for evaluation only). */
function cfarPeakRows(
  s: ScenarioResultSet,
  layout: { radius: number; kPad: number; nPad: number; cap: number },
): RetrackDetection[] {
  const rows: RetrackDetection[] = [];
  s.frames.forEach((f, i) => {
    const stored = f.sensing?.detections ?? [];
    const blind = truthBlindIndices(stored, layout.cap).map((k) => stored[k]);
    for (const k of localPeakIndices(blind, layout.radius, layout.kPad, layout.nPad)) {
      const d = blind[k];
      rows.push({
        frame_index: i,
        tx_id: d.tx_id,
        rx_id: d.rx_id,
        range_sum_m: d.range_sum_m,
        doppler_hz: d.doppler_hz,
        snr_db: d.snr_est_db ?? null,
      });
    }
  });
  return rows;
}

/** The first (frame, link) with more rows than the route accepts, or null. */
function overfullLink(rows: readonly RetrackDetection[]): string | null {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const k = `frame ${r.frame_index}: ${r.tx_id} -> ${r.rx_id}`;
    const n = (counts.get(k) ?? 0) + 1;
    if (n > MAX_RETRACK_ROWS_PER_LINK) return k;
    counts.set(k, n);
  }
  return null;
}

/** The detection rows of a stored run for POST .../retrack (#28).
 *  - oracle: the detected link reports with their target labels (replay).
 *  - nn / gnn / jpda: the run's stored association measurements when it ran
 *    one; else, for a CFAR run, its truth-blind stored detections (per link
 *    the first max_detections_per_link) at their local map peaks with the
 *    estimated SNR, unlabelled; else (threshold run) the detected link
 *    reports. Never the oracle-gated link reports or the true SNR of a CFAR
 *    run: a source that cannot give truth-free rows is blocked with a reason. */
export function planRetrack(s: ScenarioResultSet, association: AssociationMethod): RetrackPlan {
  let rows: RetrackDetection[];
  if (association === "oracle") {
    rows = linkRows(s);
  } else if (s.frames.some((f) => f.sensing?.association)) {
    rows = associationRows(s);
  } else if (s.backend === "retrack") {
    return blocked(
      "this retrack result stored no association measurements, and its link reports are the " +
        "source run's oracle picks: retrack its source run instead",
    );
  } else {
    const layout = cfarLayout(s);
    if (typeof layout === "string") return blocked(layout);
    rows = layout ? cfarPeakRows(s, layout) : linkRows(s);
  }
  const full = overfullLink(rows);
  if (full) {
    return blocked(
      `${full} has more than ${MAX_RETRACK_ROWS_PER_LINK} detections (the retrack limit per frame and link)`,
    );
  }
  if (rows.length > MAX_RETRACK_DETECTIONS) {
    return blocked(
      `${rows.length} rows exceed the retrack limit of ${MAX_RETRACK_DETECTIONS} per request`,
    );
  }
  return { rows, blocked: null };
}

/** The retrack's fusion block: always the form's tie-break (an omitted
 *  fusion would inherit the source run's, so Ground could not be chosen). */
export function retrackFusion(tieBreak: TieBreak): FusionOptions {
  return { tie_break: tieBreak };
}

/** Suffix for the scenario success notice: " · sensing det 98% · med err 0.41 m". */
export function formatSensingNotice(sum: ScenarioSensingSummary): string {
  return (
    ` · sensing det ${pct(sum.detection_rate)} · med err ${meters(sum.median_position_error_m)}` +
    trackSuffix(sum)
  );
}
