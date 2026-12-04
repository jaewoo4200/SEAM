import { Component, lazy, Suspense, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useAppStore } from "../store/appStore";
import type { Mode } from "../store/appStore";
import { api, ApiError } from "../api/client";
import { PANEL_REGISTRY } from "./PanelHost";
import LevelSwitch from "./LevelSwitch";
import { SIMULATE_PATHS_LABEL } from "../utils/solveActionLabels";
import type {
  AISettingsUpdate,
  AodtExportSource,
  AodtExportSummary,
  AodtImportKind,
  Environment,
  ImportAodtResponse,
  ImportJobStatus,
  SensingDatasetFormat,
  SensingDatasetLayout,
  SensingDatasetSplitUnit,
} from "../types/api";

// Leaflet (~150 kB) is only needed once the OSM import tab opens.
const OsmAreaPicker = lazy(() => import("./OsmAreaPicker"));

/** A lazy chunk that fails to load (a tab opened before a rebuild/upgrade asks
 *  for a chunk hash that no longer exists) must not unmount the whole app:
 *  show a hint and keep the lat/lon fields usable. */
class ChunkBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? (
      <p className="hint">
        Map failed to load (the app was updated): reload the page. The fields below still work.
      </p>
    ) : (
      this.props.children
    );
  }
}

const PROJECT_ID_PATTERN = /^[a-z0-9_-]+$/;

/** Poll cadence for the background scene-import job (ms). */
const IMPORT_POLL_MS = 700;
/** Consecutive poll-fetch failures tolerated (backend hiccup) before erroring. */
const IMPORT_POLL_MAX_FAILURES = 3;

const MODES: { id: Mode; label: string }[] = [
  { id: "visual", label: "Visual" },
  { id: "rf", label: "RF Materials" },
  { id: "validation", label: "Validation" },
  { id: "ai", label: "AI Assist" },
  { id: "results", label: "Results" },
];

const ENVIRONMENTS: { id: Environment; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "indoor", label: "Indoor" },
  { id: "outdoor", label: "Outdoor" },
];

