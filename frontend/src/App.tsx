import { useEffect, useState } from "react";
import { useAppStore } from "./store/appStore";
import { usePanelSize } from "./usePanelSize";
import type { PanelSide } from "./usePanelSize";
import Toolbar from "./components/Toolbar";
import SceneTree from "./components/SceneTree";
import FirstRunChecklist from "./components/FirstRunChecklist";
import NextStepsCard from "./components/NextStepsCard";
import Viewer3D from "./components/Viewer3D";
import InspectorPanel from "./components/InspectorPanel";
import RFMaterialPanel from "./components/RFMaterialPanel";
import ValidationPanel from "./components/ValidationPanel";
import AISuggestionPanel from "./components/AISuggestionPanel";
import ResultExplorer from "./components/ResultExplorer";
import SolverControls from "./components/SolverControls";
import ResultsTabs from "./components/ResultsTabs";
import MotionCard, { MotionGate } from "./components/MotionCard";
import { FloatingLayer, PanelHost } from "./components/PanelHost";
import {
  DIALOG_OPEN_SELECTOR,
  classifyKeyTarget,
  historyShortcut,
} from "./utils/sceneShortcuts";
import { visibleToast } from "./utils/toastView";
import { friendlyMessage } from "./utils/friendlyErrors";
import { viewportMotion } from "./communicationRays";
import { selectionHiddenInViewport } from "./utils/motionLayers";
import { ownerFromState, viewportDeleteKey } from "./utils/viewportOwner";
import { installBusyFocusKeeper } from "./utils/busyFocus";

/** How long a success notice and the deletion's Undo offer stay up. */
const NOTICE_TIMEOUT_MS = 5000;

// Guard against React 18 StrictMode double-mount kicking off two boots.
let booted = false;

/** "Cmd" on macOS, "Ctrl" elsewhere, for the Undo / Redo tooltips. */
const SHORTCUT_MOD =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
    ? "Cmd"
    : "Ctrl";

