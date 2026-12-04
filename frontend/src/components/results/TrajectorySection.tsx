import { useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../../store/appStore";
import { NumericInput, formatVec } from "../common";
import {
  UE_COLORS,
  samplesForUe,
  trajectoryStepS,
  trajectorySteps,
  trajectoryUeIds,
} from "../../trajectoryUtils";
import type { TrajectoryResultSet, Vec3 } from "../../types/api";
import { trajRunPreview } from "../../utils/trajPreview";
import { riderActorId } from "../../utils/deviceRoute";
import {
  routedReceivers,
  routeRowText,
  trajectoryRunBody,
  trajRunMode,
  type TrajRunMode,
} from "../../utils/motionPanels";
import { usePanelVisible } from "../panelVisibility";
import { StaleChip } from "./shared";
import { clampNum } from "../../utils/clampNum";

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