export default function Toolbar() {
  const projects = useAppStore((s) => s.projects);
  const projectId = useAppStore((s) => s.projectId);
  const openProject = useAppStore((s) => s.openProject);
  const init = useAppStore((s) => s.init);
  const mode = useAppStore((s) => s.mode);
  const setMode = useAppStore((s) => s.setMode);
  const scene = useAppStore((s) => s.scene);
  const resolvedEnvironment = useAppStore((s) => s.resolvedEnvironment);
  const setEnvironment = useAppStore((s) => s.setEnvironment);
  const health = useAppStore((s) => s.health);
  const aiStatuses = useAppStore((s) => s.aiStatuses);
  const aiProvider = useAppStore((s) => s.aiProvider);
  const busy = useAppStore((s) => s.busy);
  const runValidation = useAppStore((s) => s.runValidation);
  const compileRF = useAppStore((s) => s.compileRF);
  const simulatePaths = useAppStore((s) => s.simulatePaths);
  const exportRfdata = useAppStore((s) => s.exportRfdata);
  const exportChannelNpz = useAppStore((s) => s.exportChannelNpz);
  const runBeamforming = useAppStore((s) => s.runBeamforming);
  const runSensing = useAppStore((s) => s.runSensing);
  const deleteCurrentProject = useAppStore((s) => s.deleteCurrentProject);
  const notify = useAppStore((s) => s.notify);

  // Destructive delete confirm: the modal is armed from the Actions menu and
  // requires the user to type the exact project id to enable the red button.
  const [deleteOpen, setDeleteOpen] = useState(false);
  // Global AI settings dialog (gear next to the AI provider chip).
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  // Sensing-dataset export options (runs, formats) before the POST.
  const [sensingDatasetOpen, setSensingDatasetOpen] = useState(false);
  const [aodtExportOpen, setAodtExportOpen] = useState(false);
  const [aodtImportOpen, setAodtImportOpen] = useState(false);
  const loadAiSettings = useAppStore((s) => s.loadAiSettings);

  const sionnaAvailable =
    health?.backends.some((b) => b.name === "sionna" && b.available) ?? false;
  const providers = aiStatuses.length > 0 ? aiStatuses : (health?.ai_providers ?? []);
  // The status list is ordered by the backend's auto-selection chain, so the
  // first available entry is what a non-forced AI action would use. A provider
  // the user forced in the AI panel wins when it is actually reachable.
  const forcedProvider = aiProvider
    ? providers.find((p) => p.name === aiProvider && p.available)
    : undefined;
  const activeProvider = forcedProvider ?? providers.find((p) => p.available);
  const aiOff = !activeProvider || activeProvider.name === "disabled";

  const environment: Environment = scene?.environment ?? "auto";
  const disabled = !projectId || busy !== null;

  return (
    <header className="toolbar">
      <span className="app-title">SEAM Studio</span>

      <select
        value={projectId ?? ""}
        disabled={projects.length === 0 || busy !== null}
        onChange={(e) => {
          if (e.target.value) void openProject(e.target.value);
        }}
        title="Project"
      >
        {projects.length === 0 && <option value="">no projects</option>}
        {projects.map((p) => (
          <option key={p.project_id} value={p.project_id}>
            {p.name || p.project_id}
          </option>
        ))}
      </select>

      <ProjectControls />

      <ImportSceneButton
        disabled={busy !== null}
        existingIds={projects.map((p) => p.project_id)}
        onImported={async (newId, warnings) => {
          await init();
          await openProject(newId);
          // Surface non-fatal import warnings (skipped meshes, remapped
          // materials) that were previously buried in provenance.json.
          if (warnings.length > 0) {
            notify(
              `Imported with ${warnings.length} warning(s): ${warnings[0]}` +
                (warnings.length > 1 ? ` (+${warnings.length - 1} more)` : ""),
            );
          }
        }}
      />

      <nav className="mode-tabs">
        {MODES.map((m) => (
          <button
            key={m.id}
            className={mode === m.id ? "active" : ""}
            onClick={() => setMode(m.id)}
          >
            {m.label}
          </button>
        ))}
      </nav>

      <PanelsMenu />

      <label
        className="env-select"
        title={
          environment === "auto"
            ? `Environment: auto (inferred ${resolvedEnvironment})`
            : "Scene environment — applies indoor/outdoor solver presets"
        }
      >
        <span className="env-select-label">Env</span>
        <select
          value={environment}
          disabled={disabled}
          onChange={(e) => void setEnvironment(e.target.value as Environment)}
        >
          {ENVIRONMENTS.map((env) => (
            <option key={env.id} value={env.id}>
              {env.label}
              {env.id === "auto" ? ` (${resolvedEnvironment})` : ""}
            </option>
          ))}
        </select>
      </label>
      <LevelSwitch />

      <span className="spacer" />

      {busy && <span className="busy-indicator">{busy}</span>}

      <span className="health-chip" title="Ray-tracing backend availability">
        <span
          className="dot"
          style={{ background: sionnaAvailable ? "var(--ok)" : "var(--off)" }}
        />
        <span className="chip-text backend">{sionnaAvailable ? "Sionna" : "Mock only"}</span>
      </span>
      <span
        className="health-chip"
        title={
          aiOff
            ? "AI assistance is off"
            : `AI suggestion provider: ${activeProvider!.name}` +
              (activeProvider!.model ? ` (${activeProvider.model})` : "")
        }
      >
        <span
          className="dot"
          style={{ background: aiOff ? "var(--off)" : "var(--ok)" }}
        />
        <span className="chip-text ai">{aiOff ? "AI off" : activeProvider!.name}</span>
      </span>
      <button
        title="AI settings — LM Studio / Ollama endpoint and default model"
        aria-label="AI settings"
        onClick={() => {
          void loadAiSettings();
          setAiSettingsOpen(true);
        }}
      >
        ⚙
      </button>

      <span className="toolbar-actions">
        <ActionsMenu
          disabled={disabled}
          items={[
            {
              label: "Validate",
              onClick: () => {
                setMode("validation");
                void runValidation();
              },
            },
            { label: "Compile RF", onClick: () => void compileRF() },
            {
              label: "Beamforming",
              title:
                "4x4 MIMO beamforming gain (TX-MRT and both-ends SVD) over the first TX→RX link",
              onClick: () => void runBeamforming(),
            },
            {
              label: "Sensing solve",
              title:
                "Radar (RCS) solve over every actor bound as a sensing target " +
                "(Inspector → Sensing target): echo paths with per-path Doppler",
              onClick: () => void runSensing(),
            },
            {
              label: "Export RFData",
              title:
                "Export the AODT-viewer RFData bundle (scenario_meta, devices, paths, trajectory, radio_map, calibration)",
              onClick: () => void exportRfdata(),
            },
            {
              label: "Channel dataset (.npz)",
              title:
                "Solve every UE×TX link and export a per-link channel dataset " +
                "npz in the AODT/HYRAY layout (amplitude, local-frame " +
                "departure angles, ToA, is_nlos). UE grid = the latest " +
                "trajectory run if there is one, else the scene's receivers",
              onClick: () => void exportChannelNpz(),
            },
            {
              label: "Sensing dataset (.npz)",
              title:
                "Export the sensing frames of stored scenario runs as an ML dataset zip " +
                "(one row per frame × TX × RX × target: features, detection labels, " +
                "fused / EKF estimates; optional echo-path table)",
              onClick: () => setSensingDatasetOpen(true),
            },
            {
              label: "AODT export (parquet)",
              title:
                "Write a stored paths / sensing result or playback pack as NVIDIA AODT " +
                "results-schema parquet tables under export/aodt (needs pyarrow on the backend)",
              onClick: () => setAodtExportOpen(true),
            },
            {
              label: "AODT import (parquet)",
              title:
                "Import AODT parquet ray paths / radio maps from a folder on the machine " +
                "running SEAM as stored results (needs pyarrow on the backend)",
              onClick: () => setAodtImportOpen(true),
            },
            {
              label: "Delete project…",
              danger: true,
              title: "Permanently remove this project folder (asks for confirmation)",
              onClick: () => setDeleteOpen(true),
            },
          ]}
        />
        <button
          className="primary"
          disabled={disabled}
          onClick={() => void simulatePaths()}
        >
          {SIMULATE_PATHS_LABEL}
        </button>
      </span>

      {deleteOpen && projectId && (
        <DeleteProjectModal
          projectId={projectId}
          busy={busy !== null}
          onCancel={() => setDeleteOpen(false)}
          onConfirm={async () => {
            setDeleteOpen(false);
            await deleteCurrentProject();
          }}
        />
      )}
      {aiSettingsOpen && (
        <AiSettingsModal onClose={() => setAiSettingsOpen(false)} />
      )}
      {sensingDatasetOpen && projectId && (
        <SensingDatasetModal onClose={() => setSensingDatasetOpen(false)} />
      )}
      {aodtExportOpen && projectId && (
        <AodtExportModal projectId={projectId} onClose={() => setAodtExportOpen(false)} />
      )}
      {aodtImportOpen && projectId && (
        <AodtImportModal projectId={projectId} onClose={() => setAodtImportOpen(false)} />
      )}
    </header>
  );
}

/** Esc closes a modal (same contract as the other toolbar dialogs). */
function useEscape(onClose: () => void): void {
  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
}

const PARQUET_HINT = 'Needs pyarrow on the backend (pip install "seam-studio[parquet]").';

const AODT_SOURCES: { id: AodtExportSource; label: string; title: string }[] = [
  { id: "paths", label: "Paths", title: "One snapshot (time_idx 0) of a stored paths result" },
  {
    id: "playback",
    label: "Playback",
    title: "One AODT time index per frame of a stored playback pack",
  },
  {
    id: "sensing",
    label: "Sensing",
    title: "One snapshot of a stored sensing result (echo paths, plus comm paths when solved)",
  },
];

/** POST /export/aodt: pick the source kind and a stored run of it (default =
 *  latest), then show what was written. Errors (409 no pyarrow, 404 no such
 *  result) are the server's detail, verbatim. */
