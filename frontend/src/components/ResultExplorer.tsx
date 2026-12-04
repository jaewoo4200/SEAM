import { useEffect, useMemo, useRef, useState } from "react";
import { motionLayers, useAppStore } from "../store/appStore";
import { useCommunicationRayResult } from "../communicationRays";
import { api, ApiError } from "../api/client";
import BeamSweepHeatmap from "./BeamSweepHeatmap";
import AngularPlot from "./AngularPlot";
import PlaybackPanel from "./PlaybackPanel";
import {
  Collapsible,
  EpochStaleChip,
  NumericInput,
  PATH_COLORS,
  SELECTED_PATH_COLOR,
  formatVec,
  materialById,
} from "./common";
import { IsacTradeoffSection, PdCurveSection, SensingCoverageSection } from "./IsacSections";
import { LineChart, exportCsv } from "../charts";
import { filterPaths, pathColor, pathDepth, powerRange } from "../pathFilter";
import { meshRadioMapRange } from "./MeshRadioMapOverlay";
import { UE_COLORS, samplesForUe, trajectoryStepS, trajectorySteps, trajectoryUeIds } from "../trajectoryUtils";
import type { AbBaseline, ColorBy } from "../store/appStore";
import type {
  AchievedPfa,
  AssociationMethod,
  BackgroundMode,
  BeamformingResult,
  BistaticDirectMode,
  ChannelAnalysisResult,
  ColocatedDirectMode,
  DatasetInfo,
  DatasetGenerateRequest,
  DatasetSampling,
  LinkMetrics,
  PathResultSet,
  PathType,
  ProcessModel,
  RadioMapResultSet,
  RadioMapSweepResult,
  RayPath,
  RcsSeedPolicy,
  ResultSetRef,
  RFMaterialLibrary,
  ScenarioResultSet,
  ScenarioSensingSummary,
  SensingDetection,
  SensingFrame,
  SensingLinkReport,
  SensingResultSet,
  TargetEstimate,
  TieBreak,
  TrackFilter,
  TrackingOptions,
  TrackStatus,
  TrajectoryResultSet,
  Vec3,
} from "../types/api";
import { dopplerColor, sensingDopplerRange } from "../utils/dopplerColor";
import { radioMapMetricLabel } from "../utils/radioMapMetric";
import { trajRunPreview } from "../utils/trajPreview";
import { riderActorId } from "../utils/deviceRoute";
import {
  routedReceivers,
  routeRowText,
  scenarioDurationHint,
  scenarioReceiverMotionBody,
  trajectoryRunBody,
  trajRunMode,
  type TrajRunMode,
} from "../utils/motionPanels";
import { usePanelVisible } from "./panelVisibility";
import { ASSOCIATION_METHODS, TRACK_FILTERS } from "../types/api";
import {
  formatSensingChip,
  planRetrack,
  retrackFusion,
  retrackMeta,
  scenarioSensingSummary,
} from "../utils/scenarioSensing";
import { WAVEFORM_PRESETS, previewNumerology, type WaveformPresetId } from "../sensingDefaults";
import { SIMULATE_PATHS_LABEL, SIMULATE_RADIO_MAP_LABEL } from "../utils/solveActionLabels";
import { RCS_GUIDE_REF, rcsLabel } from "../utils/rcsLabel";

const SELECTED_COLOR = SELECTED_PATH_COLOR;

/** "Scene changed since this was computed" badge. Results never silently
 *  present outdated numbers: the chip appears as soon as any scene edit
 *  (device/actor/material move, live sync) postdates the computation. */
export function StaleChip({
  kind,
}: {
  kind: "paths" | "channel" | "trajectory" | "scenario" | "beamforming" | "mesh_radio_map" | "sensing";
}) {
  const sceneEpoch = useAppStore((st) => st.sceneEpoch);
  const at = useAppStore((st) => st.resultEpochs[kind]);
  if (at === undefined || at === sceneEpoch) return null;
  return (
    <span
      className="stale-chip"
      title="The scene was edited after this result was computed — re-run to refresh"
    >
      ⚠ stale
    </span>
  );
}

type SortKey = "path_id" | "path_type" | "power_dbm" | "delay_ns" | "interactions";

function DelayPowerScatter({
  paths,
  selectedPathId,
  onSelect,
}: {
  paths: RayPath[];
  selectedPathId: string | null;
  onSelect: (pathId: string) => void;
}) {
  const W = 312;
  const H = 180;
  const L = 34; // left margin for power labels
  const B = 22; // bottom margin for delay labels

  const { dMin, dMax, pMin, pMax } = useMemo(() => {
    let dMin = Infinity, dMax = -Infinity, pMin = Infinity, pMax = -Infinity;
    for (const p of paths) {
      dMin = Math.min(dMin, p.delay_ns);
      dMax = Math.max(dMax, p.delay_ns);
      pMin = Math.min(pMin, p.power_dbm);
      pMax = Math.max(pMax, p.power_dbm);
    }
    if (!Number.isFinite(dMin)) {
      dMin = 0; dMax = 1; pMin = -100; pMax = 0;
    }
    if (dMax - dMin < 1e-9) dMax = dMin + 1;
    if (pMax - pMin < 1e-9) pMax = pMin + 1;
    return { dMin, dMax, pMin, pMax };
  }, [paths]);

  const x = (delay: number) => L + ((delay - dMin) / (dMax - dMin)) * (W - L - 10);
  const y = (power: number) => 8 + (1 - (power - pMin) / (pMax - pMin)) * (H - B - 16);

  return (
    <div className="scatter-wrap">
      <h4>Delay vs power</h4>
      <svg width={W} height={H}>
        <line className="scatter-axis" x1={L} y1={H - B} x2={W - 4} y2={H - B} />
        <line className="scatter-axis" x1={L} y1={4} x2={L} y2={H - B} />
        <text className="scatter-label" x={L} y={H - 8}>
          {dMin.toFixed(1)} ns
        </text>
        <text className="scatter-label" x={W - 8} y={H - 8} textAnchor="end">
          {dMax.toFixed(1)} ns
        </text>
        <text className="scatter-label" x={L - 4} y={14} textAnchor="end">
          {pMax.toFixed(0)}
        </text>
        <text className="scatter-label" x={L - 4} y={H - B} textAnchor="end">
          {pMin.toFixed(0)}
        </text>
        <text className="scatter-label" x={L - 4} y={(H - B) / 2} textAnchor="end">
          dBm
        </text>
        {paths.map((p) => {
          const selected = p.path_id === selectedPathId;
          return (
            <circle
              key={p.path_id}
              cx={x(p.delay_ns)}
              cy={y(p.power_dbm)}
              r={selected ? 6 : 3.5}
              fill={selected ? SELECTED_COLOR : PATH_COLORS[p.path_type]}
              stroke={selected ? "#ffffff" : "none"}
              onClick={() => onSelect(p.path_id)}
            >
              <title>
                {p.path_id}: {p.delay_ns.toFixed(1)} ns, {p.power_dbm.toFixed(1)} dBm
              </title>
            </circle>
          );
        })}
      </svg>
    </div>
  );
}

