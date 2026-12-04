/**
 * The Motion card (UI overhaul): what moves, how long, one Simulate
 * button and a transport. It sends the Scenario playback card's default
 * scenario or the UE trajectory card's default routes run (utils/motionCard:
 * no new request). It owns no playback timer: the classic cards stay mounted
 * in every level and run the clocks, so this transport only sets the store's
 * play state and frame.
 *
 * Mounted first in the Results tab panel behind `MotionGate`: the Motion tab
 * in both levels, and All only in Basic (Advanced + All stays v0.1.19).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useAppStore } from "../store/appStore";
import { NumericInput } from "./common";
import { AdvancedLine, Gate } from "./Advanced";
import { LinkMetricsTable } from "./results/ScenarioPlayback";
import { clampNum } from "../utils/clampNum";
import { scenarioDurationHint } from "../utils/motionPanels";
import {
  blockedHint,
  defaultReceiverRoute,
  defaultUeHeightM,
  drawTarget,
  drawableReceivers,
  dtDisplay,
  motionCardShown,
  motionDt,
  motionRows,
  planMotionRun,
  runButtonLabel,
} from "../utils/motionCard";
import { motionTimingLine } from "../utils/levelCopy";
import { ownerFromState } from "../utils/viewportOwner";
import {
  pruneMotionChoices,
  rememberMotionChoices,
  rememberedMotionChoices,
  sceneEntityIds,
} from "../utils/motionChoices";
import type { MotionChoices } from "../utils/motionChoices";
import { samplesForUe, trajectorySteps, trajectoryUeIds } from "../trajectoryUtils";

/** Shown on the Motion tab, and on All in Basic only. */
export function MotionGate({ children }: { children: ReactNode }) {
  const shown = useAppStore((s) => motionCardShown(s.resultsTab, s.uiLevel));
  return <Gate shown={shown}>{children}</Gate>;
}

const DEFAULT_NUM_FRAMES = 20;

/** `initialUnchecked` seeds the rows that start unticked (App passes none:
 *  every row starts ticked); the static markup tests use it to render the
 *  trajectory, mixed and none plans, which need a local untick. */
