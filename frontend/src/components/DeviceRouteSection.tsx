/**
 * The inspector's Route section of a receiver (blueprint 4.4): add a route
 * (draw from the receiver, pick start and end, import JSON), edit it in the
 * waypoint table, preview it without a solve, or remove it.
 *
 * `RouteSectionView` is presentational (rendered by the node tests);
 * `DeviceRouteSection` wires it to the store. Every edit is one scene save
 * through the store's route actions (one undo step).
 */
import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store/appStore";
import { Collapsible } from "./common";
import MotionPathEditor from "./MotionPathEditor";
import type { Device, DeviceRoute, Scene, SceneBounds, Vec3 } from "../types/api";
import type { UiLevel } from "../uiPrefs";
import { routeBlockedReason, routeInsertRow, routeWaypointWarnings } from "../utils/deviceRoute";
import {
  DEFAULT_ROUTE_HEIGHT_M,
  commitInProject,
  FIXED_TEXT,
  previewHint,
  ROUTE_SECTION_TITLE,
  orientationNote,
  previewAdvance,
  previewSpanS,
  routeSummary,
  withoutOrientations,
} from "../utils/routeInspector";

/** Preview clock tick (real time). */
const PREVIEW_TICK_MS = 100;

export interface RouteSectionProps {
  device: Device;
  scene: Scene;
  bounds: SceneBounds | null;
  disabled: boolean;
  /** Height above surface field (text, so typing is not interrupted). */
  heightM: string;
  /** This receiver's preview time and whether it plays; null = not previewing. */
  preview: { timeS: number; playing: boolean } | null;
  highlightIndex: number | null;
  onHeight: (value: string) => void;
  onHighlight: (i: number | null) => void;
  onDraw: () => void;
  onPickStartEnd: () => void;
  onImport: () => void;
  onCommit: (route: DeviceRoute) => void;
  onRemove: () => void;
  onPickWaypoint: () => void;
  onClearOrientations: () => void;
  onPlay: () => void;
  onPause: () => void;
  onScrub: (timeS: number) => void;
  /** The level the preview hint names a place for (rename 10); default Advanced. */
  uiLevel?: UiLevel;
}

export function RouteSectionView(p: RouteSectionProps) {
  const blocked = routeBlockedReason(p.scene, p.device);
  const route = p.device.route ?? null;
  if (blocked && !route) return <p className="hint">{blocked}</p>;

  const heightField = (
    <label title="Height above the clicked surface for drawn, picked and imported points">
      Height above surface (m)
      <input
        type="number"
        step={0.1}
        value={p.heightM}
        disabled={p.disabled}
        onChange={(e) => p.onHeight(e.target.value)}
      />
    </label>
  );

  if (!route) {
    return (
      <div className="route-section">
        <p className="hint">{FIXED_TEXT}</p>
        <div className="panel-actions">
          <button
            disabled={p.disabled}
            onClick={p.onDraw}
            title="Click points in the viewport; the route starts at this receiver. Enter or Esc saves, × discards."
          >
            Draw from here
          </button>
          <button
            disabled={p.disabled}
            onClick={p.onPickStartEnd}
            title="Click a start and an end; the receiver moves to the start"
          >
            Pick start and end
          </button>
          <button
            disabled={p.disabled}
            onClick={p.onImport}
            title="Load waypoints from a JSON file (cartesian x/y/z or geographic lat/lon, auto-detected). See docs/point_import.md"
          >
            Import JSON…
          </button>
        </div>
        <div className="field-grid" style={{ marginTop: 6 }}>
          {heightField}
        </div>
      </div>
    );
  }

  const span = previewSpanS(route);
  const note = orientationNote(route);
  const playing = p.preview?.playing ?? false;
  const t = p.preview?.timeS ?? 0;
  return (
    <div className="route-section">
      <p className="hint mono">{routeSummary(route)}</p>
      <MotionPathEditor
        key={p.device.id}
        route={route}
        disabled={p.disabled}
        rowWarnings={routeWaypointWarnings(route, p.bounds)}
        highlightIndex={p.highlightIndex}
        onHighlight={p.onHighlight}
        onCommit={p.onCommit}
        onPickWaypoint={p.onPickWaypoint}
      />
      {note && (
        <div className="panel-actions" style={{ marginTop: 6 }}>
          <span className="hint">{note}</span>
          <button
            disabled={p.disabled}
            onClick={p.onClearOrientations}
            title="The receiver keeps its own orientation all along the route"
          >
            Clear orientations
          </button>
        </div>
      )}
      <div className="panel-actions" style={{ marginTop: 6 }}>
        <span>Preview</span>
        <button
          disabled={!(span > 0)}
          onClick={playing ? p.onPause : p.onPlay}
          title={playing ? "Pause the preview" : "Move the marker along the route (no solve)"}
        >
          {playing ? "⏸" : "▶"}
        </button>
        <input
          type="range"
          min={0}
          max={span}
          step={span / 200 || 0.01}
          value={Math.min(t, span)}
          aria-label="Preview time (s)"
          onChange={(e) => p.onScrub(Number(e.target.value))}
        />
        <span className="mono">
          {t.toFixed(1)} / {span.toFixed(1)} s
        </span>
      </div>
      <p className="hint">{previewHint(p.uiLevel ?? "advanced")}</p>
      <div className="panel-actions" style={{ marginTop: 6 }}>
        <button
          disabled={p.disabled}
          onClick={p.onDraw}
          title="Draw a new route from this receiver; it replaces this one (Undo restores it)"
        >
          Redraw from here
        </button>
        <button
          className="danger"
          disabled={p.disabled}
          onClick={p.onRemove}
          title="The receiver stays fixed at its position (Undo restores the route)"
        >
          Remove route
        </button>
      </div>
      <div className="field-grid" style={{ marginTop: 6 }}>
        {heightField}
      </div>
    </div>
  );
}