function PathDetail({ path }: { path: RayPath }) {
  const selectPrim = useAppStore((s) => s.selectPrim);
  // Em-dash when an angle pair is unavailable (backend could not report it).
  const deg = (v: number | null | undefined) =>
    v === null || v === undefined ? "—" : `${v.toFixed(1)}°`;
  const aod = path.aod_deg;
  const aoa = path.aoa_deg;
  return (
    <div className="path-detail">
      <h4>
        {path.path_id} · <span style={{ color: PATH_COLORS[path.path_type] }}>{path.path_type}</span>
      </h4>
      <div className="results-meta">
        <span className="mono">{path.tx_id}</span> → <span className="mono">{path.rx_id}</span> ·{" "}
        {path.power_dbm.toFixed(1)} dBm
        {path.path_gain_db !== null && path.path_gain_db !== undefined && (
          <> · gain {path.path_gain_db.toFixed(1)} dB</>
        )}{" "}
        · {path.delay_ns.toFixed(1)} ns · phase {path.phase_rad.toFixed(2)} rad
      </div>
      <div className="results-meta">
        AoD az/el <span className="mono">{deg(aod?.[0])}</span> /{" "}
        <span className="mono">{deg(aod?.[1])}</span> · AoA az/el{" "}
        <span className="mono">{deg(aoa?.[0])}</span> / <span className="mono">{deg(aoa?.[1])}</span>
      </div>
      <h4>Vertices ({path.vertices.length})</h4>
      <ol>
        {path.vertices.map((v, i) => (
          <li key={i}>{formatVec(v)}</li>
        ))}
      </ol>
      {path.interactions.length > 0 && (
        <>
          <h4>Interactions</h4>
          {path.interactions.map((it, i) => (
            <div key={i} className="issue-row" style={{ cursor: it.prim_id ? "pointer" : "default" }}>
              <span className="issue-code">{it.type}</span>
              <span>
                {it.prim_id ? (
                  <span
                    className="issue-prim"
                    onClick={() => it.prim_id && selectPrim(it.prim_id)}
                    title="Select prim"
                  >
                    {it.prim_id}
                  </span>
                ) : (
                  <span style={{ color: "var(--muted)" }}>unmapped surface</span>
                )}
                {it.rf_material_id && <span className="mono"> · {it.rf_material_id}</span>}
                <span className="mono" style={{ color: "var(--muted)" }}>
                  {" "}
                  @ {formatVec(it.point)}
                </span>
              </span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------- viewer render controls

function ViewerControls({ range }: { range: { min: number; max: number } }) {
  const strongestN = useAppStore((s) => s.strongestN);
  const setStrongestN = useAppStore((s) => s.setStrongestN);
  const minPowerDbm = useAppStore((s) => s.minPowerDbm);
  const setMinPowerDbm = useAppStore((s) => s.setMinPowerDbm);
  const colorBy = useAppStore((s) => s.colorBy);
  const setColorBy = useAppStore((s) => s.setColorBy);
  const lineWidthByPower = useAppStore((s) => s.lineWidthByPower);
  const setLineWidthByPower = useAppStore((s) => s.setLineWidthByPower);

  const minEnabled = minPowerDbm !== null;
  // Store sentinel 0 = unlimited ("All"). The slider (min 5) can't express it,
  // so an "All" checkbox toggles the sentinel and disables the slider; any
  // slider change re-enables it with a concrete value.
  const showAll = strongestN === 0;

  return (
    <div className="viewer-controls">
      <div className="strongest-n-row">
        <label className="solver-slider">
          <span className="solver-slider-head">
            <span>Strongest N</span>
            <span className="mono solver-slider-value">{showAll ? "all" : strongestN}</span>
          </span>
          <input
            type="range"
            min={5}
            max={200}
            step={5}
            value={showAll ? 5 : strongestN}
            disabled={showAll}
            onChange={(e) => setStrongestN(Number(e.target.value))}
          />
        </label>
        <label className="solver-check strongest-n-all">
          <input
            type="checkbox"
            checked={showAll}
            onChange={(e) => setStrongestN(e.target.checked ? 0 : 5)}
          />
          All
        </label>
      </div>

      <label className="solver-check">
        <input
          type="checkbox"
          checked={minEnabled}
          onChange={(e) =>
            setMinPowerDbm(e.target.checked ? Math.round(range.min) : null)
          }
        />
        Min power
        <input
          type="number"
          className="min-power-input"
          value={minEnabled ? minPowerDbm : ""}
          step={1}
          disabled={!minEnabled}
          onChange={(e) => {
            // Clearing the field must not snap to 0 dBm (which would hide rays).
            // Ignore empty input and keep the current threshold until a real
            // number is entered.
            const raw = e.target.value;
            if (raw === "") return;
            setMinPowerDbm(Number(raw));
          }}
        />
        <span className="solver-unit">dBm</span>
      </label>

      <label className="solver-field">
        <span className="solver-field-label">Color by</span>
        <select value={colorBy} onChange={(e) => setColorBy(e.target.value as ColorBy)}>
          <option value="type">type</option>
          <option value="power">power</option>
          <option value="depth">depth</option>
        </select>
      </label>

      <label className="solver-check">
        <input
          type="checkbox"
          checked={lineWidthByPower}
          onChange={(e) => setLineWidthByPower(e.target.checked)}
        />
        Line width by power
      </label>
    </div>
  );
}

// ------------------------------------------------------- trajectory section

function firstRxPosition(): Vec3 {
  const scene = useAppStore.getState().scene;
  const rx = scene?.devices.find((d) => d.kind === "rx");
  return rx ? rx.position : [10, 0, 1.5];
}

/** Span for auto-seeded trajectories: most of the scene, capped at 30 m. */
function defaultSpan(): number {
  const b = useAppStore.getState().sceneBounds;
  if (!b) return 30;
  const ext = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]);
  return Math.max(1, Math.min(30, ext * 0.6));
}

/** Seed start/end from the first RX walking toward the scene center so the
 *  path stays inside the geometry (audit: +30 m constant left small rooms). */
function seededEndpoints(): { start: Vec3; end: Vec3 } {
  const start = firstRxPosition();
  const b = useAppStore.getState().sceneBounds;
  const span = defaultSpan();
  let dir: [number, number] = [1, 0];
  if (b) {
    const cx = (b.min[0] + b.max[0]) / 2;
    const cy = (b.min[1] + b.max[1]) / 2;
    const dx = cx - start[0];
    const dy = cy - start[1];
    const len = Math.hypot(dx, dy);
    if (len > 0.5) dir = [dx / len, dy / len];
  }
  return { start, end: [start[0] + dir[0] * span, start[1] + dir[1] * span, start[2]] };
}

export function TrajectorySection() {
  const trajectory = useAppStore((s) => s.trajectory);
  const trajFrame = useAppStore((s) => s.trajFrame);
  const trajPlaying = useAppStore((s) => s.trajPlaying);
  const trajSpeed = useAppStore((s) => s.trajSpeed);
  const trajLoop = useAppStore((s) => s.trajLoop);
  const setTrajFrame = useAppStore((s) => s.setTrajFrame);
  const setTrajPlaying = useAppStore((s) => s.setTrajPlaying);
  const setTrajSpeed = useAppStore((s) => s.setTrajSpeed);
  const setTrajLoop = useAppStore((s) => s.setTrajLoop);
  const simulateTrajectory = useAppStore((s) => s.simulateTrajectory);
  const busy = useAppStore((s) => s.busy);
  const projectId = useAppStore((s) => s.projectId);
  const requestPick = useAppStore((s) => s.requestPick);
  const pickLabel = useAppStore((s) => s.pick?.label ?? null);
  const sceneBounds = useAppStore((s) => s.sceneBounds);

  // Default: first RX walking toward the scene center, span scaled to the
  // scene (falls back to +30 m in X when bounds are unknown).
  const [start, setStart] = useState<Vec3>(() => seededEndpoints().start);
  const [end, setEnd] = useState<Vec3>(() => seededEndpoints().end);
  const [numPoints, setNumPoints] = useState(8);
  const [dt, setDt] = useState(0.1);
  const [followTerrain, setFollowTerrain] = useState(false);
  // Scene routes: the routed receivers ARE the routes (Device.route); this
  // panel only chooses which of them join a run. Drawing or importing here
  // saves the route on the receiver (one undo step), like the inspector.
  const scene = useAppStore((s) => s.scene);
  const routed = useMemo(() => routedReceivers(scene), [scene]);
  // Per-run exclusions (panel-local): a receiver routed later joins by default.
  const [excludedIds, setExcludedIds] = useState<ReadonlySet<string>>(() => new Set());
  const includedIds = useMemo(
    () => new Set(routed.map((d) => d.id).filter((id) => !excludedIds.has(id))),
    [routed, excludedIds],
  );
  const [runChoice, setRunChoice] = useState<TrajRunMode | null>(null);
  const runMode = trajRunMode(runChoice, routed.length);
  // Saved routes start un-draped (the Scenario plays the stored waypoints).
  const [followTerrainRoutes, setFollowTerrainRoutes] = useState(false);
  // Receivers a route can be drawn for: not riding an actor.
  const drawableRx = useMemo(
    () =>
      scene
        ? scene.devices.filter((d) => d.kind === "rx" && riderActorId(scene, d.id) === null)
        : [],
    [scene],
  );
  const firstRx = scene?.devices.find((d) => d.kind === "rx") ?? null;
  const [routeUe, setRouteUe] = useState<string>("");
  // Fixed + moving UEs in one solve (scene-routes runs only).
  const [includeStaticRx, setIncludeStaticRx] = useState(false);
  const drawDeviceRoute = useAppStore((s) => s.drawDeviceRoute);
  const importDeviceRoute = useAppStore((s) => s.importDeviceRoute);
  const selectDevice = useAppStore((s) => s.selectDevice);
  const setMode = useAppStore((s) => s.setMode);
  // Waypoint JSON import: the backend normalizes cartesian/geographic points
  // to Z-up meters and flags waypoints that sit under the scene surface; the
  // store saves the result as the receiver's route.
  const trajFileRef = useRef<HTMLInputElement>(null);
  const importTrajectoryFile = async (e: { target: HTMLInputElement }) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // same file can be re-picked later
    if (!file || !projectId || !drawUe) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch (err) {
      useAppStore.setState({
        error: `trajectory import failed: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
    await importDeviceRoute(drawUe, parsed, ueHeight);
  };
  // Height above the clicked surface for picked/drawn waypoints (and the
  // follow-terrain snap height). Default = the first RX's authored height.
  const [ueHeight, setUeHeight] = useState<number>(() => {
    const z = firstRxPosition()[2];
    return Number.isFinite(z) && z > 0 ? Math.round(z * 100) / 100 : 1.5;
  });
  const drawUe = drawableRx.some((d) => d.id === routeUe)
    ? routeUe
    : (drawableRx.find((d) => !d.route) ?? drawableRx[0])?.id ?? "";
  const drawRoute = () => {
    if (drawUe) drawDeviceRoute(drawUe, ueHeight);
  };
  const run = trajectoryRunBody({
    mode: runMode,
    devices: scene?.devices ?? [],
    includedIds,
    numPoints,
    dtS: dt,
    start,
    end,
    followTerrain: runMode === "routes" ? followTerrainRoutes : followTerrain,
    followHeightM: ueHeight,
    includeStaticRx,
  });
  // Tracks whether the user has manually toggled the "Follow terrain" checkbox.
  // Provenance-driven defaults (drawn/picked route → ON, numeric entry → OFF)
  // only apply until the user takes over; after that we never override them.
  const followTouched = useRef(false);
  // Bounds usually arrive async right after project open; re-seed the
  // defaults once when they land unless the user already edited the fields.
  const touched = useRef(false);
  useEffect(() => {
    if (sceneBounds && !touched.current) {
      const seeded = seededEndpoints();
      setStart(seeded.start);
      setEnd(seeded.end);
    }
  }, [sceneBounds]);

  // Live preview of the planned path in the 3D viewer (cleared on unmount):
  // the straight start->end segment; none for scene routes (the viewer draws
  // each routed receiver's own dashed path). None while the dock card is
  // collapsed: the card stays mounted (audit B3) but a line whose owner is
  // hidden explains nothing (review REACT-3).
  const setTrajPreview = useAppStore((s) => s.setTrajPreview);
  const cardVisible = usePanelVisible();
  useEffect(() => {
    setTrajPreview(trajRunPreview(cardVisible, runMode, start, end));
    return () => setTrajPreview(null);
  }, [cardVisible, runMode, start, end, setTrajPreview]);

  const pickBoth = () => {
    requestPick({
      label: "Trajectory start → end",
      count: 2,
      target: "surface",
      heightOffset: ueHeight,
      onComplete: (pts) => {
        touched.current = true;
        setStart(pts[0]);
        setEnd(pts[1]);
        // Endpoints picked off the scene surface: default follow-terrain ON so
        // the straight line between them is draped onto the ground rather than
        // cutting through it (until the user overrides the checkbox).
        if (!followTouched.current) setFollowTerrain(true);
      },
    });
  };

  // Playback timer: advance frames by dt*1000/speed; stop at the last frame.
  // The played result's own time step; the panel's next-run step (scene
  // routes: from their pace and the include boxes) only when it has none.
  const runDt = trajectoryStepS(trajectory) ?? run?.dtS ?? dt;
  const dtRef = useRef(runDt);
  dtRef.current = runDt;
  useEffect(() => {
    if (!trajPlaying || !trajectory) return;
    const period = Math.max(30, (dtRef.current * 1000) / trajSpeed);
    const timer = setInterval(() => {
      const st = useAppStore.getState();
      const last = Math.max(0, trajectorySteps(st.trajectory) - 1);
      if (st.trajFrame >= last) {
        // Loop: wrap back to the start and keep playing; otherwise stop.
        if (st.trajLoop) {
          st.setTrajFrame(0);
        } else {
          st.setTrajPlaying(false);
        }
        return;
      }
      st.setTrajFrame(st.trajFrame + 1);
    }, period);
    return () => clearInterval(timer);
  }, [trajPlaying, trajSpeed, trajectory]);

  const disabled = busy !== null;
  // KPI card follows kpiUe AT ITS OWN frame (per-UE scrub bars can diverge
  // from the master frame).
  const ueIds = trajectoryUeIds(trajectory);
  const trajUeFrames = useAppStore((s) => s.trajUeFrames);
  const [kpiUe, setKpiUe] = useState<string>("");
  // The picked UE can go stale: this panel stays mounted across runs, so a
  // KPI choice from a previous trajectory (e.g. rx_001) survived into an
  // actor run that only routed rx_005 — the strip then showed the old id
  // with no samples. Fall back to the result's first UE when the pick no
  // longer exists in THIS result.
  const kpiUeId = (kpiUe && ueIds.includes(kpiUe) ? kpiUe : ueIds[0]) || "";
  const kpiSamples = samplesForUe(trajectory, kpiUeId);
  const kpiFrame = Math.max(
    0,
    Math.min(kpiSamples.length - 1, trajUeFrames[kpiUeId] ?? trajFrame),
  );
  const sample = kpiSamples[kpiFrame] ?? null;

  const vecField = (label: string, v: Vec3, onChange: (v: Vec3) => void) => (
    <label className="solver-field">
      <span className="solver-field-label">{label}</span>
      <span className="traj-vec">
        {[0, 1, 2].map((i) => (
          <input
            key={i}
            type="number"
            step={1}
            value={v[i]}
            disabled={disabled}
            onChange={(e) => {
              const next: Vec3 = [...v];
              next[i] = Number(e.target.value);
              onChange(next);
            }}
          />
        ))}
      </span>
    </label>
  );

  const kpi = (label: string, value: string, title?: string) => (
    <div className="traj-kpi" title={title}>
      <span className="traj-kpi-label">{label}</span>
      <span className="traj-kpi-value mono">{value}</span>
    </div>
  );

  const fmt = (v: number | null, unit: string, digits = 1) =>
    v === null ? "—" : `${v.toFixed(digits)} ${unit}`;

  const picking = pickLabel === "Trajectory start → end";
  const drawing = pickLabel?.startsWith("Route for ") ?? false;
  const straightRx = firstRx
    ? `Moves ${firstRx.id} (the first receiver).` +
      (firstRx.route ? " It has a saved route; this run ignores it." : "")
    : "Needs a receiver in the scene.";
  const toggleIncluded = (id: string, on: boolean) =>
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (on) next.delete(id);
      else next.add(id);
      return next;
    });
  const nIncluded = run?.body.routes?.length ?? 0;
  return (
    <div className="traj-section">
      <div className="solver-field" role="radiogroup" aria-label="Run">
        <span className="solver-field-label">Run:</span>
        <span className="traj-run-choice">
          <label className="solver-check" title="Run the receivers' saved routes (edit them in Visual › Inspector › Route)">
            <input
              type="radio"
              name="traj-run"
              checked={runMode === "routes"}
              disabled={disabled || routed.length === 0}
              onChange={() => setRunChoice("routes")}
            />
            Scene routes ({routed.length} receiver{routed.length === 1 ? "" : "s"})
          </label>
          <label className="solver-check" title="Move one receiver along a straight line for this run only">
            <input
              type="radio"
              name="traj-run"
              checked={runMode === "straight"}
              disabled={disabled}
              onChange={() => setRunChoice("straight")}
            />
            Straight line start → end (not saved)
            <span className="hint" style={{ marginLeft: 6 }}>
              {straightRx}
            </span>
          </label>
        </span>
      </div>
      {runMode === "straight" && (
        <>
          <div className="panel-actions">
            <button
              className={"primary" + (picking ? " picking" : "")}
              disabled={disabled}
              title="Click two points in the 3D view: first the start, then the end (Esc cancels)"
              onClick={pickBoth}
            >
              {picking ? "Click start, then end… (Esc)" : "⌖ Pick start → end in viewport"}
            </button>
            <button
              disabled={disabled}
              title="Seed the Start/End fields: start at the current first RX position, walking toward the scene center"
              onClick={() => {
                touched.current = true;
                const seeded = seededEndpoints();
                setStart(seeded.start);
                setEnd(seeded.end);
                // Numeric/straight-line entry: default follow-terrain OFF (the
                // endpoints are absolute coordinates, not surface picks).
                if (!followTouched.current) setFollowTerrain(false);
              }}
            >
              Start at RX
            </button>
          </div>
          {vecField("Start", start, (v) => {
            touched.current = true;
            setStart(v);
            if (!followTouched.current) setFollowTerrain(false);
          })}
          {vecField("End", end, (v) => {
            touched.current = true;
            setEnd(v);
            if (!followTouched.current) setFollowTerrain(false);
          })}
          <p className="hint">
            X east · Y north · Z up (m). The dashed yellow line in the viewer
            previews this path.
          </p>
        </>
      )}
      {runMode === "routes" && (
        <div className="traj-routes">
          {routed.map((d) => (
            <div key={d.id} className="traj-route-row">
              <label className="solver-check" title="Include in this run">
                <input
                  type="checkbox"
                  checked={includedIds.has(d.id)}
                  disabled={disabled}
                  onChange={(e) => toggleIncluded(d.id, e.target.checked)}
                />
                <span className="mono">{routeRowText(d)}</span>
              </label>
              <button
                disabled={disabled}
                title={`Select ${d.id} in Visual mode to edit its route in the inspector`}
                onClick={() => {
                  selectDevice(d.id);
                  setMode("visual");
                }}
              >
                Edit in Visual
              </button>
            </div>
          ))}
          {run && (
            <p className="hint">
              Time step {run.dtS.toFixed(3)} s (from the routes' pace)
            </p>
          )}
          {run?.notes.map((n) => (
            <p key={n} className="hint">
              {n}
            </p>
          ))}
          {!run && <p className="hint">Include at least one receiver to run its route.</p>}
        </div>
      )}
      <div className="panel-actions">
        {drawableRx.length > 1 && (
          <select
            value={drawUe}
            disabled={disabled || drawing}
            title="Receiver whose route is drawn or imported (saved on the receiver)"
            onChange={(e) => setRouteUe(e.target.value)}
          >
            {drawableRx.map((d) => (
              <option key={d.id} value={d.id}>
                {d.id}
                {d.route ? " (redraw)" : ""}
              </option>
            ))}
          </select>
        )}
        <button
          className={drawing ? "picking" : ""}
          disabled={disabled || !drawUe}
          title={
            drawUe
              ? `Draw ${drawUe}'s route: it starts at the receiver; click the next points in the 3D view, then Finish, Enter or Esc saves (× discards)`
              : "No receiver can get a route here (receivers riding an actor follow the actor)"
          }
          onClick={drawRoute}
        >
          {drawing ? "Click points… Enter or Esc saves" : "Draw from here"}
        </button>
        <button
          disabled={disabled || !drawUe || !projectId}
          title="Load the receiver's route from a JSON file (cartesian x/y/z or geographic lat/lon — auto-detected; underground points are flagged). See docs/point_import.md"
          onClick={() => trajFileRef.current?.click()}
        >
          ⤓ Import JSON…
        </button>
        <input
          ref={trajFileRef}
          type="file"
          accept="application/json,.json"
          style={{ display: "none" }}
          onChange={(e) => void importTrajectoryFile(e)}
        />
      </div>
      {runMode === "routes" ? (
        <label
          className="solver-check"
          title="Drape each route waypoint onto the scene surface + UE height when solving (outdoor slopes)."
        >
          <input
            type="checkbox"
            checked={followTerrainRoutes}
            disabled={disabled}
            onChange={(e) => setFollowTerrainRoutes(e.target.checked)}
          />
          Follow terrain
          <span className="hint" style={{ marginLeft: 6 }}>
            Drapes the routes at solve time; a Scenario uses the stored waypoints.
          </span>
        </label>
      ) : (
        <label
          className="solver-check"
          title="Drape the path onto the scene surface + UE height (outdoor); disable for indoor rooms."
        >
          <input
            type="checkbox"
            checked={followTerrain}
            disabled={disabled}
            onChange={(e) => {
              // A manual toggle takes over: provenance defaults stop overriding it.
              followTouched.current = true;
              setFollowTerrain(e.target.checked);
            }}
          />
          Follow terrain
          <span className="hint" style={{ marginLeft: 6 }}>
            drape each waypoint onto the surface below + UE height (outdoor slopes)
          </span>
        </label>
      )}
      {runMode === "routes" && (
        <label
          className="solver-check"
          title="Also solve every receiver not in this run at its fixed position each step, so fixed and moving UEs share one per-frame link table"
        >
          <input
            type="checkbox"
            checked={includeStaticRx}
            disabled={disabled}
            onChange={(e) => setIncludeStaticRx(e.target.checked)}
          />
          Include fixed UEs
          <span className="hint" style={{ marginLeft: 6 }}>
            receivers not in this run join every step at their scene position
          </span>
        </label>
      )}
      <label className="solver-field">
        <span className="solver-field-label">Num points</span>
        <span className="solver-field-input">
          <NumericInput
            min={2}
            max={200}
            step={1}
            value={numPoints}
            disabled={disabled}
            onChange={setNumPoints}
            clamp={(v) => Math.round(clampNum(v, 2, 200, 8))}
          />
        </span>
      </label>
      {runMode === "straight" && (
        <label className="solver-field">
          <span className="solver-field-label">dt</span>
          <span className="solver-field-input">
            <NumericInput
              min={0.001}
              step={0.05}
              value={dt}
              disabled={disabled}
              onChange={setDt}
              clamp={(v) => clampNum(v, 0.001, 1e6, 0.1)}
            />
            <span className="solver-unit">s</span>
          </span>
        </label>
      )}
      <label
        className="solver-field"
        title="Height above the clicked surface for picked/drawn waypoints (and the follow-terrain snap height) — keeps the UE above bumpy ground"
      >
        <span className="solver-field-label">UE height</span>
        <span className="solver-field-input">
          <NumericInput
            min={0}
            step={0.1}
            value={ueHeight}
            disabled={disabled}
            onChange={setUeHeight}
            clamp={(v) => clampNum(v, 0, 1e6, 1.5)}
          />
          <span className="solver-unit">m</span>
        </span>
      </label>
      <div className="panel-actions">
        <button
          className="primary"
          disabled={!projectId || disabled || !run}
          onClick={() => {
            if (run) void simulateTrajectory(run.body);
          }}
        >
          Simulate trajectory{nIncluded > 1 ? ` (${nIncluded} UEs)` : ""}
        </button>
      </div>

      {trajectory && trajectory.samples.length > 0 && (
        <PlaybackTrajectory
          trajectory={trajectory}
          trajFrame={trajFrame}
          trajPlaying={trajPlaying}
          trajSpeed={trajSpeed}
          trajLoop={trajLoop}
          setTrajFrame={setTrajFrame}
          setTrajPlaying={setTrajPlaying}
          setTrajSpeed={setTrajSpeed}
          setTrajLoop={setTrajLoop}
          sample={sample}
          ueIds={ueIds}
          kpiUe={kpiUe || ueIds[0] || ""}
          setKpiUe={setKpiUe}
          kpi={kpi}
          fmt={fmt}
        />
      )}
    </div>
  );
}

function PlaybackTrajectory({
  trajectory,
  trajFrame,
  trajPlaying,
  trajSpeed,
  trajLoop,
  setTrajFrame,
  setTrajPlaying,
  setTrajSpeed,
  setTrajLoop,
  sample,
  ueIds,
  kpiUe,
  setKpiUe,
  kpi,
  fmt,
}: {
  trajectory: TrajectoryResultSet;
  trajFrame: number;
  trajPlaying: boolean;
  trajSpeed: number;
  trajLoop: boolean;
  setTrajFrame: (f: number) => void;
  setTrajPlaying: (p: boolean) => void;
  setTrajSpeed: (s: number) => void;
  setTrajLoop: (l: boolean) => void;
  sample: TrajectoryResultSet["samples"][number] | null;
  ueIds: string[];
  kpiUe: string;
  setKpiUe: (ue: string) => void;
  kpi: (label: string, value: string, title?: string) => JSX.Element;
  fmt: (v: number | null, unit: string, digits?: number) => string;
}) {
  const last = Math.max(0, trajectorySteps(trajectory) - 1);
  const frame = Math.min(trajFrame, last);
  const atEnd = frame >= last;
  const hasFramePaths = (sample?.paths?.length ?? 0) > 0;
  // "SINR" once any sample carries co-channel interference from another TX;
  // otherwise the metric is plain SNR (interference-free link).
  const hasInterference = trajectory.samples.some((s) => s.interference_dbm != null);

  return (
    <div className="traj-playback">
      <div className="results-meta">
        <span className="mono">{trajectory.ue_id}</span>{" "}
        <span
          className="traj-kind"
          title="Time-series over a moving receiver (each waypoint re-solved) — distinct from the fixed-device results above"
        >
          moving UE
        </span>{" "}
        <StaleChip kind="trajectory" /> · {trajectory.samples.length} sample(s)
        {ueIds.length > 1 && <> · {ueIds.length} UEs</>} · backend{" "}
        <span className="mono">{trajectory.backend}</span>
        {hasFramePaths && <> · live rays</>}
        <button
          className="row-del"
          style={{ marginLeft: 8 }}
          title="Remove this trajectory result (clears the marker/trail/ray overlay immediately)"
          onClick={() => useAppStore.getState().removeTrajectory()}
        >
          ✕ Remove
        </button>
      </div>
      {ueIds.length > 1 && (
        <>
          {/* Per-UE scrub bars: each UE can be positioned independently; the
              master ▶ all / slider resets them and moves everyone together. */}
          <div className="traj-ue-bars">
            {ueIds.map((id, i) => (
              <UeScrubBar key={id} ueId={id} color={UE_COLORS[i % UE_COLORS.length]} />
            ))}
          </div>
          <label className="solver-field">
            <span className="solver-field-label">KPI UE</span>
            <select value={kpiUe} onChange={(e) => setKpiUe(e.target.value)}>
              {ueIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <div className="traj-transport">
        <button
          onClick={() => {
            if (atEnd && !trajPlaying) setTrajFrame(0);
            setTrajPlaying(!trajPlaying);
          }}
          title={
            ueIds.length > 1
              ? trajPlaying
                ? "Pause all UEs"
                : "Play ALL UEs together (resets individual scrubs)"
              : trajPlaying
                ? "Pause"
                : "Play"
          }
        >
          {trajPlaying ? "⏸" : ueIds.length > 1 ? "▶ all" : "▶"}
        </button>
        <input
          type="range"
          min={0}
          max={last}
          step={1}
          value={frame}
          onChange={(e) => setTrajFrame(Number(e.target.value))}
        />
        <span className="mono traj-frame-num">
          {frame + 1}/{last + 1}
        </span>
        <button
          className={"traj-loop" + (trajLoop ? " active" : "")}
          onClick={() => setTrajLoop(!trajLoop)}
          title={trajLoop ? "Repeat on" : "Repeat off"}
        >
          ⟳
        </button>
        <select
          value={trajSpeed}
          onChange={(e) => setTrajSpeed(Number(e.target.value))}
          title="Playback speed"
        >
          {[0.5, 1, 2, 4].map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
      </div>
      {sample && (
        <div className="traj-kpis">
          {kpi("t", `${sample.time_s.toFixed(2)} s`)}
          {kpi("pos", formatVec(sample.position, 1))}
          {kpi("RSS", fmt(sample.rss_dbm, "dBm"))}
          {kpi("Path gain", fmt(sample.path_gain_db, "dB"))}
          {kpi(
            hasInterference ? "SINR" : "SNR",
            fmt(sample.sinr_db, "dB"),
            hasInterference
              ? "S/(I+N) incl. co-channel interference from other TXs"
              : "SNR (no interference model — SINR equals SNR here)",
          )}
          {hasInterference &&
            kpi("Interference", fmt(sample.interference_dbm ?? null, "dBm"))}
          {kpi("RMS delay", fmt(sample.rms_delay_spread_ns, "ns", 2))}
          {kpi("Paths", String(sample.path_count))}
        </div>
      )}
    </div>
  );
}

// -------------------------------------------------------- scenario section

function LinkMetricsTable({ links }: { links: LinkMetrics[] }) {
  const fmt = (v: number | null, digits = 1) => (v === null ? "—" : v.toFixed(digits));
  if (links.length === 0) return <p className="hint">No links this frame.</p>;
  // Show "SINR" once any link carries co-channel interference from another TX,
  // otherwise the metric collapses to plain SNR. (Scenario LinkMetrics don't
  // carry interference today; read it defensively so this stays correct if the
  // backend adds it.)
  const hasInterference = links.some(
    (l) => (l as { interference_dbm?: number | null }).interference_dbm != null,
  );
  return (
    <div className="table-scroll">
      <table className="results-table">
        <thead>
          <tr>
            <th>tx</th>
            <th>rx</th>
            <th>RSS</th>
            {hasInterference ? (
              <th title="S/(I+N) incl. co-channel interference from other TXs">SINR</th>
            ) : (
              <th title="SNR (no interference model — SINR equals SNR here)">SNR</th>
            )}
            <th>#p</th>
          </tr>
        </thead>
        <tbody>
          {links.map((l, i) => (
            <tr key={`${l.tx_id}_${l.rx_id}_${i}`}>
              <td className="mono">{l.tx_id}</td>
              <td className="mono">{l.rx_id}</td>
              <td className="mono">{fmt(l.rss_dbm)}</td>
              <td className="mono">{fmt(l.sinr_db)}</td>
              <td className="mono">{l.path_count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ScenarioPlayback({ scenario }: { scenario: ScenarioResultSet }) {
  const scenarioFrame = useAppStore((s) => s.scenarioFrame);
  const scenarioPlaying = useAppStore((s) => s.scenarioPlaying);
  const scenarioSpeed = useAppStore((s) => s.scenarioSpeed);
  const scenarioLoop = useAppStore((s) => s.scenarioLoop);
  const setScenarioFrame = useAppStore((s) => s.setScenarioFrame);
  const setScenarioPlaying = useAppStore((s) => s.setScenarioPlaying);
  const setScenarioSpeed = useAppStore((s) => s.setScenarioSpeed);
  const setScenarioLoop = useAppStore((s) => s.setScenarioLoop);
  const sensingSummary = useMemo(() => scenarioSensingSummary(scenario), [scenario]);

  const last = scenario.frames.length - 1;
  const frameIdx = Math.min(scenarioFrame, last);
  const frame = scenario.frames[frameIdx];
  const atEnd = frameIdx >= last;

  // Frame dt for the playback period (from the frame times, fallback 0.1 s).
  const dt =
    scenario.frames.length > 1
      ? Math.max(0.001, scenario.frames[1].time_s - scenario.frames[0].time_s)
      : 0.1;

  useEffect(() => {
    if (!scenarioPlaying) return;
    const period = Math.max(30, (dt * 1000) / scenarioSpeed);
    const timer = setInterval(() => {
      const st = useAppStore.getState();
      const lastFrame = (st.scenario?.frames.length ?? 1) - 1;
      if (st.scenarioFrame >= lastFrame) {
        if (st.scenarioLoop) {
          st.setScenarioFrame(0);
        } else {
          st.setScenarioPlaying(false);
        }
        return;
      }
      st.setScenarioFrame(st.scenarioFrame + 1);
    }, period);
    return () => clearInterval(timer);
  }, [scenarioPlaying, scenarioSpeed, dt]);

  return (
    <div className="traj-playback">
      <div className="results-meta">
        {scenario.frames.length} frame(s) · backend <span className="mono">{scenario.backend}</span>
      </div>
      <div className="traj-transport">
        <button
          onClick={() => {
            if (atEnd && !scenarioPlaying) setScenarioFrame(0);
            setScenarioPlaying(!scenarioPlaying);
          }}
          title={scenarioPlaying ? "Pause" : "Play"}
        >
          {scenarioPlaying ? "⏸" : "▶"}
        </button>
        <input
          type="range"
          min={0}
          max={last}
          step={1}
          value={frameIdx}
          onChange={(e) => setScenarioFrame(Number(e.target.value))}
        />
        <span className="mono traj-frame-num">
          {frameIdx + 1}/{last + 1}
        </span>
        <button
          className={"traj-loop" + (scenarioLoop ? " active" : "")}
          onClick={() => setScenarioLoop(!scenarioLoop)}
          title={scenarioLoop ? "Repeat on" : "Repeat off"}
        >
          ⟳
        </button>
        <select
          value={scenarioSpeed}
          onChange={(e) => setScenarioSpeed(Number(e.target.value))}
          title="Playback speed"
        >
          {[0.5, 1, 2, 4].map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
      </div>
      <div className="results-meta">
        t = <span className="mono">{frame.time_s.toFixed(2)} s</span> ·{" "}
        {frame.actor_states.length} actor(s) · {frame.device_states.length} device(s)
        {frame.paths && <> · {frame.paths.length} path(s)</>}
      </div>
      {sensingSummary && (
        <ScenarioSensingBlock
          scenario={scenario}
          summary={sensingSummary}
          sensing={frame.sensing ?? null}
        />
      )}
      <h4 style={{ marginTop: 8 }}>Link metrics</h4>
      <LinkMetricsTable links={frame.links} />
    </div>
  );
}

// ------------------------------------------------- scenario sensing (ISAC)

function fmtOr(v: number | null | undefined, digits: number, unit = ""): string {
  return v == null || !Number.isFinite(v) ? "—" : `${v.toFixed(digits)}${unit}`;
}

function fmtPct(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? "—" : `${Math.round(v * 100)}%`;
}

const ESTIMATE_STATUS_LABEL: Record<TargetEstimate["status"], string> = {
  ok: "ok",
  insufficient_links: "insufficient links",
  diverged: "diverged",
};

const LINK_RESULT_LABEL: Record<SensingLinkReport["reason"], string> = {
  detected: "✓",
  mti_rejected: "MTI",
  below_threshold: "<thr",
  no_echo: "no echo",
  cfar_miss: "CFAR miss",
};

/** Sensing part of the scenario playback panel: layer toggle, run summary
 *  and the current frame's readout. Rendered only for runs with sensing. */
function ScenarioSensingBlock({
  scenario,
  summary,
  sensing,
}: {
  scenario: ScenarioResultSet;
  summary: ScenarioSensingSummary;
  sensing: SensingFrame | null;
}) {
  const showScenarioSensing = useAppStore((s) => s.showScenarioSensing);
  const sensingWarnings = scenario.warnings.filter((w) => w.startsWith("sensing"));
  return (
    <div className="sensing-readout">
      <h4 style={{ marginTop: 8 }}>Sensing (ISAC)</h4>
      <label
        className="solver-check"
        title="Per-frame echoes (Doppler colors), estimated position marker, dashed estimated track and the true track"
      >
        <input
          type="checkbox"
          checked={showScenarioSensing}
          onChange={() => useAppStore.setState({ showScenarioSensing: !showScenarioSensing })}
        />
        Sensing layer
      </label>
      <ScenarioSensingSummaryTable summary={summary} />
      <h4 style={{ marginTop: 8 }}>This frame</h4>
      {sensing ? (
        <ScenarioSensingReadout sensing={sensing} />
      ) : (
        <p className="hint">No sensing in this frame.</p>
      )}
      {sensingWarnings.length > 0 && (
        <p className="hint" title={sensingWarnings.join("\n")}>
          {sensingWarnings[0]}
          {sensingWarnings.length > 1 && ` (+${sensingWarnings.length - 1} more)`}
        </p>
      )}
    </div>
  );
}

/** Whole-run sensing statistics per target, plus the run's detection constants. */
function ScenarioSensingSummaryTable({ summary }: { summary: ScenarioSensingSummary }) {
  const tracked = summary.target_ids.some(
    (id) => summary.targets[id]?.tracked_frames != null,
  );
  return (
    <>
      {summary.target_ids.length === 0 && (
        <p className="hint">No sensing targets: background-only run.</p>
      )}
      {summary.target_ids.length > 0 && (
        <div className="table-scroll">
          <table className="results-table">
            <thead>
              <tr>
                <th>target</th>
                <th title="Frames with at least one detected link">det</th>
                <th title="Frames with ≥3 geometrically distinct direct-echo links fused">≥3 links</th>
                <th title="Median position error over frames with an ok estimate">med err</th>
                <th title="90th-percentile position error over ok frames">p90 err</th>
                <th title="Median velocity error over ok frames">med v err</th>
                <th title="Median GDOP: position error per metre of range error">GDOP</th>
              </tr>
            </thead>
            <tbody>
              {summary.target_ids.map((id) => {
                const t = summary.targets[id];
                if (!t) return null;
                return (
                  <tr key={id}>
                    <td className="mono">{id}</td>
                    <td
                      className="mono"
                      title={`${t.detected_frames}/${t.frames} frames · per-link detection ${fmtPct(t.link_detection_rate)}`}
                    >
                      {fmtPct(t.detection_rate)}
                    </td>
                    <td
                      className="mono"
                      title={`${t.frames_ge3_links}/${t.frames} frames · ${t.ok_frames} ok estimate(s)`}
                    >
                      {fmtPct(t.frames_ge3_links_rate)}
                    </td>
                    <td className="mono">{fmtOr(t.median_position_error_m, 2, " m")}</td>
                    <td className="mono">{fmtOr(t.p90_position_error_m, 2, " m")}</td>
                    <td className="mono">{fmtOr(t.median_velocity_error_m_s, 2, " m/s")}</td>
                    <td className="mono">{fmtOr(t.median_gdop, 2)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {tracked && (
        <div className="table-scroll">
          <table className="results-table track-summary" title={summary.tracking_model ?? undefined}>
            <thead>
              <tr>
                <th title="EKF (filtered track)">EKF</th>
                <th title="Frames with a live track (init / tracking / coasting)">tracked</th>
                <th title="Frames predicted without an accepted measurement">coast</th>
                <th title="Frames whose track was dropped (after coast_max_frames, or σ above max_position_std_m)">
                  lost
                </th>
                <th title="Median filtered position error over tracked frames">med err</th>
                <th title="90th-percentile filtered position error">p90 err</th>
                <th title="Median filtered velocity error">med v err</th>
                <th title="Frames where the fusion was ok and the filtered error is below it · frames with a track but no ok fusion">
                  better / no fix
                </th>
              </tr>
            </thead>
            <tbody>
              {summary.target_ids.map((id) => {
                const t = summary.targets[id];
                if (!t || t.tracked_frames == null) return null;
                return (
                  <tr key={id}>
                    <td className="mono">{id}</td>
                    <td className="mono">
                      {t.tracked_frames}/{t.frames}
                    </td>
                    <td className="mono">{t.coasting_frames ?? "—"}</td>
                    <td
                      className="mono"
                      title={
                        t.lost_by_std_frames != null
                          ? `${t.lost_by_std_frames} drop(s) by the σ cap`
                          : undefined
                      }
                    >
                      {t.lost_frames ?? "—"}
                    </td>
                    <td className="mono">{fmtOr(t.median_track_position_error_m, 2, " m")}</td>
                    <td className="mono">{fmtOr(t.p90_track_position_error_m, 2, " m")}</td>
                    <td className="mono">{fmtOr(t.median_track_velocity_error_m_s, 2, " m/s")}</td>
                    <td className="mono">
                      {t.frames_improved_over_fusion ?? "—"} / {t.frames_track_without_fusion ?? "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {tracked && <TrackingExtrasLine summary={summary} />}
      {summary.sensing_rx_ids && summary.sensing_rx_ids.length > 0 && (
        <div
          className="results-meta"
          title="Bistatic radar receivers of this run; the comm link tables still cover every RX"
        >
          radar RX <span className="mono">{summary.sensing_rx_ids.join(", ")}</span>
          {summary.sensing_rx_rule && (
            <> ({SENSING_RX_RULE_LABEL[summary.sensing_rx_rule] ?? summary.sensing_rx_rule})</>
          )}
        </div>
      )}
      <div
        className="results-meta"
        title={
          `${summary.num_links} link(s) · range cell ${fmtOr(summary.bistatic_range_resolution_m, 2, " m")} (range sum)` +
          ` · Doppler cell ${fmtOr(summary.doppler_resolution_hz, 1, " Hz")}`
        }
      >
        noise <span className="mono">{fmtOr(summary.noise_floor_dbm, 1, " dBm")}</span> · gain{" "}
        <span className="mono">+{fmtOr(summary.integration_gain_db, 1, " dB")}</span> · thr{" "}
        <span className="mono">{fmtOr(summary.threshold_db, 1, " dB")}</span> · MTI{" "}
        <span className="mono">|f_D| &lt; {fmtOr(summary.mti_min_doppler_hz, 1, " Hz")}</span> (blind{" "}
        <span className="mono">{fmtOr(summary.mti_blind_speed_m_s, 2, " m/s")}</span>) · λ{" "}
        <span className="mono">
          {fmtOr(summary.wavelength_m != null ? summary.wavelength_m * 1000 : null, 1, " mm")}
        </span>
      </div>
      {summary.echo_model && (
        <div
          className="results-meta"
          title={
            summary.echo_model.note + (summary.link_rule ? `\nLink reports: ${summary.link_rule}.` : "")
          }
        >
          echo legs <span className="mono">{summary.echo_model.legs.join(" / ")}</span>
          {!summary.echo_model.rotational_doppler && " · rigid body (no micro-Doppler)"}
          {summary.rcs_seed_policy && (
            <>
              {" "}
              · RCS seed <span className="mono">{summary.rcs_seed_policy.policy}</span> (base{" "}
              <span className="mono">{summary.rcs_seed_policy.base_seed}</span>)
            </>
          )}
        </div>
      )}
      {summary.direct_path && <DirectPathLine summary={summary.direct_path} />}
      <SignalLevelSummary summary={summary} />
    </>
  );
}

/** "1.2e-4" style for small rates; "0" stays "0". */
function fmtRate(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (v === 0) return "0";
  return v >= 0.01 ? v.toFixed(3) : v.toExponential(1);
}

function AchievedPfaCell({ label, a, title }: { label: string; a?: AchievedPfa; title: string }) {
  if (!a) return null;
  const ci = a.ci95 ? ` [${fmtRate(a.ci95[0])}, ${fmtRate(a.ci95[1])}]` : "";
  return (
    <span title={`${title}: ${a.false_alarms} false alarm(s) in ${a.trials} trial(s), Clopper–Pearson 95 %${ci}`}>
      {label} <span className="mono">{fmtRate(a.pfa)}</span>
      <span className="hint">{ci}</span>
    </span>
  );
}

/** Track B run constants (v0.1.16): waveform numerology, background solve and
 *  the CFAR detector with its achieved false-alarm rates. Renders nothing for
 *  runs without those options. */
function SignalLevelSummary({ summary }: { summary: ScenarioSensingSummary }) {
  const num = summary.numerology;
  const bg = summary.background;
  const det = summary.detection;
  if (!num && !bg && !det) return null;
  const achieved = det?.achieved;
  return (
    <>
      {num && (
        <div
          className="results-meta"
          title={
            `${num.scs_hz / 1e3} kHz × ${num.n_active_sc} SC, ${num.symbols_per_cpi} symbols ` +
            `(${(num.cpi_eff_s * 1e3).toFixed(2)} ms) · pilots every ${num.subcarrier_step} SC / ` +
            `${num.symbol_step} symbol(s) · unambiguous ${(num.unambiguous_delay_s * 1e6).toFixed(2)} µs, ` +
            `±${(num.unambiguous_doppler_hz / 2).toFixed(0)} Hz`
          }
        >
          waveform <span className="mono">{num.grid_k}×{num.grid_n}</span> ={" "}
          <span className="mono">{num.n_re_per_cpi}</span> pilot REs · B_occ{" "}
          <span className="mono">{(num.b_occ_hz / 1e6).toFixed(2)} MHz</span> · range-sum cell{" "}
          <span className="mono">{fmtOr(num.bistatic_range_resolution_m, 2, " m")}</span>
        </div>
      )}
      {bg && (
        <div
          className="results-meta"
          title={
            `mechanisms: ${(bg.mechanisms ?? []).join(", ") || "—"} · depth ${bg.max_depth ?? "—"} · ` +
            `${bg.num_samples ?? "—"} samples · seed ${bg.seed ?? "—"} · cache ${bg.cache ?? "—"} · ` +
            `${bg.paths_stored ?? 0} path(s) stored (store ${bg.store ?? "both"}) · ` +
            `${bg.paths_dropped ?? 0} dropped (max ${bg.max_paths_per_link ?? "all"} per link)` +
            ((bg.failed_solves_h0 ?? 0) + (bg.failed_solves_h1 ?? 0) > 0
              ? ` · ${(bg.failed_solves_h0 ?? 0) + (bg.failed_solves_h1 ?? 0)} failed solve(s)`
              : "")
          }
        >
          background <span className="mono">{BACKGROUND_MODE_LABEL[bg.mode] ?? bg.mode}</span> ·
          solves H0 <span className="mono">{bg.solves_h0 ?? 0}</span> / H1{" "}
          <span className="mono">{bg.solves_h1 ?? 0}</span> · cache hits{" "}
          <span className="mono">{(bg.cache_hits_h0 ?? 0) + (bg.cache_hits_h1 ?? 0)}</span> ·{" "}
          <span className="mono">{fmtOr(bg.solve_s_total, 1, " s")}</span>
        </div>
      )}
      {det && (
        <div
          className="results-meta"
          title={
            `${det.detections_total ?? 0} detection(s), ${det.detections_stored ?? 0} stored · ` +
            `map ${det.map?.shape ? det.map.shape.join("×") : "—"} (${det.map?.window ?? "—"}, ` +
            `zero-pad ${det.map?.zero_pad ?? 1}) · false alarms include clutter and multipath ghosts`
          }
        >
          CFAR <span className="mono">{(det.cfar?.type ?? "ca").toUpperCase()}</span> ·{" "}
          {det.threshold?.kind === "h0_calibrated" ? "H0-calibrated" : "analytic"} thr{" "}
          <span className="mono">{fmtOr(det.threshold?.value, 2)}</span> · P_FA cell{" "}
          <span className="mono">{fmtRate(det.threshold?.pfa_cell)}</span>
          {det.threshold?.system_pfa != null && (
            <>
              {" "}
              · system <span className="mono">{fmtRate(det.threshold.system_pfa)}</span>
            </>
          )}
        </div>
      )}
      {achieved && (
        <div className="results-meta achieved-pfa">
          achieved P_FA{" "}
          <AchievedPfaCell label="cell" a={achieved.cell} title="Per tested map cell" />
          {achieved.link_frame && (
            <>
              {" · "}
              <AchievedPfaCell
                label="link·frame"
                a={achieved.link_frame}
                title="Maps (link × frame) with ≥1 false alarm"
              />
            </>
          )}
          {achieved.system && (
            <>
              {" · "}
              <AchievedPfaCell label="frame" a={achieved.system} title="Frames with ≥1 false alarm on any link" />
            </>
          )}
        </div>
      )}
    </>
  );
}

/** Current frame: one line per target plus the collapsible link table. */
const DIRECT_MODE_LABEL: Record<string, string> = {
  keep: "kept",
  ideal_cancel: "cancelled",
  residual: "residual",
  reference_cancel: "reference cancel",
};

/** metadata.sensing.direct_path (#25): the modes and, per link, the direct
 *  path's power before / after the treatment (dB re the TX power). */
function DirectPathLine({ summary }: { summary: NonNullable<ScenarioSensingSummary["direct_path"]> }) {
  const fmt = (v: number | null) => (v == null ? "—" : `${v.toFixed(1)} dB`);
  const title = [
    summary.note,
    ...Object.entries(summary.links).map(
      ([link, r]) =>
        `${link} (${r.colocated ? "co-located" : "bistatic"}, ${r.source}): ` +
        `${fmt(r.direct_power_db_before)} → ${fmt(r.direct_power_db_after)}`,
    ),
  ].join("\n");
  const mode = (m: string, r: number) =>
    DIRECT_MODE_LABEL[m] + (m === "residual" || m === "reference_cancel" ? ` ${r} dB` : "");
  return (
    <div className="results-meta" title={title}>
      direct path · co-located{" "}
      <span className="mono">{mode(summary.colocated.mode, summary.colocated.residual_db)}</span> ·
      bistatic <span className="mono">{mode(summary.bistatic.mode, summary.bistatic.residual_db)}</span>
    </div>
  );
}

function ScenarioSensingReadout({ sensing }: { sensing: SensingFrame }) {
  const multiTarget = new Set(sensing.links.map((l) => l.target_id)).size > 1;
  return (
    <>
      {sensing.estimates.length === 0 && <p className="hint">No target estimates this frame.</p>}
      {sensing.estimates.map((e) => {
        const n = sensing.links.filter((l) => l.target_id === e.target_id).length;
        return (
          <div
            key={e.target_id}
            className={"mono " + (e.status === "ok" ? "sensing-ok" : "sensing-miss")}
            title={e.links_used.length > 0 ? `fused: ${e.links_used.join(", ")}` : undefined}
          >
            {e.target_id}: {e.n_links_detected}/{n} links · {e.n_links_used} fused ·{" "}
            {ESTIMATE_STATUS_LABEL[e.status] ?? e.status} · err {fmtOr(e.position_error_m, 2, " m")} · v
            err {fmtOr(e.velocity_error_m_s, 2, " m/s")} · GDOP {fmtOr(e.gdop, 2)}
            {e.track_status != null && <TrackReadout e={e} />}
          </div>
        );
      })}
      <Collapsible title={`Link detections (${sensing.links.length})`}>
        <SensingLinkTable links={sensing.links} showTarget={multiTarget} />
      </Collapsible>
      {sensing.background_meta && <BackgroundFrameLine sensing={sensing} />}
      {sensing.rcs_seed != null && (
        <div className="results-meta" title="Seed of this frame's echo (RCS) solve (sensing.rcs_seed_policy)">
          echo seed <span className="mono">{sensing.rcs_seed}</span>
        </div>
      )}
      {sensing.detections != null && (
        <Collapsible title={`CFAR detections (${sensing.detections.length})`}>
          <CfarDetectionTable detections={sensing.detections} links={sensing.links} />
        </Collapsible>
      )}
    </>
  );
}

/** This frame's background solve: path counts and where the paths live
 *  (a static_nodes cache hit reuses an earlier frame's lists). */
function BackgroundFrameLine({ sensing }: { sensing: SensingFrame }) {
  const meta = sensing.background_meta!;
  const part = (name: string, h: typeof meta.h0) => {
    if (!h) return null;
    const powers = Object.entries(h.total_power_db ?? {})
      .map(([k, v]) => `${k} ${fmtOr(v, 1, " dB")}`)
      .join("\n");
    return (
      <span title={powers || undefined}>
        {name} <span className="mono">{h.num_paths ?? 0}</span> path(s)
        {h.cache_hit ? ` (frame ${h.source_frame})` : h.solved ? ` (${fmtOr(h.solve_s, 2, " s")})` : ""}
      </span>
    );
  };
  return (
    <div
      className="results-meta"
      title={`${(meta.mechanisms ?? []).join(", ")} · depth ${meta.max_depth} · ${meta.num_samples} samples`}
    >
      background {part("H0", meta.h0)}
      {meta.h0 && meta.h1 && " · "}
      {part("H1", meta.h1)}
    </div>
  );
}

/** One frame's CFAR detections (strongest first per link); "target" marks the
 *  detection a link report matched inside its oracle gate. */
function CfarDetectionTable({
  detections,
  links,
}: {
  detections: SensingDetection[];
  links: SensingLinkReport[];
}) {
  if (detections.length === 0) return <p className="hint">No CFAR detections this frame.</p>;
  const matched = new Map<number, string>();
  for (const l of links) {
    if (l.detection_index != null) matched.set(l.detection_index, l.target_id);
  }
  return (
    <div className="table-scroll">
      <table className="results-table">
        <thead>
          <tr>
            <th>tx</th>
            <th>rx</th>
            <th title="Interpolated bistatic range sum c·τ">R m</th>
            <th title="Interpolated Doppler, + = closing">f_D Hz</th>
            <th title="CFAR statistic over its threshold">stat/thr dB</th>
            <th title="Estimated cell SNR (unbiased noise mean)">SNR dB</th>
            <th title="Target whose oracle gate matched this detection; blank = false alarm or ghost">match</th>
          </tr>
        </thead>
        <tbody>
          {detections.map((d, i) => (
            <tr key={`${d.tx_id}_${d.rx_id}_${d.cell_tau}_${d.cell_nu}_${i}`}>
              <td className="mono">{d.tx_id}</td>
              <td className="mono">{d.rx_id}</td>
              <td className="mono" title={`cell τ ${d.cell_tau} · ${fmtOr(d.delay_ns, 1, " ns")}`}>
                {fmtOr(d.range_sum_m, 2)}
              </td>
              <td className="mono" title={`cell ν ${d.cell_nu}`}>
                {d.doppler_hz > 0 ? "+" : ""}
                {fmtOr(d.doppler_hz, 1)}
              </td>
              <td className="mono">
                {fmtOr(d.threshold > 0 ? 10 * Math.log10(d.statistic / d.threshold) : null, 1)}
              </td>
              <td className="mono">{fmtOr(d.snr_est_db, 1)}</td>
              <td className={"mono " + (matched.has(i) ? "sensing-ok" : "")}>
                {matched.get(i) ?? ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const TRACK_STATUS_TITLE: Record<TrackStatus, string> = {
  none: "no track yet (waiting for an ok fusion)",
  init: "track started from this frame's fusion",
  tracking: "≥1 range/Doppler measurement accepted this frame",
  coasting: "prediction only: no accepted measurement this frame",
  lost: "dropped after too many frames without an accepted measurement",
};

const ASSOCIATION_LABEL: Record<AssociationMethod, string> = {
  oracle: "Oracle (labels)",
  nn: "NN",
  gnn: "GNN",
  jpda: "JPDA",
};

/** "N frames (N_eff 12.3 effective)": the ANEES interval is chi-square over
 *  the effective sample N_eff = N (1 - rho) / (1 + rho) (lag-1 correlation);
 *  runs stored before nees_n_eff existed show N only. */
function neesSampleText(frames: number | undefined, nEff: number | null | undefined): string {
  const n = `${frames ?? "—"} frames`;
  return nEff != null ? `${n} (N_eff ${fmtOr(nEff, 1)} effective)` : n;
}

/** Run-level truth-free association (#26) and NIS / NEES consistency (#27)
 *  of a tracked scenario; nothing for a v0.1.16-style run. */
function TrackingExtrasLine({ summary }: { summary: ScenarioSensingSummary }) {
  const assoc = summary.association;
  const rows = summary.target_ids
    .map((id) => [id, summary.targets[id]] as const)
    .filter(([, t]) => t && (t.assoc_assigned != null || t.anees != null));
  if (!assoc && rows.length === 0) return null;
  return (
    <>
      {assoc && (
        <div className="results-meta" title={assoc.note}>
          association <span className="mono">{assoc.method.toUpperCase()}</span> · gate χ²{" "}
          <span className="mono">{assoc.gate_chi2}</span> ({assoc.measurements.join(" + ")}) ·{" "}
          {assoc.tracks_started} track(s) started, {assoc.false_tracks} false
        </div>
      )}
      {rows.map(([id, t]) => (
        <div
          key={id}
          className="results-meta"
          title={
            t.anees_interval_95
              ? `ANEES 95 % interval over ${neesSampleText(t.nees_frames, t.nees_n_eff)}: ${fmtOr(t.anees_interval_95[0], 2)}–${fmtOr(t.anees_interval_95[1], 2)} (6 dof); position ${fmtOr(t.anees_pos_interval_95?.[0] ?? null, 2)}–${fmtOr(t.anees_pos_interval_95?.[1] ?? null, 2)} (3 dof${t.nees_pos_n_eff != null ? `, N_eff ${fmtOr(t.nees_pos_n_eff, 1)}` : ""})`
              : undefined
          }
        >
          <span className="mono">{id}</span>
          {t.assoc_assigned != null && (
            <>
              {" "}
              · taken {t.assoc_assigned}, misassoc. {t.assoc_misassociated ?? 0}, missed{" "}
              {t.assoc_missed ?? 0}
              {(t.duplicate_track_frames ?? 0) > 0 && (
                <span title="Frames with more than one live track labelled with this target (the reported one has the most measurements that frame)">
                  , duplicate-track frames {t.duplicate_track_frames}
                </span>
              )}
            </>
          )}
          {t.anees != null && (
            <>
              {" "}
              · ANEES {fmtOr(t.anees, 2)} (pos {fmtOr(t.anees_pos ?? null, 2)}) · NEES in 95 %{" "}
              {fmtPct(t.nees_in_95 ?? 0)} · mean NIS {fmtOr(t.mean_nis ?? null, 1)} /{" "}
              {fmtOr(t.mean_nis_dof ?? null, 1)} dof
            </>
          )}
        </div>
      ))}
    </>
  );
}

/** EKF part of a frame's target line: status, filtered error (next to the
 *  fusion error), expected RMS error and accepted / gated measurements. */
function TrackReadout({ e }: { e: TargetEstimate }) {
  const st = e.track_status!;
  const tip =
    `${TRACK_STATUS_TITLE[st] ?? st}` +
    ` · v err ${fmtOr(e.track_velocity_error_m_s, 2, " m/s")}` +
    ` · ${e.track_updates ?? 0} update(s), ${e.track_gated ?? 0} gated` +
    (e.track_id != null
      ? `\n${e.track_id}: ${e.assoc_assigned ?? 0} measurement(s) taken, ` +
        `${e.assoc_misassociated ?? 0} not this target's, ${e.assoc_missed ?? 0} link(s) missed (truth-scored)`
      : "") +
    (e.track_nees != null
      ? `\nNEES ${fmtOr(e.track_nees, 2)} (6 dof) · position ${fmtOr(e.track_nees_pos, 2)} (3 dof)`
      : "");
  return (
    <span className={"track-readout track-" + st} title={tip}>
      {" "}
      · EKF {st}
      {e.track_position_error_m != null && <> · err {fmtOr(e.track_position_error_m, 2, " m")}</>}
      {e.track_position_std_m != null && <> (σ {fmtOr(e.track_position_std_m, 2, " m")})</>}
      {e.track_nis != null && (
        <> · NIS {fmtOr(e.track_nis, 1)}/{e.track_nis_dof ?? 0}</>
      )}
      {e.assoc_misassociated != null && e.assoc_misassociated > 0 && (
        <> · {e.assoc_misassociated} misassoc.</>
      )}
    </span>
  );
}

/** Per-link detection table of one frame (exact solver values; the noisy
 *  measurement fusion used is in the cell tooltip). */
function SensingLinkTable({
  links,
  showTarget,
}: {
  links: SensingLinkReport[];
  showTarget: boolean;
}) {
  if (links.length === 0) return <p className="hint">No sensing links this frame.</p>;
  const hasPd = links.some((l) => l.pd != null);
  const hasPdMc = links.some((l) => l.pd_mc != null);
  return (
    <div className="table-scroll">
      <table className="results-table">
        <thead>
          <tr>
            <th>tx</th>
            <th>rx</th>
            {showTarget && <th>target</th>}
            <th title="Bistatic range sum c·τ of the reported echo">R m</th>
            <th title="Doppler, + = closing">f_D Hz</th>
            <th title="Post-integration SNR">SNR dB</th>
            {hasPd && (
              <th title="Pd of this SNR under the run's detector model at its Pfa (detection itself stays SNR ≥ threshold)">
                Pd
              </th>
            )}
            {hasPdMc && <th title="Monte Carlo estimate of Pd">Pd MC</th>}
            <th title="✓ detected · MTI rejected by the MTI notch · <thr below threshold · CFAR miss: no CFAR detection inside the oracle gate · mp = multipath echo (not fused)">
              result
            </th>
          </tr>
        </thead>
        <tbody>
          {links.map((l, i) => (
            <tr key={`${l.tx_id}_${l.rx_id}_${l.target_id}_${i}`}>
              <td className="mono">{l.tx_id}</td>
              <td className="mono">{l.rx_id}</td>
              {showTarget && <td className="mono">{l.target_id}</td>}
              <td className="mono" title={`measured ${fmtOr(l.measured_range_m, 2, " m")}`}>
                {fmtOr(l.bistatic_range_m, 2)}
              </td>
              <td className="mono" title={`measured ${fmtOr(l.measured_doppler_hz, 1, " Hz")}`}>
                {l.doppler_hz != null && l.doppler_hz > 0 ? "+" : ""}
                {fmtOr(l.doppler_hz, 1)}
              </td>
              <td className="mono">{fmtOr(l.snr_db, 1)}</td>
              {hasPd && <td className="mono">{fmtOr(l.pd, 3)}</td>}
              {hasPdMc && <td className="mono">{fmtOr(l.pd_mc, 3)}</td>}
              <td className={"mono " + (l.detected ? "sensing-ok" : "sensing-miss")}>
                {LINK_RESULT_LABEL[l.reason] ?? l.reason}
                {l.multipath && " mp"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One UE's independent scrub bar (multi-UE playback): missing override =
 *  follows the master frame; sliding sets only this UE's frame. */
function UeScrubBar({ ueId, color }: { ueId: string; color: string }) {
  const trajectory = useAppStore((s) => s.trajectory);
  const trajFrame = useAppStore((s) => s.trajFrame);
  const frameOverride = useAppStore((s) => s.trajUeFrames[ueId]);
  const setTrajUeFrame = useAppStore((s) => s.setTrajUeFrame);
  const last = Math.max(0, trajectorySteps(trajectory) - 1);
  const frame = Math.min(frameOverride ?? trajFrame, last);
  return (
    <div className="traj-ue-bar" title={`Scrub ${ueId} independently`}>
      <span className="traj-ue-dot" style={{ background: color }} />
      <span className="mono traj-ue-name">{ueId}</span>
      <input
        type="range"
        min={0}
        max={last}
        step={1}
        value={frame}
        onChange={(e) => setTrajUeFrame(ueId, Number(e.target.value))}
      />
      <span className="mono traj-frame-num">
        {frame + 1}/{last + 1}
      </span>
    </div>
  );
}

/** Select the receiver trajectory as the source of positions and rays. */
function TrajectoryRaysToggle() {
  const trajectory = useAppStore((s) => s.trajectory);
  const showTrajectoryRays = useAppStore((s) => s.showTrajectoryRays);
  const toggleOverlay = useAppStore((s) => s.toggleOverlay);
  const has = !!trajectory?.samples.length;
  return (
    <label
      className={has ? "" : "disabled"}
      title="Show receivers at their trajectory waypoints. Rays shows the paths for this frame."
    >
      <input
        type="checkbox"
        checked={showTrajectoryRays}
        disabled={!has}
        onChange={() => toggleOverlay("trajectoryRays")}
      />{" "}
      UE trajectory
    </label>
  );
}

/** "Scenario" checkbox in the overlay-toggles row: mirrors Rays/Radio map.
 *  Checking it hands the device/actor layers to scenario playback. */
function ScenarioOverlayToggle() {
  const scenario = useAppStore((s) => s.scenario);
  const showScenario = useAppStore((s) => s.showScenario);
  const has = scenario !== null && scenario.frames.length > 0;
  return (
    <label className={has ? "" : "disabled"} title="Scenario playback replaces the static devices/actors while ON">
      <input
        type="checkbox"
        checked={showScenario}
        disabled={!has}
        onChange={() => useAppStore.setState(motionLayers(showScenario ? "static" : "scenario"))}
      />{" "}
      Scenario
    </label>
  );
}

const SENSING_TRACK_HINT =
  "MTI rejects |f_D| < 1/CPI; needs ≥1 actor bound as sensing target";

const SENSING_TARGETLESS_HINT =
  "No actor is bound as a sensing target: this runs the background (clutter) solve only";

const BACKGROUND_MODE_LABEL: Record<BackgroundMode, string> = {
  off: "Off",
  h0_removed: "H0 (removed)",
  h1_absorber: "H1 (absorber)",
  both: "H0 + H1",
};

const BACKGROUND_HINT =
  "TX → sensing-RX clutter paths per frame (PathSolver, diffuse on). H0 removes the " +
  "target actors, H1 keeps them as absorbers; static nodes solve once and reuse it. " +
  "The CFAR map adds H1 (else H0) to the echoes.";

const DIRECT_PATH_HINT =
  "Direct path in the CFAR map, the H0 calibration and the channel export (#25). Keep: the " +
  "background's LoS as solved (v0.1.16): no leakage at an RX on the TX position, the full " +
  "free-space leakage 1 µm to 1 m away. Ideal cancel removes it; residual / reference " +
  "cancel leave it at its power + residual dB (a co-located RX without a solved LoS gets a " +
  "-30 dB coupling; a bistatic RX without any background a free-space LoS)";

const CFAR_HINT =
  "CA-CFAR (guard 1×1, train 8×4) on each link's Hann-windowed delay-Doppler map " +
  "(echo + background + thermal noise per RE); needs a waveform preset. With a " +
  "background the static clutter and direct path sit at 0 Hz and mask nearby echoes: " +
  "clutter removal (mean subtract) takes them out";

const CLUTTER_HINT =
  "Mean subtract removes each subcarrier's slow-time mean (everything static, 0 Hz) " +
  "before the Doppler FFT; 0 Hz is then not tested. Auto: on when Background is on";

const SENSING_RX_HINT =
  "Auto: RX within 1 m of a TX (monostatic/TRP receivers); if none, every RX. " +
  "Other RX keep their comm links.";

/** Backend COLOCATED_SENSING_RX_M: an rx this close to a tx is its radar receiver. */
const COLOCATED_SENSING_RX_M = 1.0;

const SENSING_RX_RULE_LABEL: Record<string, string> = {
  explicit: "selected",
  colocated: "auto: within 1 m of a TX",
  all_rx: "auto: every RX",
};

/** Clamp a number input on commit (live clamping fights partial typing). */
function clampNum(v: number, lo: number, hi: number, fallback: number): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
}

export function ScenarioSection() {
  const scenario = useAppStore((s) => s.scenario);
  const simulateScenario = useAppStore((s) => s.simulateScenario);
  const removeScenario = useAppStore((s) => s.removeScenario);
  const showScenario = useAppStore((s) => s.showScenario);
  const busy = useAppStore((s) => s.busy);
  const projectId = useAppStore((s) => s.projectId);
  const disabled = busy !== null;

  const [numFrames, setNumFrames] = useState(20);
  const [dt, setDt] = useState(0.1);
  const scene = useAppStore((s) => s.scene);
  const receiverRuns = (scene?.result_sets ?? []).filter((ref) => ref.kind === "trajectory").reverse();
  const scenarioId = scenario?.result_id ?? null;
  const [routeSelection, setRouteSelection] = useState<{
    projectId: string | null;
    scenarioId: string | null;
    routeId: string;
  } | null>(null);
  const routeId = routeSelection && routeSelection.projectId === projectId && routeSelection.scenarioId === scenarioId
    ? routeSelection.routeId
    : scenario?.metadata.trajectory_result_id;
  const receiverRoute = receiverRuns.find((ref) => ref.result_id === routeId)?.result_id ?? "";
  // The frames' span vs the longest route or actor pass (Fit sets dt only).
  const durationHint = scenarioDurationHint(
    scene,
    Math.round(clampNum(numFrames, 1, 500, 20)),
    clampNum(dt, 0.001, 1e6, 0.1),
  );
  const sensingAvailable = (scene?.actors ?? []).some(
    (a) => a.sensing != null && a.sensing.enabled !== false,
  );
  const [sensingOn, setSensingOn] = useState(false);
  const [thresholdDb, setThresholdDb] = useState(13);
  const [cpiMs, setCpiMs] = useState(10);
  // UI default only (the schema default stays 1): +36 dB lets the Sample
  // Demo's 3.5 GHz sensing config detect its drone out of the box.
  const [cpiPulses, setCpiPulses] = useState(4096);
  const [measurementNoise, setMeasurementNoise] = useState(false);
  // v0.1.17 (#32(a), #17): RCSSolver determinism and the echo-solve seed.
  const [rcsDeterministic, setRcsDeterministic] = useState(false);
  const [rcsSeedPolicy, setRcsSeedPolicy] = useState<RcsSeedPolicy>("fixed");
  // v0.1.17 (#25): direct path / TX leakage in the map; keep = v0.1.16.
  const [coDirect, setCoDirect] = useState<ColocatedDirectMode>("keep");
  const [coResidual, setCoResidual] = useState(-60);
  const [biDirect, setBiDirect] = useState<BistaticDirectMode>("keep");
  const [biResidual, setBiResidual] = useState(-40);
  const [trackingOn, setTrackingOn] = useState(false);
  const [accelSigma, setAccelSigma] = useState(2);
  const [gateChi2, setGateChi2] = useState(16);
  const [maxStd, setMaxStd] = useState(25);
  // v0.1.17 (#26, #27): association, filter options, diagnostics, fusion tie-break.
  const [association, setAssociation] = useState<AssociationMethod>("oracle");
  const [assocGate, setAssocGate] = useState(9.21);
  // association_measurements: both components (default, key not sent) or range only.
  const [assocRangeOnly, setAssocRangeOnly] = useState(false);
  const [rInflation, setRInflation] = useState(1);
  const [trackFilter, setTrackFilter] = useState<TrackFilter>("ekf");
  const [processModel, setProcessModel] = useState<ProcessModel>("dwna");
  const [singerTau, setSingerTau] = useState(2);
  const [diagnostics, setDiagnostics] = useState(false);
  const [tieBreak, setTieBreak] = useState<TieBreak>("ground");
  const retrackScenario = useAppStore((s) => s.retrackScenario);
  // Explicit radar receivers; empty = Auto (the key is not sent).
  const [sensingRxIds, setSensingRxIds] = useState<string[]>([]);
  // Track B (v0.1.16): waveform numerology, background solve, CFAR detection.
  const [waveformPreset, setWaveformPreset] = useState<WaveformPresetId>("none");
  const [backgroundMode, setBackgroundMode] = useState<BackgroundMode>("off");
  const [detectionMode, setDetectionMode] = useState<"threshold" | "cfar">("threshold");
  const [pfaCell, setPfaCell] = useState(1e-4);
  // auto: mean_subtract when a background is solved (direct-path masking).
  const [clutterRemoval, setClutterRemoval] = useState<"auto" | "none" | "mean_subtract">(
    "auto",
  );
  // "" = analytic threshold from pfaCell; else a stored H0 ensemble or
  // background-only scenario result id.
  const [h0ResultId, setH0ResultId] = useState("");
  // Without a sensing target only a background-only run is possible, so the
  // background cannot be off then.
  const effectiveBackground: BackgroundMode =
    !sensingAvailable && backgroundMode === "off" ? "h0_removed" : backgroundMode;
  const sensingActive = sensingOn;
  const preset = waveformPreset === "none" ? null : WAVEFORM_PRESETS[waveformPreset];
  const cfarActive = preset !== null && detectionMode === "cfar";
  const cpiS = clampNum(cpiMs, 0.1, 10000, 10) / 1000;
  const numerology = useMemo(
    () => (preset ? previewNumerology(preset.waveform, cpiS) : null),
    [preset, cpiS],
  );
  const effectiveClutter =
    clutterRemoval === "auto"
      ? effectiveBackground !== "off"
        ? "mean_subtract"
        : "none"
      : clutterRemoval;
  // A scenario run qualifies when it stored H0 frames; the backend answers
  // 400 ("no H0 background frames") for one that did not.
  const h0Sources = (scene?.result_sets ?? []).filter(
    (r) => r.kind === "sensing_background_ensemble" || r.kind === "scenario",
  );
  const h0Source = h0Sources.some((r) => r.result_id === h0ResultId) ? h0ResultId : "";

  // The solve's selected devices (config tx_ids / rx_ids; null = all), as the
  // backend resolves them: only these rx may be named in sensing_rx_ids.
  const pathsConfig = useAppStore((s) => s.pathsConfig);
  const { rxDevices, autoRx } = useMemo(() => {
    const devices = scene?.devices ?? [];
    const txs = devices.filter(
      (d) => d.kind === "tx" && (pathsConfig.tx_ids == null || pathsConfig.tx_ids.includes(d.id)),
    );
    const rxs = devices.filter(
      (d) => d.kind === "rx" && (pathsConfig.rx_ids == null || pathsConfig.rx_ids.includes(d.id)),
    );
    const colocated = rxs.filter((r) =>
      txs.some(
        (t) =>
          Math.hypot(
            r.position[0] - t.position[0],
            r.position[1] - t.position[1],
            r.position[2] - t.position[2],
          ) <= COLOCATED_SENSING_RX_M,
      ),
    );
    return { rxDevices: rxs, autoRx: colocated.length > 0 ? colocated : rxs };
  }, [scene, pathsConfig.tx_ids, pathsConfig.rx_ids]);
  // Ids of deleted / deselected devices drop out (back to Auto when none is left).
  const pickedRxIds = rxDevices.map((d) => d.id).filter((id) => sensingRxIds.includes(id));
  const autoColocated = autoRx.length > 0 && autoRx.length < rxDevices.length;

  // The tracking block (v0.1.17 keys only when not at their defaults: a
  // pre-v0.1.17 backend rejects unknown keys).
  const trackingOptions = (): TrackingOptions => ({
    enabled: true,
    process_accel_sigma_m_s2: clampNum(accelSigma, 0.01, 1000, 2),
    gate_chi2: clampNum(gateChi2, 0.1, 1e6, 16),
    max_position_std_m: clampNum(maxStd, 0.1, 1e6, 25),
    ...(association !== "oracle"
      ? {
          association,
          association_gate_chi2: clampNum(assocGate, 0.1, 1e6, 9.21),
          ...(assocRangeOnly ? { association_measurements: ["range" as const] } : {}),
        }
      : {}),
    ...(rInflation !== 1 ? { r_inflation: clampNum(rInflation, 1e-3, 1e6, 1) } : {}),
    ...(trackFilter !== "ekf" ? { filter: trackFilter } : {}),
    ...(processModel !== "dwna"
      ? { process_model: processModel, singer_tau_s: clampNum(singerTau, 1e-3, 1e6, 2) }
      : {}),
    ...(diagnostics ? { diagnostics: true } : {}),
  });
  const loadedSensing = scenario?.frames.some((f) => f.sensing != null) ?? false;
  // Why the loaded run cannot give truth-free retrack rows (null = it can).
  const retrackBlocked = useMemo(
    () => (scenario && loadedSensing ? planRetrack(scenario, association).blocked : null),
    [scenario, loadedSensing, association],
  );
  // The form is the authority: its tie-break is always sent (an omitted
  // fusion would inherit the source run's).
  const retrack = () => void retrackScenario(trackingOptions(), retrackFusion(tieBreak));

  const simulate = () =>
    void simulateScenario({
      num_frames: Math.round(clampNum(numFrames, 1, 500, 20)),
      dt_s: clampNum(dt, 0.001, 1e6, 0.1),
      include_paths: true,
      ...scenarioReceiverMotionBody(receiverRoute),
      sensing: sensingActive
        ? {
            enabled: true,
            threshold_db: clampNum(thresholdDb, -30, 60, 13),
            cpi_s: cpiS,
            // With a waveform the backend derives it (K x N pilot REs); an
            // explicit value would only be overridden with a warning.
            ...(preset ? {} : { cpi_pulses: Math.round(clampNum(cpiPulses, 1, 1e8, 4096)) }),
            // The CFAR map supplies the measurement noise (the flag is ignored there).
            measurement_noise: cfarActive ? false : measurementNoise,
            // Omitted on Auto: a pre-v0.1.14 backend rejects unknown keys.
            ...(pickedRxIds.length > 0 ? { sensing_rx_ids: pickedRxIds } : {}),
            // Omitted at their defaults: a pre-v0.1.16 backend rejects unknown keys.
            ...(preset ? { waveform: preset.waveform } : {}),
            // v0.1.17 keys, likewise omitted at their defaults.
            ...(rcsDeterministic ? { rcs_solver: { deterministic: true } } : {}),
            ...(rcsSeedPolicy !== "fixed" ? { rcs_seed_policy: rcsSeedPolicy } : {}),
            ...(coDirect !== "keep" || biDirect !== "keep"
              ? {
                  direct_path: {
                    colocated: { mode: coDirect, residual_db: clampNum(coResidual, -300, 0, -60) },
                    bistatic: { mode: biDirect, residual_db: clampNum(biResidual, -300, 0, -40) },
                  },
                }
              : {}),
            ...(effectiveBackground !== "off" ? { background: { mode: effectiveBackground } } : {}),
            ...(cfarActive
              ? {
                  detection: {
                    mode: "cfar" as const,
                    ...(effectiveClutter !== "none"
                      ? { map: { clutter_removal: effectiveClutter } }
                      : {}),
                    cfar: { pfa_cell: clampNum(pfaCell, 1e-12, 0.5, 1e-4) },
                    ...(h0Source !== ""
                      ? { threshold: "h0_calibrated" as const, h0_result_id: h0Source }
                      : {}),
                  },
                }
              : {}),
            // Key omitted when off: a pre-v0.1.13 backend rejects unknown keys.
            ...(trackingOn ? { tracking: trackingOptions() } : {}),
            ...(tieBreak !== "ground" ? { fusion: { tie_break: tieBreak } } : {}),
          }
        : null,
    });

  return (
    <div className="traj-section">
      <p className="hint">
        Receivers with a route move along it on the scenario clock. A trajectory result
        replaces the routes of the receivers it contains.
      </p>
      {receiverRuns.length > 0 && (
        <label className="solver-field">
          <span className="solver-field-label">Receiver motion</span>
          <select value={receiverRoute} disabled={disabled}
            onChange={(e) => setRouteSelection({ projectId, scenarioId, routeId: e.target.value })}>
            <option value="">Scene routes and actors (default)</option>
            {receiverRuns.map((ref) => (
              <option key={ref.result_id} value={ref.result_id}>
                {`Override with trajectory ${ref.label ? `${ref.label} (${ref.result_id})` : ref.result_id}`}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="solver-field">
        <span className="solver-field-label">Num frames</span>
        <span className="solver-field-input">
          <NumericInput
            min={1}
            max={500}
            step={1}
            value={numFrames}
            disabled={disabled}
            onChange={setNumFrames}
            clamp={(v) => Math.round(clampNum(v, 1, 500, 20))}
          />
        </span>
      </label>
      <label className="solver-field">
        <span className="solver-field-label">dt</span>
        <span className="solver-field-input">
          <NumericInput
            min={0.001}
            step={0.05}
            value={dt}
            disabled={disabled}
            onChange={setDt}
            clamp={(v) => clampNum(v, 0.001, 1e6, 0.1)}
          />
          <span className="solver-unit">s</span>
        </span>
      </label>
      {durationHint && (
        <p className="hint">
          {durationHint.text}{" "}
          {durationHint.fitDtS !== null && (
            <button
              disabled={disabled}
              title={`Set dt to ${durationHint.fitDtS.toFixed(3)} s so the last frame reaches the end of the longest pass`}
              onClick={() => {
                if (durationHint.fitDtS !== null) setDt(durationHint.fitDtS);
              }}
            >
              Fit to routes
            </button>
          )}
        </p>
      )}
      <label
        className="solver-check"
        title={
          sensingAvailable
            ? "Run a sensing solve in every frame: per-link SNR + MTI detection and a multistatic position/velocity estimate"
            : `${SENSING_TRACK_HINT}. ${SENSING_TARGETLESS_HINT}.`
        }
      >
        <input
          type="checkbox"
          checked={sensingActive}
          disabled={disabled}
          onChange={(e) => setSensingOn(e.target.checked)}
        />
        Sensing (ISAC)
        {!sensingAvailable && <span className="solver-unit">no target: background only</span>}
      </label>
      {sensingActive && (
        <>
          <div className="sensing-rx-field" role="group" aria-label="Sensing receivers">
            <span className="solver-field-label">Sensing receivers</span>
            {rxDevices.length === 0 ? (
              <span className="hint">No RX device in the scene.</span>
            ) : (
              <div className="sensing-rx-list">
                <label
                  className="solver-check"
                  title={`Auto now resolves to: ${autoRx.map((d) => d.id).join(", ")}`}
                >
                  <input
                    type="checkbox"
                    checked={pickedRxIds.length === 0}
                    disabled={disabled}
                    onChange={() => setSensingRxIds([])}
                  />
                  <span>
                    Auto{" "}
                    <span className="hint">
                      ({autoColocated ? `${autoRx.length} co-located` : "every RX"})
                    </span>
                  </span>
                </label>
                {rxDevices.map((d) => (
                  <label key={d.id} className="solver-check" title={d.id}>
                    <input
                      type="checkbox"
                      checked={pickedRxIds.includes(d.id)}
                      disabled={disabled}
                      onChange={(e) =>
                        setSensingRxIds(
                          e.target.checked
                            ? [...pickedRxIds, d.id]
                            : pickedRxIds.filter((id) => id !== d.id),
                        )
                      }
                    />
                    <span>
                      {d.name} <span className="mono hint">{d.id}</span>
                    </span>
                  </label>
                ))}
              </div>
            )}
            <p className="hint">{SENSING_RX_HINT}</p>
          </div>
          <label
            className="solver-field"
            title={
              preset
                ? `${preset.title}. The integrated REs, noise floor (over B_occ) and resolutions follow it and the CPI.`
                : "None: integrated pulses are free and the noise floor uses the config bandwidth (v0.1.15)"
            }
          >
            <span className="solver-field-label">Waveform</span>
            <span className="solver-field-input">
              <select
                value={waveformPreset}
                disabled={disabled}
                onChange={(e) => setWaveformPreset(e.target.value as WaveformPresetId)}
              >
                <option value="none">None (v0.1.15)</option>
                {(Object.keys(WAVEFORM_PRESETS) as (keyof typeof WAVEFORM_PRESETS)[]).map((id) => (
                  <option key={id} value={id} title={WAVEFORM_PRESETS[id].title}>
                    {WAVEFORM_PRESETS[id].label}
                  </option>
                ))}
              </select>
            </span>
          </label>
          <label
            className="solver-field"
            title={
              "Threshold: post-integration SNR ≥ threshold + MTI notch (v0.1.15). " +
              `CFAR: ${CFAR_HINT}.`
            }
          >
            <span className="solver-field-label">Detection</span>
            <span className="solver-field-input">
              <select
                value={cfarActive ? "cfar" : "threshold"}
                disabled={disabled}
                onChange={(e) => setDetectionMode(e.target.value as "threshold" | "cfar")}
              >
                <option value="threshold">Threshold</option>
                <option value="cfar" disabled={preset === null}>
                  CFAR{preset === null ? " (waveform)" : ""}
                </option>
              </select>
            </span>
          </label>
          {cfarActive ? (
            <>
              <label
                className="solver-field"
                title="Cell false-alarm probability: sets the analytic CA-CFAR α, or the H0 quantile when calibrated"
              >
                <span className="solver-field-label">P_FA per cell</span>
                <span className="solver-field-input">
                  <NumericInput
                    step="any"
                    value={pfaCell}
                    disabled={disabled}
                    onChange={setPfaCell}
                    clamp={(v) => clampNum(v, 1e-12, 0.5, 1e-4)}
                  />
                </span>
              </label>
              <label className="solver-field" title={CLUTTER_HINT}>
                <span className="solver-field-label">Clutter removal</span>
                <span className="solver-field-input">
                  <select
                    value={clutterRemoval}
                    disabled={disabled}
                    onChange={(e) =>
                      setClutterRemoval(e.target.value as "auto" | "none" | "mean_subtract")
                    }
                  >
                    <option value="auto">
                      Auto ({effectiveBackground !== "off" ? "mean subtract" : "none"})
                    </option>
                    <option value="none">None</option>
                    <option value="mean_subtract">Mean subtract</option>
                  </select>
                </span>
              </label>
              <label
                className="solver-field"
                title={
                  "Analytic: α from P_FA per cell. An H0 ensemble or a background-only (H0) " +
                  "run: the threshold is the P_FA quantile of the CFAR statistic over its H0 " +
                  "frames (runs without stored H0 frames answer 400)"
                }
              >
                <span className="solver-field-label">CFAR threshold</span>
                <span className="solver-field-input">
                  <select
                    value={h0Source}
                    disabled={disabled || h0Sources.length === 0}
                    onChange={(e) => setH0ResultId(e.target.value)}
                  >
                    <option value="">Analytic</option>
                    {h0Sources.map((r) => (
                      <option key={r.result_id} value={r.result_id} title={r.result_id}>
                        {r.kind === "scenario" ? "H0 run" : "H0 ensemble"}:{" "}
                        {r.label ?? r.result_id}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
            </>
          ) : (
            <label className="solver-field">
              <span className="solver-field-label">Threshold</span>
              <span className="solver-field-input">
                <NumericInput
                  min={-30}
                  max={60}
                  step={1}
                  value={thresholdDb}
                  disabled={disabled}
                  onChange={setThresholdDb}
                  clamp={(v) => clampNum(v, -30, 60, 13)}
                />
                <span className="solver-unit">dB</span>
              </span>
            </label>
          )}
          <label className="solver-field">
            <span className="solver-field-label">CPI</span>
            <span className="solver-field-input">
              <NumericInput
                // No min: it would be the step base (0.1, 1.1, …); clampNum keeps ≥ 0.1 ms.
                max={10000}
                step={1}
                value={cpiMs}
                disabled={disabled}
                onChange={setCpiMs}
                clamp={(v) => clampNum(v, 0.1, 10000, 10)}
              />
              <span className="solver-unit">ms</span>
            </span>
          </label>
          {preset ? (
            <div
              className="solver-field"
              title={
                numerology
                  ? `${numerology.gridK} subcarriers × ${numerology.gridN} symbols of pilots ` +
                    `(${numerology.symbols} symbols per CPI) · B_occ ` +
                    `${(numerology.bOccHz / 1e6).toFixed(2)} MHz · range-sum cell ` +
                    `${numerology.rangeSumCellM.toFixed(2)} m · Doppler cell ` +
                    `${numerology.dopplerResolutionHz.toFixed(1)} Hz`
                  : "The backend rejects a CPI shorter than one OFDM symbol"
              }
            >
              <span className="solver-field-label">Integrated REs</span>
              <span className={"solver-field-input mono" + (numerology ? "" : " sensing-miss")}>
                {numerology
                  ? `${numerology.nRe} · +${numerology.gainDb.toFixed(1)} dB`
                  : "CPI < 1 symbol"}
              </span>
            </div>
          ) : (
            <label className="solver-field" title="Coherent integration gain = 10·log10(pulses)">
              <span className="solver-field-label">Integrated pulses</span>
              <span className="solver-field-input">
                <NumericInput
                  min={1}
                  max={100000000}
                  step={1}
                  value={cpiPulses}
                  disabled={disabled}
                  onChange={setCpiPulses}
                  clamp={(v) => Math.round(clampNum(v, 1, 1e8, 4096))}
                />
              </span>
            </label>
          )}
          <label className="solver-field" title={BACKGROUND_HINT}>
            <span className="solver-field-label">Background</span>
            <span className="solver-field-input">
              <select
                value={effectiveBackground}
                disabled={disabled}
                onChange={(e) => setBackgroundMode(e.target.value as BackgroundMode)}
              >
                {(Object.keys(BACKGROUND_MODE_LABEL) as BackgroundMode[]).map((m) => (
                  <option key={m} value={m} disabled={m === "off" && !sensingAvailable}>
                    {BACKGROUND_MODE_LABEL[m]}
                  </option>
                ))}
              </select>
            </span>
          </label>
          {!sensingAvailable && <p className="hint">{SENSING_TARGETLESS_HINT}.</p>}
          <label className="solver-field" title={DIRECT_PATH_HINT}>
            <span className="solver-field-label">Co-located leak</span>
            <span className="solver-field-input">
              <select
                value={coDirect}
                disabled={disabled}
                onChange={(e) => setCoDirect(e.target.value as ColocatedDirectMode)}
              >
                <option value="keep">Keep (v0.1.16)</option>
                <option value="ideal_cancel">Ideal cancel</option>
                <option value="residual">Residual</option>
              </select>
              {coDirect === "residual" && (
                <NumericInput
                  min={-300}
                  max={0}
                  step={1}
                  value={coResidual}
                  disabled={disabled}
                  onChange={setCoResidual}
                  clamp={(v) => clampNum(v, -300, 0, -60)}
                />
              )}
            </span>
          </label>
          <label className="solver-field" title={DIRECT_PATH_HINT}>
            <span className="solver-field-label">Bistatic direct</span>
            <span className="solver-field-input">
              <select
                value={biDirect}
                disabled={disabled}
                onChange={(e) => setBiDirect(e.target.value as BistaticDirectMode)}
              >
                <option value="keep">Keep (v0.1.16)</option>
                <option value="reference_cancel">Reference cancel</option>
              </select>
              {biDirect === "reference_cancel" && (
                <NumericInput
                  min={-300}
                  max={0}
                  step={1}
                  value={biResidual}
                  disabled={disabled}
                  onChange={setBiResidual}
                  clamp={(v) => clampNum(v, -300, 0, -40)}
                />
              )}
            </span>
          </label>
          <label
            className={"solver-check" + (cfarActive ? " disabled" : "")}
            title={
              cfarActive
                ? "CFAR: the delay-Doppler map supplies the measurement (with its thermal noise)"
                : "Seeded Gaussian noise (σ = resolution cell / √(2·SNR)) on the range / Doppler fed to fusion"
            }
          >
            <input
              type="checkbox"
              checked={cfarActive ? false : measurementNoise}
              disabled={disabled || cfarActive}
              onChange={(e) => setMeasurementNoise(e.target.checked)}
            />
            Measurement noise
          </label>
          <label
            className="solver-check"
            title={
              "RCSSolver(deterministic=True): the same frame gives bit-identical echo paths and " +
              "powers on every run (more GPU memory). Off: the v0.1.16 solver (~1e-6 dB jitter, " +
              "up to ~0.1 dB near beam nulls)"
            }
          >
            <input
              type="checkbox"
              checked={rcsDeterministic}
              disabled={disabled}
              onChange={(e) => setRcsDeterministic(e.target.checked)}
            />
            Deterministic RCS solver
          </label>
          <label
            className="solver-field"
            title={
              "Seed of each frame's echo (RCS) solve. Fixed: config seed every frame (v0.1.16) — a " +
              "hovering TR 38.901 target with random components shows the same RCS draw every frame. " +
              "Per frame / per CPI (one CPI per frame): a new SeedSequence draw per frame, recorded " +
              "per frame. Comm paths and the background keep the config seed."
            }
          >
            <span className="solver-field-label">RCS seed</span>
            <span className="solver-field-input">
              <select
                value={rcsSeedPolicy}
                disabled={disabled}
                onChange={(e) => setRcsSeedPolicy(e.target.value as RcsSeedPolicy)}
              >
                <option value="fixed">Fixed (v0.1.16)</option>
                <option value="per_frame">Per frame</option>
                <option value="per_cpi">Per CPI</option>
              </select>
            </span>
          </label>
          <label
            className="solver-field"
            title="Fusion root tie-break without a prior (every frame's fusion, with or without tracking; Retrack loaded run always sends it). Ground: toward z = 0 for car / human actors (v0.1.16; uses the actor kind, i.e. oracle). Highest / Prior (z = 0): truth-free"
          >
            <span className="solver-field-label">Tie-break</span>
            <span className="solver-field-input">
              <select
                value={tieBreak}
                disabled={disabled}
                onChange={(e) => setTieBreak(e.target.value as TieBreak)}
              >
                <option value="ground">Ground (actor kind)</option>
                <option value="highest">Highest</option>
                <option value="prior">Prior z = 0</option>
              </select>
            </span>
          </label>
          <label
            className="solver-check"
            title="Constant-velocity EKF per target: sequential range / Doppler updates with a χ² gate, so frames with only 1–2 detected links still update the track"
          >
            <input
              type="checkbox"
              checked={trackingOn}
              disabled={disabled}
              onChange={(e) => setTrackingOn(e.target.checked)}
            />
            Tracking (EKF)
          </label>
          {trackingOn && (
            <>
              <label
                className="solver-field"
                title="Process noise: std of the piecewise-constant white acceleration (DWNA)"
              >
                <span className="solver-field-label">Accel σ</span>
                <span className="solver-field-input">
                  <NumericInput
                    step={0.5}
                    value={accelSigma}
                    disabled={disabled}
                    onChange={setAccelSigma}
                    clamp={(v) => clampNum(v, 0.01, 1000, 2)}
                  />
                  <span className="solver-unit">m/s²</span>
                </span>
              </label>
              <label
                className="solver-field"
                title="Mahalanobis gate per scalar measurement, χ²(1 dof): 16 = 4σ"
              >
                <span className="solver-field-label">Gate χ²</span>
                <span className="solver-field-input">
                  <NumericInput
                    step={1}
                    value={gateChi2}
                    disabled={disabled}
                    onChange={setGateChi2}
                    clamp={(v) => clampNum(v, 0.1, 1e6, 16)}
                  />
                </span>
              </label>
              <label
                className="solver-field"
                title="Drop the track (lost) once its position σ = √trace(P_pos) exceeds this: long stretches on 1–2 links drift unobserved"
              >
                <span className="solver-field-label">Max σ</span>
                <span className="solver-field-input">
                  <NumericInput
                    step={5}
                    value={maxStd}
                    disabled={disabled}
                    onChange={setMaxStd}
                    clamp={(v) => clampNum(v, 0.1, 1e6, 25)}
                  />
                  <span className="solver-unit">m</span>
                </span>
              </label>
              <label
                className="solver-field"
                title={
                  "Oracle: the ray tracer's target labels pick each target's links (v0.1.16). NN / GNN / JPDA: " +
                  "truth-free association of the unlabelled measurements (CFAR: per link the first " +
                  "max_detections_per_link stored cells at their map peaks; threshold mode: the detected links, " +
                  "whose SNR is the true one), R from their estimated SNR. A track starts from the free " +
                  "measurements of G link ellipsoids: with G = 3 (or no 4 independent range sums) the fusion of " +
                  "the strongest measurement per link; else 4 anchor ellipsoids whose root explains min(2, G − 4) " +
                  "more, after chi-square range and Doppler fit tests"
                }
              >
                <span className="solver-field-label">Association</span>
                <span className="solver-field-input">
                  <select
                    value={association}
                    disabled={disabled}
                    onChange={(e) => setAssociation(e.target.value as AssociationMethod)}
                  >
                    {ASSOCIATION_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {ASSOCIATION_LABEL[m]}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
              {association !== "oracle" && (
                <label
                  className="solver-field"
                  title="Gate on the innovation d² = νᵀS⁻¹ν of the gate components, χ² with one dof per component (9.21 = 99 % at 2 dof); a row without Doppler is gated at the same tail probability for its one dof"
                >
                  <span className="solver-field-label">Assoc. gate χ²</span>
                  <span className="solver-field-input">
                    <NumericInput
                      step={1}
                      value={assocGate}
                      disabled={disabled}
                      onChange={setAssocGate}
                      clamp={(v) => clampNum(v, 0.1, 1e6, 9.21)}
                    />
                  </span>
                </label>
              )}
              {association !== "oracle" && (
                <label
                  className="solver-field"
                  title="Innovation components of the association gate (association_measurements). Range only drops the Doppler from the gate (one dof), a guide recipe for truth-free CFAR runs whose Doppler peaks scatter wide; the filter still updates with both"
                >
                  <span className="solver-field-label">Gate on</span>
                  <span className="solver-field-input">
                    <select
                      value={assocRangeOnly ? "range" : "both"}
                      disabled={disabled}
                      onChange={(e) => setAssocRangeOnly(e.target.value === "range")}
                    >
                      <option value="both">Range + Doppler</option>
                      <option value="range">Range only</option>
                    </select>
                  </span>
                </label>
              )}
              <label
                className="solver-field"
                title="R = factor × the measurement variances (cell / √(2 SNR))². CFAR peaks scatter wider than that rule (Grid S Doppler ≈ 5×): ~25 keeps a truth-free CFAR track in its gates on the mock Grid S run; on Sionna NR maps it keeps one track but also takes clutter peaks, and the filter stays inconsistent (see the sensing guide; gating on range only is the other recipe)"
              >
                <span className="solver-field-label">R inflation</span>
                <span className="solver-field-input">
                  <NumericInput
                    step={1}
                    value={rInflation}
                    disabled={disabled}
                    onChange={setRInflation}
                    clamp={(v) => clampNum(v, 1e-3, 1e6, 1)}
                  />
                  <span className="solver-unit">×</span>
                </span>
              </label>
              <label
                className="solver-field"
                title="EKF: one linearization per scalar (v0.1.16); IEKF: 3 linearizations per scalar (1 = EKF); UKF: sigma points over the 6-D state (α 1, β 2, κ 0)"
              >
                <span className="solver-field-label">Filter</span>
                <span className="solver-field-input">
                  <select
                    value={trackFilter}
                    disabled={disabled}
                    onChange={(e) => setTrackFilter(e.target.value as TrackFilter)}
                  >
                    {TRACK_FILTERS.map((f) => (
                      <option key={f} value={f}>
                        {f.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
              <label
                className="solver-field"
                title="DWNA: piecewise-constant white acceleration (v0.1.16). Singer: the position / velocity increments of a Gauss-Markov acceleration with time constant τ (no acceleration state)"
              >
                <span className="solver-field-label">Process</span>
                <span className="solver-field-input">
                  <select
                    value={processModel}
                    disabled={disabled}
                    onChange={(e) => setProcessModel(e.target.value as ProcessModel)}
                  >
                    <option value="dwna">DWNA</option>
                    <option value="singer">Singer</option>
                  </select>
                  {processModel === "singer" && (
                    <>
                      <NumericInput
                        step={0.5}
                        value={singerTau}
                        disabled={disabled}
                        onChange={setSingerTau}
                        clamp={(v) => clampNum(v, 1e-3, 1e6, 2)}
                      />
                      <span className="solver-unit">s τ</span>
                    </>
                  )}
                </span>
              </label>
              <label
                className="solver-check"
                title="Store each frame's posterior covariance, innovations, NIS and (evaluation, from the truth) NEES, with their run statistics"
              >
                <input
                  type="checkbox"
                  checked={diagnostics}
                  disabled={disabled}
                  onChange={(e) => setDiagnostics(e.target.checked)}
                />
                Diagnostics (NIS / NEES)
              </label>
            </>
          )}
        </>
      )}
      {sensingActive && sensingAvailable && <p className="hint">{SENSING_TRACK_HINT}</p>}
      {trackingOn && loadedSensing && retrackBlocked !== null && (
        <p className="hint sensing-miss">
          Retrack loaded run ({association.toUpperCase()}) is off: {retrackBlocked}.
        </p>
      )}
      <div className="panel-actions">
        <button className="primary" disabled={!projectId || disabled} onClick={simulate}>
          Simulate scenario
        </button>
        {trackingOn && loadedSensing && (
          <button
            disabled={!projectId || disabled || retrackBlocked !== null}
            title={
              retrackBlocked !== null
                ? `Retrack with ${association.toUpperCase()} is unavailable for the loaded run: ${retrackBlocked}`
                : "Rerun only the fusion + tracker of the loaded scenario (no solve) with these tracking options and tie-break; stored as a new run (backend retrack). Oracle replays its labelled link reports; NN / GNN / JPDA send truth-free rows: its stored association measurements, else (CFAR) per link the first max_detections_per_link stored detections at their map peaks with the estimated SNR, else (threshold) its detected links"
            }
            onClick={retrack}
          >
            Retrack loaded run
          </button>
        )}
        {scenario && scenario.frames.length > 0 && (
          <>
            <button
              disabled={disabled}
              title="Hand the viewport to scenario playback / give it back to the static scene"
              onClick={() => useAppStore.setState(motionLayers(showScenario ? "static" : "scenario"))}
            >
              {showScenario ? "Hide playback" : "Show playback"}
            </button>
            <button
              disabled={disabled}
              title="Discard the loaded scenario result (viewport returns to normal)"
              onClick={removeScenario}
            >
              Clear
            </button>
            <EpochStaleChip kind="scenario" />
          </>
        )}
      </div>

      {scenario && scenario.frames.length > 0 && <ScenarioPlayback scenario={scenario} />}
    </div>
  );
}

// --------------------------------------------------------- ML dataset section

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatCreatedAt(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

/** Per-row dataset delete: two-step (× → ✓?) inline confirm, auto-reverting
 *  after ~4s. Mirrors SceneTree's RowDeleteButton armed-confirm pattern. */
function DatasetDeleteButton({
  disabled,
  onConfirm,
}: {
  disabled: boolean;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disarm = () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    setArmed(false);
  };
  useEffect(() => disarm, []);
  return (
    <button
      className={"row-del" + (armed ? " armed" : "")}
      disabled={disabled}
      title={armed ? "Confirm delete dataset" : "Delete dataset"}
      onClick={() => {
        if (armed) {
          disarm();
          onConfirm();
        } else {
          setArmed(true);
          timer.current = setTimeout(() => setArmed(false), 4000);
        }
      }}
      onBlur={disarm}
    >
      {armed ? "✓?" : "×"}
    </button>
  );
}

export function MlDatasetSection() {
  const projectId = useAppStore((s) => s.projectId);
  const deleteDataset = useAppStore((s) => s.deleteDataset);
  // READ-ONLY: passed as the solver config for dataset generation.
  const pathsConfig = useAppStore((s) => s.pathsConfig);
  const sceneBounds = useAppStore((s) => s.sceneBounds);
  const scene = useAppStore((s) => s.scene);
  const requestPick = useAppStore((s) => s.requestPick);
  const pickLabel = useAppStore((s) => s.pick?.label ?? null);

  const [name, setName] = useState("dataset");
  const [mode, setMode] = useState<DatasetSampling["mode"]>("random");
  const [numSamples, setNumSamples] = useState(256);
  const [cfrPoints, setCfrPoints] = useState(128);
  const [heightM, setHeightM] = useState(1.5);
  // Region min/max XY for random/grid. Seeded from the real scene bounds when
  // they arrive (audit blocker: the old ±50 m constants sampled outside every
  // indoor scene, producing all-zero datasets).
  const [regionMinX, setRegionMinX] = useState(-50);
  const [regionMinY, setRegionMinY] = useState(-50);
  const [regionMaxX, setRegionMaxX] = useState(50);
  const [regionMaxY, setRegionMaxY] = useState(50);
  const [gridSpacing, setGridSpacing] = useState(2);
  // trajectory start/end XYZ.
  const [start, setStart] = useState<Vec3>([-50, 0, 1.5]);
  const [end, setEnd] = useState<Vec3>([50, 0, 1.5]);
  const [seed, setSeed] = useState(0);
  const [includePaths, setIncludePaths] = useState(false);
  const [followTerrain, setFollowTerrain] = useState(false);
  // Sample along a scene actor's authored trajectory (its own dt/speed). When
  // set it overrides the region / start-end below (precedence: actor > region).
  const [actorId, setActorId] = useState("");
  // Finite-difference step behind the velocity/doppler labels the backend adds.
  const [dtS, setDtS] = useState(0.1);
  const actorsWithTrajectory = useMemo(
    () => (scene?.actors ?? []).filter((a) => a.trajectory !== null),
    [scene],
  );

  const touched = useRef(false);
  const fitToScene = () => {
    const b = useAppStore.getState().sceneBounds;
    if (!b) return;
    // Nudge 0.3 m inside the AABB so wall-hugging samples don't start embedded
    // in the boundary geometry.
    const pad = Math.min(0.3, (b.max[0] - b.min[0]) / 10, (b.max[1] - b.min[1]) / 10);
    const r2 = (v: number) => Math.round(v * 100) / 100;
    setRegionMinX(r2(b.min[0] + pad));
    setRegionMinY(r2(b.min[1] + pad));
    setRegionMaxX(r2(b.max[0] - pad));
    setRegionMaxY(r2(b.max[1] - pad));
    // UE height: 1.5 m if it fits inside the scene's Z range, else mid-height.
    const h = b.min[2] + 1.5 < b.max[2] ? 1.5 : Math.max(0.1, (b.max[2] - b.min[2]) / 2);
    setHeightM(r2(h));
    // Grid spacing scales with the region: a fixed 2 m grid in a 6 m room
    // yields ~9 points; ~20 cells across the larger side is a useful sweep.
    const ext = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]);
    setGridSpacing(r2(Math.min(5, Math.max(0.25, ext / 20))));
    // Trajectory default: diagonal across the region at UE height.
    setStart([r2(b.min[0] + pad), r2(b.min[1] + pad), r2(h)]);
    setEnd([r2(b.max[0] - pad), r2(b.max[1] - pad), r2(h)]);
  };
  // Bounds arrive async after project open; seed once unless the user
  // already edited the coordinates.
  useEffect(() => {
    if (sceneBounds && !touched.current) fitToScene();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneBounds]);

  const pickRegion = () => {
    requestPick({
      label: "Dataset region (two corners)",
      count: 2,
      target: "surface",
      heightOffset: 0,
      onComplete: ([a, b]) => {
        touched.current = true;
        setRegionMinX(Math.min(a[0], b[0]));
        setRegionMaxX(Math.max(a[0], b[0]));
        setRegionMinY(Math.min(a[1], b[1]));
        setRegionMaxY(Math.max(a[1], b[1]));
      },
    });
  };
  const pickPath = () => {
    requestPick({
      label: "Dataset path start → end",
      count: 2,
      target: "surface",
      heightOffset: heightM,
      onComplete: (pts) => {
        touched.current = true;
        setStart(pts[0]);
        setEnd(pts[1]);
      },
    });
  };

  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [genWarnings, setGenWarnings] = useState<string[]>([]);
  const [listError, setListError] = useState<string | null>(null);

  // Fetch existing datasets on mount / project change.
  useEffect(() => {
    if (!projectId) {
      setDatasets([]);
      return;
    }
    let cancelled = false;
    setListError(null);
    api
      .listDatasets(projectId)
      .then((res) => {
        if (!cancelled) setDatasets(res.datasets);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setListError(err instanceof ApiError ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const numField = (
    label: string,
    value: number,
    onChange: (v: number) => void,
    opts: { min?: number; max?: number; step?: number; unit?: string } = {},
  ) => (
    <label className="solver-field">
      <span className="solver-field-label">{label}</span>
      <span className="solver-field-input">
        <input
          type="number"
          min={opts.min}
          max={opts.max}
          step={opts.step ?? 1}
          value={value}
          disabled={generating}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        {opts.unit && <span className="solver-unit">{opts.unit}</span>}
      </span>
    </label>
  );

  const vecField = (label: string, v: Vec3, onChange: (v: Vec3) => void) => (
    <label className="solver-field">
      <span className="solver-field-label">{label}</span>
      <span className="traj-vec">
        {[0, 1, 2].map((i) => (
          <input
            key={i}
            type="number"
            step={1}
            value={v[i]}
            disabled={generating}
            onChange={(e) => {
              const next: Vec3 = [...v];
              next[i] = Number(e.target.value);
              onChange(next);
            }}
          />
        ))}
      </span>
    </label>
  );

  const onGenerate = async () => {
    if (!projectId) return;
    setGenerating(true);
    setGenError(null);
    setGenWarnings([]);
    const sampling: DatasetSampling = {
      mode,
      height_m: heightM,
      num_samples: numSamples,
      grid_spacing_m: gridSpacing,
      seed,
      follow_terrain: followTerrain,
      dt_s: dtS,
    };
    if (actorId) {
      // Actor flight path wins (precedence: waypoints > actor_id > start/end);
      // leave region/start-end unset so the backend samples the actor's route.
      sampling.actor_id = actorId;
    } else if (mode === "random" || mode === "grid") {
      sampling.region_min = [regionMinX, regionMinY, 0];
      sampling.region_max = [regionMaxX, regionMaxY, heightM + 1];
    } else {
      sampling.start_m = start;
      sampling.end_m = end;
    }
    const req: DatasetGenerateRequest = {
      name,
      config: pathsConfig,
      sampling,
      num_cfr_points: cfrPoints,
      include_paths: includePaths,
    };
    try {
      const info = await api.generateDataset(projectId, req);
      setDatasets((prev) => [info, ...prev]);
      setGenWarnings(info.warnings);
    } catch (err: unknown) {
      setGenError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  };

  const regionMode = mode === "random" || mode === "grid";

  return (
    <div className="traj-section">
      <label className="solver-field">
        <span className="solver-field-label">Name</span>
        <span className="solver-field-input">
          <input
            type="text"
            value={name}
            disabled={generating}
            onChange={(e) => setName(e.target.value)}
          />
        </span>
      </label>
      <label className="solver-field">
        <span className="solver-field-label">Sampling mode</span>
        <select
          value={mode}
          disabled={generating}
          onChange={(e) => setMode(e.target.value as DatasetSampling["mode"])}
        >
          <option value="random">random</option>
          <option value="grid">grid</option>
          <option value="trajectory">trajectory</option>
        </select>
      </label>
      <label className="solver-field">
        <span className="solver-field-label">Actor flight path</span>
        <select
          value={actorId}
          disabled={generating}
          title="Sample along a scene actor's authored trajectory (overrides region / start-end)"
          onChange={(e) => setActorId(e.target.value)}
        >
          <option value="">— none —</option>
          {actorsWithTrajectory.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name || a.id}
            </option>
          ))}
        </select>
      </label>
      {actorsWithTrajectory.length === 0 && (
        <p className="hint">No actors with a trajectory — assign one in Visual mode to enable flight-path sampling.</p>
      )}
      {numField("dt", dtS, (v) => setDtS(v), { min: 0.001, step: 0.05, unit: "s" })}
      <p className="hint">
        Sampling precedence: waypoints &gt; actor flight path &gt; start/end (or region).
        dt is the finite-difference step behind the velocity / Doppler labels.
        {actorId && " Actor flight path is active — the region / start-end below are ignored."}
      </p>
      {numField("Num samples", numSamples, (v) => setNumSamples(v), { min: 1, max: 20000 })}
      {numField("CFR points", cfrPoints, (v) => setCfrPoints(v), { min: 2, max: 4096 })}
      {numField("Height", heightM, (v) => setHeightM(v), { step: 0.1, unit: "m" })}

      {regionMode && (
        <>
          <div className="panel-actions">
            <button
              className={pickLabel === "Dataset region (two corners)" ? "picking" : ""}
              disabled={generating}
              title="Click two opposite corners of the UE sampling region in the 3D view (Esc cancels)"
              onClick={pickRegion}
            >
              {pickLabel === "Dataset region (two corners)"
                ? "Click 2 corners… (Esc)"
                : "⌖ Pick region in viewport"}
            </button>
            <button
              disabled={generating || !sceneBounds}
              title={
                sceneBounds
                  ? "Set the region and height to cover the whole scene"
                  : "Scene bounds unavailable (no visual mesh)"
              }
              onClick={() => {
                touched.current = true;
                fitToScene();
              }}
            >
              Fit to scene
            </button>
          </div>
          <div className="solver-array-grid">
            <span className="solver-array-label">Region min</span>
            <span className="traj-vec">
              <input
                type="number"
                step={1}
                value={regionMinX}
                disabled={generating}
                onChange={(e) => {
                  touched.current = true;
                  setRegionMinX(Number(e.target.value));
                }}
              />
              <input
                type="number"
                step={1}
                value={regionMinY}
                disabled={generating}
                onChange={(e) => {
                  touched.current = true;
                  setRegionMinY(Number(e.target.value));
                }}
              />
            </span>
            <span className="solver-array-label">Region max</span>
            <span className="traj-vec">
              <input
                type="number"
                step={1}
                value={regionMaxX}
                disabled={generating}
                onChange={(e) => {
                  touched.current = true;
                  setRegionMaxX(Number(e.target.value));
                }}
              />
              <input
                type="number"
                step={1}
                value={regionMaxY}
                disabled={generating}
                onChange={(e) => {
                  touched.current = true;
                  setRegionMaxY(Number(e.target.value));
                }}
              />
            </span>
          </div>
          {sceneBounds && (
            <p className="hint">
              Scene spans [{sceneBounds.min[0].toFixed(1)}, {sceneBounds.min[1].toFixed(1)}]
              …[{sceneBounds.max[0].toFixed(1)}, {sceneBounds.max[1].toFixed(1)}] m — samples
              outside it get zero paths.
            </p>
          )}
          {mode === "grid" &&
            numField("Grid spacing", gridSpacing, (v) => setGridSpacing(v), {
              min: 0.1,
              step: 0.5,
              unit: "m",
            })}
        </>
      )}

      {mode === "trajectory" && (
        <>
          <div className="panel-actions">
            <button
              className={pickLabel === "Dataset path start → end" ? "picking" : ""}
              disabled={generating}
              title="Click the path start, then the end, in the 3D view (Esc cancels)"
              onClick={pickPath}
            >
              {pickLabel === "Dataset path start → end"
                ? "Click start, then end… (Esc)"
                : "⌖ Pick path in viewport"}
            </button>
          </div>
          {vecField("Start", start, (v) => {
            touched.current = true;
            setStart(v);
          })}
          {vecField("End", end, (v) => {
            touched.current = true;
            setEnd(v);
          })}
        </>
      )}

      {numField("Seed", seed, (v) => setSeed(v), { min: 0 })}
      <label className="solver-check">
        <input
          type="checkbox"
          checked={includePaths}
          disabled={generating}
          onChange={(e) => setIncludePaths(e.target.checked)}
        />
        Include paths
      </label>
      <label className="solver-check">
        <input
          type="checkbox"
          checked={followTerrain}
          disabled={generating}
          onChange={(e) => setFollowTerrain(e.target.checked)}
        />
        Follow terrain
        <span className="hint" style={{ marginLeft: 6 }}>
          snap sample heights to the surface below (outdoor slopes)
        </span>
      </label>

      <div className="panel-actions">
        <button
          className="primary"
          disabled={!projectId || generating}
          onClick={() => void onGenerate()}
        >
          {generating ? "Generating…" : "Generate dataset"}
        </button>
        {generating && <span className="hint">Generating…</span>}
      </div>

      {genError && <p className="hint">Generate failed: {genError}</p>}
      {genWarnings.length > 0 && (
        <div className={"ai-note" + (genWarnings.some((w) => w.includes("zero paths")) ? " warn" : "")}>
          {genWarnings.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>
      )}

      {listError && <p className="hint">Could not load datasets: {listError}</p>}
      {!listError && datasets.length === 0 && (
        <p className="hint">No datasets yet.</p>
      )}
      {datasets.length > 0 && (
        <div className="table-scroll">
          <table className="results-table">
            <thead>
              <tr>
                <th>name</th>
                <th>#</th>
                <th>created</th>
                <th>size</th>
                <th>files</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {datasets.map((d) => {
                const zeroRaw = d.metadata?.num_zero_path_samples;
                const zero = typeof zeroRaw === "number" ? zeroRaw : 0;
                return (
                <tr key={d.dataset_id}>
                  <td className="mono">
                    {d.name}
                    {zero > 0 && (
                      <span
                        className="dataset-flag"
                        title={`${zero}/${d.num_samples} samples have zero paths (UE outside the scene or occluded)`}
                      >
                        ⚠ {zero} zero-path
                      </span>
                    )}
                  </td>
                  <td className="mono">{d.num_samples}</td>
                  <td className="mono">{formatCreatedAt(d.created_at)}</td>
                  <td className="mono">{formatBytes(d.size_bytes)}</td>
                  <td>
                    {["dataset.npz", "metadata.json"]
                      .filter((f) => d.files.includes(f))
                      .map((f) => (
                        <a
                          key={f}
                          className="mono"
                          href={projectId ? api.datasetFileUrl(projectId, d.dataset_id, f) : "#"}
                          download
                          style={{ marginRight: 8 }}
                        >
                          {f === "dataset.npz" ? "npz" : "json"}
                        </a>
                      ))}
                  </td>
                  <td>
                    <DatasetDeleteButton
                      disabled={generating}
                      onConfirm={() => {
                        void deleteDataset(d.dataset_id).then((ok) => {
                          if (ok) {
                            setDatasets((prev) =>
                              prev.filter((x) => x.dataset_id !== d.dataset_id),
                            );
                          }
                        });
                      }}
                    />
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------- beamforming card

/** Mode-aware beamforming result card. For codebook_sweep it shows the best
 *  TX/RX beam angles + codebook gain and a jet heatmap of the sweep grid; for
 *  the analytic modes it shows the single-element reference and the mode gain. */
function BeamformingCard({ beamforming: b }: { beamforming: BeamformingResult }) {
  const dB = (v: number | null, signed = true) =>
    v === null ? "—" : `${signed && v >= 0 ? "+" : ""}${v.toFixed(1)} dB`;
  const isSweep = b.mode === "codebook_sweep";

  return (
    <div className="beamforming-card">
      <h4>
        Beamforming {b.tx_array[0]}×{b.tx_array[1]} → {b.rx_array[0]}×{b.rx_array[1]}
        <span className="mono"> · {b.mode} · {b.backend}</span>
      </h4>
      <div className="results-meta">
        single element{" "}
        <span className="mono">
          {b.single_element_dbm === null ? "—" : `${b.single_element_dbm.toFixed(1)} dBm`}
        </span>{" "}
        {isSweep ? (
          <>
            · codebook <span className="mono">{dB(b.codebook_gain_db)}</span>
            {b.best_tx_angle_deg !== null && b.best_rx_angle_deg !== null && (
              <>
                {" "}
                · best TX{" "}
                <span className="mono">{b.best_tx_angle_deg.toFixed(0)}°</span> / RX{" "}
                <span className="mono">{b.best_rx_angle_deg.toFixed(0)}°</span>
              </>
            )}
          </>
        ) : b.mode === "svd" ? (
          <>
            · SVD <span className="mono">{dB(b.svd_gain_db)}</span>
          </>
        ) : (
          <>
            · TX-MRT <span className="mono">{dB(b.tx_mrt_gain_db)}</span>
          </>
        )}{" "}
        · {b.num_paths} path(s)
      </div>
      {isSweep && b.sweep_gain_db && b.sweep_gain_db.length > 0 && (
        <BeamSweepHeatmap result={b} />
      )}
      {b.warnings.length > 0 && (
        <div className="ai-note">
          {b.warnings.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------------- sensing card

/** Sensing (RCS) result card: per-target summary and the strongest echo
 *  paths with their Doppler (same diverging colors as the viewport rays). */
function SensingCard({ sensing }: { sensing: SensingResultSet }) {
  const echoes = useMemo(
    () => sensing.paths.filter((p) => p.target_id != null),
    [sensing],
  );
  const strongest = useMemo(
    () => [...echoes].sort((a, b) => b.power_dbm - a.power_dbm).slice(0, 10),
    [echoes],
  );
  const maxAbs = useMemo(() => sensingDopplerRange(sensing.paths), [sensing]);
  const commCount = sensing.paths.length - echoes.length;
  const fmt = (v: number | null | undefined, digits: number) =>
    v == null || !Number.isFinite(v) ? "—" : v.toFixed(digits);

  return (
    <div className="beamforming-card sensing-card">
      <h4>
        Sensing (RCS)
        <span className="mono">
          {" "}
          · {sensing.result_id} · {sensing.backend}
        </span>{" "}
        <StaleChip kind="sensing" />
      </h4>
      <div className="results-meta">
        {sensing.targets.length} target(s) · {echoes.length} echo path(s)
        {commCount > 0 && <> · {commCount} comm path(s)</>}
      </div>
      {sensing.targets.length > 0 && (
        <div className="table-scroll">
          <table className="results-table">
            <thead>
              <tr>
                <th>actor</th>
                <th>model</th>
                <th title="Scattering points">SPs</th>
                <th title={`constant: bound RCS · TR 38.901: σ_M (model 1 mean) and, for model 2, the lobe peak. ${RCS_GUIDE_REF}`}>
                  RCS
                </th>
                <th>paths</th>
              </tr>
            </thead>
            <tbody>
              {sensing.targets.map((t) => (
                <tr key={t.actor_id}>
                  <td className="mono">{t.actor_id}</td>
                  <td className="mono">
                    {t.model === "tr38901"
                      ? `${t.object_type ?? "?"}${t.model_type != null ? ` (m${t.model_type})` : ""}`
                      : "constant"}
                  </td>
                  <td className="mono">{t.num_scattering_points}</td>
                  <td className="mono" title={rcsLabel(t).title}>
                    {rcsLabel(t).text}
                  </td>
                  <td className="mono">{t.path_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {strongest.length > 0 && (
        <>
          <div className="results-meta">
            strongest {strongest.length} echo path(s) · Doppler + = approaching
          </div>
          <div className="table-scroll">
            <table className="results-table">
              <thead>
                <tr>
                  <th>path</th>
                  <th>tx→rx</th>
                  <th>target</th>
                  <th>dBm</th>
                  <th>ns</th>
                  <th>Doppler Hz</th>
                </tr>
              </thead>
              <tbody>
                {strongest.map((p) => (
                  <tr key={p.path_id}>
                    <td className="mono">{p.path_id}</td>
                    <td className="mono">
                      {p.tx_id}→{p.rx_id}
                    </td>
                    <td className="mono">{p.target_id}</td>
                    <td className="mono">{fmt(p.power_dbm, 1)}</td>
                    <td className="mono">{fmt(p.delay_ns, 1)}</td>
                    <td className="mono" style={{ color: dopplerColor(p.doppler_hz, maxAbs) }}>
                      {p.doppler_hz != null && p.doppler_hz > 0 ? "+" : ""}
                      {fmt(p.doppler_hz, 1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {sensing.warnings.length > 0 && (
        <p className="hint" title={sensing.warnings.join("\n")}>
          {sensing.warnings[0]}
          {sensing.warnings.length > 1 && ` (+${sensing.warnings.length - 1} more)`}
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------- filtered-paths CSV export

/** Export the CURRENT filtered path set as CSV (same download helper as the
 *  paper charts). One row per path; interaction materials are joined. */
function exportFilteredPathsCsv(paths: RayPath[]): void {
  const num = (v: number | null | undefined) =>
    v === null || v === undefined ? null : Math.round(v * 1000) / 1000;
  const rows = paths.map((p) => {
    const mats = [
      ...new Set(
        p.interactions.map((it) => it.rf_material_id).filter((m): m is string => m !== null),
      ),
    ].join(" ");
    return [
      p.path_id,
      p.tx_id,
      p.rx_id,
      p.path_type,
      num(p.power_dbm),
      num(p.path_gain_db),
      num(p.delay_ns),
      num(p.aod_deg?.[0] ?? null),
      num(p.aod_deg?.[1] ?? null),
      num(p.aoa_deg?.[0] ?? null),
      num(p.aoa_deg?.[1] ?? null),
      p.interactions.length,
      mats,
    ] as (string | number | null)[];
  });
  exportCsv(
    "filtered_paths",
    [
      "path_id",
      "tx",
      "rx",
      "type",
      "power_dbm",
      "path_gain_db",
      "delay_ns",
      "aod_az",
      "aod_el",
      "aoa_az",
      "aoa_el",
      "n_interactions",
      "interaction_materials",
    ],
    rows,
  );
}

// ----------------------------------------------- material-hit filter chips

/** Toggleable chips of the distinct interaction materials in the current
 *  result. Empty selection = all (mirrors the pathType "all" chip pattern). */
function MaterialFilterChips({
  present,
  materialFilter,
  toggle,
  clearAll,
  library,
}: {
  present: string[];
  materialFilter: string[];
  toggle: (id: string) => void;
  clearAll: () => void;
  library: RFMaterialLibrary | null;
}) {
  if (present.length === 0) return null;
  const allActive = materialFilter.length === 0;
  return (
    <div className="chips">
      <span className="overlay-toggles-label">Materials:</span>
      <span
        className={"chip clickable" + (allActive ? " active" : "")}
        onClick={clearAll}
      >
        all
      </span>
      {present.map((id) => {
        const mat = materialById(library, id);
        const color = mat?.preview_color ?? "#3a4450";
        const on = materialFilter.includes(id);
        return (
          <span
            key={id}
            className={"chip clickable" + (on ? " active" : "")}
            style={on ? { borderColor: color, color } : {}}
            title={mat ? `${mat.display_name} (${id})` : id}
            onClick={() => toggle(id)}
          >
            <span className="dot" style={{ background: color }} /> {mat?.display_name ?? id}
          </span>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------- mesh radio map

/** "Mesh radio map" section: run over the current selection, toggle the
 *  overlay, and show a jet legend with the metric range + tx/backend line. */
function MeshRadioMapSection() {
  const meshRadioMap = useAppStore((s) => s.meshRadioMap);
  const simulateMeshRadioMap = useAppStore((s) => s.simulateMeshRadioMap);
  const removeMeshRadioMap = useAppStore((s) => s.removeMeshRadioMap);
  const showMeshRadioMap = useAppStore((s) => s.showMeshRadioMap);
  const toggleOverlay = useAppStore((s) => s.toggleOverlay);
  const selection = useAppStore((s) => s.selection);
  const projectId = useAppStore((s) => s.projectId);
  const busy = useAppStore((s) => s.busy);
  const disabled = !projectId || busy !== null;
  const noSelection = selection.length === 0;

  // Per-surface triangle cap sent as max_triangles (default 2000). Larger
  // budgets paint denser but cost more; the backend subsamples with a uniform
  // stride to stay under it.
  const [maxTriangles, setMaxTriangles] = useState(2000);

  const range = meshRadioMap ? meshRadioMapRange(meshRadioMap) : null;
  const unit = meshRadioMap?.metric === "rss_dbm" ? "dBm" : "dB";
  const totalTris = meshRadioMap
    ? meshRadioMap.surfaces.reduce((n, s) => n + s.triangle_count, 0)
    : 0;

  return (
    <Collapsible title="Mesh radio map">
      <p className="hint">
        Samples the RF metric on the triangles of the selected surface prims and
        drapes it on the geometry (distinct from the flat radio-map plane).
      </p>
      <label className="solver-field">
        <span className="solver-field-label">Triangle budget</span>
        <span className="solver-field-input">
          <NumericInput
            min={1}
            max={20000}
            step={100}
            value={maxTriangles}
            disabled={disabled}
            onChange={setMaxTriangles}
            clamp={(v) => Math.round(clampNum(v, 1, 20000, 2000))}
          />
        </span>
      </label>
      <p className="hint">
        Large meshes are subsampled; raise the budget for denser paint.
      </p>
      <div className="panel-actions">
        <button
          className="primary"
          disabled={disabled || noSelection}
          title={
            noSelection
              ? "Select one or more surface prims first (in Visual/RF mode)"
              : `Run over ${selection.length} selected prim(s)`
          }
          onClick={() => void simulateMeshRadioMap(maxTriangles)}
        >
          Run mesh radio map
        </button>
        {meshRadioMap && meshRadioMap.surfaces.length > 0 && (
          <button
            disabled={disabled}
            title="Discard the mesh radio map result"
            onClick={removeMeshRadioMap}
          >
            Clear
          </button>
        )}
      </div>
      {noSelection && (
        <p className="hint">No surfaces selected — the run button is disabled.</p>
      )}
      {meshRadioMap && meshRadioMap.surfaces.length > 0 && (
        <>
          <div className="overlay-toggles">
            <span className="overlay-toggles-label">Show:</span>
            <label>
              <input
                type="checkbox"
                checked={showMeshRadioMap}
                onChange={() => toggleOverlay("meshRadioMap")}
              />{" "}
              Mesh map
            </label>
          </div>
          <div className="results-meta">
            <StaleChip kind="mesh_radio_map" /> · tx{" "}
            <span className="mono">{meshRadioMap.tx_id}</span> · backend{" "}
            <span className="mono">{meshRadioMap.backend}</span> ·{" "}
            {meshRadioMap.surfaces.length} surface(s) · {totalTris} triangle(s)
          </div>
          {range && (
            <div className="results-meta">
              {meshRadioMap.metric === "rss_dbm" ? "RSS" : "Path gain"} range{" "}
              <span className="mono">
                {range[0].toFixed(1)} … {range[1].toFixed(1)} {unit}
              </span>{" "}
              (jet: low → high)
            </div>
          )}
          {meshRadioMap.warnings.length > 0 && (
            <div className="ai-note">
              {meshRadioMap.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}
        </>
      )}
    </Collapsible>
  );
}

/** "Prune results" button + inline confirm. Keeps the newest result per kind
 *  (keep_latest: 1) and drops the rest on disk, then refreshes the loaded
 *  results so any overlay whose result vanished is cleared. */
function PruneResultsButton({
  projectId,
  disabled,
  onPruned,
}: {
  projectId: string | null;
  disabled: boolean;
  onPruned: (removed: number) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    if (!projectId) return;
    setRunning(true);
    setError(null);
    try {
      const res = await api.pruneResults(projectId, { keep_latest: 1 });
      setConfirming(false);
      await onPruned(res.removed.length);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  if (!confirming) {
    return (
      <button
        disabled={disabled}
        title="Delete older stored result files, keeping the latest one of each kind"
        onClick={() => {
          setError(null);
          setConfirming(true);
        }}
      >
        Prune results
      </button>
    );
  }

  return (
    <span className="confirm-inline">
      <span className="confirm-inline-text">Keep latest 1 per kind, delete the rest?</span>
      <button className="danger" disabled={running} onClick={() => void run()}>
        {running ? "Pruning…" : "Prune"}
      </button>
      <button disabled={running} onClick={() => setConfirming(false)}>
        Cancel
      </button>
      {error && <span className="field-error">{error}</span>}
    </span>
  );
}

/** True when a path is absolute (outside the project dir), so we can't link it
 *  through the project asset endpoint: leading POSIX slash, Windows drive
 *  (C:\), or UNC (\\host). Project-relative export dirs (e.g. "export/rfdata")
 *  return false and their files are linkable via api.assetUrl. */
function isAbsolutePath(p: string): boolean {
  return /^(\/|\\\\|[A-Za-z]:[\\/])/.test(p);
}

/** Durable, dismissible row surfacing the destination of the last RFData
 *  export (the transient notice disappears; this persists until dismissed or
 *  a project switch). Links each file through the project asset endpoint when
 *  the export lives under the project dir. */
function RfdataExportRow() {
  const lastRfdataExport = useAppStore((s) => s.lastRfdataExport);
  const dismissRfdataExport = useAppStore((s) => s.dismissRfdataExport);
  const projectId = useAppStore((s) => s.projectId);
  if (!lastRfdataExport) return null;
  const { export_dir, files } = lastRfdataExport;
  // Files are servable only when the export dir is project-relative (the
  // backend returns "export/rfdata"); an absolute dir lives outside the
  // project's asset root, so we show the names as plain text.
  const linkable = projectId !== null && !isAbsolutePath(export_dir);
  return (
    <div className="ai-note rfdata-export-row">
      <div className="rfdata-export-head">
        <span>
          Exported RFData to <span className="mono">{export_dir}</span>
        </span>
        <button
          className="row-del"
          title="Dismiss"
          onClick={dismissRfdataExport}
        >
          ×
        </button>
      </div>
      {files.length > 0 && (
        <div className="rfdata-export-files">
          {files.map((f) => {
            // Show the basename; link the project-relative path when possible.
            const name = f.split(/[\\/]/).pop() ?? f;
            return linkable ? (
              <a
                key={f}
                className="mono"
                href={api.assetUrl(projectId!, f)}
                download
                style={{ marginRight: 8 }}
              >
                {name}
              </a>
            ) : (
              <span key={f} className="mono" style={{ marginRight: 8 }}>
                {name}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Same durable row for the channel-dataset (.npz) export, plus the link count
 *  the dataset actually covers (U UEs x T TRPs). */
function ChannelNpzExportRow() {
  const last = useAppStore((s) => s.lastChannelNpzExport);
  const dismiss = useAppStore((s) => s.dismissChannelNpzExport);
  const projectId = useAppStore((s) => s.projectId);
  if (!last) return null;
  const { export_dir, files, num_ue, num_tx, link_count } = last;
  const linkable = projectId !== null && !isAbsolutePath(export_dir);
  return (
    <div className="ai-note rfdata-export-row">
      <div className="rfdata-export-head">
        <span>
          Exported {link_count} links ({num_ue} UE × {num_tx} TX) to{" "}
          <span className="mono">{export_dir}</span>
        </span>
        <button className="row-del" title="Dismiss" onClick={dismiss}>
          ×
        </button>
      </div>
      {files.length > 0 && (
        <div className="rfdata-export-files">
          {files.map((f) => {
            const name = f.split(/[\\/]/).pop() ?? f;
            return linkable ? (
              <a
                key={f}
                className="mono"
                href={api.assetUrl(projectId!, f)}
                download
                style={{ marginRight: 8 }}
              >
                {name}
              </a>
            ) : (
              <span key={f} className="mono" style={{ marginRight: 8 }}>
                {name}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The three durable export rows, gathered at the bottom of the Results card
 *  in one section that starts collapsed (UX audit 4.3): they answer exports
 *  started from Actions ▾ and are not part of reading paths. The header
 *  counts the rows that are ready, so a finished export is visible while the
 *  section is closed. The rows hold no local state (all store-backed). */
function ExportsSection() {
  const ready = useAppStore(
    (s) =>
      Number(s.lastRfdataExport !== null) +
      Number(s.lastChannelNpzExport !== null) +
      Number(s.lastSensingDatasetExport !== null && s.projectId !== null),
  );
  return (
    <Collapsible
      title="Exports"
      meta={ready > 0 ? `· ${ready} ready` : undefined}
      // Survives the Results unmount on a mode-tab switch (review REACT-1).
      rememberAs="results:Exports"
    >
      {ready === 0 && (
        <p className="hint" style={{ margin: "0 0 4px" }}>
          Run Export RFData, Channel dataset (.npz) or Sensing dataset (.npz) from Actions ▾; the
          exported files are listed here.
        </p>
      )}
      <RfdataExportRow />
      <ChannelNpzExportRow />
      <SensingDatasetExportRow />
    </Collapsible>
  );
}

/** Durable row for the last sensing-dataset export: the zip link plus what
 *  it holds (rows per split, detected fraction). */
function SensingDatasetExportRow() {
  const last = useAppStore((s) => s.lastSensingDatasetExport);
  const dismiss = useAppStore((s) => s.dismissSensingDatasetExport);
  const projectId = useAppStore((s) => s.projectId);
  if (!last || !projectId) return null;
  const splits = Object.entries(last.rows_per_split)
    .map(([k, v]) => `${k} ${v}`)
    .join(" · ");
  return (
    <div className="ai-note rfdata-export-row">
      <div className="rfdata-export-head">
        <span>
          Sensing dataset: {last.num_rows} link row(s)
          {last.num_echo_rows > 0 && <> + {last.num_echo_rows} echo row(s)</>} from{" "}
          {last.result_ids.length} run(s) · {formatBytes(last.size_bytes)}
          {last.detected_fraction != null && (
            <> · detected {(last.detected_fraction * 100).toFixed(1)} %</>
          )}
        </span>
        <button className="row-del" title="Dismiss" onClick={dismiss}>
          ×
        </button>
      </div>
      <div className="rfdata-export-files" title={last.files.join("\n")}>
        <a
          className="mono"
          href={api.assetUrl(projectId, `${last.export_dir}/${last.zip_name}`)}
          download={last.zip_name}
          style={{ marginRight: 8 }}
        >
          {last.zip_name}
        </a>
        {splits && <span className="hint">{splits}</span>}
      </div>
      {last.warnings.length > 0 && (
        <div className="hint" title={last.warnings.join("\n")}>
          {last.warnings[0]}
          {last.warnings.length > 1 && ` (+${last.warnings.length - 1} more)`}
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------- radio-map colormaps

/** Jet colormap (blue → cyan → green → yellow → red), t in 0..1. Matches the
 *  viewer's radio-map convention so exported/compare heatmaps read the same. */
function jet(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  const four = 4 * x;
  const clamp = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
  return [
    clamp(Math.min(four - 1.5, -four + 4.5)),
    clamp(Math.min(four - 0.5, -four + 3.5)),
    clamp(Math.min(four + 0.5, -four + 2.5)),
  ];
}

/** Diverging blue → white → red colormap for the B−A delta, t in 0..1 with
 *  0.5 = zero. Used for the compare delta heatmap. */
function diverging(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  const lerp = (a: number, b: number, k: number) => Math.round(a + (b - a) * k);
  if (x < 0.5) {
    const k = x / 0.5; // blue (49,130,189) → white
    return [lerp(49, 255, k), lerp(130, 255, k), lerp(189, 255, k)];
  }
  const k = (x - 0.5) / 0.5; // white → red (222,45,38)
  return [lerp(255, 222, k), lerp(255, 45, k), lerp(255, 38, k)];
}

/** Coverage (fraction of non-null cells >= threshold) + mean of a radio map. */
function radioMapStats(
  rm: RadioMapResultSet,
  thresholdDbm: number | null,
): { coverage: number | null; mean: number | null; count: number } {
  let total = 0;
  let above = 0;
  let sum = 0;
  for (const row of rm.values) {
    for (const v of row) {
      if (v === null || v === undefined || !Number.isFinite(v)) continue;
      total += 1;
      sum += v;
      if (thresholdDbm !== null && v >= thresholdDbm) above += 1;
    }
  }
  return {
    coverage: thresholdDbm === null || total === 0 ? null : above / total,
    mean: total ? sum / total : null,
    count: total,
  };
}

/** Non-null value range of a radio-map grid ([0,1] fallback when empty). */
function gridRange(rm: RadioMapResultSet): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (const row of rm.values) {
    for (const v of row) {
      if (v === null || v === undefined || !Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  return Number.isFinite(min) ? [min, max] : [0, 1];
}

/** Small jet/diverging heatmap of a value grid. Canvas rows grow downward and
 *  world +Y is row iy, so we flip vertically (same as the viewer texture). */
function HeatmapCanvas({
  values,
  nx,
  ny,
  min,
  max,
  colorFn,
  cell = 3,
  title,
}: {
  values: (number | null)[][];
  nx: number;
  ny: number;
  min: number;
  max: number;
  colorFn: (t: number) => [number, number, number];
  cell?: number;
  title?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.width = nx * cell;
    canvas.height = ny * cell;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const span = max > min ? max - min : 1;
    for (let iy = 0; iy < ny; iy++) {
      const row = values[iy] ?? [];
      for (let ix = 0; ix < nx; ix++) {
        const v = row[ix];
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        const [r, g, b] = colorFn((v - min) / span);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(ix * cell, (ny - 1 - iy) * cell, cell, cell);
      }
    }
  }, [values, nx, ny, min, max, colorFn, cell]);
  return (
    <canvas
      ref={ref}
      title={title}
      style={{
        imageRendering: "pixelated",
        border: "1px solid var(--border, #333)",
        maxWidth: "100%",
        height: "auto",
      }}
    />
  );
}

/** Export a radio map as a jet heatmap PNG (canvas → toBlob → download). */
function downloadRadioMapPng(rm: RadioMapResultSet): void {
  const { nx, ny } = rm.grid;
  const cell = 4;
  const canvas = document.createElement("canvas");
  canvas.width = nx * cell;
  canvas.height = ny * cell;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const [min, max] = gridRange(rm);
  const span = max > min ? max - min : 1;
  for (let iy = 0; iy < ny; iy++) {
    const row = rm.values[iy] ?? [];
    for (let ix = 0; ix < nx; ix++) {
      const v = row[ix];
      if (v === null || v === undefined || !Number.isFinite(v)) continue;
      const [r, g, b] = jet((v - min) / span);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(ix * cell, (ny - 1 - iy) * cell, cell, cell);
    }
  }
  canvas.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `radio_map_${rm.result_id}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }, "image/png");
}

// ------------------------------------------------- A/B KPI compare (pin)

/** One A/B row: pinned value, current value, and their delta. */
interface AbRow {
  label: string;
  unit: string;
  digits: number;
  a: number | null;
  b: number | null;
  /** Which direction is an improvement (colors the delta); omit for counts. */
  better?: "higher" | "lower";
  title: string;
}

/** Scalars the A/B table reads off one paths run. `null` = no run at all (or,
 *  for the gain, a backend that does not report path_gain_db). Folds rather
 *  than Math.min(...spread) so a multi-thousand-path run cannot blow the stack. */
function pathsKpis(r: PathResultSet | null) {
  const paths = r?.paths ?? [];
  let best: RayPath | null = null;
  let firstDelay: number | null = null;
  for (const p of paths) {
    if (best === null || p.power_dbm > best.power_dbm) best = p;
    if (firstDelay === null || p.delay_ns < firstDelay) firstDelay = p.delay_ns;
  }
  return {
    count: r === null ? null : paths.length,
    bestPowerDbm: best?.power_dbm ?? null,
    bestGainDb: best?.path_gain_db ?? null,
    firstDelayNs: firstDelay,
  };
}

/** Provenance hash stamped into a persisted paths run's metadata by the
 *  backend's _persist_result; null when absent (older runs / other kinds).
 *  sim_config_hash covers SOLVER knobs only (frequency, depth, mechanisms,
 *  samples); scene_hash covers devices/materials/geometry — the things an
 *  A/B parameter edit actually changes. */
function resultHash(
  r: PathResultSet | null,
  key: "sim_config_hash" | "scene_hash",
): string | null {
  const h = (r?.metadata as Record<string, unknown> | undefined)?.[key];
  return typeof h === "string" ? h : null;
}

/** Build the KPI rows. Every field referenced here exists on PathResultSet /
 *  RayPath / ChannelAnalysisResult — nothing is derived beyond picking the
 *  strongest path and the earliest arrival. */
function abRows(
  a: AbBaseline,
  bPaths: PathResultSet | null,
  bChannel: ChannelAnalysisResult | null,
): AbRow[] {
  const pa = pathsKpis(a.paths);
  const pb = pathsKpis(bPaths);
  const ca = a.channel;
  const cb = bChannel;
  return [
    { label: "Path count", unit: "", digits: 0, a: pa.count, b: pb.count,
      title: "Number of ray paths in the solved result set." },
    { label: "Best path power", unit: "dBm", digits: 1, better: "higher",
      a: pa.bestPowerDbm, b: pb.bestPowerDbm,
      title: "power_dbm of the strongest ray path in the run." },
    { label: "Best path gain", unit: "dB", digits: 1, better: "higher",
      a: pa.bestGainDb, b: pb.bestGainDb,
      title: "path_gain_db of that same strongest path (missing on backends that do not report it)." },
    { label: "First arrival", unit: "ns", digits: 2, better: "lower",
      a: pa.firstDelayNs, b: pb.firstDelayNs,
      title: "Smallest delay_ns across the run's paths." },
    { label: "Num paths (channel)", unit: "", digits: 0,
      a: ca?.num_paths ?? null, b: cb?.num_paths ?? null,
      title: "Number of ray paths in the analyzed channel impulse response." },
    { label: "RSRP", unit: "dBm", digits: 1, better: "higher",
      a: ca?.rsrp_dbm ?? null, b: cb?.rsrp_dbm ?? null,
      title: "Reference Signal Received Power (TS 38.215)." },
    { label: "RSRQ", unit: "dB", digits: 1, better: "higher",
      a: ca?.rsrq_db ?? null, b: cb?.rsrq_db ?? null,
      title: "Reference Signal Received Quality = N_RB * RSRP / RSSI (TS 38.215)." },
    { label: "RSSI", unit: "dBm", digits: 1,
      a: ca?.rssi_dbm ?? null, b: cb?.rssi_dbm ?? null,
      title: "Received Signal Strength Indicator — wideband signal + noise power." },
    { label: "RSS", unit: "dBm", digits: 1, better: "higher",
      a: ca?.rss_dbm ?? null, b: cb?.rss_dbm ?? null,
      title: "Received signal strength summed over all ray paths." },
    { label: "SINR", unit: "dB", digits: 1, better: "higher",
      a: ca?.sinr_db ?? null, b: cb?.sinr_db ?? null,
      title: "S/(I+N) — equals SNR when no other TX transmits." },
    { label: "RMS delay spread", unit: "ns", digits: 2, better: "lower",
      a: ca?.rms_delay_spread_ns ?? null, b: cb?.rms_delay_spread_ns ?? null,
      title: "Root-mean-square delay spread of the power-delay profile." },
  ];
}

/** Pin the current paths + channel results as "A", re-solve, and read the KPI
 *  deltas against "B" (whatever is current). Verification aid only: a pure
 *  client-side diff of two already-computed results — nothing is re-solved,
 *  re-fetched or persisted here. */
function AbCompareSection() {
  const abBaseline = useAppStore((s) => s.abBaseline);
  const pinAbBaseline = useAppStore((s) => s.pinAbBaseline);
  const clearAbBaseline = useAppStore((s) => s.clearAbBaseline);
  const pathResults = useAppStore((s) => s.pathResults);
  const channelResult = useAppStore((s) => s.channelResult);
  const busy = useAppStore((s) => s.busy);

  const rows = useMemo(
    () => (abBaseline ? abRows(abBaseline, pathResults, channelResult) : []),
    [abBaseline, pathResults, channelResult],
  );

  const samePathsRun =
    abBaseline?.paths != null &&
    pathResults != null &&
    abBaseline.paths.result_id === pathResults.result_id;
  const linkChanged =
    abBaseline?.channel != null &&
    channelResult != null &&
    (abBaseline.channel.tx_id !== channelResult.tx_id ||
      abBaseline.channel.rx_id !== channelResult.rx_id);
  const same = (key: "sim_config_hash" | "scene_hash") => {
    const a = resultHash(abBaseline?.paths ?? null, key);
    const b = resultHash(pathResults, key);
    return a !== null && b !== null ? a === b : null;
  };
  const solverSame = same("sim_config_hash");
  const sceneSame = same("scene_hash");

  const fmt = (v: number | null, digits: number) =>
    v === null ? "—" : v.toFixed(digits);
  const deltaOf = (r: AbRow) => (r.a === null || r.b === null ? null : r.b - r.a);
  const deltaStyle = (r: AbRow, d: number) => {
    if (!r.better || Math.abs(d) < 1e-9) return undefined;
    const good = r.better === "higher" ? d > 0 : d < 0;
    return { color: good ? "#66bb6a" : "#e57373" };
  };

  return (
    <Collapsible title="A/B compare (pin A → re-solve → B)">
      <p className="hint">
        Pin the current paths + channel results as baseline <b>A</b>, change a
        parameter (power, antenna, array…), re-solve, and read the KPI deltas
        (Δ = B − A). Client-side only — nothing is re-solved or stored here,
        and the pin survives re-solves until you clear it or switch project.
      </p>
      <div className="panel-actions">
        <button
          className="primary"
          disabled={busy !== null || (!pathResults && !channelResult)}
          title="Snapshot the current results as baseline A"
          onClick={() => pinAbBaseline()}
        >
          {abBaseline ? "Re-pin as A" : "Pin as A"}
        </button>
        {abBaseline && (
          <button disabled={busy !== null} onClick={() => clearAbBaseline()}>
            Clear A
          </button>
        )}
        {abBaseline && (
          <button
            title="Download the A/B KPI table as CSV"
            onClick={() =>
              exportCsv(
                "ab_compare",
                ["kpi", "unit", "A", "B", "delta"],
                rows.map((r) => [r.label, r.unit, r.a, r.b, deltaOf(r)]),
              )
            }
          >
            Export delta CSV
          </button>
        )}
      </div>

      {!abBaseline ? (
        <p className="hint">Nothing pinned yet.</p>
      ) : (
        <>
          <div className="results-meta">
            A: paths{" "}
            <span className="mono">{abBaseline.paths?.result_id ?? "—"}</span> ·
            channel{" "}
            <span className="mono">{abBaseline.channel?.result_id ?? "—"}</span> ·
            pinned {formatCreatedAt(abBaseline.pinnedAt)}
          </div>
          <div className="results-meta">
            B: paths <span className="mono">{pathResults?.result_id ?? "—"}</span> ·
            channel{" "}
            <span className="mono">{channelResult?.result_id ?? "—"}</span>
            {channelResult && (
              <>
                {" "}
                ({channelResult.tx_id}→{channelResult.rx_id})
              </>
            )}
          </div>
          {samePathsRun && (
            <p className="hint">
              B is the same paths run as A — change a parameter and re-solve to
              get a real B.
            </p>
          )}
          {linkChanged && (
            <p className="hint">
              A analyzed {abBaseline.channel!.tx_id}→{abBaseline.channel!.rx_id}{" "}
              but B analyzed {channelResult!.tx_id}→{channelResult!.rx_id}: the
              channel rows compare different links.
            </p>
          )}
          <div className="table-scroll">
            <table className="results-table">
              <thead>
                <tr>
                  <th>KPI</th>
                  <th>A</th>
                  <th>B</th>
                  <th>Δ (B−A)</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const d = deltaOf(r);
                  return (
                    <tr key={r.label}>
                      <td title={r.title}>
                        {r.label}
                        {r.unit ? ` (${r.unit})` : ""}
                      </td>
                      <td className="mono">{fmt(r.a, r.digits)}</td>
                      <td className="mono">{fmt(r.b, r.digits)}</td>
                      <td
                        className="mono"
                        style={d === null ? undefined : deltaStyle(r, d)}
                      >
                        {d === null ? "—" : `${d > 0 ? "+" : ""}${d.toFixed(r.digits)}`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {(solverSame !== null || sceneSame !== null) && (
            <div className="results-meta">
              {solverSame !== null && (
                <span
                  className="chip"
                  title="sim_config_hash of the A and B paths runs — SOLVER knobs only (frequency, depth, mechanisms, samples). Device power/antenna edits do NOT show here; watch the scene chip for those."
                  style={
                    solverSame ? { borderColor: "#66bb6a", color: "#66bb6a" } : {}
                  }
                >
                  {solverSame ? "solver config identical" : "solver config differs"}
                </span>
              )}{" "}
              {sceneSame !== null && (
                <span
                  className="chip"
                  title="scene_hash of the A and B paths runs — devices, materials and geometry. A deliberate A/B parameter edit SHOULD read 'scene differs'."
                  style={
                    sceneSame ? { borderColor: "#66bb6a", color: "#66bb6a" } : {}
                  }
                >
                  {sceneSame ? "scene identical" : "scene differs"}
                </span>
              )}
            </div>
          )}
        </>
      )}
    </Collapsible>
  );
}

// ------------------------------------------------- A/B radio-map compare

/** Pick two stored radio_map runs and render A, B, and the per-cell B−A delta
 *  as small heatmaps, with coverage/mean summary + a config-provenance chip.
 *  Also exports the currently-loaded radio map (store `radioMap`) as a PNG. */
function RadioMapCompareSection() {
  const scene = useAppStore((s) => s.scene);
  const projectId = useAppStore((s) => s.projectId);
  const radioMap = useAppStore((s) => s.radioMap);
  const notifyError = useAppStore((s) => s.notifyError);

  const radioRefs = useMemo(() => {
    const refs = (scene?.result_sets ?? []).filter((r) => r.kind === "radio_map");
    return [...refs].sort(
      (a, b) => (Date.parse(b.created_at ?? "") || 0) - (Date.parse(a.created_at ?? "") || 0),
    );
  }, [scene]);

  const [aId, setAId] = useState("");
  const [bId, setBId] = useState("");
  const [gridA, setGridA] = useState<RadioMapResultSet | null>(null);
  const [gridB, setGridB] = useState<RadioMapResultSet | null>(null);
  const [threshold, setThreshold] = useState("-90");
  const [loading, setLoading] = useState(false);

  const thresholdVal = threshold.trim() === "" ? null : Number(threshold);

  const compare = async () => {
    if (!projectId || !aId || !bId) return;
    setLoading(true);
    try {
      const [ra, rb] = await Promise.all([
        api.getRadioMap(projectId, aId),
        api.getRadioMap(projectId, bId),
      ]);
      setGridA(ra);
      setGridB(rb);
    } catch (err) {
      notifyError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const dimsMatch =
    gridA !== null &&
    gridB !== null &&
    gridA.grid.nx === gridB.grid.nx &&
    gridA.grid.ny === gridB.grid.ny;

  // Shared jet scale so A and B are directly comparable; symmetric diverging
  // scale for the delta.
  const shared = useMemo(() => {
    if (!gridA || !gridB) return null;
    const [aMin, aMax] = gridRange(gridA);
    const [bMin, bMax] = gridRange(gridB);
    return { min: Math.min(aMin, bMin), max: Math.max(aMax, bMax) };
  }, [gridA, gridB]);

  const delta = useMemo(() => {
    if (!gridA || !gridB || !dimsMatch) return null;
    const nx = gridA.grid.nx;
    const ny = gridA.grid.ny;
    const cells: (number | null)[][] = [];
    let m = 0;
    for (let iy = 0; iy < ny; iy++) {
      const rowA = gridA.values[iy] ?? [];
      const rowB = gridB.values[iy] ?? [];
      const out: (number | null)[] = [];
      for (let ix = 0; ix < nx; ix++) {
        const a = rowA[ix];
        const b = rowB[ix];
        if (a === null || a === undefined || b === null || b === undefined) {
          out.push(null);
        } else {
          const d = b - a;
          out.push(d);
          m = Math.max(m, Math.abs(d));
        }
      }
      cells.push(out);
    }
    return { cells, nx, ny, m: m > 0 ? m : 1 };
  }, [gridA, gridB, dimsMatch]);

  const statA = gridA ? radioMapStats(gridA, thresholdVal) : null;
  const statB = gridB ? radioMapStats(gridB, thresholdVal) : null;
  const configSame =
    gridA && gridB ? gridA.simulation_config_id === gridB.simulation_config_id : null;

  const pct = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(1)}%`);
  const dbm = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)} dBm`);

  return (
    <Collapsible title="A/B radio-map compare">
      <p className="hint">
        Pick two stored radio-map runs and diff them cell-by-cell. Delta is B−A
        (diverging blue → white → red); A and B share one jet scale.
      </p>
      {radioMap && (
        <div className="panel-actions">
          <button
            title="Export the currently-loaded radio map as a jet heatmap PNG"
            onClick={() => downloadRadioMapPng(radioMap)}
          >
            Download current map PNG
          </button>
        </div>
      )}
      {radioRefs.length < 2 ? (
        <p className="hint">Need at least two stored radio-map runs to compare.</p>
      ) : (
        <>
          <label className="solver-field">
            <span className="solver-field-label">Run A</span>
            <select value={aId} disabled={loading} onChange={(e) => setAId(e.target.value)}>
              <option value="">— pick a run —</option>
              {radioRefs.map((r) => (
                <option key={r.result_id} value={r.result_id}>
                  {r.label ?? r.result_id} · {formatCreatedAt(r.created_at)}
                </option>
              ))}
            </select>
          </label>
          <label className="solver-field">
            <span className="solver-field-label">Run B</span>
            <select value={bId} disabled={loading} onChange={(e) => setBId(e.target.value)}>
              <option value="">— pick a run —</option>
              {radioRefs.map((r) => (
                <option key={r.result_id} value={r.result_id}>
                  {r.label ?? r.result_id} · {formatCreatedAt(r.created_at)}
                </option>
              ))}
            </select>
          </label>
          <label className="solver-field">
            <span className="solver-field-label">Coverage ≥</span>
            <span className="solver-field-input">
              <input
                type="number"
                step={1}
                value={threshold}
                disabled={loading}
                onChange={(e) => setThreshold(e.target.value)}
              />
              <span className="solver-unit">dBm</span>
            </span>
          </label>
          <div className="panel-actions">
            <button
              className="primary"
              disabled={loading || !aId || !bId || aId === bId}
              onClick={() => void compare()}
            >
              {loading ? "Loading…" : "Compare"}
            </button>
          </div>
        </>
      )}

      {gridA && gridB && !dimsMatch && (
        <p className="hint">
          Grids differ in size ({gridA.grid.nx}×{gridA.grid.ny} vs {gridB.grid.nx}×
          {gridB.grid.ny}); cannot diff cell-by-cell.
        </p>
      )}

      {gridA && gridB && dimsMatch && shared && delta && (
        <>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 8 }}>
            <div>
              <div className="hint">A</div>
              <HeatmapCanvas
                values={gridA.values}
                nx={gridA.grid.nx}
                ny={gridA.grid.ny}
                min={shared.min}
                max={shared.max}
                colorFn={jet}
                title={
                  radioRefs.find((r) => r.result_id === gridA.result_id)?.label ??
                  gridA.result_id
                }
              />
            </div>
            <div>
              <div className="hint">B</div>
              <HeatmapCanvas
                values={gridB.values}
                nx={gridB.grid.nx}
                ny={gridB.grid.ny}
                min={shared.min}
                max={shared.max}
                colorFn={jet}
                title={
                  radioRefs.find((r) => r.result_id === gridB.result_id)?.label ??
                  gridB.result_id
                }
              />
            </div>
            <div>
              <div className="hint">Δ B−A (±{delta.m.toFixed(1)} dB)</div>
              <HeatmapCanvas
                values={delta.cells}
                nx={delta.nx}
                ny={delta.ny}
                min={-delta.m}
                max={delta.m}
                colorFn={diverging}
                title="B − A (dB)"
              />
            </div>
          </div>
          <div className="results-meta">
            A: coverage <span className="mono">{pct(statA?.coverage ?? null)}</span> · mean{" "}
            <span className="mono">{dbm(statA?.mean ?? null)}</span> · B: coverage{" "}
            <span className="mono">{pct(statB?.coverage ?? null)}</span> · mean{" "}
            <span className="mono">{dbm(statB?.mean ?? null)}</span>
          </div>
          <div className="results-meta">
            <span
              className="chip"
              title="Both runs used the same simulation config id"
              style={configSame ? { borderColor: "#66bb6a", color: "#66bb6a" } : {}}
            >
              {configSame ? "config identical" : "config differs"}
            </span>
          </div>
        </>
      )}
    </Collapsible>
  );
}

// ----------------------------------------------- radio-map altitude sweep

/** Solve a planar radio map at several altitudes in one call, then chart
 *  coverage-vs-altitude. The persisted per-height runs auto-appear in the run
 *  history (labeled "h=X m" server-side) after the scene refresh. */
function AltitudeSweepSection() {
  const projectId = useAppStore((s) => s.projectId);
  const notify = useAppStore((s) => s.notify);
  const notifyError = useAppStore((s) => s.notifyError);
  const refetchScene = useAppStore((s) => s.refetchScene);
  const busy = useAppStore((s) => s.busy);

  const [heightsStr, setHeightsStr] = useState("30,60,90,120");
  const [thresholdStr, setThresholdStr] = useState("-90");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<RadioMapSweepResult | null>(null);

  const heights = useMemo(
    () =>
      heightsStr
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((v) => Number.isFinite(v)),
    [heightsStr],
  );
  const disabled = !projectId || busy !== null || running || heights.length === 0;

  const run = async () => {
    if (!projectId || heights.length === 0) return;
    setRunning(true);
    try {
      const threshold_db = thresholdStr.trim() === "" ? null : Number(thresholdStr);
      const res = await api.simulateRadioMapSweep(projectId, {
        heights_m: heights,
        threshold_db,
      });
      setResult(res);
      notify(`Altitude sweep: ${res.runs.length} run(s) at ${heights.join(", ")} m`);
      await refetchScene();
    } catch (err) {
      notifyError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  // Coverage-vs-altitude series (null threshold → no coverage, chart omitted).
  const coverageSeries = useMemo(() => {
    if (!result) return null;
    const pts = result.coverage.filter((c) => c.coverage !== null);
    if (pts.length === 0) return null;
    return [
      {
        label: "coverage %",
        x: pts.map((c) => c.height_m),
        y: pts.map((c) => (c.coverage === null ? null : c.coverage * 100)),
      },
    ];
  }, [result]);

  return (
    <Collapsible title="Radio-map altitude sweep">
      <p className="hint">
        One planar radio-map solve per altitude. Persisted runs appear in the run
        history labeled <span className="mono">h=X m</span>.
      </p>
      <label className="solver-field">
        <span className="solver-field-label">Heights</span>
        <span className="solver-field-input">
          <input
            type="text"
            value={heightsStr}
            disabled={running}
            placeholder="30,60,90,120"
            onChange={(e) => setHeightsStr(e.target.value)}
          />
          <span className="solver-unit">m</span>
        </span>
      </label>
      <label className="solver-field">
        <span className="solver-field-label">Coverage ≥</span>
        <span className="solver-field-input">
          <input
            type="number"
            step={1}
            value={thresholdStr}
            disabled={running}
            onChange={(e) => setThresholdStr(e.target.value)}
          />
          <span className="solver-unit">dBm</span>
        </span>
      </label>
      <div className="panel-actions">
        <button className="primary" disabled={disabled} onClick={() => void run()}>
          {running ? "Sweeping…" : "Run altitude sweep"}
        </button>
      </div>
      {result && (
        <>
          {coverageSeries ? (
            <LineChart
              title="Coverage vs altitude"
              name="coverage_vs_altitude"
              xLabel="Altitude (m)"
              yLabel="Coverage (%)"
              series={coverageSeries}
              width={420}
              height={220}
            />
          ) : (
            <p className="hint">No threshold set — coverage not computed. Run ids below.</p>
          )}
          <div className="table-scroll">
            <table className="results-table">
              <thead>
                <tr>
                  <th>height</th>
                  <th>result_id</th>
                </tr>
              </thead>
              <tbody>
                {result.runs.map((r) => (
                  <tr key={r.result_id}>
                    <td className="mono">{r.height_m} m</td>
                    <td className="mono">{r.result_id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Collapsible>
  );
}

// -------------------------------------------------------- run history browser

/** Kinds in display order for the run-history grouping. */
const RUN_HISTORY_KINDS: ResultSetRef["kind"][] = [
  "paths",
  "radio_map",
  "trajectory",
  "mesh_radio_map",
  "scenario",
  "channel",
  "playback",
  "sensing",
  "isac",
  "sensing_coverage",
  "sensing_background_ensemble",
];

/** Group headings that read better than the raw kind string. Kinds missing
 *  here fall back to their own name (paths, channel, …). */
const RUN_HISTORY_LABELS: Partial<Record<ResultSetRef["kind"], string>> = {
  playback: "playback (GT vs DT)",
  sensing: "sensing (RCS)",
  isac: "ISAC trade-off",
  sensing_coverage: "sensing coverage",
  sensing_background_ensemble: "H0 background ensemble",
};

/** One run row with an inline-editable label. Committing (blur/Enter) PATCHes
 *  the label; labeled runs are spared by pruning. */
function RunHistoryRow({
  refItem,
  disabled,
  onLoad,
  onLabel,
  note,
}: {
  refItem: ResultSetRef;
  disabled: boolean;
  onLoad: (ref: ResultSetRef) => void;
  onLabel: (ref: ResultSetRef, label: string | null) => void;
  /** Short metrics chip after the result_id (e.g. the loaded scenario's sensing summary). */
  note?: string;
}) {
  const [label, setLabel] = useState(refItem.label ?? "");
  // Re-seed when the underlying ref changes (e.g. after a scene refresh).
  useEffect(() => setLabel(refItem.label ?? ""), [refItem.label, refItem.result_id]);

  const commit = () => {
    const next = label.trim();
    const current = refItem.label ?? "";
    if (next === current) return;
    onLabel(refItem, next === "" ? null : next);
  };

  return (
    <tr>
      <td>
        <input
          type="text"
          className="run-label-input"
          value={label}
          placeholder="(unlabeled)"
          disabled={disabled}
          style={{ width: 120 }}
          onChange={(e) => setLabel(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
      </td>
      <td className="mono" title={refItem.result_id}>
        {refItem.result_id}
        {note && (
          <span className="run-note" title={note}>
            {note}
          </span>
        )}
      </td>
      <td className="mono">{refItem.backend}</td>
      <td className="mono">{formatCreatedAt(refItem.created_at)}</td>
      <td className="mono">
        {refItem.size_bytes != null ? formatBytes(refItem.size_bytes) : "—"}
      </td>
      <td>
        <button
          disabled={disabled}
          title={
            refItem.kind === "sensing_background_ensemble"
              ? "No viewer layer: summarize it here; use it as the CFAR threshold source in Scenario ▸ Sensing"
              : "Load this stored run into its overlay and jump to Results"
          }
          onClick={() => onLoad(refItem)}
        >
          Load
        </button>
      </td>
    </tr>
  );
}

/** Collapsible run-history browser: every stored ResultSetRef grouped by kind
 *  (newest first), inline label editing, per-row Load, total on-disk size, and
 *  a keep-latest-N prune. */
function RunHistorySection() {
  const scene = useAppStore((s) => s.scene);
  const projectId = useAppStore((s) => s.projectId);
  const activateResult = useAppStore((s) => s.activateResult);
  const refetchScene = useAppStore((s) => s.refetchScene);
  const notify = useAppStore((s) => s.notify);
  const notifyError = useAppStore((s) => s.notifyError);
  const busy = useAppStore((s) => s.busy);
  const disabled = !projectId || busy !== null;
  // A ResultSetRef carries no metrics: only the LOADED scenario gets a chip.
  const scenario = useAppStore((s) => s.scenario);
  const scenarioChip = useMemo(() => {
    const sum = scenarioSensingSummary(scenario);
    const rt = retrackMeta(scenario);
    return sum && scenario
      ? {
          id: scenario.result_id,
          text:
            (rt
              ? `retrack ← ${rt.source_result_id} (${rt.association}, tie-break ` +
                `${rt.fusion?.tie_break ?? "ground"}${rt.labels === "truth_gate" ? ", truth-gate labels" : ""}) · `
              : "") +
            formatSensingChip(sum),
        }
      : null;
  }, [scenario]);
  const sensingCoverage = useAppStore((s) => s.sensingCoverage);
  const coverageChip = useMemo(() => {
    if (!sensingCoverage) return null;
    const s = sensingCoverage.summary;
    return {
      id: sensingCoverage.result_id,
      text: `det ${s.pct_cells_detected.toFixed(1)}% · fusion ${s.pct_cells_fusion_feasible.toFixed(1)}%`,
    };
  }, [sensingCoverage]);
  const runNote = (r: ResultSetRef): string | undefined => {
    if (r.kind === "scenario" && scenarioChip?.id === r.result_id) return scenarioChip.text;
    if (r.kind === "scenario" && r.backend === "retrack") return "retrack (load for its source)";
    if (r.kind === "sensing_coverage" && coverageChip?.id === r.result_id) return coverageChip.text;
    return undefined;
  };

  const [keepN, setKeepN] = useState(3);
  const [pruning, setPruning] = useState(false);

  const refs = scene?.result_sets ?? [];
  const totalBytes = useMemo(
    () => refs.reduce((n, r) => n + (r.size_bytes ?? 0), 0),
    [refs],
  );

  // Group by kind, newest first within each group.
  const grouped = useMemo(() => {
    const byKind = new Map<ResultSetRef["kind"], ResultSetRef[]>();
    for (const r of refs) {
      const list = byKind.get(r.kind) ?? [];
      list.push(r);
      byKind.set(r.kind, list);
    }
    for (const list of byKind.values()) {
      list.sort(
        (a, b) => (Date.parse(b.created_at ?? "") || 0) - (Date.parse(a.created_at ?? "") || 0),
      );
    }
    return byKind;
  }, [refs]);

  const onLabel = (ref: ResultSetRef, label: string | null) => {
    if (!projectId) return;
    void api
      .labelResult(projectId, ref.result_id, { label })
      .then(async () => {
        notify(label ? `Labeled run "${label}"` : "Cleared run label");
        await refetchScene();
      })
      .catch((err: unknown) =>
        notifyError(err instanceof ApiError ? err.message : String(err)),
      );
  };

  const prune = async () => {
    if (!projectId) return;
    setPruning(true);
    try {
      const res = await api.pruneResults(projectId, { keep_latest: keepN });
      notify(`Pruned ${res.removed.length} result file(s)`);
      await refetchScene();
    } catch (err) {
      notifyError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setPruning(false);
    }
  };

  return (
    <Collapsible title="Run history">
      {refs.length === 0 ? (
        <p className="hint">No stored runs yet.</p>
      ) : (
        <>
          <div className="results-meta">
            {refs.length} stored run(s) · total on disk{" "}
            <span className="mono">{formatBytes(totalBytes)}</span>
          </div>
          {RUN_HISTORY_KINDS.filter((k) => (grouped.get(k)?.length ?? 0) > 0).map((kind) => (
            <div key={kind} style={{ marginTop: 8 }}>
              <h4>
                {RUN_HISTORY_LABELS[kind] ?? kind} ({grouped.get(kind)!.length})
              </h4>
              <div className="table-scroll">
                <table className="results-table">
                  <thead>
                    <tr>
                      <th>label</th>
                      <th>result_id</th>
                      <th>backend</th>
                      <th>created</th>
                      <th>size</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {grouped.get(kind)!.map((r) => (
                      <RunHistoryRow
                        key={r.result_id}
                        refItem={r}
                        disabled={disabled}
                        onLoad={(ref) => void activateResult(ref)}
                        onLabel={onLabel}
                        note={runNote(r)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </>
      )}
      <div className="panel-actions" style={{ marginTop: 10 }}>
        <label className="solver-field">
          <span className="solver-field-label">Keep latest</span>
          <span className="solver-field-input">
            <NumericInput
              min={0}
              max={100}
              step={1}
              value={keepN}
              disabled={disabled || pruning}
              onChange={setKeepN}
              clamp={(v) => Math.round(clampNum(v, 0, 100, 3))}
            />
            <span className="solver-unit">per kind</span>
          </span>
        </label>
        <button
          className="danger"
          disabled={disabled || pruning}
          title="Delete older stored result files, keeping the newest N of each kind"
          onClick={() => void prune()}
        >
          {pruning ? "Pruning…" : "Prune old results"}
        </button>
      </div>
      <p className="hint">Labeled runs are spared server-side even if they fall outside the keep window.</p>
    </Collapsible>
  );
}

export default function ResultExplorer() {
  const pathResults = useCommunicationRayResult();
  const selectedPathId = useAppStore((s) => s.selectedPathId);
  const selectPath = useAppStore((s) => s.selectPath);
  const simulatePaths = useAppStore((s) => s.simulatePaths);
  const simulateRadioMap = useAppStore((s) => s.simulateRadioMap);
  const runBeamforming = useAppStore((s) => s.runBeamforming);
  const radioMap = useAppStore((s) => s.radioMap);
  const beamforming = useAppStore((s) => s.beamforming);
  const materials = useAppStore((s) => s.materials);
  const showPaths = useAppStore((s) => s.showPaths);
  const showRadioMap = useAppStore((s) => s.showRadioMap);
  const showBeamforming = useAppStore((s) => s.showBeamforming);
  const playback = useAppStore((s) => s.playback);
  const showPlayback = useAppStore((s) => s.showPlayback);
  const showBeamLobe = useAppStore((s) => s.showBeamLobe);
  const sensing = useAppStore((s) => s.sensing);
  const showSensing = useAppStore((s) => s.showSensing);
  const toggleOverlay = useAppStore((s) => s.toggleOverlay);
  const projectId = useAppStore((s) => s.projectId);
  const busy = useAppStore((s) => s.busy);

  // Filter state lives in the store so the viewer and table stay in sync.
  const filter = useAppStore((s) => s.pathTypeFilter);
  const setFilter = useAppStore((s) => s.setPathTypeFilter);
  const strongestN = useAppStore((s) => s.strongestN);
  const setStrongestN = useAppStore((s) => s.setStrongestN);
  const minPowerDbm = useAppStore((s) => s.minPowerDbm);
  const setMinPowerDbm = useAppStore((s) => s.setMinPowerDbm);
  const colorBy = useAppStore((s) => s.colorBy);
  const hiddenLinkDevices = useAppStore((s) => s.hiddenLinkDevices);
  const toggleLinkDevice = useAppStore((s) => s.toggleLinkDevice);
  const setHiddenLinkDevices = useAppStore((s) => s.setHiddenLinkDevices);
  const materialFilter = useAppStore((s) => s.materialFilter);
  const toggleMaterialFilter = useAppStore((s) => s.toggleMaterialFilter);
  const setMaterialFilter = useAppStore((s) => s.setMaterialFilter);

  // Reset every path filter to its default so a hidden set becomes visible again.
  const resetFilters = () => {
    setFilter("all");
    setStrongestN(50);
    setMinPowerDbm(null);
    setHiddenLinkDevices([]);
    setMaterialFilter([]);
  };

  // After a prune, re-pull the latest of each result kind. A kind whose file
  // was removed now 404s, so we null it out (clearing its overlay) rather than
  // leaving a stale result — and its "selected path" if the paths set vanished.
  const refreshAfterPrune = async (removed: number) => {
    if (!projectId) return;
    const [paths, rmap, mesh, traj, scen, sens, isac, cov] = await Promise.all([
      api.getPathResults(projectId).catch(() => null),
      api.getRadioMap(projectId).catch(() => null),
      // Fetch mesh directly (not the store's best-effort fetch, which never
      // nulls) so a pruned-away mesh map clears its overlay too.
      api.getMeshRadioMapResult(projectId).catch(() => null),
      api.getTrajectory(projectId).catch(() => null),
      api.getScenario(projectId).catch(() => null),
      api.getSensingResult(projectId).catch(() => null),
      api.getIsacResult(projectId).catch(() => null),
      api.getSensingCoverageResult(projectId).catch(() => null),
    ]);
    // Guard against a project switch racing the prune refresh.
    if (useAppStore.getState().projectId !== projectId) return;
    useAppStore.setState((st) => ({
      pathResults: paths,
      selectedPathId: paths ? st.selectedPathId : null,
      radioMap: rmap,
      meshRadioMap: mesh,
      trajectory: traj,
      trajFrame: 0,
      scenario: scen,
      scenarioFrame: 0,
      showScenario: scen ? st.showScenario : false,
      sensing: sens,
      showSensing: sens ? st.showSensing : false,
      isac,
      showIsac: isac ? st.showIsac : false,
      sensingCoverage: cov,
      showSensingCoverage: cov ? st.showSensingCoverage : false,
      notice: removed > 0 ? `Pruned ${removed} result file(s)` : "No results to prune",
    }));
  };

  const [sortKey, setSortKey] = useState<SortKey>("power_dbm");
  const [sortDir, setSortDir] = useState<1 | -1>(-1);

  const presentTypes = useMemo(() => {
    const types = new Set<PathType>();
    for (const p of pathResults?.paths ?? []) types.add(p.path_type);
    return [...types];
  }, [pathResults]);

  // Device ids participating in any path, for the AODT-style filter chips.
  const linkDevices = useMemo(() => {
    const txs = new Set<string>();
    const rxs = new Set<string>();
    for (const p of pathResults?.paths ?? []) {
      txs.add(p.tx_id);
      rxs.add(p.rx_id);
    }
    return { txs: [...txs].sort(), rxs: [...rxs].sort() };
  }, [pathResults]);

  // Distinct RF materials hit by any interaction in the current result, for the
  // material-hit filter chips (mirrors the per-link chips).
  const presentMaterials = useMemo(() => {
    const ids = new Set<string>();
    for (const p of pathResults?.paths ?? []) {
      for (const it of p.interactions) {
        if (it.rf_material_id) ids.add(it.rf_material_id);
      }
    }
    return [...ids].sort();
  }, [pathResults]);

  // The set the viewer draws (type + material + min power + strongest N).
  const visible = useMemo(
    () =>
      filterPaths(pathResults?.paths ?? [], {
        pathTypeFilter: filter,
        strongestN,
        minPowerDbm,
        hiddenLinkDevices,
        materialFilter,
      }),
    [pathResults, filter, strongestN, minPowerDbm, hiddenLinkDevices, materialFilter],
  );
  const range = useMemo(() => powerRange(visible), [visible]);

  const sorted = useMemo(() => {
    const value = (p: RayPath): string | number => {
      switch (sortKey) {
        case "path_id":
          return p.path_id;
        case "path_type":
          return p.path_type;
        case "power_dbm":
          return p.power_dbm;
        case "delay_ns":
          return p.delay_ns;
        case "interactions":
          return p.interactions.length;
      }
    };
    return [...visible].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      if (va < vb) return -sortDir;
      if (va > vb) return sortDir;
      return 0;
    });
  }, [visible, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 1 ? -1 : 1));
    } else {
      setSortKey(key);
      setSortDir(key === "path_id" || key === "path_type" ? 1 : -1);
    }
  };

  const sortMark = (key: SortKey) => (sortKey === key ? (sortDir === 1 ? " ↑" : " ↓") : "");

  const selectedPath = pathResults?.paths.find((p) => p.path_id === selectedPathId) ?? null;

  // Beam lobe sources: the STATIC beamforming lobe needs a codebook sweep (a
  // scalar MRT/SVD gain has no curve to draw), while a playback pack carries a
  // per-frame sweep of its own. Either one keeps the toggle live.
  const hasStaticLobe =
    beamforming !== null &&
    beamforming.mode === "codebook_sweep" &&
    beamforming.sweep_gain_db !== null;
  const hasPlaybackPack = playback !== null && playback.frames.length > 0;

  return (
    <>
      {/* Channel/Trajectory/Scenario/ML-dataset cards are dockable panels now
          (PanelHost registry): they render in the sidebar of the user's
          choice or float over the viewport, and survive mode switches. */}
      <div className="panel">
        <h3 className="panel-title">Results</h3>
      <div className="panel-actions">
        <button
          className="primary"
          disabled={!projectId || busy !== null}
          onClick={() => void simulatePaths()}
        >
          {SIMULATE_PATHS_LABEL}
        </button>
        <button
          disabled={!projectId || busy !== null}
          onClick={() => void simulateRadioMap()}
          title="Compute a planar radio map (shown as a heatmap in the viewer)"
        >
          {SIMULATE_RADIO_MAP_LABEL}
        </button>
        <button
          disabled={!projectId || busy !== null}
          onClick={() => void runBeamforming()}
          title="MIMO beamforming gain (TX-MRT and both-ends SVD)"
        >
          Beamforming
        </button>
        <PruneResultsButton
          projectId={projectId}
          disabled={!projectId || busy !== null}
          onPruned={refreshAfterPrune}
        />
      </div>

      {(linkDevices.txs.length > 1 || linkDevices.rxs.length > 1) && (
        // AODT-style per-link filter chips: toggle a TX/RX to hide its links.
        <div className="link-chips">
          <span className="overlay-toggles-label">Links:</span>
          {[...linkDevices.txs, ...linkDevices.rxs].map((id) => {
            const isTx = linkDevices.txs.includes(id);
            const off = hiddenLinkDevices.includes(id);
            return (
              <button
                key={id}
                className={"link-chip" + (off ? " off" : "") + (isTx ? " tx" : " rx")}
                title={(off ? "Show" : "Hide") + " links of " + id}
                onClick={() => toggleLinkDevice(id)}
              >
                {id}
              </button>
            );
          })}
          <button className="link-chip" onClick={() => setHiddenLinkDevices([])}>
            All
          </button>
        </div>
      )}
      <div className="overlay-toggles">
        <span className="overlay-toggles-label">Show:</span>
        <label className={pathResults ? "" : "disabled"} title="Show radio paths for the current result or motion frame">
          <input
            type="checkbox"
            checked={showPaths}
            disabled={!pathResults}
            onChange={() => toggleOverlay("paths")}
          />{" "}
          Rays
        </label>
        <label className={radioMap ? "" : "disabled"}>
          <input
            type="checkbox"
            checked={showRadioMap}
            disabled={!radioMap}
            onChange={() => toggleOverlay("radioMap")}
          />{" "}
          Radio map
        </label>
        <label className={beamforming ? "" : "disabled"}>
          <input
            type="checkbox"
            checked={showBeamforming}
            disabled={!beamforming}
            onChange={() => toggleOverlay("beamforming")}
          />{" "}
          Beamforming
        </label>
        <TrajectoryRaysToggle />
        <ScenarioOverlayToggle />
        <label
          className={hasPlaybackPack ? "" : "disabled"}
          title="Per-frame RX marker, rays and TX beam lobe from the playback pack"
        >
          <input
            type="checkbox"
            checked={showPlayback}
            disabled={!hasPlaybackPack}
            onChange={() => toggleOverlay("playback")}
          />{" "}
          Playback
        </label>
        <label
          className={hasStaticLobe || hasPlaybackPack ? "" : "disabled"}
          title="Beam lobe drawn from the codebook sweep (needs a codebook_sweep beamforming run or a playback pack)"
        >
          <input
            type="checkbox"
            checked={showBeamLobe}
            disabled={!hasStaticLobe && !hasPlaybackPack}
            onChange={() => toggleOverlay("beamLobe")}
          />{" "}
          Beam lobe
        </label>
        <label
          className={sensing ? "" : "disabled"}
          title="Radar echo paths colored by Doppler + scattering points"
        >
          <input
            type="checkbox"
            checked={showSensing}
            disabled={!sensing}
            onChange={() => toggleOverlay("sensing")}
          />{" "}
          Sensing
        </label>
      </div>

      {beamforming && showBeamforming && <BeamformingCard beamforming={beamforming} />}
      {sensing && showSensing && <SensingCard sensing={sensing} />}

      {!pathResults ? (
        <div className="empty-state">
          No path results yet. Run a simulation — the mock backend works without Sionna or a GPU.
        </div>
      ) : (
        <>
          <div className="results-meta">
            <span className="mono">{pathResults.result_id}</span>
            {pathResults.frameLabel && ` · ${pathResults.frameLabel}`}{" "}
            {pathResults.kind !== "playback" && <StaleChip kind={pathResults.kind} />} · backend{" "}
            <span className="mono">{pathResults.backend}</span> · config{" "}
            <span className="mono">{pathResults.simulation_config_id}</span>
            {pathResults.created_at && <> · {new Date(pathResults.created_at).toLocaleString()}</>}
            {" · "}
            {pathResults.paths.length} path(s)
            {visible.length !== pathResults.paths.length && (
              <> · showing {visible.length}</>
            )}
            {radioMap && (
              <>
                {" "}
                · radio map <span className="mono">{radioMap.result_id}</span>
                {" · "}
                {radioMapMetricLabel(radioMap.metric).title}
              </>
            )}
          </div>
          {radioMap && radioMap.serving_tx && (
            <div className="results-meta">
              serving-TX association available ({radioMap.tx_ids.length} TX)
            </div>
          )}
          {pathResults.warnings.length > 0 && (
            <div className="ai-note">
              {pathResults.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}

          <ViewerControls range={range} />

          <div className="chips">
            <span
              className={"chip clickable" + (filter === "all" ? " active" : "")}
              onClick={() => setFilter("all")}
            >
              all ({pathResults.paths.length})
            </span>
            {presentTypes.map((t) => (
              <span
                key={t}
                className={"chip clickable" + (filter === t ? " active" : "")}
                style={filter === t ? { borderColor: PATH_COLORS[t], color: PATH_COLORS[t] } : {}}
                onClick={() => setFilter(t)}
              >
                {t} ({pathResults.paths.filter((p) => p.path_type === t).length})
              </span>
            ))}
          </div>

          <MaterialFilterChips
            present={presentMaterials}
            materialFilter={materialFilter}
            toggle={toggleMaterialFilter}
            clearAll={() => setMaterialFilter([])}
            library={materials}
          />

          {visible.length === 0 && pathResults.paths.length > 0 ? (
            // All paths hidden by the active filters: the table/scatter would
            // silently vanish, so surface a recoverable empty state (F10).
            <div className="empty-state filters-empty">
              <div>All {pathResults.paths.length} paths hidden by current filters</div>
              <button className="primary" style={{ marginTop: 8 }} onClick={resetFilters}>
                Reset filters
              </button>
            </div>
          ) : (
            <>
              <div className="panel-actions">
                <button
                  disabled={visible.length === 0}
                  title="Download the currently filtered paths as CSV"
                  onClick={() => exportFilteredPathsCsv(visible)}
                >
                  Export filtered CSV ({visible.length})
                </button>
              </div>
              <div className="table-scroll">
                <table className="results-table">
                  <thead>
                    <tr>
                      <th onClick={() => toggleSort("path_id")}>path{sortMark("path_id")}</th>
                      <th onClick={() => toggleSort("path_type")}>type{sortMark("path_type")}</th>
                      <th onClick={() => toggleSort("power_dbm")}>dBm{sortMark("power_dbm")}</th>
                      <th onClick={() => toggleSort("delay_ns")}>ns{sortMark("delay_ns")}</th>
                      <th onClick={() => toggleSort("interactions")}>#int{sortMark("interactions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.map((p) => (
                      <tr
                        key={p.path_id}
                        className={p.path_id === selectedPathId ? "selected" : ""}
                        onClick={() => selectPath(p.path_id === selectedPathId ? null : p.path_id)}
                      >
                        <td className="mono">{p.path_id}</td>
                        <td>
                          <span className="path-type">
                            <span
                              className="dot"
                              style={{ background: pathColor(p, colorBy, range) }}
                              title={colorBy === "depth" ? `depth ${pathDepth(p)}` : undefined}
                            />
                            {p.path_type}
                          </span>
                        </td>
                        <td className="mono">{p.power_dbm.toFixed(1)}</td>
                        <td className="mono">{p.delay_ns.toFixed(1)}</td>
                        <td className="mono">{p.interactions.length}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {selectedPath && <PathDetail path={selectedPath} />}

              {visible.length > 0 && (
                <DelayPowerScatter
                  paths={visible}
                  selectedPathId={selectedPathId}
                  onSelect={(id) => selectPath(id)}
                />
              )}

              <Collapsible title="AoA / AoD">
                <AngularPlot paths={visible} />
              </Collapsible>
            </>
          )}
        </>
      )}

      <MeshRadioMapSection />
      <AltitudeSweepSection />
      <IsacTradeoffSection />
      <SensingCoverageSection />
      <PdCurveSection />
      {/* Renders nothing unless the project carries sensor_data/ (it reads the
          manifest from the store and self-hides), so no gate is needed here. */}
      <PlaybackPanel />
      <AbCompareSection />
      <RadioMapCompareSection />
      <RunHistorySection />
      <ExportsSection />
      </div>
    </>
  );
}