export default function MotionCard({ initialUnchecked = [] }: { initialUnchecked?: readonly string[] } = {}) {
  const scene = useAppStore((s) => s.scene);
  const scenario = useAppStore((s) => s.scenario);
  const projectId = useAppStore((s) => s.projectId);
  const busy = useAppStore((s) => s.busy);
  const uiLevel = useAppStore((s) => s.uiLevel);
  const classicShown = useAppStore((s) => s.uiLevel === "advanced" || s.revealed["motion:classic"] === true);
  const simulateScenario = useAppStore((s) => s.simulateScenario);
  const simulateTrajectory = useAppStore((s) => s.simulateTrajectory);
  const disabled = busy !== null;

  // Rows the user unticked (a new row starts ticked), Num frames and an
  // edited dt (null until the user edits dt: then dt follows the longest
  // pass). Kept per project for the session (utils/motionChoices): App
  // unmounts the card on every switch to another mode tab. Every change is
  // recorded as it is made; `latest` lets changes in one tick build on each
  // other. Ticks of ids that left the scene are dropped.
  const presentIds = useMemo(() => sceneEntityIds(scene), [scene]);
  const [choices, setChoices] = useState<MotionChoices>(() =>
    pruneMotionChoices(
      rememberedMotionChoices(projectId) ?? {
        unchecked: new Set(initialUnchecked),
        numFrames: DEFAULT_NUM_FRAMES,
        dtEdited: null,
      },
      presentIds,
    ),
  );
  const latest = useRef(choices);
  const choose = (patch: Partial<MotionChoices>) => {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    rememberMotionChoices(projectId, next);
    setChoices(next);
  };
  useEffect(() => {
    const pruned = pruneMotionChoices(latest.current, presentIds);
    if (pruned !== latest.current) {
      latest.current = pruned;
      rememberMotionChoices(projectId, pruned);
      setChoices(pruned);
    }
  }, [presentIds, projectId]);
  const { unchecked, numFrames, dtEdited } = choices;
  const setNumFrames = (v: number) => choose({ numFrames: v });
  const setDtEdited = (v: number) => choose({ dtEdited: v });
  const frames = Math.round(clampNum(numFrames, 1, 500, DEFAULT_NUM_FRAMES));
  const dt = motionDt(dtEdited, scene, frames);

  const rows = useMemo(() => motionRows(scene), [scene]);
  const plan = planMotionRun({
    devices: scene?.devices ?? [],
    actors: scene?.actors ?? [],
    unchecked,
    numFrames,
    dtS: dt,
    followHeightM: defaultUeHeightM(scene),
    receiverRoute: defaultReceiverRoute(scene, scenario),
  });
  const durationHint =
    plan.kind === "scenario" ? scenarioDurationHint(scene, frames, clampNum(dt, 0.001, 1e6, 0.1)) : null;
  const anyRouted = rows.some((r) => r.kind === "receiver");

  const runRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const beforeClear = () => focusAfterClear(runRef.current, headingRef.current);

  const toggle = (id: string, on: boolean) => {
    const next = new Set(latest.current.unchecked);
    if (on) next.delete(id);
    else next.add(id);
    choose({ unchecked: next });
  };

  const run = () => {
    if (plan.kind === "scenario") void simulateScenario(plan.args);
    else if (plan.kind === "trajectory") void simulateTrajectory(plan.run.body);
  };

  // The route row moves below the list once a receiver has a route (a
  // remount, mid-busy while the route is saved), so the receiver pick lives
  // here and its controls carry focus keys: the busy-focus keeper hands focus
  // from the old Draw / Import button to the new one.
  const [routePick, setRoutePick] = useState("");
  const routeRow = <RouteRow lead={!anyRouted} picked={routePick} onPick={setRoutePick} />;

  return (
    <div className="panel motion-card" data-seam-target="motion-card">
      <h3 className="panel-title">Motion</h3>
      <p className="hint">Receivers with a route and actors with a trajectory move together on one clock.</p>
      {!anyRouted && routeRow}
      <h4 tabIndex={-1} ref={headingRef}>
        What moves?
      </h4>
      {rows.length === 0 ? (
        <p className="hint">
          Nothing moves yet. Give the receiver a route above, or give an actor waypoints in Visual › Inspector ›
          Trajectory.
        </p>
      ) : (
        <ul className="motion-moves">
          {rows.map((r) => (
            <li key={r.id}>
              <label className="solver-check">
                <input
                  type="checkbox"
                  checked={!unchecked.has(r.id)}
                  disabled={disabled}
                  onChange={(e) => toggle(r.id, e.target.checked)}
                />
                <span className="mono">{r.text}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {anyRouted && routeRow}
      {plan.kind === "scenario" && (
        <>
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
                clamp={(v) => Math.round(clampNum(v, 1, 500, DEFAULT_NUM_FRAMES))}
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
                display={dtDisplay}
                disabled={disabled}
                onChange={setDtEdited}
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
                  type="button"
                  disabled={disabled}
                  title={`Set dt to ${durationHint.fitDtS.toFixed(3)} s so the last frame reaches the end of the longest pass`}
                  onClick={() => {
                    if (durationHint.fitDtS !== null) setDtEdited(durationHint.fitDtS);
                  }}
                >
                  Fit to routes
                </button>
              )}
            </p>
          )}
        </>
      )}
      {plan.kind === "trajectory" && <p className="hint">{motionTimingLine(classicShown ? "advanced" : uiLevel)}</p>}
      {!(plan.kind === "blocked" && plan.reason === "nothing") && (
        <div className="panel-actions">
          <button
            type="button"
            className="primary"
            data-motion-run=""
            ref={runRef}
            disabled={!projectId || disabled || plan.kind === "blocked"}
            onClick={run}
          >
            {runButtonLabel(plan)}
          </button>
        </div>
      )}
      {plan.kind === "blocked" && plan.reason !== "nothing" && <p className="hint">{blockedHint(plan.reason)}</p>}
      <MotionTransport onBeforeClear={beforeClear} />
      {classicShown && (
        <p className="hint">
          This card runs without the Scenario playback card&apos;s Sensing (ISAC) and Receiver motion choices; use
          that card for them.
        </p>
      )}
      <AdvancedLine group="motion:classic" />
    </div>
  );
}

/** "Give a receiver a route": the UE trajectory card's draw / import row
 *  (same store actions, same receiver and height rules). */
export function RouteRow({
  lead,
  picked,
  onPick,
}: {
  lead: boolean;
  picked: string;
  onPick: (id: string) => void;
}) {
  const scene = useAppStore((s) => s.scene);
  const projectId = useAppStore((s) => s.projectId);
  const busy = useAppStore((s) => s.busy);
  const pickLabel = useAppStore((s) => s.pick?.label ?? null);
  const drawDeviceRoute = useAppStore((s) => s.drawDeviceRoute);
  const importDeviceRoute = useAppStore((s) => s.importDeviceRoute);
  const fileRef = useRef<HTMLInputElement>(null);
  const disabled = busy !== null;
  const drawable = useMemo(() => drawableReceivers(scene), [scene]);
  const drawUe = drawTarget(drawable, picked);
  const height = defaultUeHeightM(scene);
  const drawing = pickLabel?.startsWith("Route for ") ?? false;

  const importFile = async (e: { target: HTMLInputElement }) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // the same file can be picked again later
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
    await importDeviceRoute(drawUe, parsed, height);
  };

  return (
    <div data-seam-target="motion-card:route">
      {lead ? (
        <p className="hint">First give the receiver a route: Draw from here, click points on the ground, press Enter.</p>
      ) : (
        <p className="hint">Give a receiver a route:</p>
      )}
      <div className="panel-actions">
        {drawable.length > 1 && (
          <select
            value={drawUe}
            disabled={disabled || drawing}
            aria-label="Receiver"
            data-focus-key="motion-route:receiver"
            title="Receiver whose route is drawn or imported (saved on the receiver)"
            onChange={(e) => onPick(e.target.value)}
          >
            {drawable.map((d) => (
              <option key={d.id} value={d.id}>
                {d.id}
                {d.route ? " (redraw)" : ""}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className={drawing ? "picking" : ""}
          data-focus-key="motion-route:draw"
          disabled={disabled || !drawUe}
          title={
            drawUe
              ? `Draw ${drawUe}'s route: it starts at the receiver; click the next points in the 3D view, then Finish, Enter or Esc saves (× discards)`
              : "No receiver can get a route here (receivers riding an actor follow the actor)"
          }
          onClick={() => {
            if (drawUe) drawDeviceRoute(drawUe, height);
          }}
        >
          {drawing ? "Click points… Enter or Esc saves" : "Draw from here"}
        </button>
        <button
          type="button"
          disabled={disabled || !drawUe || !projectId}
          data-focus-key="motion-route:import"
          title="Load the receiver's route from a JSON file (cartesian x/y/z or geographic lat/lon — auto-detected; underground points are flagged). See docs/point_import.md"
          onClick={() => fileRef.current?.click()}
        >
          ⤓ Import JSON…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          style={{ display: "none" }}
          onChange={(e) => void importFile(e)}
        />
      </div>
    </div>
  );
}

/** Play / pause, frame slider, frame count and Clear for the motion result
 *  that owns the viewport. No timer here (the classic cards own them). */
function MotionTransport({ onBeforeClear }: { onBeforeClear: () => void }) {
  const ownerKind = useAppStore((s) => ownerFromState(s).kind);
  if (ownerKind === "scenario") return <ScenarioTransport onBeforeClear={onBeforeClear} />;
  if (ownerKind === "trajectory") return <TrajectoryTransport onBeforeClear={onBeforeClear} />;
  return null;
}

/** The element-like part of a control that can take focus (fakes in tests). */
export interface FocusableLike {
  readonly disabled?: boolean;
  focus(opts?: FocusOptions): void;
}

/** Clear removes the transport: focus goes to the Simulate button first,
 *  else to the What moves? heading, before the transport disappears. */
export function focusAfterClear(run: FocusableLike | null, heading: FocusableLike | null): void {
  if (run && !run.disabled) run.focus({ preventScroll: true });
  else heading?.focus({ preventScroll: true });
}

/** Play / pause, frame slider, frame count and Clear. `onClear` runs after
 *  `onBeforeClear` has moved focus to a control that stays. */
export function Transport({
  playing,
  frame,
  last,
  onPlaying,
  onFrame,
  onBeforeClear,
  onClear,
}: {
  playing: boolean;
  frame: number;
  last: number;
  onPlaying: (playing: boolean) => void;
  onFrame: (frame: number) => void;
  onBeforeClear: () => void;
  onClear: () => void;
}) {
  return (
    <div className="traj-transport">
      <button
        type="button"
        title={playing ? "Pause" : "Play"}
        aria-label={playing ? "Pause" : "Play"}
        onClick={() => {
          if (frame >= last && !playing) onFrame(0);
          onPlaying(!playing);
        }}
      >
        {playing ? "⏸" : "▶"}
      </button>
      <input
        type="range"
        min={0}
        max={last}
        step={1}
        aria-label="Frame"
        aria-valuetext={`${frame + 1} of ${last + 1}`}
        value={frame}
        onChange={(e) => onFrame(Number(e.target.value))}
      />
      <span className="mono traj-frame-num">
        {frame + 1} / {last + 1}
      </span>
      <button
        type="button"
        onClick={() => {
          onBeforeClear();
          onClear();
        }}
      >
        Clear
      </button>
    </div>
  );
}

function ScenarioTransport({ onBeforeClear }: { onBeforeClear: () => void }) {
  const scenario = useAppStore((s) => s.scenario);
  const frame = useAppStore((s) => s.scenarioFrame);
  const playing = useAppStore((s) => s.scenarioPlaying);
  const setFrame = useAppStore((s) => s.setScenarioFrame);
  const setPlaying = useAppStore((s) => s.setScenarioPlaying);
  const removeScenario = useAppStore((s) => s.removeScenario);
  if (!scenario || scenario.frames.length === 0) return null;
  const last = scenario.frames.length - 1;
  const i = Math.min(frame, last);
  return (
    <div className="traj-playback">
      <Transport
        playing={playing}
        frame={i}
        last={last}
        onPlaying={setPlaying}
        onFrame={setFrame}
        onBeforeClear={onBeforeClear}
        onClear={removeScenario}
      />
      <h4>Link metrics</h4>
      <LinkMetricsTable links={scenario.frames[i].links} />
    </div>
  );
}

function TrajectoryTransport({ onBeforeClear }: { onBeforeClear: () => void }) {
  const trajectory = useAppStore((s) => s.trajectory);
  const frame = useAppStore((s) => s.trajFrame);
  const ueFrames = useAppStore((s) => s.trajUeFrames);
  const playing = useAppStore((s) => s.trajPlaying);
  const setFrame = useAppStore((s) => s.setTrajFrame);
  const setPlaying = useAppStore((s) => s.setTrajPlaying);
  const removeTrajectory = useAppStore((s) => s.removeTrajectory);
  if (!trajectory || trajectory.samples.length === 0) return null;
  const last = Math.max(0, trajectorySteps(trajectory) - 1);
  const i = Math.min(frame, last);
  return (
    <div className="traj-playback">
      <Transport
        playing={playing}
        frame={i}
        last={last}
        onPlaying={setPlaying}
        onFrame={setFrame}
        onBeforeClear={onBeforeClear}
        onClear={removeTrajectory}
      />
      {trajectoryUeIds(trajectory).map((ue) => {
        const samples = samplesForUe(trajectory, ue);
        const s = samples[Math.max(0, Math.min(samples.length - 1, ueFrames[ue] ?? frame))];
        if (!s) return null;
        const rss = s.rss_dbm === null ? "—" : s.rss_dbm.toFixed(1);
        return (
          <p key={ue} className="hint mono">
            {ue} · RSS {rss} dBm · {s.path_count} paths
          </p>
        );
      })}
    </div>
  );
}