/** The Route section of a receiver, wired to the store. */
export default function DeviceRouteSection({ device }: { device: Device }) {
  const scene = useAppStore((s) => s.scene);
  const bounds = useAppStore((s) => s.sceneBounds);
  const busy = useAppStore((s) => s.busy);
  const routePreview = useAppStore((s) => s.routePreview);
  const highlighted = useAppStore((s) => s.highlightedRouteWaypoint);
  const setDeviceRoute = useAppStore((s) => s.setDeviceRoute);
  const drawDeviceRoute = useAppStore((s) => s.drawDeviceRoute);
  const pickDeviceRouteStartEnd = useAppStore((s) => s.pickDeviceRouteStartEnd);
  const importDeviceRoute = useAppStore((s) => s.importDeviceRoute);
  const setRoutePreview = useAppStore((s) => s.setRoutePreview);
  const setHighlighted = useAppStore((s) => s.setHighlightedRouteWaypoint);
  const requestPick = useAppStore((s) => s.requestPick);
  const selectDevice = useAppStore((s) => s.selectDevice);
  const projectId = useAppStore((s) => s.projectId);
  const uiLevel = useAppStore((s) => s.uiLevel);
  const [heightM, setHeightM] = useState(String(DEFAULT_ROUTE_HEIGHT_M));
  const [playing, setPlaying] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const id = device.id;

  const myPreview = routePreview?.deviceId === id ? routePreview : null;
  // The preview clock: advances the store's preview time in real time and
  // stops when the preview ends elsewhere (Back to scene, an edit) or here.
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      const state = useAppStore.getState();
      const cur = state.routePreview;
      const route = state.scene?.devices.find((d) => d.id === id)?.route;
      if (!cur || cur.deviceId !== id || !route) {
        setPlaying(false);
        return;
      }
      const next = previewAdvance(route, cur.timeS, PREVIEW_TICK_MS / 1000);
      state.setRoutePreview({ deviceId: id, timeS: next.timeS });
      if (next.done) setPlaying(false);
    }, PREVIEW_TICK_MS);
    return () => clearInterval(timer);
  }, [playing, id]);

  if (!scene || device.kind !== "rx") return null;

  const h = Number(heightM);
  const height = heightM.trim() !== "" && Number.isFinite(h) ? h : DEFAULT_ROUTE_HEIGHT_M;
  const route = device.route ?? null;

  const liveRoute = (): DeviceRoute | null =>
    useAppStore.getState().scene?.devices.find((d) => d.id === id)?.route ?? null;

  const pickWaypoint = () =>
    requestPick({
      label: `Waypoint for ${id}`,
      count: 1,
      target: "surface",
      heightOffset: height,
      onComplete: ([pt]: Vec3[]) => {
        selectDevice(id);
        // Read the saved route at completion, not the render-time one.
        const cur = liveRoute();
        if (cur) void setDeviceRoute(id, routeInsertRow(cur, cur.waypoints.length, pt));
      },
      onCancel: () => selectDevice(id),
    });

  const importFile = async (e: { target: HTMLInputElement }) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // the same file can be picked again
    if (!file) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch (err) {
      useAppStore.setState({
        error: `trajectory import failed: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
    await importDeviceRoute(id, parsed, height);
  };

  const play = () => {
    if (!route) return;
    const span = previewSpanS(route);
    const t = myPreview ? myPreview.timeS : 0;
    // A finished once-preview starts again from the start.
    setRoutePreview({ deviceId: id, timeS: route.mode === "once" && t >= span ? 0 : t });
    setPlaying(true);
  };

  const meta = route ? `${route.waypoints.length} points` : routeBlockedReason(scene, device) ? "on an actor" : "fixed";

  return (
    <Collapsible title={ROUTE_SECTION_TITLE} defaultOpen rememberAs="inspector.route" meta={meta}>
      <RouteSectionView
        uiLevel={uiLevel}
        device={device}
        scene={scene}
        bounds={bounds}
        disabled={busy !== null}
        heightM={heightM}
        preview={myPreview ? { timeS: myPreview.timeS, playing } : null}
        highlightIndex={highlighted?.deviceId === id ? highlighted.index : null}
        onHeight={setHeightM}
        onHighlight={(i) => setHighlighted(i === null ? null : { deviceId: id, index: i })}
        onDraw={() => drawDeviceRoute(id, height)}
        onPickStartEnd={() => pickDeviceRouteStartEnd(id, height)}
        onImport={() => fileRef.current?.click()}
        // The table's unmount commit must not land in a project opened since.
        onCommit={commitInProject(projectId, () => useAppStore.getState().projectId, (next) =>
          void setDeviceRoute(id, next),
        )}
        onRemove={() => {
          setPlaying(false);
          void setDeviceRoute(id, null);
        }}
        onPickWaypoint={pickWaypoint}
        onClearOrientations={() => route && void setDeviceRoute(id, withoutOrientations(route))}
        onPlay={play}
        onPause={() => setPlaying(false)}
        onScrub={(timeS) => {
          setPlaying(false);
          setRoutePreview({ deviceId: id, timeS });
        }}
      />
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        style={{ display: "none" }}
        onChange={(e) => void importFile(e)}
      />
    </Collapsible>
  );
}
