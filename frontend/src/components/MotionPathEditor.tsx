/**
 * Waypoint table of a receiver's route (the inspector's Route section).
 * Built for device routes only; the actor card keeps its own editor.
 *
 * Every change is handed to `onCommit` as a whole route (one scene save,
 * one undo step). Typed numbers stay a local draft until blur or Enter, and
 * a pending draft is also committed on unmount and before a pick (a pick
 * clears the selection and unmounts the inspector), so nothing typed is lost.
 */
import { useEffect, useRef, useState } from "react";
import type { DeviceRoute, MotionMode } from "../types/api";
import { routeRemoveRow, routeSwapRows } from "../utils/deviceRoute";
import {
  MODE_OPTIONS,
  START_ROW_HINT,
  flushDrafts,
  flushThenPick,
  insertAfter,
  rowControls,
  rowLabel,
  wpKey,
} from "../utils/routeInspector";
import type { RouteDrafts } from "../utils/routeInspector";

export interface MotionPathEditorProps {
  route: DeviceRoute;
  disabled: boolean;
  /** Per waypoint: an amber warning (below the ground, outside the bounds). */
  rowWarnings?: (string | null)[];
  highlightIndex: number | null;
  onHighlight: (i: number | null) => void;
  /** The full next route; orientations kept parallel. */
  onCommit: (next: DeviceRoute) => void;
  /** Arm a viewport pick that appends a waypoint. */
  onPickWaypoint?: () => void;
}

const HOT_ROW = { background: "rgba(34,211,238,0.14)", borderRadius: 4 };

export default function MotionPathEditor({
  route,
  disabled,
  rowWarnings,
  highlightIndex,
  onHighlight,
  onCommit,
  onPickWaypoint,
}: MotionPathEditorProps) {
  const [drafts, setDrafts] = useState<RouteDrafts>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  // The unmount commit reads the latest values, not the first render's.
  const latest = useRef({ route, drafts, onCommit });
  latest.current = { route, drafts, onCommit };
  useEffect(
    () => () => {
      const { route: r, drafts: d, onCommit: commit } = latest.current;
      flushDrafts(r, d, commit);
    },
    [],
  );

  const draftValue = (key: string, stored: number | null | undefined) =>
    key in drafts ? drafts[key] : stored == null ? "" : String(stored);
  const edit = (key: string, value: string) => setDrafts({ ...drafts, [key]: value });
  // Drafts leave the unmount ref at once: a pick unmounts the editor in the
  // same tick, before a re-render could refresh the ref (a second save).
  const consumeDrafts = (): RouteDrafts => {
    latest.current = { ...latest.current, drafts: {} };
    setDrafts({});
    return drafts;
  };
  const flush = () => {
    if (Object.keys(drafts).length === 0) return;
    setErrors(flushDrafts(route, consumeDrafts(), onCommit));
  };
  const pick = () => {
    if (!onPickWaypoint) return;
    setErrors(flushThenPick(route, consumeDrafts(), onCommit, onPickWaypoint));
  };
  const enterBlurs = (e: { key: string; target: EventTarget }) => {
    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
  };

  const n = route.waypoints.length;
  const speed = route.speed_m_s ?? null;
  const errorList = Object.values(errors);

  return (
    <div>
      <div className="actor-waypoints">
        {route.waypoints.map((wp, i) => {
          const hot = highlightIndex === i;
          const c = rowControls(i, n);
          const warning = rowWarnings?.[i] ?? null;
          return (
            <div key={i} className="actor-waypoint-row" style={hot ? HOT_ROW : undefined}>
              <button
                className="mono actor-wp-idx"
                style={{
                  background: "transparent",
                  border: "none",
                  padding: 0,
                  cursor: "pointer",
                  color: hot ? "#22d3ee" : "inherit",
                  fontWeight: hot ? 700 : undefined,
                }}
                title="Highlight this waypoint in the 3D view (click again to clear)"
                onClick={() => onHighlight(hot ? null : i)}
              >
                {rowLabel(i)}
              </button>
              {[0, 1, 2].map((axis) => {
                const key = wpKey(i, axis);
                return (
                  <input
                    key={axis}
                    data-wp={`${i}:${axis}`}
                    aria-label={`Waypoint ${rowLabel(i)} ${"XYZ"[axis]} (m)`}
                    type="number"
                    step={0.5}
                    value={draftValue(key, wp[axis])}
                    disabled={disabled || !c.editable}
                    title={c.editable ? undefined : START_ROW_HINT}
                    onChange={(e) => edit(key, e.target.value)}
                    onBlur={flush}
                    onKeyDown={enterBlurs}
                  />
                );
              })}
              <span className="route-row-buttons">
                <button
                  className="tree-del"
                  data-row={`${i}:up`}
                  disabled={disabled || c.up.disabled}
                  title={c.up.title}
                  onClick={() => onCommit(routeSwapRows(route, i, i - 1))}
                >
                  ↑
                </button>
                <button
                  className="tree-del"
                  data-row={`${i}:down`}
                  disabled={disabled || c.down.disabled}
                  title={c.down.title}
                  onClick={() => onCommit(routeSwapRows(route, i, i + 1))}
                >
                  ↓
                </button>
                <button
                  className="tree-del"
                  data-row={`${i}:insert`}
                  disabled={disabled || c.insert.disabled}
                  title={c.insert.title}
                  onClick={() => onCommit(insertAfter(route, i))}
                >
                  +
                </button>
                <button
                  className="tree-del"
                  data-row={`${i}:remove`}
                  disabled={disabled || c.remove.disabled}
                  title={c.remove.title}
                  onClick={() => onCommit(routeRemoveRow(route, i))}
                >
                  ×
                </button>
              </span>
              {warning && (
                <span className="hint" style={{ color: "#f59e0b" }} title={warning}>
                  ⚠ {warning}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <p className="hint">{START_ROW_HINT}</p>
      <div className="panel-actions">
        <button disabled={disabled} onClick={() => onCommit(insertAfter(route, n - 1))}>
          + Waypoint
        </button>
        {onPickWaypoint && (
          <button
            disabled={disabled}
            onClick={pick}
            title="Click a point in the viewport to append it as a waypoint"
          >
            ⌖ Pick waypoint
          </button>
        )}
      </div>
      <div className="field-grid" style={{ marginTop: 6 }}>
        <label title="Constant travel speed: each leg takes its length / speed. Leave blank to pace by time per step.">
          Speed (m/s)
          <input
            type="number"
            min={0}
            step={0.5}
            placeholder="time per step"
            value={draftValue("speed", speed)}
            disabled={disabled}
            onChange={(e) => edit("speed", e.target.value)}
            onBlur={flush}
            onKeyDown={enterBlurs}
          />
        </label>
        <label
          style={{ opacity: speed !== null ? 0.55 : undefined }}
          title={
            speed !== null
              ? "Unused while a speed is set (kept for when the speed is cleared)"
              : "Seconds per waypoint step, however far apart the waypoints are"
          }
        >
          Time per step (s)
          <input
            type="number"
            min={0}
            step={0.1}
            value={draftValue("dt", route.dt_s)}
            disabled={disabled}
            onChange={(e) => edit("dt", e.target.value)}
            onBlur={flush}
            onKeyDown={enterBlurs}
          />
        </label>
        <label>
          Mode
          <select
            value={route.mode}
            disabled={disabled}
            onChange={(e) => onCommit({ ...route, mode: e.target.value as MotionMode })}
          >
            {MODE_OPTIONS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {errorList.length > 0 && <span className="field-error">{errorList.join(" · ")}</span>}
    </div>
  );
}