export default function App() {
  const init = useAppStore((s) => s.init);
  const projects = useAppStore((s) => s.projects);
  const projectId = useAppStore((s) => s.projectId);
  const health = useAppStore((s) => s.health);
  const mode = useAppStore((s) => s.mode);
  const resultsTab = useAppStore((s) => s.resultsTab);
  const busy = useAppStore((s) => s.busy);
  const error = useAppStore((s) => s.error);
  const notice = useAppStore((s) => s.notice);
  const dismissError = useAppStore((s) => s.dismissError);
  const dismissNotice = useAppStore((s) => s.dismissNotice);
  const setImportOpen = useAppStore((s) => s.setImportOpen);
  const undoOffer = useAppStore((s) => s.undoOffer);
  const dismissUndoOffer = useAppStore((s) => s.dismissUndoOffer);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const undoDepth = useAppStore((s) => s.undoDepth);
  const redoDepth = useAppStore((s) => s.redoDepth);
  const solveProgress = useAppStore((s) => s.solveProgress);
  const cancelSolve = useAppStore((s) => s.cancelSolve);

  // 1 Hz re-render while a solve is in flight so the elapsed readout ticks;
  // the interval only exists while the progress card is visible.
  const [, setElapsedTick] = useState(0);
  useEffect(() => {
    if (!solveProgress) return;
    const t = setInterval(() => setElapsedTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [solveProgress !== null]);

  const panel = usePanelSize();

  useEffect(() => {
    if (!booted) {
      booted = true;
      void init();
    }
  }, [init]);

  // A control disabled while busy drops focus to <body>; give it back when
  // busy ends (P7, utils/busyFocus.ts).
  useEffect(() => installBusyFocusKeeper(useAppStore), []);

  // Success notices auto-dismiss; errors stay until acted on (store contract).
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => dismissNotice(), NOTICE_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [notice, dismissNotice]);
  // The deletion's Undo offer has its own timer: later notices do not reset it.
  useEffect(() => {
    if (!undoOffer) return;
    const t = setTimeout(() => dismissUndoOffer(), NOTICE_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [undoOffer, dismissUndoOffer]);
  const toast = visibleToast({ error, notice, undoOffer });

  // Global keyboard shortcuts: Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z (or Ctrl+Y)
  // redo, Delete removes the selected device or actor. The rules live in
  // utils/sceneShortcuts.ts (node-tested): text fields keep the browser's
  // undo, and Delete acts only in the authoring tabs with the focus on the
  // viewport or the scene tree (never Backspace, a button or a dialog).
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent): void {
      const target = classifyKeyTarget(e.target instanceof Element ? (e.target as HTMLElement) : null);
      const dialogOpen = document.querySelector(DIALOG_OPEN_SELECTOR) !== null;
      const state = useAppStore.getState();
      const step = historyShortcut({
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        target,
        dialogOpen,
        repeat: e.repeat,
      });
      if (step) {
        e.preventDefault();
        void (step === "undo" ? state.undo() : state.redo());
        return;
      }
      // Geometry prims are not deletable (they are the imported scene mesh).
      // A device a clock (or the route preview) drives is not deleted from
      // the viewport; the notice says where to delete it instead.
      const { target: del, notice } = viewportDeleteKey(
        {
          key: e.key,
          mode: state.mode,
          target,
          dialogOpen,
          hasModifier: e.ctrlKey || e.metaKey || e.altKey,
          repeat: e.repeat,
          selectedDeviceId: state.selectedDeviceId,
          selectedActorId: state.selectedActorId,
        },
        ownerFromState(state),
        selectionHiddenInViewport(viewportMotion(state), state),
        state.scene,
      );
      if (notice) {
        e.preventDefault();
        state.notify(notice);
      }
      if (!del) return;
      e.preventDefault();
      void (del.kind === "device" ? state.deleteDevice(del.id) : state.deleteActor(del.id));
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  let rightPanel;
  switch (mode) {
    case "visual":
      rightPanel = <InspectorPanel />;
      break;
    case "rf":
      rightPanel = (
        <>
          <RFMaterialPanel />
          <InspectorPanel />
        </>
      );
      break;
    case "validation":
      rightPanel = <ValidationPanel />;
      break;
    case "ai":
      rightPanel = <AISuggestionPanel />;
      break;
    case "results":
      rightPanel = (
        // Keyed by project so every panel's local form state (trajectory
        // endpoints, scenario/dataset params, channel selects) resets per
        // scene instead of leaking coordinates across projects. The tab strip
        // and its panel wrap only this column: the right-docked PanelHost
        // cards below keep their parent (moving them would remount them) and
        // hide by their home tab themselves (PanelHost.tsx).
        <>
          <ResultsTabs />
          <div
            id="results-tabpanel"
            role="tabpanel"
            aria-labelledby={`results-tab-${resultsTab}`}
            className="results-tabpanel"
          >
            {/* The Motion card: first on the Motion tab; also on All in Basic,
                never on All in Advanced (the v0.1.19 column). */}
            <MotionGate>
              <MotionCard key={`mc-${projectId}`} />
            </MotionGate>
            <SolverControls key={`sc-${projectId}`} />
            <ResultExplorer key={`re-${projectId}`} />
          </div>
        </>
      );
      break;
  }

  return (
    <div className="app">
      <Toolbar />
      {projectId ? (
        <div
          className="app-body"
          style={{
            gridTemplateColumns: `${panel.left}px 4px 1fr 4px ${panel.right}px`,
          }}
        >
          <aside className="sidebar left">
            {/* Basic only: what to do when the scene has no TX or no RX. */}
            <NextStepsCard />
            {/* Getting started checklist (fresh profiles; reopened with ?). */}
            <FirstRunChecklist />
            <SceneTree />
            {/* Dockable cards moved to the left sidebar live below the tree
                and stay visible across mode-tab switches. */}
            <PanelHost side="left" />
          </aside>
          <PanelHandle
            side="left"
            active={panel.dragging === "left"}
            onStart={panel.startDrag}
            onReset={panel.reset}
          />
          <main className="viewer-wrap">
            <Viewer3D />
            {/* Floating (detached) panels overlay the viewport in any mode. */}
            <FloatingLayer />
          </main>
          <PanelHandle
            side="right"
            active={panel.dragging === "right"}
            onStart={panel.startDrag}
            onReset={panel.reset}
          />
          <aside className="sidebar right">
            {rightPanel}
            {/* Dockable cards docked right render in EVERY mode so playback,
                trajectory previews, and live params survive tab switches
                (audit B2: they used to die outside Results). */}
            <PanelHost side="right" />
          </aside>
        </div>
      ) : (
        <div className="empty-app">
          {busy ? (
            <p>{busy}</p>
          ) : projects.length === 0 ? (
            <>
              <h2>No projects found</h2>
              <p>Import a Mitsuba/Sionna scene (or an OpenStreetMap area) to get started.</p>
              <button className="primary" onClick={() => setImportOpen(true)}>
                Import a scene
              </button>
              <p className="hint">
                Or place a project folder (<code>&lt;name&gt;.seam</code>) in{" "}
                <code>{health?.project_roots?.[0] ?? "your project root"}</code> and reload (pip
                install: <code>~/.seam/projects</code>; source checkout: <code>projects/</code>).
              </p>
            </>
          ) : (
            <p>Select a project from the toolbar.</p>
          )}
        </div>
      )}
      {toast && (
        <div className={"toast " + (toast.kind === "error" ? "toast-error" : "toast-notice")}>
          {/* Known backend errors read as a beginner sentence with the raw
              text in brackets (utils/friendlyErrors.ts, both levels). */}
          <span>{toast.kind === "error" ? friendlyMessage(toast.text) : toast.text}</span>
          {toast.action && (
            <button
              className="toast-action"
              onClick={() => {
                dismissUndoOffer();
                toast.action?.run();
              }}
            >
              {toast.action.label}
            </button>
          )}
          <button
            onClick={
              toast.kind === "error"
                ? dismissError
                : toast.kind === "offer"
                  ? dismissUndoOffer
                  : dismissNotice
            }
            title="Dismiss"
          >
            ×
          </button>
        </div>
      )}
      {projectId && (undoDepth > 0 || redoDepth > 0) && (
        <div className="undo-fab-group">
          <button
            className="undo-fab"
            disabled={undoDepth <= 0 || busy !== null}
            onClick={() => void undo()}
            title={`Undo last scene change (${SHORTCUT_MOD}+Z)`}
          >
            ↶ Undo
          </button>
          <button
            className="undo-fab"
            disabled={redoDepth <= 0 || busy !== null}
            onClick={() => void redo()}
            title={`Redo the undone change (${SHORTCUT_MOD}+Shift+Z)`}
          >
            ↷ Redo
          </button>
        </div>
      )}
      {solveProgress && (
        <div className="solve-progress" role="status" aria-live="polite">
          <div className="solve-progress-head">
            <span>
              {solveProgressLabel(solveProgress.kind)}
              {solveProgress.total > 0
                ? ` — ${solveProgress.done}/${solveProgress.total}`
                : "…"}
              {` · ${formatElapsed(Date.now() - solveProgress.startedAt)}`}
            </span>
            <button onClick={() => void cancelSolve()} title="Cancel solve">
              Cancel
            </button>
          </div>
          <div className="solve-progress-track">
            <div
              className="solve-progress-fill"
              style={{
                width:
                  solveProgress.total > 0
                    ? `${Math.round((solveProgress.done / solveProgress.total) * 100)}%`
                    : "100%",
                // total 0 = "started, no count yet": show an indeterminate full
                // bar (a pulse via CSS) rather than a misleading 0%.
                opacity: solveProgress.total > 0 ? 1 : 0.5,
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/** Elapsed milliseconds as "37s" / "2m 05s" for the solve-progress card. */
function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** Human label for the solve-progress bar's `kind` (matches the backend's
 *  publish_event kinds). */
function solveProgressLabel(kind: string): string {
  const map: Record<string, string> = {
    trajectory: "Simulating trajectory",
    dataset: "Generating dataset",
    mesh_radio_map: "Simulating mesh radio map",
    radio_map: "Simulating radio map",
    radio_map_sweep: "Altitude sweep",
    scenario: "Simulating scenario",
    paths: "Simulating paths",
    beamforming: "Computing beamforming",
    playback: "Building playback pack",
    channel_npz_export: "Exporting channel dataset",
    sensing: "Running sensing solve",
    isac: "Running ISAC trade-off",
    sensing_coverage: "Running sensing coverage",
    sensing_background_ensemble: "Running H0 background ensemble",
  };
  return map[kind] ?? "Solving";
}

/** Thin draggable strip between a sidebar and the canvas. Drag resizes the
 *  panel; double-click resets it to the default width. */
function PanelHandle({
  side,
  active,
  onStart,
  onReset,
}: {
  side: PanelSide;
  active: boolean;
  onStart: (side: PanelSide, e: React.PointerEvent) => void;
  onReset: (side: PanelSide) => void;
}) {
  return (
    <div
      className={"panel-handle" + (active ? " active" : "")}
      role="separator"
      aria-orientation="vertical"
      title="Drag to resize · double-click to reset"
      onPointerDown={(e) => onStart(side, e)}
      onDoubleClick={() => onReset(side)}
    />
  );
}