function AodtExportModal({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const scene = useAppStore((s) => s.scene);
  const appBusy = useAppStore((s) => s.busy) !== null;
  const notify = useAppStore((s) => s.notify);
  const refs = scene?.result_sets ?? [];
  const runsOf = (kind: AodtExportSource) =>
    refs
      .filter((r) => r.kind === kind)
      .sort(
        (a, b) => (Date.parse(b.created_at ?? "") || 0) - (Date.parse(a.created_at ?? "") || 0),
      );
  const [source, setSource] = useState<AodtExportSource>(
    () => AODT_SOURCES.find((s) => runsOf(s.id).length > 0)?.id ?? "paths",
  );
  const [resultId, setResultId] = useState("");
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState<AodtExportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEscape(onClose);

  const runs = runsOf(source);
  const busy = running || appBusy;

  const submit = async () => {
    setRunning(true);
    setError(null);
    setSummary(null);
    try {
      const res = await api.exportAodt(projectId, {
        source,
        result_id: resultId || null,
      });
      setSummary(res);
      notify(
        `AODT export: ${res.files.length} file(s) to ${res.export_dir}` +
          (res.warnings[0] ? ` · ${res.warnings[0]}` : ""),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="modal-backdrop" onPointerDown={onClose}>
      <div
        className="modal-card aodt-modal"
        role="dialog"
        aria-label="AODT export"
        aria-modal="true"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <h4>AODT export (parquet)</h4>
        <p className="hint">
          Writes NVIDIA AODT results-schema tables (raypaths, cirs, cfrs, ues, rus, …) under{" "}
          <span className="mono">export/aodt</span> in the project folder. {PARQUET_HINT}
        </p>
        <div className="confirm-field">
          <span>Source</span>
          <span className="dataset-format-row">
            {AODT_SOURCES.map((s) => (
              <label key={s.id} className="solver-check" title={s.title}>
                <input
                  type="radio"
                  name="aodt-source"
                  checked={source === s.id}
                  disabled={busy}
                  onChange={() => {
                    setSource(s.id);
                    setResultId("");
                  }}
                />
                {s.label} ({runsOf(s.id).length})
              </label>
            ))}
          </span>
        </div>
        <label className="confirm-field">
          <span>Result</span>
          <select
            value={resultId}
            disabled={busy || runs.length === 0}
            onChange={(e) => setResultId(e.target.value)}
          >
            <option value="">
              {runs.length === 0 ? "no stored run of this kind" : "latest"}
            </option>
            {runs.map((r) => (
              <option key={r.result_id} value={r.result_id}>
                {r.label ? `${r.label} · ` : ""}
                {r.result_id} · {r.backend}
              </option>
            ))}
          </select>
        </label>
        {runs.length === 0 && (
          <p className="hint aodt-miss">
            No stored {source} result in this project: run one first (the export would answer 404).
          </p>
        )}
        {error && <p className="field-error">{error}</p>}
        {summary && (
          <div className="aodt-summary">
            <div className="results-meta">
              {summary.files.length} file(s) in <span className="mono">{summary.export_dir}</span>
            </div>
            <div className="mono aodt-tables">
              {Object.entries(summary.tables)
                .map(([t, n]) => `${t} ${n}`)
                .join(" · ")}
            </div>
            {summary.warnings.map((w) => (
              <p key={w} className="hint">
                {w}
              </p>
            ))}
          </div>
        )}
        <div className="confirm-actions">
          <button className="primary" disabled={busy || runs.length === 0} onClick={() => void submit()}>
            {running ? "Exporting…" : "Export"}
          </button>
          <button onClick={onClose}>{summary ? "Close" : "Cancel"}</button>
        </div>
      </div>
    </div>
  );
}

const AODT_IMPORT_KINDS: { id: AodtImportKind; label: string; title: string }[] = [
  { id: "paths", label: "Paths", title: "raypaths.parquet (AODT tables) or paths.parquet" },
  { id: "radio_map", label: "Radio map", title: "radio_map.parquet" },
];

/** POST /results/import-aodt. The route reads a folder on the backend's own
 *  disk (source_dir), so this is a path field, not a browser file picker. */
function AodtImportModal({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const appBusy = useAppStore((s) => s.busy) !== null;
  const notify = useAppStore((s) => s.notify);
  const refetchScene = useAppStore((s) => s.refetchScene);
  const [sourceDir, setSourceDir] = useState("");
  const [kinds, setKinds] = useState<AodtImportKind[]>(["paths"]);
  const [running, setRunning] = useState(false);
  const [response, setResponse] = useState<ImportAodtResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEscape(onClose);
  useEffect(() => inputRef.current?.focus(), []);

  const busy = running || appBusy;
  const canImport = !busy && sourceDir.trim().length > 0 && kinds.length > 0;

  const submit = async () => {
    if (!canImport) return;
    setRunning(true);
    setError(null);
    setResponse(null);
    let notice: string | null = null;
    try {
      const res = await api.importAodt(projectId, {
        source_dir: sourceDir.trim(),
        kinds: AODT_IMPORT_KINDS.map((k) => k.id).filter((k) => kinds.includes(k)),
      });
      setResponse(res);
      notice =
        `AODT import: ${res.imported.length} result(s)` +
        (res.warnings[0] ? ` · ${res.warnings[0]}` : "");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      // Refresh Run history on failure too (a run stored before an error must
      // show up), and notify afterwards: the refresh clears the notice line.
      await refetchScene();
      if (notice) notify(notice);
      setRunning(false);
    }
  };

  return (
    <div className="modal-backdrop" onPointerDown={onClose}>
      <div
        className="modal-card aodt-modal"
        role="dialog"
        aria-label="AODT import"
        aria-modal="true"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <h4>AODT import (parquet)</h4>
        <p className="hint">
          Reads AODT parquet tables and stores each kind as a result (backend{" "}
          <span className="mono">aodt_import</span>), listed in Run history. {PARQUET_HINT}
        </p>
        <label className="confirm-field">
          <span>Folder on the machine running SEAM</span>
          <input
            ref={inputRef}
            type="text"
            value={sourceDir}
            disabled={busy}
            placeholder="folder with raypaths.parquet / radio_map.parquet"
            onChange={(e) => setSourceDir(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submit();
            }}
          />
          <span className="hint">
            The backend opens this folder itself, so it is a path rather than a file upload (a
            browser picker cannot hand the server a folder).
          </span>
        </label>
        <div className="confirm-field">
          <span>Import</span>
          <span className="dataset-format-row">
            {AODT_IMPORT_KINDS.map((k) => (
              <label key={k.id} className="solver-check" title={k.title}>
                <input
                  type="checkbox"
                  checked={kinds.includes(k.id)}
                  disabled={busy}
                  onChange={(e) =>
                    setKinds(e.target.checked ? [...kinds, k.id] : kinds.filter((x) => x !== k.id))
                  }
                />
                {k.label}
              </label>
            ))}
          </span>
        </div>
        {error && <p className="field-error">{error}</p>}
        {response && (
          <div className="aodt-summary">
            <div className="results-meta">
              Imported {response.imported.length} result(s)
            </div>
            {response.imported.map((r) => (
              <div key={r.result_id} className="mono aodt-tables">
                {r.kind} · {r.result_id}
              </div>
            ))}
            {response.warnings.map((w) => (
              <p key={w} className="hint">
                {w}
              </p>
            ))}
          </div>
        )}
        <div className="confirm-actions">
          <button className="primary" disabled={!canImport} onClick={() => void submit()}>
            {running ? "Importing…" : "Import"}
          </button>
          <button onClick={onClose}>{response ? "Close" : "Cancel"}</button>
        </div>
      </div>
    </div>
  );
}

const DATASET_FORMATS: { id: SensingDatasetFormat; label: string; title: string }[] = [
  { id: "npz", label: "npz", title: "One 1-D array per column (np.load, allow_pickle=False)" },
  { id: "csv", label: "csv", title: "Header + rows; NaN / None as empty fields" },
  { id: "parquet", label: "parquet", title: "Needs pyarrow on the backend (pip install \"seam-studio[parquet]\")" },
];

const SPLIT_UNIT_HINT =
  "Train / val / test split (0.8 / 0.1 / 0.1). Frame: every row of one frame together " +
  "(adjacent frames of one flight still land in different splits); Result: every frame of " +
  "a run together; Trajectory: every run flying the same target trajectory together " +
  "(copies of one flight never leak across splits)";

const LAYOUT_HINT =
  "Combined: one links table (v0.1.16). Separate: observations.* (what a receiver " +
  "measures: measurements NaN unless detected, plus the truth-blind CFAR detections, " +
  "per link the first max_detections_per_link) and truth.* (labels, solver truth, " +
  "estimates), joined on result / frame / TX / RX / row; truth-scored run summaries " +
  "(detection rates, label balance, achieved P_FA) go to truth_summary.json, and the " +
  "manifest keeps the run constants and every file's sha256";

/** Options of the sensing-dataset export: which stored scenario runs (all
 *  checked = every run with sensing frames, result_ids null; a partial pick
 *  skips its runs without sensing frames, named in the notice), the file
 *  formats, the optional echo table, the split unit and the layout. Export
 *  closes the dialog; the store POSTs, downloads the zip and reports errors
 *  in the error banner. */
function SensingDatasetModal({ onClose }: { onClose: () => void }) {
  const scene = useAppStore((s) => s.scene);
  const scenario = useAppStore((s) => s.scenario);
  const busy = useAppStore((s) => s.busy) !== null;
  const exportSensingDataset = useAppStore((s) => s.exportSensingDataset);
  const runs = (scene?.result_sets ?? []).filter((r) => r.kind === "scenario");
  const [picked, setPicked] = useState<string[]>(() => runs.map((r) => r.result_id));
  const [formats, setFormats] = useState<SensingDatasetFormat[]>(["npz"]);
  const [echoes, setEchoes] = useState(false);
  // v0.1.17 (#29): "none" = no split (one split "all", the key not sent).
  const [splitUnit, setSplitUnit] = useState<SensingDatasetSplitUnit | "none">("none");
  const [layout, setLayout] = useState<SensingDatasetLayout>("combined");

  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const all = runs.length > 0 && runs.every((r) => picked.includes(r.result_id));
  const ids = runs.map((r) => r.result_id).filter((id) => picked.includes(id));
  const canExport = !busy && runs.length > 0 && ids.length > 0 && formats.length > 0;
  const loadedSensing = scenario?.frames.some((f) => f.sensing != null) ?? false;

  const submit = () => {
    if (!canExport) return;
    onClose();
    void exportSensingDataset({
      result_ids: all ? null : ids,
      // The list cannot tell which runs have sensing: skip those without
      // (named in the notice) rather than failing the whole export with 400.
      ...(all ? {} : { skip_without_sensing: true }),
      formats: DATASET_FORMATS.map((f) => f.id).filter((f) => formats.includes(f)),
      include_echo_paths: echoes,
      // Omitted at their defaults: a pre-v0.1.17 backend rejects unknown keys.
      ...(splitUnit !== "none"
        ? { split: splitUnit === "frame" ? {} : { unit: splitUnit } }
        : {}),
      ...(layout !== "combined" ? { layout } : {}),
    });
  };

  return (
    <div className="modal-backdrop" onPointerDown={onClose}>
      <div
        className="modal-card sensing-dataset-modal"
        role="dialog"
        aria-label="Sensing dataset export"
        aria-modal="true"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <h4>Sensing dataset</h4>
        <p className="hint">
          One row per frame × TX × RX × target of each scenario run with sensing: node
          kinematics, echo range / Doppler / SNR / angles (features), detected + reason (labels),
          the fused and EKF estimates, and the ground truth. Written as a zip under{" "}
          <span className="mono">export/sensing_dataset</span> and downloaded.
        </p>
        <div className="confirm-field">
          <span>
            Scenario runs{" "}
            <span className="hint">
              {all
                ? "(all; runs without sensing frames are skipped)"
                : `(${ids.length} selected; runs without sensing frames are skipped)`}
            </span>
          </span>
          {runs.length === 0 ? (
            <span className="hint">No stored scenario run. Simulate a scenario with sensing first.</span>
          ) : (
            <div className="dataset-run-list">
              <label className="solver-check">
                <input
                  type="checkbox"
                  checked={all}
                  disabled={busy}
                  onChange={(e) => setPicked(e.target.checked ? runs.map((r) => r.result_id) : [])}
                />
                All
              </label>
              {runs.map((r) => (
                <label key={r.result_id} className="solver-check" title={r.uri}>
                  <input
                    type="checkbox"
                    checked={picked.includes(r.result_id)}
                    disabled={busy}
                    onChange={(e) =>
                      setPicked(
                        e.target.checked
                          ? [...picked, r.result_id]
                          : picked.filter((id) => id !== r.result_id),
                      )
                    }
                  />
                  {/* One span so name and details flow as text, not flex columns. */}
                  <span>
                    <span className="mono">{r.label || r.result_id}</span>
                    <span className="hint">
                      {r.label ? ` ${r.result_id}` : ""} · {r.backend}
                      {r.created_at ? ` · ${new Date(r.created_at).toLocaleString()}` : ""}
                      {scenario?.result_id === r.result_id &&
                        (loadedSensing ? " · loaded, has sensing" : " · loaded, no sensing")}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>
        <div className="confirm-field">
          <span>Formats</span>
          <span className="dataset-format-row">
            {DATASET_FORMATS.map((f) => (
              <label key={f.id} className="solver-check" title={f.title}>
                <input
                  type="checkbox"
                  checked={formats.includes(f.id)}
                  disabled={busy}
                  onChange={(e) =>
                    setFormats(
                      e.target.checked ? [...formats, f.id] : formats.filter((x) => x !== f.id),
                    )
                  }
                />
                {f.label}
              </label>
            ))}
          </span>
        </div>
        <label
          className="solver-check"
          title="Also write one row per echo path (echoes table: delay, power, phase, Doppler, angles, interactions)"
        >
          <input
            type="checkbox"
            checked={echoes}
            disabled={busy}
            onChange={(e) => setEchoes(e.target.checked)}
          />
          Include echo paths
        </label>
        <label className="confirm-field" title={SPLIT_UNIT_HINT}>
          <span>Split</span>
          <select
            value={splitUnit}
            disabled={busy}
            onChange={(e) => setSplitUnit(e.target.value as SensingDatasetSplitUnit | "none")}
          >
            <option value="none">None (one split "all")</option>
            <option value="frame">By frame</option>
            <option value="result">By run (leak-proof)</option>
            <option value="trajectory">By trajectory (leak-proof)</option>
          </select>
        </label>
        <label className="confirm-field" title={LAYOUT_HINT}>
          <span>Layout</span>
          <select
            value={layout}
            disabled={busy}
            onChange={(e) => setLayout(e.target.value as SensingDatasetLayout)}
          >
            <option value="combined">Combined (links table)</option>
            <option value="separate">Observations / truth files</option>
          </select>
        </label>
        {formats.length === 0 && <p className="hint sensing-miss">Pick at least one format.</p>}
        <div className="confirm-actions">
          <button className="primary" disabled={!canExport} onClick={submit}>
            Export &amp; download
          </button>
          <button onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

/** Compact project-management controls grouped with the switcher: rename the
 *  current project's display name inline (Rename → text input, Enter/✓ commit,
 *  Esc/✕ cancel) and duplicate it (deep-copies the folder and opens the copy).
 *  Both disable when there's no open project or the app is busy; the destructive
 *  "Delete project…" lives with these in the Actions menu. */
function ProjectControls() {
  const projects = useAppStore((s) => s.projects);
  const projectId = useAppStore((s) => s.projectId);
  const busy = useAppStore((s) => s.busy);
  const renameCurrentProject = useAppStore((s) => s.renameCurrentProject);
  const duplicateCurrentProject = useAppStore((s) => s.duplicateCurrentProject);

  const currentName = projects.find((p) => p.project_id === projectId)?.name ?? "";
  const disabled = !projectId || busy !== null;

  // Local-only inline-rename state (open flag + edited value); no store fields.
  const [renaming, setRenaming] = useState(false);
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renaming) inputRef.current?.focus();
  }, [renaming]);

  // Drop out of the editor if the project switches away or the toolbar goes busy
  // (e.g. the rename itself started), so we never confirm against a stale name.
  useEffect(() => {
    if (disabled) setRenaming(false);
  }, [disabled]);

  const open = () => {
    setValue(currentName);
    setRenaming(true);
  };

  const commit = () => {
    const next = value.trim();
    // Ignore empty or unchanged names; the store refreshes the switcher list.
    if (next && next !== currentName) void renameCurrentProject(next);
    setRenaming(false);
  };

  if (renaming) {
    return (
      <span className="toolbar-actions">
        <input
          ref={inputRef}
          type="text"
          size={16}
          value={value}
          placeholder={currentName}
          disabled={busy !== null}
          title="New project name — Enter to save, Esc to cancel"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            else if (e.key === "Escape") setRenaming(false);
          }}
        />
        <button title="Save name (Enter)" disabled={busy !== null} onClick={commit}>
          ✓
        </button>
        <button title="Cancel (Esc)" onClick={() => setRenaming(false)}>
          ✕
        </button>
      </span>
    );
  }

  return (
    <span className="toolbar-actions">
      <button title="Rename this project's display name" disabled={disabled} onClick={open}>
        Rename
      </button>
      <button
        title="Duplicate this project (deep-copies the folder and opens the copy)"
        disabled={disabled}
        onClick={() => void duplicateCurrentProject(`${currentName} copy`)}
      >
        Duplicate
      </button>
    </span>
  );
}

/** Destructive delete confirm modal: shows the project id and requires the user
 *  to type it exactly before the red Delete button enables (guards against an
 *  accidental irreversible folder removal). Esc / backdrop / Cancel dismiss. */
function DeleteProjectModal({
  projectId,
  busy,
  onCancel,
  onConfirm,
}: {
  projectId: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [typed, setTyped] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const match = typed === projectId;

  useEffect(() => {
    inputRef.current?.focus();
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") onCancel();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="modal-backdrop" onPointerDown={onCancel}>
      <div
        className="modal-card"
        role="dialog"
        aria-label="Delete project"
        aria-modal="true"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <h4>Delete project</h4>
        <p className="hint">
          This permanently removes the project folder <span className="mono">{projectId}</span>{" "}
          and all of its scene, materials, and results. This cannot be undone.
        </p>
        <label className="confirm-field">
          <span>
            Type <span className="mono">{projectId}</span> to confirm
          </span>
          <input
            ref={inputRef}
            type="text"
            value={typed}
            placeholder={projectId}
            disabled={busy}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && match && !busy) onConfirm();
            }}
          />
        </label>
        <div className="confirm-actions">
          <button
            className="danger"
            disabled={!match || busy}
            onClick={onConfirm}
          >
            {busy ? "Deleting…" : "Delete project"}
          </button>
          <button disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/** Global local-AI settings: LM Studio (OpenAI-compatible) and Ollama base
 *  URLs + default models, persisted server-side in ~/.seam/settings.json.
 *  Saving applies without restarting the backend (the server clears its
 *  settings + probe caches on write). Same modal shell as DeleteProjectModal
 *  (Esc / backdrop / Cancel dismiss). */
function AiSettingsModal({ onClose }: { onClose: () => void }) {
  const aiSettings = useAppStore((s) => s.aiSettings);
  const saveAiSettings = useAppStore((s) => s.saveAiSettings);
  const busy = useAppStore((s) => s.busy) !== null;
  const [form, setForm] = useState<AISettingsUpdate | null>(null);
  const firstRef = useRef<HTMLInputElement>(null);

  // Seed the form once the GET lands (the gear fires loadAiSettings). Seed
  // from OWNERSHIP, not from the effective values: only overlay-backed fields
  // are filled, so Save writes exactly what the user typed and never silently
  // pins an env-derived value into the overlay (where it would shadow future
  // env changes forever). Inherited values show as placeholders instead.
  useEffect(() => {
    if (aiSettings && form === null) {
      const own = (k: keyof AISettingsUpdate) =>
        aiSettings.overlay_fields.includes(k) ? aiSettings[k] : "";
      setForm({
        openai_url: own("openai_url"),
        openai_model: own("openai_model"),
        ollama_url: own("ollama_url"),
        text_model: own("text_model"),
      });
      firstRef.current?.focus();
    }
  }, [aiSettings, form]);

  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const envHint = (field: string, envName: string) =>
    aiSettings?.env_fields.includes(field) ? (
      <span className="hint">
        {envName} is set in the environment; this value overrides it.
      </span>
    ) : null;

  const fields: {
    key: keyof AISettingsUpdate;
    label: string;
    env: string;
    placeholder: string;
  }[] = [
    {
      key: "openai_url",
      label: "LM Studio base URL (OpenAI-compatible)",
      env: "SEAM_OPENAI_URL",
      placeholder: "http://localhost:1234/v1",
    },
    {
      key: "openai_model",
      label: "LM Studio default model",
      env: "SEAM_OPENAI_MODEL",
      placeholder: "google/gemma-4-31b",
    },
    {
      key: "ollama_url",
      label: "Ollama base URL",
      env: "SEAM_OLLAMA_URL",
      placeholder: "http://localhost:11434",
    },
    {
      key: "text_model",
      label: "Ollama default model",
      env: "SEAM_AI_TEXT_MODEL",
      placeholder: "qwen3:8b",
    },
  ];

  return (
    <div className="modal-backdrop" onPointerDown={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-label="AI settings"
        aria-modal="true"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <h4>AI settings</h4>
        <p className="hint">
          Global local-AI endpoints and default models. Saved to{" "}
          <span className="mono">{aiSettings?.overlay_path ?? "~/.seam/settings.json"}</span>{" "}
          and applied immediately — no backend restart. Only filled fields are
          pinned here; an empty field inherits its SEAM_* env var or the
          built-in default (shown as the placeholder).
        </p>
        {aiSettings === null && (
          <p className="hint">
            Settings are unavailable (older backend or the API is unreachable).
          </p>
        )}
        {aiSettings?.warnings.map((w) => (
          <p key={w} className="hint">
            {w}
          </p>
        ))}
        {fields.map(({ key, label, env, placeholder }, i) => (
          <label key={key} className="confirm-field">
            {label}
            <input
              ref={i === 0 ? firstRef : undefined}
              type="text"
              value={form?.[key] ?? ""}
              placeholder={aiSettings?.[key] || placeholder}
              disabled={busy || form === null}
              onChange={(e) =>
                setForm((f) => (f === null ? f : { ...f, [key]: e.target.value }))
              }
            />
            {envHint(key, env)}
          </label>
        ))}
        <div className="confirm-actions">
          <button
            className="primary"
            disabled={busy || form === null}
            onClick={async () => {
              if (form && (await saveAiSettings(form))) onClose();
            }}
          >
            {busy ? "Saving…" : "Save"}
          </button>
          <button
            disabled={busy || form === null}
            title="Clear all four fields — Save then removes every overlay entry so each falls back to its SEAM_* env var or the built-in default"
            onClick={() =>
              setForm({ ollama_url: "", text_model: "", openai_url: "", openai_model: "" })
            }
          >
            Reset to defaults
          </button>
          <button disabled={busy} onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

function slugifyId(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
}

/** True when the chosen primary file is a zipped scene folder (whole bundle:
 *  XML + mesh subdirs + textures) rather than a bare .xml. */
function isZip(file: File): boolean {
  return /\.zip$/i.test(file.name);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** "Import" button + inline popover: upload a Mitsuba/Sionna .xml (with any
 *  companion .ply/.obj meshes) as a new project. On success reloads the project
 *  list and opens the new project. Errors surface inline in the popover. */
function ImportSceneButton({
  disabled,
  existingIds,
  onImported,
}: {
  disabled: boolean;
  existingIds: string[];
  onImported: (newId: string, warnings: string[]) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  // A store flag lets other surfaces (the empty-state "Import a scene" CTA in
  // App.tsx) pop this open; we mirror it into local state then reset the flag.
  const importOpen = useAppStore((s) => s.importOpen);
  const setImportOpen = useAppStore((s) => s.setImportOpen);
  const [source, setSource] = useState<"xml" | "osm">("xml");
  const [xml, setXml] = useState<File | null>(null);
  const [meshes, setMeshes] = useState<File[]>([]);
  const [projectId, setProjectId] = useState("");
  const [idTouched, setIdTouched] = useState(false);
  const [name, setName] = useState("");
  const [environment, setEnvironment] = useState<Environment>("auto");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Live progress of the background import job (phase text + step counts),
  // rendered as a small row above the actions while the job runs.
  const [progress, setProgress] = useState<{
    phase: string;
    done: number;
    total: number;
  } | null>(null);
  // Cancellation token for the import poll loop. A per-submit object (rather
  // than a bare boolean) means a stale loop can never be "un-cancelled" by a
  // later submit reusing the same flag.
  const importPollRef = useRef<{ cancelled: boolean } | null>(null);
  // OSM import fields: center coordinate + rectangle size. Default: Hanyang
  // University, Seoul (arbitrary sensible urban starting view).
  const [osmLat, setOsmLat] = useState("37.5576");
  const [osmLon, setOsmLon] = useState("127.0453");
  const [osmW, setOsmW] = useState(500);
  const [osmH, setOsmH] = useState(500);
  const [osmBldgH, setOsmBldgH] = useState(10);
  const [osmSelecting, setOsmSelecting] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocDown(e: PointerEvent): void {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Open (or close) the popover to follow the store flag, and clear the flag
  // once consumed so a later close doesn't immediately re-open it.
  useEffect(() => {
    if (importOpen && !open) {
      setOpen(true);
      setError(null);
    }
    if (importOpen) setImportOpen(false);
  }, [importOpen, open, setImportOpen]);

  // Stop the import poll when the popover closes (outside click, Escape,
  // Cancel, or the done path) and unfreeze the form so a reopen is usable.
  // The backend job itself keeps running server-side.
  useEffect(() => {
    if (open || !importPollRef.current) return;
    importPollRef.current.cancelled = true;
    importPollRef.current = null;
    setSubmitting(false);
    setProgress(null);
  }, [open]);

  // Stop polling on unmount too, so no setState fires on a dead component.
  useEffect(
    () => () => {
      if (importPollRef.current) importPollRef.current.cancelled = true;
    },
    [],
  );

  const reset = () => {
    setXml(null);
    setMeshes([]);
    setProjectId("");
    setIdTouched(false);
    setName("");
    setEnvironment("auto");
    setError(null);
    setSubmitting(false);
    setProgress(null);
  };

  // Auto-derive the id from the name until the user edits the id field.
  const effectiveId = idTouched ? projectId : slugifyId(name);
  const idValid = effectiveId.length > 0 && PROJECT_ID_PATTERN.test(effectiveId);
  const dupId = existingIds.includes(effectiveId);
  const osmValid =
    Number.isFinite(Number(osmLat)) &&
    Math.abs(Number(osmLat)) <= 90 &&
    Number.isFinite(Number(osmLon)) &&
    Math.abs(Number(osmLon)) <= 180;
  const canSubmit =
    (source === "xml" ? xml !== null : osmValid) && idValid && !dupId && !submitting;

  const submitOsm = async () => {
    if (!idValid || !osmValid) return;
    setSubmitting(true);
    setError(null);
    try {
      const info = await api.importOsm({
        project_id: effectiveId,
        name: name.trim() || effectiveId,
        lat: Number(osmLat),
        lon: Number(osmLon),
        width_m: osmW,
        height_m: osmH,
        default_building_height_m: osmBldgH,
      });
      setOpen(false);
      reset();
      await onImported(info.project_id, info.warnings ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
      setSubmitting(false);
    }
  };

  const submit = async () => {
    if (!xml || !idValid) return;
    setSubmitting(true);
    setError(null);
    setProgress(null);
    const form = new FormData();
    form.append("file", xml, xml.name);
    form.append("project_id", effectiveId);
    form.append("name", name.trim() || effectiveId);
    form.append("environment", environment);
    for (const m of meshes) form.append("meshes", m, m.name);
    const poll = { cancelled: false };
    importPollRef.current = poll;
    try {
      // Background job flow: start returns a job id immediately (a duplicate
      // id 409s here and surfaces via the catch below), then we poll for live
      // phase/progress instead of freezing on one long await.
      const { job_id } = await api.importSceneStart(form);
      let failures = 0;
      for (;;) {
        await sleep(IMPORT_POLL_MS);
        if (poll.cancelled) return;
        let status: ImportJobStatus;
        try {
          status = await api.importSceneJob(job_id);
          failures = 0;
        } catch (pollErr) {
          // Tolerate transient poll hiccups; give up after a few in a row.
          failures += 1;
          if (failures >= IMPORT_POLL_MAX_FAILURES) throw pollErr;
          continue;
        }
        if (poll.cancelled) return;
        if (status.status === "done") {
          const newId = status.project?.project_id ?? effectiveId;
          setOpen(false);
          reset();
          await onImported(newId, status.warnings ?? []);
          return;
        }
        if (status.status === "error") {
          setError(status.error ?? "import failed");
          setSubmitting(false);
          setProgress(null);
          return;
        }
        setProgress({ phase: status.phase, done: status.done, total: status.total });
      }
    } catch (err) {
      if (poll.cancelled) return;
      setError(err instanceof ApiError ? err.message : String(err));
      setSubmitting(false);
      setProgress(null);
    }
  };

  return (
    <span className="import-scene" ref={wrapRef}>
      <button
        className="import-trigger"
        disabled={disabled}
        title="Import a Mitsuba/Sionna scene XML as a new project"
        onClick={() => {
          setOpen((v) => !v);
          setError(null);
        }}
      >
        Import
      </button>
      {open && (
        <div
          className={"import-popover" + (source === "osm" ? " wide" : "")}
          role="dialog"
          aria-label="Import scene"
        >
          <h4>Import scene</h4>
          <div className="mode-tabs import-source-tabs">
            <button
              className={source === "xml" ? "active" : ""}
              onClick={() => setSource("xml")}
            >
              Mitsuba XML
            </button>
            <button
              className={source === "osm" ? "active" : ""}
              onClick={() => setSource("osm")}
            >
              OpenStreetMap
            </button>
          </div>
          {source === "xml" && (
            <>
              <label>
                Scene XML or .zip bundle
                <input
                  type="file"
                  accept=".xml,.zip"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setXml(f);
                    // A zip carries its own meshes/textures — drop any picked
                    // companion meshes so they aren't sent alongside it.
                    if (f && isZip(f)) setMeshes([]);
                    if (f && !name) setName(f.name.replace(/\.(xml|zip)$/i, ""));
                  }}
                />
              </label>
              {/* Companion mesh files only apply to the single-XML path; a zip
                  bundle already contains its meshes at their relative paths. */}
              {!(xml && isZip(xml)) && (
                <label>
                  Mesh files (optional .ply/.obj)
                  <input
                    type="file"
                    accept=".ply,.obj,.stl"
                    multiple
                    onChange={(e) => setMeshes(Array.from(e.target.files ?? []))}
                  />
                </label>
              )}
            </>
          )}
          {source === "osm" && (
            <>
              <ChunkBoundary>
                <Suspense fallback={<p className="hint">Loading map…</p>}>
                  <OsmAreaPicker
                    area={{
                      lat: Number(osmLat) || 0,
                      lon: Number(osmLon) || 0,
                      widthM: osmW,
                      heightM: osmH,
                    }}
                    selecting={osmSelecting}
                    onArea={(a) => {
                      setOsmLat(String(a.lat));
                      setOsmLon(String(a.lon));
                      setOsmW(Math.max(50, Math.min(3000, a.widthM)));
                      setOsmH(Math.max(50, Math.min(3000, a.heightM)));
                      setOsmSelecting(false);
                    }}
                  />
                </Suspense>
              </ChunkBoundary>
              <button
                className={osmSelecting ? "picking" : ""}
                onClick={() => setOsmSelecting((v) => !v)}
                title="Arm rectangle selection, then drag on the map; the coordinate and size fields fill in automatically"
              >
                {osmSelecting ? "Drag a rectangle on the map…" : "▭ Select area on map"}
              </button>
              <div className="osm-grid">
                <label>
                  Latitude
                  <input type="text" value={osmLat} onChange={(e) => setOsmLat(e.target.value)} />
                </label>
                <label>
                  Longitude
                  <input type="text" value={osmLon} onChange={(e) => setOsmLon(e.target.value)} />
                </label>
                <label>
                  Width (m, E–W)
                  <input
                    type="number"
                    min={50}
                    max={3000}
                    value={osmW}
                    onChange={(e) => setOsmW(Math.max(50, Math.min(3000, Number(e.target.value))))}
                  />
                </label>
                <label>
                  Height (m, N–S)
                  <input
                    type="number"
                    min={50}
                    max={3000}
                    value={osmH}
                    onChange={(e) => setOsmH(Math.max(50, Math.min(3000, Number(e.target.value))))}
                  />
                </label>
                <label>
                  Default bldg height (m)
                  <input
                    type="number"
                    min={3}
                    value={osmBldgH}
                    onChange={(e) => setOsmBldgH(Math.max(3, Number(e.target.value)))}
                  />
                </label>
              </div>
              <p className="hint">
                Fetches building footprints in a rectangle around the coordinate
                from OpenStreetMap (Overpass API — needs internet), extrudes them
                with OSM height/levels tags, and pre-assigns RF materials
                (concrete buildings, 28 GHz-safe ground). Paste any coordinate
                from Google Maps.
              </p>
            </>
          )}
          <label>
            Name
            <input
              type="text"
              value={name}
              placeholder="My Scene"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Project id
            <input
              type="text"
              value={effectiveId}
              placeholder="my_scene"
              onChange={(e) => {
                setIdTouched(true);
                setProjectId(e.target.value);
              }}
            />
          </label>
          <label>
            Environment
            <select
              value={environment}
              onChange={(e) => setEnvironment(e.target.value as Environment)}
            >
              {ENVIRONMENTS.map((env) => (
                <option key={env.id} value={env.id}>
                  {env.label}
                </option>
              ))}
            </select>
          </label>
          {effectiveId.length > 0 && !idValid && (
            <span className="field-error">id: lowercase letters, digits, - and _ only</span>
          )}
          {dupId && <span className="field-error">a project “{effectiveId}” already exists</span>}
          {error && <span className="field-error">{error}</span>}
          {submitting && source === "xml" && progress && (
            <div
              className="import-progress"
              role="status"
              style={{ fontSize: 11, color: "var(--muted)" }}
            >
              <span>
                Importing… {progress.phase} ({progress.done}/{progress.total})
              </span>
              <div
                style={{
                  height: 3,
                  marginTop: 4,
                  borderRadius: 2,
                  background: "var(--border)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    height: "100%",
                    width:
                      progress.total > 0
                        ? `${Math.min(100, Math.round((progress.done / progress.total) * 100))}%`
                        : "0%",
                    background: "var(--accent)",
                    transition: "width 0.3s ease",
                  }}
                />
              </div>
            </div>
          )}
          <div className="import-actions">
            <button
              className="primary"
              disabled={!canSubmit}
              onClick={() => void (source === "osm" ? submitOsm() : submit())}
            >
              {submitting
                ? source === "osm"
                  ? "Fetching OSM…"
                  : "Importing…"
                : "Import"}
            </button>
            <button
              onClick={() => {
                setOpen(false);
                reset();
              }}
            >
              Cancel
            </button>
          </div>
          {source === "xml" && (
            <p className="hint">
              Either a self-contained .xml plus its referenced mesh files, or a .zip of
              the whole scene folder (XML + meshes/ + textures/). Zipped bundles keep
              their textures, so they show up in the viewer and feed the AI material
              suggestions.
            </p>
          )}
        </div>
      )}
    </span>
  );
}

interface ActionItem {
  label: string;
  onClick: () => void;
  title?: string;
  /** Renders the item with the destructive .danger accent (red). */
  danger?: boolean;
}

/** Collapses the secondary toolbar actions into a single dropdown so the bar
 *  stays tidy. Simulate paths remains a standalone primary button. */
function ActionsMenu({ disabled, items }: { disabled: boolean; items: ActionItem[] }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocDown(e: PointerEvent): void {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Close the menu if the toolbar becomes disabled mid-open (e.g. an action
  // kicked off a busy state).
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  return (
    <span className="actions-menu" ref={wrapRef}>
      <button
        className={"actions-trigger" + (open ? " open" : "")}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        Actions <span className="actions-caret">▾</span>
      </button>
      {open && (
        <div className="actions-dropdown" role="menu">
          {items.map((item) => (
            <button
              key={item.label}
              role="menuitem"
              className={item.danger ? "danger" : undefined}
              title={item.title}
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                item.onClick();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

const DOCK_LABEL: Record<"left" | "right" | "float", string> = {
  left: "left dock",
  right: "right dock",
  float: "floating",
};

/** "Panels ▾" dropdown: lists the dockable panel registry with each panel's
 *  current dock state, and lets the user reach any panel from ANY mode (the
 *  docked cards are hidden outside Results). Clicking a row floats the panel,
 *  or — if it is already floating — raises (focuses) it. Quick left/right dock
 *  buttons reuse the same store actions as the panel cards; no forked layout
 *  model. */
function PanelsMenu() {
  const layout = useAppStore((s) => s.panelLayout);
  const setPanelDock = useAppStore((s) => s.setPanelDock);
  const raisePanel = useAppStore((s) => s.raisePanel);
  const resetPanelLayout = useAppStore((s) => s.resetPanelLayout);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocDown(e: PointerEvent): void {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span className="actions-menu panels-menu" ref={wrapRef}>
      <button
        className={"actions-trigger" + (open ? " open" : "")}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Show or detach a dockable panel (works in any mode)"
        onClick={() => setOpen((v) => !v)}
      >
        Panels <span className="actions-caret">▾</span>
      </button>
      {open && (
        <div className="actions-dropdown panels-dropdown" role="menu">
          {PANEL_REGISTRY.map((def) => {
            const dock = layout[def.id]?.dock ?? "right";
            return (
              <div key={def.id} className="panels-row" role="menuitem">
                <button
                  className="panels-row-main"
                  title={
                    dock === "float"
                      ? `Focus the floating "${def.title}" window`
                      : `Detach "${def.title}" as a floating window`
                  }
                  onClick={() => {
                    if (dock === "float") raisePanel(def.id);
                    else setPanelDock(def.id, "float");
                  }}
                >
                  <span className="panels-row-title">{def.title}</span>
                  <span className="panels-row-state">{DOCK_LABEL[dock]}</span>
                </button>
                <span className="panels-row-docks">
                  <button
                    className={dock === "left" ? "active" : undefined}
                    title="Dock to left sidebar"
                    onClick={() => setPanelDock(def.id, "left")}
                  >
                    ◧
                  </button>
                  <button
                    className={dock === "right" ? "active" : undefined}
                    title="Dock to right sidebar"
                    onClick={() => setPanelDock(def.id, "right")}
                  >
                    ◨
                  </button>
                </span>
              </div>
            );
          })}
          <div className="panels-row panels-reset" role="menuitem">
            <button
              className="panels-row-main"
              title="Dock every panel back to the right sidebar, Metrics expanded and the others collapsed (forgets the saved layout)"
              onClick={() => {
                resetPanelLayout();
                setOpen(false);
              }}
            >
              <span className="panels-row-title">Reset panel layout</span>
            </button>
          </div>
        </div>
      )}
    </span>
  );
}
