import { create } from "zustand";
import type { StateCreator } from "zustand";
import { api, ApiError } from "../api/client";
import type { DragPathPreview } from "../communicationRays";
import { defaultSimConfig, frameRaysRequest, normalizeConfig, patchSolverConfig } from "../simConfig";
import {
  ENV_RADIOMAP_DEPTH,
  presetForEnvironment,
  resolveEnvironment,
} from "../envPresets";
import type { ResolvedEnvironment } from "../envPresets";
import type {
  Actor,
  ActorKind,
  AgentBudget,
  AgentTrace,
  AgentView,
  AIProviderStatus,
  AISettings,
  AISettingsUpdate,
  AssignRequest,
  BeamformingMode,
  BeamformingResult,
  ChannelAnalysisResult,
  CompileResult,
  Device,
  DeviceRoute,
  EngineInfo,
  Environment,
  HandoverConfig,
  HealthResponse,
  ISACRequest,
  ISACResultSet,
  MaterialSuggestionResponse,
  MeshRadioMapResultSet,
  PathResultSet,
  PlaybackBuildRequest,
  PlaybackResultSet,
  SensorManifestResponse,
  PathType,
  PdCurveRequest,
  PdCurveResult,
  ProjectInfo,
  ProviderModels,
  RadioMapResultSet,
  ResultSetRef,
  RFMaterial,
  RFMaterialLibrary,
  ScenarioResultSet,
  Scene,
  SceneBounds,
  ScenePositions,
  SensingCoverageMetric,
  SensingCoverageRequest,
  SensingCoverageResultSet,
  SensingDatasetExportRequest,
  SensingDatasetExportResult,
  SensingResultSet,
  SensingTrackOptions,
  FusionOptions,
  TrackingOptions,
  SegmentationPreviewRequest,
  SegmentationPreviewResponse,
  SegmentationRegion,
  SimulationConfig,
  SuggestionDecision,
  TrajectoryResultSet,
  UERoute,
  ValidationReport,
  Vec3,
  SceneHistoryStep,
} from "../types/api";
import { trajectorySteps } from "../trajectoryUtils";
import { historyStepNotice, nothingLeftNotice } from "../utils/historyNotice";
import { sceneAfterSolve } from "../utils/sceneRefresh";
import { deletionMotion, historyStepMotion, motionLayers } from "../utils/motionLayers";
import {
  newRoute,
  routeBlockedReason,
  riderActorId,
  sceneWithoutDevices,
  shiftRoute,
  withDevicePatch,
} from "../utils/deviceRoute";
import type { ClearedPose } from "../utils/deviceRoute";
import { backToSceneNotice, drivenDeviceIds, ownerFromState } from "../utils/viewportOwner";
import type { UndoOffer } from "../utils/toastView";
import type { HistoryDirection } from "../utils/historyNotice";
import {
  formatSensingNotice,
  planRetrack,
  scenarioSensingSummary,
} from "../utils/scenarioSensing";
import { ACTOR_DEFAULTS } from "../actorDefaults";
import {
  defaultViewportSettings,
  hasViewportSettings,
  loadViewportSettings,
  saveViewportSettings,
} from "../viewportSettings";
import type { ViewportSettings } from "../viewportSettings";
import { CONFIG_PRESETS } from "../configPresets";
import type { ConfigPresetId } from "../configPresets";
import { clampRect, clearPanelLayout, loadPanelLayout, savePanelLayout } from "../panelLayout";
import type { DockTarget, FloatRect, PanelLayout } from "../panelLayout";
import { FIRST_RUN_STEP_IDS, loadUiPrefs, saveFirstRun, saveResultsTab, saveUiLevel, tabsForLevel } from "../uiPrefs";
import type { FirstRunState, FirstRunStepId, ResultsTab, UiLevel } from "../uiPrefs";
import { liveTicks, scenarioMovesReceiver } from "../firstRunSteps";
import { tabAfterSolve, tabForDockedCard } from "../resultsTabs";
import type { ResultKindForTab } from "../resultsTabs";
import { preferredProjectId } from "../utils/projectPreference";
import { clearResolvedDeviceError, pathsSolveMessage, radioMapSolveMessage } from "../utils/friendlyErrors";
import { forgetRemovedMotionRows, sceneEntityIds } from "../utils/motionChoices";

// Loaded once at store creation; normalization guards stale localStorage.
const initialPanelLayout = loadPanelLayout();
// Decided once per browser, before App renders and before any stw.* key is
// written this load (usePanelSize writes stw.panelWidths in its mount effect):
// a browser that has opened SEAM Studio before starts Advanced, a fresh
// profile Basic.
const initialUiPrefs = loadUiPrefs();

// localStorage key: id of the last successfully-opened project, reopened on
// next launch (falls back to Sample Demo when it no longer exists).
const LAST_PROJECT_KEY = "stw.lastProject.v1";

// Dev-only store handle for interaction tests (same spirit as __stwScene).
declare global {
  interface Window {
    __stwStore?: unknown;
  }
}

// Monotonic pick-request token (module scope: survives store updates).
let pickCounter = 0;

// Settles when every scene PUT sent so far has answered (putSceneTracked).
let pendingSceneSaves: Promise<unknown> = Promise.resolve();
// True from an undo / redo request until its step has answered (historyStep).
let historyStepPending = false;

export type Mode = "visual" | "rf" | "validation" | "ai" | "results";


/** Undo / redo depth shown by the client; matches the backend ring bound. */
const HISTORY_DEPTH_CAP = 20;

// ------------------------------------------------------------ viewport pick
// Generic click-to-place: any panel can request N world-space points from the
// 3D viewport (trajectory endpoints, dataset region corners, waypoints...).

export type PickTarget = "surface" | "ground";

export interface PickRequest {
  /** Monotonic token guarding stale completions/cancels. */
  id: number;
  /** Shown in the viewport banner, e.g. "Trajectory start → end". */
  label: string;
  /** Number of points to collect before completing (1, 2, or more), or
   *  "multi": collect indefinitely until Esc, which COMPLETES with the points
   *  placed so far (>= 2) instead of cancelling. */
  count: number | "multi";
  /** Meters added along world +Z to the raycast hit (terrain snap height). */
  heightOffset: number;
  /** 'surface' = mesh-first with z=0 ground fallback; 'ground' = force z=0 plane. */
  target: PickTarget;
  /** "multi" picks: points needed before Finish / Enter / Esc completes
   *  (default 2; a route drawn from a receiver needs 1, the receiver being
   *  its start). */
  minPoints?: number;
  /** First point of the rubber band while no point is placed yet (a route
   *  drawn from a receiver starts at it). */
  anchor?: Vec3;
  onComplete: (pts: Vec3[]) => void;
  onCancel?: () => void;
}

/** Compute-targets that support debounced auto-update on scene changes. */
type AutoTarget = "paths" | "radioMap" | "beamforming" | "channel";

/** Active material-segmentation preview (a reviewable split of one prim's mesh
 *  before it is physically baked into the visual GLB). Cleared on apply/undo,
 *  project switch, or Cancel. */
export interface SegPreview {
  /** Source prim being split (its mesh_ref.mesh_name is tinted in 3D). */
  primId: string;
  batchId: string;
  /** Mask ref to pass to apply (material_mask_ids.png under the batch dir). */
  maskRef: string;
  /** Project-relative path to the 2D overlay preview image (assetUrl-servable). */
  overlayAssetPath: string;
  manifest: SegmentationRegion[];
  /** Per-face material id in mesh face order (drives the 3D region tint). */
  faceMaterials: number[];
  /** flip_v used for this preview; forwarded verbatim to apply so the baked
   *  split matches what the overlay/tint showed. */
  flipV: boolean;
}

/** Progress of a running VLM tile-vote segmentation job (N/M tiles). */
export interface SegJobProgress {
  progress: number;
  total: number;
  detail: string;
}

/** Result of the last applied split, kept so the "Undo split" button survives
 *  panel re-renders (segPreview is cleared on apply). */
export interface LastSegApply {
  batchId: string;
  primId: string;
  addedPrimIds: string[];
}

/** One building in a sequential SEAM-Agent batch run. */
export interface AgentBatchItem {
  primId: string;
  meshName: string | null;
  status:
    | "queued"
    | "running"
    | "needs_review"
    | "done"
    | "error"
    | "cancelled"
    | "skipped";
  jobId: string | null;
  detail?: string;
  /** Segment count once the job settles (quick review summary). */
  segments?: number;
}

/** Snapshot of the RF bindings the last applyDecisions overwrote, for a
 *  one-click revert (cleared on the next apply / project switch). */
export interface LastDecisionApply {
  items: {
    primId: string;
    prev: {
      materialId: string | null;
      status: string;
      sources: string[];
      confidence: number | null;
    };
  }[];
}

/** Pinned "A" baseline for the Results A/B compare. Shallow references to the
 *  result objects that were current when the user pressed Pin — the store
 *  always REPLACES these objects on a re-solve and never mutates them, so a
 *  reference is a safe frozen snapshot. Client-side only: nothing is written
 *  to disk and nothing is re-fetched, so the deltas always compare exactly
 *  what the user was looking at. */
export interface AbBaseline {
  /** ISO timestamp of the pin itself (A's own created_at may be null). */
  pinnedAt: string;
  paths: PathResultSet | null;
  channel: ChannelAnalysisResult | null;
}

/** How the 3D viewer colors ray path polylines. */
export type ColorBy = "type" | "power" | "depth";

const AUTO_DEBOUNCE_MS = 500;
const AUTO_PATHS_KEY = "seam.motionAutoPaths.v1";

export { motionLayers };

type Pose = ScenePositions["devices"][number];

/** True when a patch moves an entity: its position or orientation changes,
 *  or (a receiver) its route is set or removed. */
function poseChanged(previous: Pose | undefined, patch: Partial<Pose> & { route?: unknown }): boolean {
  return !!previous && ("route" in patch || (["position", "orientation_deg"] as const).some((key) =>
    patch[key]?.some((value, axis) => Math.abs(value - previous[key][axis]) > 1e-9),
  ));
}

/** "; cleared its velocity (1, 0, 0) and set its orientation from the
 *  route. Undo restores them." or "" when a route edit discarded nothing. */
function clearedNotice(cleared: ClearedPose): string {
  const parts: string[] = [];
  if (cleared.velocity) parts.push(`cleared its velocity (${cleared.velocity.join(", ")})`);
  if (cleared.orientation) parts.push("set its orientation from the route");
  if (parts.length === 0) return "";
  return `; ${parts.join(" and ")}. Undo restores ${parts.length > 1 ? "them" : "it"}.`;
}

function mergePoses(scene: Scene, poses: ScenePositions): Scene | null {
  function merge<T extends Pose>(items: T[], updates: Pose[]): T[] {
    const byId = new Map(updates.map((pose) => [pose.id, pose]));
    let changed = false;
    const next = items.map((item) => {
      const update = byId.get(item.id);
      if (!update || !poseChanged(item, update)) return item;
      changed = true;
      return { ...item, position: update.position ?? item.position,
        orientation_deg: update.orientation_deg ?? item.orientation_deg };
    });
    return changed ? next : items;
  }
  const devices = merge(scene.devices, poses.devices);
  const actors = merge(scene.actors, poses.actors);
  return devices === scene.devices && actors === scene.actors ? null : { ...scene, devices, actors };
}

export interface AppState {
  projects: ProjectInfo[];
  projectId: string | null;
  scene: Scene | null;
  /** scene.environment resolved to a concrete indoor/outdoor (auto → inferred).
   *  Exposed so Viewer3D can pick a camera/marker scale without re-inferring. */
  resolvedEnvironment: ResolvedEnvironment;
  materials: RFMaterialLibrary | null;
  health: HealthResponse | null;
  aiStatuses: AIProviderStatus[];
  /** Global local-AI settings (GET /settings/ai); null until loaded or when
   *  the backend predates the endpoint. */
  aiSettings: AISettings | null;
  // Installed compute engines (builtin + alternate sionna-rt venvs).
  engines: EngineInfo[];
  mode: Mode;
  selection: string[];
  selectedDeviceId: string | null;
  selectedActorId: string | null;
  validation: ValidationReport | null;
  compileResult: CompileResult | null;
  suggestions: MaterialSuggestionResponse | null;
  decisions: Record<string, SuggestionDecision>;
  pathResults: PathResultSet | null;
  visualPosePaths: PathResultSet | null;
  dragPathPreview: DragPathPreview | null;
  radioMap: RadioMapResultSet | null;
  meshRadioMap: MeshRadioMapResultSet | null;
  beamforming: BeamformingResult | null;
  selectedPathId: string | null;
  // Result-overlay visibility toggles (Result mode).
  showPaths: boolean;
  showRadioMap: boolean;
  showMeshRadioMap: boolean;
  showBeamforming: boolean;
  /** Scenario playback takes over the device/actor layers only while ON.
   *  Off by default when a persisted scenario merely loads with the project
   *  (a stored result must not hijack the viewport). */
  showScenario: boolean;

  // --- solver control surface (SolverControls.tsx) ---
  pathsConfig: SimulationConfig;
  radioMapConfig: SimulationConfig;
  autoPaths: boolean;
  autoRadioMap: boolean;
  autoBeamforming: boolean;
  // Auto-rerun of the last channel analysis (needs one manual run first to
  // establish the TX/RX pair).
  autoChannel: boolean;
  // Beamforming array sizes (SolverControls GLOBAL / beamforming card).
  bfTxRows: number;
  bfTxCols: number;
  bfRxRows: number;
  bfRxCols: number;
  // Beamforming mode + codebook sweep params (contract: codebook_sweep default).
  bfMode: BeamformingMode;
  bfSweepStartDeg: number;
  bfSweepStopDeg: number;
  bfSweepStepDeg: number;

  // --- viewport lighting/helpers (per-project, localStorage-persisted) ---
  viewport: ViewportSettings;

  // --- viewer ray distinction + filtering (store-driven, shared by table) ---
  pathTypeFilter: PathType | "all";
  // Device ids whose links are hidden in ray overlays/tables (filter chips).
  hiddenLinkDevices: string[];
  // RF material ids to keep in ray overlays/tables (empty = all). A path is
  // kept if any interaction hits one of these materials.
  materialFilter: string[];
  /** Prim ids hidden in the 3D viewer (eye toggle in the scene tree). */
  hiddenPrims: string[];
  strongestN: number;
  minPowerDbm: number | null;
  colorBy: ColorBy;
  lineWidthByPower: boolean;

  // --- trajectory playback ---
  trajectory: TrajectoryResultSet | null;
  trajFrame: number;
  trajPlaying: boolean;
  trajSpeed: number;
  trajLoop: boolean;

  // --- scenario playback (V2X) ---
  scenario: ScenarioResultSet | null;
  scenarioFrame: number;
  scenarioPlaying: boolean;
  scenarioSpeed: number;
  scenarioLoop: boolean;
  /** Per-frame sensing layer (echoes, estimate marker/track) of a scenario run
   *  with sensing. A view preference: survives project switches. */
  showScenarioSensing: boolean;

  // --- multimodal sensors + GT-vs-DT playback (issue #3) ---
  /** sensor_data/manifest.json + detected drive segments; null = project
   *  carries no sensor data (the panel hides itself). */
  sensors: SensorManifestResponse | null;
  /** Stored playback pack. Deliberately NOT invalidated by afterSceneEdit:
   *  playback frames are historical solves against recorded poses, not a
   *  prediction for the current scene state. */
  playback: PlaybackResultSet | null;
  playbackFrame: number;
  playbackPlaying: boolean;
  /** Frames per second for the playback clock (panel-owned setInterval). */
  playbackSpeed: number;
  /** Index into sensors.segments (-1 = whole recording). */
  playbackSegment: number;
  /** Viewport overlay: per-frame RX marker + rays + TX beam lobe. */
  showPlayback: boolean;
  /** Dynamic beam lobe for the STATIC beamforming result (playback frames
   *  always draw their lobe while showPlayback is on). */
  showBeamLobe: boolean;
  loadSensors: () => Promise<void>;
  runPlaybackBuild: (req: PlaybackBuildRequest) => Promise<void>;
  loadPlayback: (resultId?: string) => Promise<void>;
  setPlaybackFrame: (i: number) => void;
  setPlaybackPlaying: (v: boolean) => void;
  setPlaybackSpeed: (v: number) => void;
  setPlaybackSegment: (i: number) => void;

  // --- radar sensing (RCS) ---
  /** Latest / activated sensing result (echo paths + target summaries). */
  sensing: SensingResultSet | null;
  /** Viewport overlay: scattering points + Doppler-colored echo paths. */
  showSensing: boolean;
  /** Sensing solve over every actor whose sensing binding is enabled. */
  runSensing: (opts?: { includeCommPaths?: boolean }) => Promise<void>;
  /** Best-effort silent fetch of the latest stored sensing result. */
  loadSensing: (resultId?: string) => Promise<void>;

  // --- ISAC beam trade-off + sensing coverage map ---
  /** Latest / activated ISAC trade-off result (per-TX beams + Pareto). */
  isac: ISACResultSet | null;
  /** Viewport overlay: comm (cyan) / sensing (magenta) beam lobes per TX. */
  showIsac: boolean;
  /** Latest / activated sensing coverage map. */
  sensingCoverage: SensingCoverageResultSet | null;
  /** Viewport overlay: coverage heatmap plane + legend. */
  showSensingCoverage: boolean;
  /** Which coverage metric the heatmap draws. A view preference. */
  coverageMetric: SensingCoverageMetric;
  runIsac: (req: Omit<ISACRequest, "config" | "config_id">) => Promise<void>;
  runSensingCoverage: (req: Omit<SensingCoverageRequest, "config" | "config_id">) => Promise<void>;
  /** Best-effort silent fetches of the latest stored results (data only). */
  loadIsac: (resultId?: string) => Promise<void>;
  loadSensingCoverage: (resultId?: string) => Promise<void>;
  setCoverageMetric: (m: SensingCoverageMetric) => void;
  /** Last Pd-vs-SNR curve (POST /analysis/pd-curve; pure maths, not
   *  persisted, so it survives project switches). */
  pdCurve: PdCurveResult | null;
  runPdCurve: (req: PdCurveRequest) => Promise<void>;
  clearPdCurve: () => void;
  /** Write the scenario sensing frames as a dataset zip and download it.
   *  Resolves true on success (errors go to the error banner). */
  exportSensingDataset: (req: SensingDatasetExportRequest) => Promise<boolean>;
  /** Last successful sensing-dataset export (durable download row). */
  lastSensingDatasetExport: SensingDatasetExportResult | null;
  dismissSensingDatasetExport: () => void;

  // --- channel analysis ---
  channelResult: ChannelAnalysisResult | null;

  /** Pinned baseline for the Results A/B KPI compare (null = nothing pinned).
   *  Survives re-solves; cleared on project switch. */
  abBaseline: AbBaseline | null;

  // --- result provenance / staleness ---
  /** Bumped on every scene edit (device/actor/material moves, live sync).
   *  Results remember the epoch they were computed at; a mismatch means the
   *  scene changed since - shown as a "stale" badge instead of silently
   *  presenting outdated numbers. */
  sceneEpoch: number;
  resultEpochs: {
    paths?: number;
    channel?: number;
    trajectory?: number;
    beamforming?: number;
    mesh_radio_map?: number;
    radio_map?: number;
    scenario?: number;
    sensing?: number;
    isac?: number;
    sensing_coverage?: number;
  };

  // --- viewport pick mode (click-to-place) ---
  pick: PickRequest | null;
  /** Points collected so far for the active pick (drives live markers). */
  pickPoints: Vec3[];
  /** Planned trajectory segment previewed in the viewer (dashed line). */
  trajPreview: Vec3[] | null;
  /** Arms the viewer's ghost device placement from UI buttons (mouse
   *  discoverability for the K/L hotkey flow); the viewer clears it. */
  placeArm: "tx" | "rx" | null;
  /** True while a gizmo axis is actively dragged (live-poll merge pauses). */
  gizmoDragging: boolean;

  // --- scene bounds (fetched per project; seeds sane coordinate defaults) ---
  sceneBounds: SceneBounds | null;

  // --- dockable panel layout (attach/detach, photo-editor style) ---
  panelLayout: PanelLayout;
  panelZ: string[];

  // --- interface level and Results tab (per viewer, localStorage only) ---
  /** The browser held no SEAM key at this load (read-only; project order). */
  uiFresh: boolean;
  uiLevel: UiLevel;
  /** View state only: never touches a config, the scene or a request. On
   *  Basic, a selected Sensing tab moves to Links. */
  setUiLevel: (level: UiLevel) => void;
  resultsTab: ResultsTab;
  /** Ignores a tab the current level does not offer. */
  setResultsTab: (tab: ResultsTab) => void;
  /** Advanced groups the user revealed in Basic: session only, never
   *  persisted, not reset per project. */
  revealed: Record<string, true>;
  toggleReveal: (groupId: string) => void;

  // --- first-run checklist (per viewer, localStorage only) ---
  firstRun: FirstRunState;
  /** Hide (true) or reopen (false) the Getting started card; reopening also
   *  expands it (the toolbar ? button). */
  setFirstRunDismissed: (dismissed: boolean) => void;
  setFirstRunCollapsed: (collapsed: boolean) => void;
  /** Mark a step done (once) and save. */
  noteFirstRun: (id: FirstRunStepId) => void;

  // --- Basic "Next steps" card (session only, never persisted) ---
  /** Project the card was shown for this session (it then stays up until a
   *  newer path result than `nextStepsWith`, even after +TX / +RX). */
  nextStepsFor: string | null;
  /** The path result loaded when the card last showed with a TX or an RX
   *  missing (an older solve's result does not close the card). */
  nextStepsWith: PathResultSet | null;
  /** Project whose card the user closed this session. */
  nextStepsClosed: string | null;
  markNextStepsShown: (projectId: string, pathResults?: PathResultSet | null) => void;
  closeNextSteps: (projectId: string) => void;

  // --- live sync + AI screenshot groundwork ---
  liveMode: boolean;
  /** Latest viewport JPEG data URL (captured on demand from Viewer3D). */
  lastViewportShot: string | null;
  /** When ON, suggest-materials attaches the viewport capture as
   *  screenshot_data_url so vision-capable providers see the scene. */
  sendScreenshot: boolean;
  /** When ON, the server extracts per-prim texture crops from the visual GLB
   *  and attaches them as extra image evidence (paper roadmap #4). */
  sendTextureCrops: boolean;
  // Forced AI provider for suggestions; null = server picks the best available.
  aiProvider: string | null;
  // Forced model within the chosen provider; null = the provider default.
  aiModel: string | null;
  // Per-provider selectable models (GET /ai/models); drives the model picker.
  aiModels: ProviderModels[];
  // True while loadAiModels is in flight (the picker shows "Loading models…").
  aiModelsLoading: boolean;

  // --- material segmentation (multi-material building split) ---
  /** Active preview (null = none). Drives the 2D overlay, the material table,
   *  and the 3D region tint in Viewer3D. */
  segPreview: SegPreview | null;
  /** VLM tile-vote job progress while a preview is being computed (else null). */
  segJobProgress: SegJobProgress | null;
  /** Last applied split, so "Undo split" survives the panel re-render that
   *  clearing segPreview triggers. Cleared on undo / project switch. */
  lastSegApply: LastSegApply | null;
  /** Cache-busting epoch for the visual GLB URL. useGLTF caches by URL and the
   *  split is baked into the SAME file (visual/scene.glb), so apply/undo bump
   *  this to force a reload; the viewer appends it as ?v= and evicts the old
   *  entry. Bumped only by GLB-mutating flows (NOT every scene edit) so device
   *  drags don't reload a multi-hundred-MB mesh. */
  glbEpoch: number;

  // --- SEAM-Agent (AI material authoring) ---
  /** Active agent job (null = none). Set when a job is started, cleared on
   *  clearAgentJob / apply / project switch. */
  agentJob: { jobId: string; primId: string } | null;
  /** Latest polled trace for the active job (live activity/steps/evidence/
   *  segments). Polled every 2.5s while status === "running". */
  agentTrace: AgentTrace | null;
  /** Sequential multi-building agent run (one job at a time — the backend
   *  enforces one live job per project). Null = no batch. */
  agentBatch: { running: boolean; items: AgentBatchItem[] } | null;
  /** Previous RF bindings of the prims changed by the last applyDecisions,
   *  so approved AI suggestions can be reverted in one click. */
  lastDecisionApply: LastDecisionApply | null;
  /** Periodic radio-map refresh for dynamic scenes (null = manual). Works
   *  alongside autoRadioMap ("live": recompute on scene change); the interval
   *  re-solves even when nothing was edited (e.g. /live/state feeds moving
   *  devices from external sensing). */
  radioMapIntervalSec: number | null;

  /** Destination of the last successful RFData export (null = none this
   *  session / project). Surfaced durably as a dismissible row so the path
   *  survives the transient notice; reset on openProject. */
  lastRfdataExport: { export_dir: string; files: string[] } | null;

  /** Destination + shape of the last successful channel-dataset (.npz)
   *  export, surfaced durably like lastRfdataExport; reset on openProject. */
  lastChannelNpzExport: {
    export_dir: string;
    files: string[];
    num_ue: number;
    num_tx: number;
    link_count: number;
  } | null;

  busy: string | null;
  error: string | null;
  notice: string | null;
  /** "Removed <id>" with an Undo button after a deletion. Its own slot, so
   *  the notice of a later action (an Auto recompute) cannot replace it; the
   *  toast shows it for 5 s (utils/toastView.ts). A later scene save or an
   *  undo / redo withdraws it, since its Undo would then undo something else. */
  undoOffer: UndoOffer | null;
  /** Undo steps the backend history holds that change authored content
   *  (GET /scene/history `depth`). Gates the Undo control; 0 disables it. */
  undoDepth: number;
  /** Redo steps the backend holds (`redo_depth`); an authored edit clears them. */
  redoDepth: number;
  /** Live progress of the in-flight solve, pushed over the event WebSocket
   *  (simulation_progress). null when no solve is reporting progress. The
   *  `kind` mirrors the solve type (trajectory/dataset/mesh_radio_map/…);
   *  `startedAt` (epoch ms, client clock) drives the elapsed-time readout. */
  solveProgress: { kind: string; done: number; total: number; startedAt: number } | null;
  /** Opens the Toolbar's import-scene popover from elsewhere (e.g. the
   *  empty-state "Import a scene" CTA). The Toolbar mirrors it into its local
   *  popover open-state and resets it back to false when the popover closes. */
  importOpen: boolean;

  init: () => Promise<void>;
  openProject: (projectId: string) => Promise<void>;
  /** Permanently delete the currently open project, reload the project list,
   *  and open the first remaining one (or fall back to the empty state). */
  deleteCurrentProject: () => Promise<void>;
  /** Rename the current project's display name (folder id unchanged) and
   *  refresh the project list so the switcher shows the new name. */
  renameCurrentProject: (name: string) => Promise<void>;
  /** Deep-copy the current project into a new one and open the copy (what-if
   *  experiments without re-importing). */
  duplicateCurrentProject: (name?: string) => Promise<void>;
  refetchScene: () => Promise<void>;
  setMode: (mode: Mode) => void;
  /** Toggle the toolbar import-scene popover (see `importOpen`). */
  setImportOpen: (open: boolean) => void;
  selectPrim: (primId: string, additive?: boolean) => void;
  /** Replace the prim selection with an explicit id list (bulk-select: e.g.
   *  "select all unassigned", "select all with material X"). Clears the
   *  device/actor selection like the other prim selectors. */
  selectManyPrims: (primIds: string[]) => void;
  selectDevice: (deviceId: string) => void;
  clearSelection: () => void;
  /** Undo the newest authored scene edit (POST /scene/undo). Result
   *  references stay; the notice names what changed. A notice, not an
   *  error, when nothing is left to undo. */
  undo: () => Promise<void>;
  /** Redo the newest undone edit (POST /scene/redo); same contract as undo. */
  redo: () => Promise<void>;
  /** Ask the backend to cancel the project's in-flight solve at its next
   *  checkpoint (dataset/trajectory/mesh/scenario loops). */
  cancelSolve: () => Promise<void>;
  selectPath: (pathId: string | null) => void;
  toggleOverlay: (
    kind:
      | "paths"
      | "radioMap"
      | "meshRadioMap"
      | "beamforming"
      | "trajectoryRays"
      | "playback"
      | "beamLobe"
      | "sensing"
      | "isac"
      | "sensingCoverage",
  ) => void;
  /** Use the trajectory's poses as the active source for markers and paths. */
  showTrajectoryRays: boolean;
  runValidation: () => Promise<void>;
  compileRF: () => Promise<void>;
  /** Clear the last RF compile result (dismiss the ValidationPanel summary). */
  clearCompileResult: () => void;
  simulatePaths: (automatic?: boolean) => Promise<void>;
  simulateRadioMap: (automatic?: boolean) => Promise<void>;
  /** Mesh radio map over the current selection (uses selection as prim_ids).
   *  `maxTriangles` caps the sampled triangles per surface (denser paint costs
   *  more; the backend subsamples with a uniform stride to stay under it). */
  simulateMeshRadioMap: (maxTriangles?: number) => Promise<void>;
  /** Best-effort silent fetch of the latest stored mesh radio map (project open). */
  fetchLatestMeshRadioMap: () => Promise<void>;
  /** Load a specific stored run (by its ResultSetRef) into the matching
   *  overlay and jump to Results — the result-history browser uses this to
   *  re-activate an older run. Marked stale if the scene changed since. */
  activateResult: (ref: ResultSetRef) => Promise<void>;
  /** After Prune results: re-pull the latest of each result kind. A kind
   *  whose file was removed now 404s and is nulled (its overlay clears). The
   *  re-read results come from disk and tick no checklist step (D3). */
  refreshAfterPrune: (projectId: string, removed: number) => Promise<void>;
  removePaths: () => void;
  removeRadioMap: () => void;
  removeMeshRadioMap: () => void;
  removeScenario: () => void;
  exportRfdata: () => Promise<void>;
  /** Clear the surfaced last-RFData-export row (the ✕ on the dismissible row). */
  dismissRfdataExport: () => void;
  /** Solve every UE x TX link and write the AODT/HYRAY-layout channel dataset
   *  npz. The UE grid comes from a stored trajectory result when the project
   *  has one (the richest grid), else from the scene's rx devices. */
  exportChannelNpz: () => Promise<void>;
  dismissChannelNpzExport: () => void;
  /** Delete an ML dataset (files + entry). Resolves true on success so the
   *  caller can drop the row from its local list; false on failure (the error
   *  is surfaced via the store's error banner). */
  deleteDataset: (datasetId: string) => Promise<boolean>;
  runBeamforming: () => Promise<void>;
  assignMaterial: (req: AssignRequest) => Promise<void>;
  saveMaterial: (mat: RFMaterial) => Promise<void>;
  suggestMaterials: () => Promise<void>;
  /** Replace the AI-suggestion state directly (rule-generation flows produce
   *  MaterialSuggestionResponse outside suggestMaterials). Resets decisions. */
  setSuggestions: (resp: MaterialSuggestionResponse | null) => void;
  setDecision: (primId: string, decision: SuggestionDecision | null) => void;
  applyDecisions: () => Promise<void>;

  // material segmentation
  /** Compute a segmentation preview for `req.prim_id`. Handles both the inline
   *  (color_heuristic / user_png) and the polled-job (vlm_tile_vote) flows,
   *  landing the result in segPreview. Polls every 3s while a VLM job runs. */
  runSegmentationPreview: (req: SegmentationPreviewRequest) => Promise<void>;
  /** Physically bake the current preview's split into the visual GLB, refresh
   *  the scene + GLB, remember the batch for undo, and clear segPreview. */
  applySegmentation: () => Promise<void>;
  /** Split a merged multi-building mesh into its connected components (one
   *  prim per part, RF binding/texture inherited); undo via the batch. */
  splitParts: (primId: string, minFaces: number) => Promise<void>;
  /** Reverse an applied split (restores the source prim + GLB backup). */
  undoSegmentation: (batchId: string) => Promise<void>;
  /** Drop the active preview (Cancel); the 3D tint + overlay clear. */
  clearSegPreview: () => void;

  // SEAM-Agent (AI material authoring)
  /** Capture multi-view RGB + tri-id buffers of the prim's mesh, POST them to
   *  the agent, then poll the trace every 2.5s until status != "running".
   *  `opts` carries the user hint, web toggle, model, and optional budget. */
  startAgentJob: (
    primId: string,
    opts: {
      meshName: string;
      userHint: string | null;
      allowWeb: boolean;
      model: string | null;
      budget?: AgentBudget;
    },
  ) => Promise<void>;
  /** Bake the accepted segments into the visual GLB (same refresh + glbEpoch +
   *  lastSegApply/undo wiring as splitParts), then clear the agent job. */
  applyAgentSegments: (segmentIds: string[]) => Promise<void>;
  /** Drop the active agent job + trace, cancel any in-flight poll. */
  clearAgentJob: () => void;
  /** Request cooperative cancellation of the running agent job (the backend
   *  stops at the next step boundary; the trace settles as "cancelled"). */
  cancelAgentJob: () => Promise<void>;
  /** Run the agent over several buildings SEQUENTIALLY (capture → start →
   *  poll-to-settle per prim). Results stay reviewable per prim. */
  runAgentBatch: (
    primIds: string[],
    opts: { userHint: string | null; allowWeb: boolean; model: string | null },
  ) => Promise<void>;
  /** Stop the batch: cancels the in-flight job and skips the queue rest. */
  stopAgentBatch: () => void;
  /** Re-open one settled batch item for review (selects the prim and loads
   *  its persisted trace into the agent panel). */
  reviewAgentBatchItem: (primId: string) => Promise<void>;
  /** Restore the RF bindings recorded by the last applyDecisions. */
  revertDecisions: () => Promise<void>;
  /** Start/stop the periodic radio-map refresh (null/0 = off). */
  setRadioMapInterval: (sec: number | null) => void;

  // viewport pick mode
  requestPick: (req: Omit<PickRequest, "id">) => number;
  addPickPoint: (p: Vec3) => void;
  cancelPick: (id?: number) => void;
  /** Esc handler: a "multi" pick with at least minPoints (default 2) points COMPLETES with them;
   *  anything else cancels (finite picks keep their all-or-nothing UX). */
  finishPick: () => void;
  setTrajPreview: (seg: Vec3[] | null) => void;
  armPlacement: (kind: "tx" | "rx" | null) => void;
  setGizmoDragging: (on: boolean) => void;

  // dockable panels
  setPanelDock: (id: string, dock: DockTarget) => void;
  setPanelFloatRect: (id: string, rect: FloatRect) => void;
  /** Collapse or expand a docked card (persisted with the layout). */
  setPanelCollapsed: (id: string, collapsed: boolean) => void;
  raisePanel: (id: string) => void;
  resetPanelLayout: () => void;

  // environment mode (Toolbar Environment select)
  setEnvironment: (environment: Environment) => Promise<void>;

  // solver config
  setPathsConfig: (patch: Partial<SimulationConfig>) => void;
  setRadioMapConfig: (patch: Partial<SimulationConfig>) => void;
  setAuto: (target: AutoTarget, on: boolean) => void;
  saveProjectDefault: () => Promise<void>;
  setBeamArray: (patch: Partial<
    Pick<AppState, "bfTxRows" | "bfTxCols" | "bfRxRows" | "bfRxCols">
  >) => void;
  setBeamforming: (patch: Partial<
    Pick<AppState, "bfMode" | "bfSweepStartDeg" | "bfSweepStopDeg" | "bfSweepStepDeg">
  >) => void;

  // config presets (SolverControls Preset dropdown)
  applyConfigPreset: (id: ConfigPresetId) => void;
  /** Load one of scene.simulation_configs (by id) verbatim into BOTH solver
   *  configs (the Preset select's "Stored configs" group). The configs keep
   *  the stored id, and every solve sends them inline, so each result is
   *  stamped with that id (simulation_config_id). */
  loadStoredConfig: (configId: string) => void;

  // viewport lighting/helpers
  setViewport: (patch: Partial<ViewportSettings>) => void;
  resetViewport: () => void;

  // prim editing (name/tags drive rule-based + AI material suggestions, so
  // they must be correctable in the UI, not read-only imports)
  updatePrim: (
    primId: string,
    patch: { name?: string; semantic_tags?: string[] },
  ) => Promise<void>;

  // device editing
  /** Patch one device in one scene save. A position patch of a routed
   *  receiver moves its whole route (utils/deviceRoute.withDevicePatch). */
  updateDevice: (deviceId: string, patch: Partial<Device>) => Promise<void>;
  /** Add, replace (route) or remove (null) a receiver's route in one scene
   *  save (one undo step); the receiver moves to the route's start. Refused
   *  with a notice for transmitters and receivers that ride an actor.
   *  `opts.notice` is appended to the saved notice (import warnings). */
  setDeviceRoute: (deviceId: string, route: DeviceRoute | null, opts?: { notice?: string }) => Promise<void>;
  /** Draw a route from the receiver: a multi pick whose N clicks give N + 1
   *  waypoints (the receiver is the start); replaces an existing route. */
  drawDeviceRoute: (deviceId: string, heightOffset: number) => void;
  /** Pick a start and an end: a 2-point route; the receiver moves to the start. */
  pickDeviceRouteStartEnd: (deviceId: string, heightOffset: number) => void;
  /** Route from a waypoint JSON (POST import/trajectory), saved on the receiver. */
  importDeviceRoute: (deviceId: string, parsed: unknown, aglM: number) => Promise<void>;
  /** Solve-free route preview: the marker of `deviceId` at `timeS` on its
   *  route (null = off). Cleared by Back to scene, any scene edit, a project
   *  switch, and when the device loses its route. */
  routePreview: { deviceId: string; timeS: number } | null;
  setRoutePreview: (p: { deviceId: string; timeS: number } | null) => void;
  /** The viewport banner's only action: show the authored scene again
   *  (leaves every motion view and the route preview). */
  backToScene: () => void;
  /** Waypoint highlighted from the inspector's Route table. */
  highlightedRouteWaypoint: { deviceId: string; index: number } | null;
  setHighlightedRouteWaypoint: (hw: { deviceId: string; index: number } | null) => void;
  addDevice: (kind: "tx" | "rx", position?: Vec3) => Promise<void>;
  /** Clone a device with a fresh id and a small position offset; the copy
   *  becomes the selection. No-op for an unknown id. */
  duplicateDevice: (deviceId: string) => Promise<void>;
  deleteDevice: (deviceId: string) => Promise<void>;
  clearDevices: () => Promise<void>;

  // actor editing
  addActor: (kind: ActorKind) => Promise<void>;
  updateActor: (actorId: string, patch: Partial<Actor>) => Promise<void>;
  /** Create a TX/RX at the actor's position (mounted on top of its shape),
   *  attach it to the actor, and keep it following actor moves — this is how
   *  an actor (e.g. a UAV) becomes an RF endpoint for path simulation: rays
   *  terminate at antennas (devices), not at scatterer geometry. With
   *  `existingId`, that device moves onto the actor instead (one save, no
   *  new device); a routed receiver is refused with a notice. */
  attachDeviceToActor: (actorId: string, kind: "tx" | "rx", existingId?: string) => Promise<void>;
  /** Waypoint highlighted from the Inspector's trajectory list (a click on a
   *  row); the viewer renders that point emphasized. */
  highlightedWaypoint: { actorId: string; index: number } | null;
  setHighlightedWaypoint: (hw: { actorId: string; index: number } | null) => void;
  /** Clone an actor (shape/material/trajectory/orientation) with a fresh id
   *  and a small position offset; the copy becomes the selection. */
  duplicateActor: (actorId: string) => Promise<void>;
  deleteActor: (actorId: string) => Promise<void>;
  selectActor: (actorId: string) => void;

  // viewer filters
  setPathTypeFilter: (f: PathType | "all") => void;
  toggleLinkDevice: (id: string) => void;
  setHiddenLinkDevices: (ids: string[]) => void;
  toggleMaterialFilter: (id: string) => void;
  setMaterialFilter: (ids: string[]) => void;
  togglePrimVisibility: (primId: string) => void;
  setStrongestN: (n: number) => void;
  setMinPowerDbm: (p: number | null) => void;
  setColorBy: (c: ColorBy) => void;
  setLineWidthByPower: (on: boolean) => void;

  // trajectory
  simulateTrajectory: (params: {
    start_m?: Vec3;
    end_m?: Vec3;
    num_points: number;
    dt_s: number;
    ue_id?: string | null;
    follow_terrain?: boolean;
    follow_height_m?: number;
    /** Multi-UE routes; when set the start/end/ue_id fields are ignored. */
    routes?: UERoute[];
    /** Also solve every un-routed RX at its fixed position each step, so
     *  fixed and moving UEs share one per-frame link table. */
    include_static_rx?: boolean;
    /** Serving cell for the per-sample link budget (null = first TX). */
    serving_tx_id?: string | null;
    /** Enable per-step A3 serving-TX re-selection (handover events + per-TX
     *  RSS series land in the result metadata). */
    handover?: HandoverConfig | null;
  }) => Promise<void>;
  /** Drop the loaded trajectory result (overlay clears immediately). */
  removeTrajectory: () => void;
  /** Per-UE frame overrides for multi-UE playback (individual scrub bars).
   *  Missing key = follow the master trajFrame; master controls reset these. */
  trajUeFrames: Record<string, number>;
  setTrajUeFrame: (ueId: string, frame: number) => void;
  setTrajFrame: (frame: number) => void;
  setTrajPlaying: (playing: boolean) => void;
  setTrajSpeed: (speed: number) => void;
  setTrajLoop: (loop: boolean) => void;

  // scenario playback
  simulateScenario: (params: {
    num_frames: number;
    dt_s: number;
    include_paths: boolean;
    trajectory_result_id?: string | null;
    /** Sensing over time; null/absent = comm-only scenario. */
    sensing?: SensingTrackOptions | null;
  }) => Promise<void>;
  /** Rerun the fusion + tracker of the loaded scenario (no solve) with
   *  these options on its own truth-free detections (planRetrack; POST
   *  .../retrack, #28). A given fusion overrides the source run's. */
  retrackScenario: (tracking: TrackingOptions, fusion?: FusionOptions | null) => Promise<void>;
  setScenarioFrame: (frame: number) => void;
  setScenarioPlaying: (playing: boolean) => void;
  setScenarioSpeed: (speed: number) => void;
  setScenarioLoop: (loop: boolean) => void;

  // channel analysis
  analyzeChannel: (
    txId: string,
    rxId: string,
    numCfrPoints?: number,
    scsKhz?: number,
    /** persist: store the run (kind "channel") so it survives reload; manual
     *  analyses pass true, auto-reruns leave it off. */
    opts?: { persist?: boolean },
  ) => Promise<void>;
  clearChannel: () => void;
  /** Snapshot the CURRENT paths + channel results as baseline "A". No-op with
   *  a notice when neither exists yet. Re-pinning overwrites A. */
  pinAbBaseline: () => void;
  /** Drop the pinned baseline (the delta table hides). */
  clearAbBaseline: () => void;

  // live sync + AI screenshot groundwork
  setLiveMode: (on: boolean) => void;
  setSendScreenshot: (on: boolean) => void;
  setSendTextureCrops: (on: boolean) => void;
  setAiProvider: (name: string | null) => void;
  /** Force a specific model within the chosen provider (null = provider default). */
  setAiModel: (id: string | null) => void;
  /** Fetch GET /ai/models into aiModels (best-effort; leaves [] on failure). */
  loadAiModels: (projectId: string) => Promise<void>;
  /** Fetch GET /settings/ai into aiSettings (best-effort; null on failure). */
  loadAiSettings: () => Promise<void>;
  /** PUT /settings/ai, then re-pull provider status + models so the header
   *  chip and the model picker reflect the new endpoints immediately.
   *  Returns false when the save failed (error banner already set). */
  saveAiSettings: (next: AISettingsUpdate) => Promise<boolean>;
  /** Viewer3D registers a canvas snapshot fn here; store calls it on demand. */
  registerViewportCapture: (fn: (() => string | null) | null) => void;
  captureViewport: () => string | null;
  /** Multi-view variant: 4 azimuth views around the scene center (paper #3).
   *  Viewer3D registers it; the store calls it when sendScreenshot is on. */
  registerMultiViewCapture: (fn: (() => string[]) | null) => void;
  captureMultiView: () => string[];
  /** SEAM-Agent: capture 6 RGB + triangle-id views of one prim's mesh (by mesh
   *  name). Registered from inside the r3f world by Viewer3D; returns [] when a
   *  mesh with that name is not in the live scene. */
  registerAgentCapture: (fn: ((meshName: string) => AgentView[]) | null) => void;
  captureAgentViews: (meshName: string) => AgentView[];
  /** Viewer3D registers a downward surface probe: highest walkable scene
   *  surface at (x, y) with z <= belowZ (device AGL readouts). null = no
   *  surface there / viewer not mounted. */
  registerSurfaceProbe: (
    fn: ((x: number, y: number, belowZ?: number) => number | null) | null,
  ) => void;
  surfaceZAt: (x: number, y: number, belowZ?: number) => number | null;

  dismissError: () => void;
  dismissNotice: () => void;
  dismissUndoOffer: () => void;
  /** Surface a transient toast (the top status line). For components that do
   *  their own api calls and want the shared notice affordance. */
  notify: (message: string) => void;
  /** Surface an error in the shared error banner. */
  notifyError: (message: string) => void;
  /** Run a component-owned request under the shared busy flag, so every solve
   *  button, the project switcher and auto-update wait for it (the backend
   *  serializes solves per project too). Errors are rethrown for the caller
   *  to show inline; the shared banner is untouched. */
  withBusy: <T>(label: string, fn: () => Promise<T>) => Promise<T>;
}

/**
 * First-run checklist latch: steps that store state shows as done (a
 * selection, a paths / radio-map / channel result) are latched into
 * firstRun.done after every state change, so they stay ticked after the state
 * goes away. It wraps `set` (the actions' and `useAppStore.setState`) instead
 * of subscribing: a set() inside a zustand listener would re-notify every
 * later listener in the middle of the outer notification, so an (s, prev)
 * subscriber would see the latch before the change that caused it, and the
 * latch twice. Here every listener gets the change, then the latch, once each.
 *
 * Results loaded from disk (openProject, also at first load, and Run history
 * Load) are marked with `restoredResult` and tick nothing: only a solve that
 * finishes in this browser ticks paths, radio and channel.
 */
const restoredResults = new WeakSet<object>();

/** Marks a result loaded from disk, so the checklist latch ignores it. */
function restoredResult<T extends object>(result: T): T {
  restoredResults.add(result);
  return result;
}

function firstRunLatch(config: StateCreator<AppState>): StateCreator<AppState> {
  return (set, get, api) => {
    const latch = () => {
      const s = get();
      // `set` may run while the creator builds the state (no actions yet).
      if (!s?.firstRun || s.firstRun.done.length >= FIRST_RUN_STEP_IDS.length) return;
      // noteFirstRun ignores a step already done, so this stops after one round.
      for (const id of liveTicks(s, (r) => restoredResults.has(r))) get().noteFirstRun(id);
    };
    const setThenLatch: typeof set = (...args: Parameters<typeof set>) => {
      set(...args);
      latch();
    };
    api.setState = setThenLatch;
    return config(setThenLatch, get, api);
  };
}

export const useAppStore = create<AppState>()(firstRunLatch((set, get) => {
  /** Run an async action with busy/error bookkeeping. Returns undefined on failure. */
  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    // An unread error must survive unrelated actions (audit: starting any
    // action silently wiped the previous failure before the user saw it).
    // Errors clear only via explicit dismiss or replacement by a newer one;
    // stale success notices do get cleared.
    set({ busy: label, notice: null });
    try {
      return await fn();
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return undefined;
    } finally {
      set({ busy: null });
    }
  }

  /** Re-run validation after scene mutations, but only if the panel already has a report. */
  async function revalidateIfOpen(): Promise<void> {
    const { projectId, validation } = get();
    if (!projectId || validation === null) return;
    try {
      set({ validation: await api.validateScene(projectId) });
    } catch {
      // validation refresh is best-effort; the explicit button surfaces errors
    }
  }

  /** Defensive: older/deployed backends may omit `actors` (and, in principle,
   *  devices/prims) or send `environment: null` from GET/PUT scene even though
   *  the pinned type marks them present. Coalesce the list fields to [] and a
   *  null environment to "auto" so every consumer can safely map over them and
   *  resolveEnvironment never yields undefined. Idempotent and cheap. */
  function normalizeScene(scene: Scene): Scene {
    const env = (scene.environment ?? "auto") as Environment;
    if (scene.actors && scene.devices && scene.prims && scene.environment) return scene;
    return {
      ...scene,
      environment: env,
      prims: scene.prims ?? [],
      devices: scene.devices ?? [],
      actors: scene.actors ?? [],
    };
  }

  /** Sync the Undo button's depth from the server's history ring. The old
   *  client-side counter was reset by any scene reload (split, agent
   *  segmentation), hiding the Undo button even though snapshots existed. */
  async function syncUndoDepth(pid: string): Promise<void> {
    try {
      const { depth, redo_depth } = await api.sceneHistoryDepth(pid);
      // Guard against a project switch racing the response.
      if (get().projectId !== pid) return;
      set({
        undoDepth: Math.min(depth, HISTORY_DEPTH_CAP),
        redoDepth: Math.min(redo_depth ?? 0, HISTORY_DEPTH_CAP),
      });
    } catch {
      // Best-effort: leave the current counter if the probe fails.
    }
  }

  async function refetchSceneInner(resultRefsOnly = false): Promise<void> {
    const pid = get().projectId;
    if (!pid) return;
    // A scene save still in flight answers first, so the revision compared
    // below is the one the client really holds.
    if (resultRefsOnly) await pendingSceneSaves;
    const [scene] = await Promise.all([api.getScene(pid), syncUndoDepth(pid)]);
    if (get().projectId !== pid) return;
    // After a solve, keep the local scene only when the solve's own ref write
    // is the sole change on the server (utils/sceneRefresh.ts).
    const next = resultRefsOnly ? sceneAfterSolve(get().scene, scene) : scene;
    set({ scene: next === scene ? normalizeScene(scene) : next });
  }

  type MotionResult = TrajectoryResultSet | ScenarioResultSet;
  const pendingFrameRays = new WeakMap<MotionResult, Promise<MotionResult | undefined>>();
  let playRequest = 0;

  async function playMotion(source: MotionResult["kind"], playing: boolean): Promise<void> {
    const ticket = ++playRequest;
    const state = get();
    const result = state[source];
    const pid = state.projectId;
    const playKey = source === "scenario" ? "scenarioPlaying" : "trajPlaying";
    const visibleKey = source === "scenario" ? "showScenario" : "showTrajectoryRays";
    if (!playing || !result || !pid) {
      set({ [playKey]: false });
      return;
    }
    set(motionLayers(source));
    const rows = result.kind === "scenario" ? result.frames : result.samples;
    if (!state.showPaths || rows.every((row) => Array.isArray(row.paths))) {
      set({ [playKey]: true });
      return;
    }

    // Older runs may have saved positions and metrics only. Share the trace
    // between play requests, and retain the geometry for subsequent replays.
    set({ [playKey]: false });
    let pending = pendingFrameRays.get(result);
    if (!pending) {
      pending = run("Tracing paths for saved positions…", async () => {
        const data = await api.frameRays(pid, source, result.result_id, frameRaysRequest(state.pathsConfig));
        if (data.paths.length !== rows.length) throw new Error("Playback path frame count changed.");
        const warnings = [...new Set([...(result.warnings ?? []), ...(data.warnings ?? [])])];
        const attachPaths = <T,>(row: T, index: number) => ({ ...row, paths: data.paths[index] });
        return result.kind === "scenario"
          ? { ...result, frames: result.frames.map(attachPaths), warnings }
          : { ...result, samples: result.samples.map(attachPaths), warnings };
      });
      pendingFrameRays.set(result, pending);
    }
    const hydrated = await pending;
    pendingFrameRays.delete(result);
    const current = get();
    if (!hydrated || current.projectId !== pid ||
        (current[source] !== result && current[source] !== hydrated)) return;
    const resume = current[visibleKey] && ticket === playRequest;
    set({
      ...(hydrated.kind === "scenario" ? { scenario: hydrated } : { trajectory: hydrated }),
      ...(resume && { [playKey]: true }),
    });
  }

  /** Beamforming is only valid for the current geometry/materials; any scene
   *  edit invalidates it (guide item 5). */
  function invalidateBeamforming(): void {
    if (get().beamforming !== null) set({ beamforming: null });
  }

  // --- auto-update: debounced, non-overlapping recompute per target ---
  const autoTimers: Partial<Record<AutoTarget, ReturnType<typeof setTimeout>>> = {};
  let explicitAutoPaths: boolean | null = null;
  try {
    const saved = localStorage.getItem(AUTO_PATHS_KEY);
    if (saved === "true" || saved === "false") explicitAutoPaths = saved === "true";
  } catch { /* Storage is optional in embedded/private sessions. */ }
  let pendingPathPreview: Promise<void> | null = null;
  let pendingLivePoses: ScenePositions | null = null;
  let visualPoseEpoch: number | null = null;
  let pathProjectGeneration = 0;

  function finishLivePosesWithoutRays(): void {
    if (!pendingLivePoses) return;
    const current = get().scene;
    const scene = current && mergePoses(current, pendingLivePoses);
    pendingLivePoses = null;
    set({ ...(scene && { scene }), pathResults: null, visualPosePaths: null, selectedPathId: null });
  }
  // The last channel analysis the user ran; auto-update re-runs this pair.
  let lastChannelArgs: {
    txId: string;
    rxId: string;
    numCfrPoints?: number;
    scsKhz?: number;
  } | null = null;

  function autoEnabled(target: AutoTarget): boolean {
    switch (target) {
      case "paths": {
        const devices = get().scene?.devices ?? [];
        return get().autoPaths && devices.some((d) => d.kind === "tx") && devices.some((d) => d.kind === "rx");
      }
      case "radioMap":
        return get().autoRadioMap;
      case "beamforming":
        return get().autoBeamforming;
      case "channel":
        return get().autoChannel && lastChannelArgs !== null;
    }
  }

  // True while a debounced auto-recompute is running: those refresh result
  // DATA but must never yank the user into Results mode mid-edit (audit B1).
  let autoInFlight = false;

  function autoRun(target: AutoTarget): void {
    if (target === "paths") {
      void get().simulatePaths(true);
      return;
    }
    const done = () => {
      autoInFlight = false;
    };
    autoInFlight = true;
    switch (target) {
      case "radioMap":
        void get().simulateRadioMap(true).finally(done);
        return;
      case "beamforming":
        void get().runBeamforming().finally(done);
        return;
      case "channel": {
        const a = lastChannelArgs;
        if (a) {
          void get().analyzeChannel(a.txId, a.rxId, a.numCfrPoints, a.scsKhz).finally(done);
        } else {
          done();
        }
        return;
      }
    }
  }

  /** Stamp a result kind as computed at the current scene epoch. */
  function stampResult(
    kind:
      | "paths"
      | "channel"
      | "trajectory"
      | "beamforming"
      | "mesh_radio_map"
      | "radio_map"
      | "scenario"
      | "sensing"
      | "isac"
      | "sensing_coverage",
  ): void {
    set({ resultEpochs: { ...get().resultEpochs, [kind]: get().sceneEpoch } });
  }

  /** Tab patch of a user-started solve of `kind`: the
   *  result's tab unless the user is on All or Data or the level has no such
   *  tab. Persists a changed tab; an unchanged one is not written. */
  function tabPatch(kind: ResultKindForTab): { resultsTab?: ResultsTab } {
    const current = get().resultsTab;
    const next = tabAfterSolve(kind, current, get().uiLevel);
    if (next === current) return {};
    saveResultsTab(next);
    return { resultsTab: next };
  }

  /** Mode patch for result-producing actions: user-initiated runs jump to
   *  Results (and, given the result kind, to its tab); auto reruns leave the
   *  current mode and tab alone. Run history Load passes no kind: loading a
   *  stored result keeps the tab. */
  function resultsMode(kind?: ResultKindForTab): { mode?: Mode; resultsTab?: ResultsTab } {
    if (autoInFlight) return {};
    return kind ? { mode: "results", ...tabPatch(kind) } : { mode: "results" };
  }

  function scheduleAuto(target: AutoTarget): void {
    if (!autoEnabled(target)) return;
    const project = get().projectId;
    const pending = autoTimers[target];
    if (pending) clearTimeout(pending);
    autoTimers[target] = setTimeout(() => {
      delete autoTimers[target];
      if (project !== get().projectId || !autoEnabled(target)) return;
      // Never overlap: if an action is mid-flight, re-arm the timer so the
      // recompute lands once the app is idle rather than being dropped. The
      // shared busy gate also serializes the targets against each other.
      if (get().busy !== null || (target === "paths" && pendingPathPreview)) {
        scheduleAuto(target);
        return;
      }
      autoRun(target);
    }, AUTO_DEBOUNCE_MS);
  }

  function setLastChannelArgs(args: typeof lastChannelArgs): void {
    lastChannelArgs = args;
  }

  /** After any scene change (device/actor/material edit, or a live-sync move):
   *  invalidate beamforming (stale for the new geometry), keep the
   *  auto-inferred environment fresh (device spread may have changed), and
   *  fire every auto recompute that is enabled. */
  function afterSceneEdit(moved = false, fromLive = false): void {
    const current = get();
    const epoch = current.sceneEpoch + 1;
    const previewMotion = moved && autoEnabled("paths");
    if (moved && !fromLive) pendingLivePoses = null;
    if (previewMotion) visualPoseEpoch = epoch;
    // Keep the last completed live pose and rays together until both are ready.
    const keepFrame = fromLive && current.pathResults && current.pathResults === current.visualPosePaths;
    set({
      sceneEpoch: epoch,
      // A route preview shows the scene before the edit.
      routePreview: null,
      ...(previewMotion && motionLayers("static")),
      ...(previewMotion && !keepFrame && { pathResults: null, visualPosePaths: null, selectedPathId: null }),
    });
    invalidateBeamforming();
    refreshResolvedEnv();
    if (moved || explicitAutoPaths || pendingPathPreview || autoTimers.paths) scheduleAuto("paths");
    scheduleAuto("radioMap");
    scheduleAuto("beamforming");
    scheduleAuto("channel");
  }

  /** Persist a scene, then sync the Undo / Redo depths. The backend records
   *  an undo step (and clears redo) only when the authored content changed,
   *  so the optimistic +1 / redo 0 is corrected by the server's numbers. */
  async function putSceneTracked(pid: string, next: Scene): Promise<Scene> {
    const request = api.putScene(pid, next);
    // An undo / redo waits for every scene save already sent (historyStep).
    pendingSceneSaves = Promise.all([pendingSceneSaves, request.catch(() => undefined)]);
    const saved = await request;
    set({
      undoDepth: Math.min(get().undoDepth + 1, HISTORY_DEPTH_CAP),
      redoDepth: 0,
      undoOffer: null,
    });
    void syncUndoDepth(pid);
    return saved;
  }

  /** Apply one undo / redo response: new scene, depths, the summary notice,
   *  and drop a device / actor selection the step removed. */
  function applyHistoryStep(direction: HistoryDirection, step: SceneHistoryStep): void {
    const scene = normalizeScene(step.scene);
    const { selectedDeviceId, selectedActorId } = get();
    // PR #4 motion state of the replaced scene (utils/motionLayers.ts).
    const motion = historyStepMotion(step.change);
    const epoch = get().sceneEpoch + 1;
    pendingLivePoses = null;
    set({
      ...motion.patch,
      scene,
      undoDepth: Math.min(step.undo_depth, HISTORY_DEPTH_CAP),
      redoDepth: Math.min(step.redo_depth, HISTORY_DEPTH_CAP),
      // A step is itself a scene change: stale result badges must show it.
      sceneEpoch: epoch,
      routePreview: null,
      notice: historyStepNotice(direction, step.change),
      undoOffer: null,
      ...(selectedDeviceId && !scene.devices.some((d) => d.id === selectedDeviceId)
        ? { selectedDeviceId: null }
        : {}),
      ...(selectedActorId && !scene.actors.some((a) => a.id === selectedActorId)
        ? { selectedActorId: null }
        : {}),
    });
    refreshResolvedEnv();
    invalidateBeamforming();
    // Auto update follows the restored poses (a no-op while it is off); its
    // rays show in the Visual tab too, as after a viewport move.
    visualPoseEpoch = motion.refreshPaths && autoEnabled("paths") ? epoch : null;
    if (motion.refreshPaths) scheduleAuto("paths");
  }

  /** After devices or actors were deleted: leave the motion views (they draw
   *  routed receivers and actors from the result, not from the scene) and
   *  drop pose rays, as the undo of the same change does (applyHistoryStep);
   *  Auto update then retraces the rays for the remaining devices. */
  function afterEntityRemoval(): void {
    // The Motion card's remembered ticks forget removed ids: a device or actor
    // added later under the same id starts ticked.
    forgetRemovedMotionRows(get().projectId, sceneEntityIds(get().scene));
    const motion = deletionMotion();
    set(motion.patch);
    afterSceneEdit();
    visualPoseEpoch = motion.refreshPaths && autoEnabled("paths") ? get().sceneEpoch : null;
    if (motion.refreshPaths) scheduleAuto("paths");
  }

  /** Shared body of undo() and redo(). */
  async function historyStep(direction: HistoryDirection): Promise<void> {
    const pid = get().projectId;
    if (!pid) return;
    // One step at a time: a second press (double click, another shortcut)
    // while a step is pending is ignored, so presses never race each other
    // and the client keeps the server's latest scene. A step asked for while
    // another action runs (an Auto solve) starts once that action is done.
    if (historyStepPending) return;
    historyStepPending = true;
    try {
      while (get().busy !== null) await untilIdle();
      await historyStepNow(pid, direction);
    } finally {
      historyStepPending = false;
    }
  }

  /** Resolves the next time no action holds the busy flag. */
  function untilIdle(): Promise<void> {
    return new Promise((resolve) => {
      const unsubscribe = useAppStore.subscribe((s) => {
        if (s.busy !== null) return;
        unsubscribe();
        resolve();
      });
    });
  }

  async function historyStepNow(pid: string, direction: HistoryDirection): Promise<void> {
    const depthKey = direction === "undo" ? "undoDepth" : "redoDepth";
    if (get()[depthKey] <= 0) {
      set({ notice: nothingLeftNotice(direction) });
      return;
    }
    await run(direction === "undo" ? "Undoing…" : "Redoing…", async () => {
      // A gizmo drop or a delete may still be saving: undo what it saved,
      // not the scene before it (and never get its PUT a 409 afterwards).
      await pendingSceneSaves;
      let step: SceneHistoryStep;
      try {
        step = await (direction === "undo" ? api.undoScene(pid) : api.redoScene(pid));
      } catch (err) {
        // Nothing left on the server (another tab walked it): a notice, and
        // the button disables honestly.
        if (err instanceof ApiError && err.status === 404) {
          set({
            ...(direction === "undo" ? { undoDepth: 0 } : { redoDepth: 0 }),
            notice: nothingLeftNotice(direction),
          });
          return;
        }
        throw err;
      }
      applyHistoryStep(direction, step);
      await revalidateIfOpen();
    });
  }

  /** Notice "Removed <id>" with an Undo button. */
  function noticeRemoved(id: string): void {
    const text = `Removed ${id}`;
    set({
      undoOffer: { text, label: "Undo", run: () => void get().undo() },
    });
  }

  /** One scene save of a device patch; utils/deviceRoute.withDevicePatch
   *  keeps the route invariant (a moved routed receiver takes its route
   *  along). A pose or route edit of a device a clock (scenario, playback,
   *  UE trajectory) is driving then shows the scene again, with a notice:
   *  the view would otherwise keep drawing the device at its old clock
   *  pose. Other edits (power, antenna) keep the view. */
  async function saveDevicePatch(
    deviceId: string,
    patch: Partial<Device>,
    label: string,
    notice: (cleared: ClearedPose) => string,
  ): Promise<void> {
    const state = get();
    const scene = state.scene;
    const prev = scene?.devices.find((d) => d.id === deviceId);
    if (!scene || !prev) return;
    const { device, cleared } = withDevicePatch(prev, patch);
    const devices = scene.devices.map((d) => (d.id === deviceId ? device : d));
    const owner = ownerFromState(state);
    const driven = owner.kind !== "preview" && drivenDeviceIds(owner, scene).has(deviceId);
    const moved = poseChanged(prev, patch);
    let saved = false;
    await run(label, async () => {
      await putSceneAndRefresh({ ...scene, devices });
      saved = true;
      set({ notice: notice(cleared) });
      afterSceneEdit(moved);
    });
    if (saved && driven && moved) {
      set({ ...motionLayers("static"), notice: backToSceneNotice(owner, deviceId) });
    }
  }

  async function putSceneAndRefresh(scene: Scene): Promise<void> {
    const pid = get().projectId;
    if (!pid) return;
    set({ scene: normalizeScene(await putSceneTracked(pid, scene)) });
    await revalidateIfOpen();
  }

  /** Recompute resolvedEnvironment from the current scene (cheap; call after
   *  scene loads or the environment changes). */
  function refreshResolvedEnv(): void {
    const scene = get().scene;
    if (!scene) return;
    set({ resolvedEnvironment: resolveEnvironment(scene.environment, scene) });
  }

  /** Apply an environment preset onto the two solver configs. Session-only:
   *  this patches pathsConfig/radioMapConfig in the store, it does NOT persist
   *  a project default (the user still Saves that explicitly). */
  function applyEnvPreset(environment: Environment): void {
    const scene = get().scene;
    const resolved: ResolvedEnvironment = resolveEnvironment(environment, scene);
    const preset = presetForEnvironment(environment, scene);
    const { pathsConfig, radioMapConfig } = get();
    set({
      pathsConfig: { ...pathsConfig, ...preset.paths },
      radioMapConfig: {
        ...radioMapConfig,
        ...preset.paths,
        max_depth: ENV_RADIOMAP_DEPTH[resolved],
        radio_map: { ...radioMapConfig.radio_map, ...preset.radioMap },
      },
    });
  }

  /** Next free zero-padded device id for a kind, e.g. tx_003 / rx_001. */
  function nextDeviceId(kind: "tx" | "rx"): string {
    const ids = new Set((get().scene?.devices ?? []).map((d) => d.id));
    for (let n = 1; n < 1000; n++) {
      const id = `${kind}_${String(n).padStart(3, "0")}`;
      if (!ids.has(id)) return id;
    }
    return `${kind}_${Date.now()}`;
  }

  /** Next free actor id for a kind: car_001 / human_001 / obj_001 (custom). */
  function nextActorId(kind: ActorKind): string {
    const prefix =
      kind === "car" ? "car" : kind === "human" ? "human" : kind === "uav" ? "uav" : "obj";
    const ids = new Set((get().scene?.actors ?? []).map((a) => a.id));
    for (let n = 1; n < 1000; n++) {
      const id = `${prefix}_${String(n).padStart(3, "0")}`;
      if (!ids.has(id)) return id;
    }
    return `${prefix}_${Date.now()}`;
  }

  /** Scene center from device + prim extents; a new actor drops here. */
  function sceneCenter(): Vec3 {
    const scene = get().scene;
    const pts: Vec3[] = [];
    for (const d of scene?.devices ?? []) pts.push(d.position);
    for (const p of scene?.prims ?? []) {
      if (p.type === "mesh_primitive") pts.push(p.transform.translation);
    }
    if (pts.length === 0) return [0, 0, 0];
    const c: Vec3 = [0, 0, 0];
    for (const p of pts) {
      c[0] += p[0];
      c[1] += p[1];
      c[2] += p[2];
    }
    // Actors sit on the ground plane (z = base contact), so drop z to 0.
    return [c[0] / pts.length, c[1] / pts.length, 0];
  }

  // Poll only the compact pose table. A stopped poll or outdated scene must
  // never overwrite newer authored positions or a switch to another project.
  let liveTimer: ReturnType<typeof setInterval> | null = null;
  let livePollGeneration = 0;

  function stopLivePoll(): void {
    livePollGeneration++;
    if (pendingLivePoses) {
      pendingLivePoses = null;
      clearTimeout(autoTimers.paths);
      delete autoTimers.paths;
    }
    if (liveTimer !== null) clearInterval(liveTimer);
    liveTimer = null;
  }

  function startLivePoll(): void {
    stopLivePoll();
    const generation = livePollGeneration;
    let pending = false;
    liveTimer = setInterval(async () => {
      const { projectId, liveMode, sceneEpoch, busy, gizmoDragging, autoPaths } = get();
      if (!projectId || !liveMode) {
        stopLivePoll();
        return;
      }
      if (pending || gizmoDragging || busy !== null || (autoPaths && (autoTimers.paths || pendingPathPreview))) return;
      pending = true;
      try {
        const poses = await api.scenePositions(projectId);
        const state = get();
        if (generation !== livePollGeneration || projectId !== state.projectId ||
            sceneEpoch !== state.sceneEpoch || state.gizmoDragging || state.busy !== null || !state.scene) return;
        const scene = mergePoses(state.scene, poses);
        if (!scene) return;
        if (autoEnabled("paths")) {
          pendingLivePoses = poses;
          afterSceneEdit(true, true);
        } else {
          set({ scene });
          afterSceneEdit(true);
        }
      } catch {
        // Leave the last completed frame visible and retry on the next tick.
      } finally {
        pending = false;
      }
    }, 2000);
  }

  // Viewport screenshot capture fn, registered by Viewer3D (VLM groundwork).
  let viewportCapture: (() => string | null) | null = null;
  // Multi-view capture fn (4 azimuth views), registered by Viewer3D.
  let multiViewCapture: (() => string[]) | null = null;
  // SEAM-Agent multi-view + tri-id capture fn, registered by Viewer3D.
  let agentCapture: ((meshName: string) => AgentView[]) | null = null;
  let surfaceProbe: ((x: number, y: number, belowZ?: number) => number | null) | null =
    null;
  // Cancelable handle for the active agent-trace poll loop (2.5s interval).
  let agentPollTimer: ReturnType<typeof setTimeout> | null = null;
  // Periodic radio-map refresh timer (dynamic scenes / live sensing feeds).
  let rmIntervalTimer: ReturnType<typeof setInterval> | null = null;
  // AI provider status refresh: the header chip must notice a local LLM
  // (LM Studio / Ollama) starting or stopping AFTER the project was opened.
  // 45s rides the server-side 30s probe cache, so offline machines pay at
  // most one ~3s probe per cycle server-side and nothing in the UI blocks.
  let aiStatusTimer: ReturnType<typeof setInterval> | null = null;
  // /ai/status and /health replies resolve out of order: a cold ~6 s provider
  // probe can land after saveAiSettings' fresh refetch and revert the chip.
  // Each request takes a ticket; a reply older than the last applied is dropped.
  const replyOrder = () => {
    let issued = 0;
    let applied = 0;
    return () => {
      const seq = ++issued;
      return () => {
        if (seq < applied) return false;
        applied = seq;
        return true;
      };
    };
  };
  const aiStatusTicket = replyOrder();
  const healthTicket = replyOrder();

  function stopAgentPoll(): void {
    if (agentPollTimer) {
      clearTimeout(agentPollTimer);
      agentPollTimer = null;
    }
  }

  // --- live-event WebSocket: server pushes sim/compile start/finish notices ---
  // Entirely best-effort: the endpoint lands this wave on the backend; every
  // failure path (unsupported protocol, connect error, malformed frame) is
  // swallowed so its absence is silent and never crashes the app.
  let eventSocket: WebSocket | null = null;
  let eventReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  // Project the socket is bound to; a reconnect targets this same id and a
  // stale reconnect for a switched-away project is dropped.
  let eventSocketProject: string | null = null;

  function closeEventSocket(): void {
    eventSocketProject = null;
    if (eventReconnectTimer) {
      clearTimeout(eventReconnectTimer);
      eventReconnectTimer = null;
    }
    if (eventSocket) {
      try {
        // Drop handlers first so onclose/onerror don't fire during teardown.
        eventSocket.onopen = null;
        eventSocket.onmessage = null;
        eventSocket.onerror = null;
        eventSocket.onclose = null;
        eventSocket.close();
      } catch {
        // already closing/closed
      }
      eventSocket = null;
    }
  }

  function connectEventSocket(projectId: string): void {
    closeEventSocket();
    eventSocketProject = projectId;
    if (typeof WebSocket === "undefined") return;
    let url: string;
    try {
      // Derive from the API client base ("/api") against the current origin so
      // the same dev-proxy / reverse-proxy host serves the socket.
      const base = new URL("/api", window.location.href);
      base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
      url = `${base.origin}/ws/projects/${encodeURIComponent(projectId)}/events`;
    } catch {
      return;
    }
    let sock: WebSocket;
    try {
      sock = new WebSocket(url);
    } catch {
      return; // construction can throw on a malformed URL / blocked scheme
    }
    eventSocket = sock;
    sock.onerror = () => {
      // Absence of the endpoint is expected while the backend side lands;
      // stay silent rather than surfacing a connection error to the user.
    };
    sock.onclose = () => {
      // Auto-reconnect: a dropped socket (backend restart, dev HMR, idle
      // timeout) used to silently stop delivering "finished" pushes forever.
      // Only reconnect if this is still the live socket for the open project;
      // a single 2s backoff avoids a tight loop when the endpoint is absent.
      if (eventSocket !== sock) return;
      eventSocket = null;
      if (eventSocketProject !== projectId || get().projectId !== projectId) return;
      if (eventReconnectTimer) clearTimeout(eventReconnectTimer);
      eventReconnectTimer = setTimeout(() => {
        eventReconnectTimer = null;
        if (eventSocketProject === projectId && get().projectId === projectId) {
          connectEventSocket(projectId);
        }
      }, 2000);
    };
    sock.onmessage = (ev) => {
      // A stale socket from a prior project must not post into the new one.
      if (eventSocket !== sock || get().projectId !== projectId) return;
      let msg: { type?: unknown; [k: string]: unknown };
      try {
        const parsed: unknown = JSON.parse(String(ev.data));
        if (parsed === null || typeof parsed !== "object") return;
        msg = parsed as { type?: unknown };
      } catch {
        return; // malformed frame: ignore
      }
      const type = typeof msg.type === "string" ? msg.type : "";
      if (type === "simulation_finished") {
        const backend = typeof msg.backend === "string" ? ` (${msg.backend})` : "";
        // Exports run under the solve guard so the progress card works, but
        // their own action posts a far more useful notice (paths + link
        // count) — a generic "Simulation finished" would race and clobber it.
        const isExport = msg.kind === "channel_npz_export";
        set({
          solveProgress: null,
          ...(isExport ? {} : { notice: `Simulation finished${backend}` }),
        });
      } else if (type === "compile_finished") {
        set({ notice: "Compile finished" });
      } else if (type === "simulation_progress") {
        // Long-loop solves (dataset/trajectory/mesh/scenario) report done/total
        // so the UI can show a progress bar + a Cancel button (POST cancel).
        const kind = typeof msg.kind === "string" ? msg.kind : "solve";
        const done = typeof msg.done === "number" ? msg.done : 0;
        const total = typeof msg.total === "number" ? msg.total : 0;
        // Keep the original start stamp across progress ticks (a progress
        // frame may also arrive without a preceding started event).
        const startedAt = get().solveProgress?.startedAt ?? Date.now();
        set({ solveProgress: { kind, done, total, startedAt } });
      } else if (type === "simulation_started") {
        const kind = typeof msg.kind === "string" ? msg.kind : "solve";
        set({ solveProgress: { kind, done: 0, total: 0, startedAt: Date.now() } });
      } else if (type === "simulation_failed") {
        // A cancelled or errored solve must clear the progress bar, otherwise
        // it sticks at the last reported fraction forever.
        set({ solveProgress: null });
      }
      // start events are intentionally quiet (the busy spinner already shows
      // in-app runs); only completions from the outside world raise a notice.
    };
  }

  return {
    projects: [],
    projectId: null,
    scene: null,
    resolvedEnvironment: "outdoor",
    materials: null,
    health: null,
    aiStatuses: [],
    engines: [],
    mode: "visual",
    selection: [],
    selectedDeviceId: null,
    selectedActorId: null,
    validation: null,
    compileResult: null,
    suggestions: null,
    decisions: {},
    pathResults: null,
    radioMap: null,
    meshRadioMap: null,
    beamforming: null,
    selectedPathId: null,
    showPaths: true,
    showRadioMap: true,
    showMeshRadioMap: true,
    showBeamforming: true,
    showTrajectoryRays: true,
    showScenario: false,

    pathsConfig: defaultSimConfig(),
    radioMapConfig: defaultSimConfig(),
    visualPosePaths: null,
    dragPathPreview: null,
    autoPaths: explicitAutoPaths ?? true,
    autoRadioMap: false,
    autoBeamforming: false,
    autoChannel: false,
    bfTxRows: 4,
    bfTxCols: 4,
    bfRxRows: 4,
    bfRxCols: 4,
    bfMode: "codebook_sweep",
    bfSweepStartDeg: -60,
    bfSweepStopDeg: 60,
    bfSweepStepDeg: 10,

    viewport: defaultViewportSettings(),

    pathTypeFilter: "all",
    hiddenLinkDevices: [],
    materialFilter: [],
    hiddenPrims: [],
    strongestN: 50,
    minPowerDbm: null,
    colorBy: "type",
    lineWidthByPower: false,

    trajectory: null,
    trajFrame: 0,
    trajUeFrames: {},
    trajPlaying: false,
    trajSpeed: 1,
    trajLoop: false,

    scenario: null,
    scenarioFrame: 0,
    scenarioPlaying: false,
    scenarioSpeed: 1,
    scenarioLoop: false,
    showScenarioSensing: true,

    sensors: null,
    playback: null,
    playbackFrame: 0,
    playbackPlaying: false,
    playbackSpeed: 6,
    playbackSegment: -1,
    showPlayback: false,
    showBeamLobe: true,

    sensing: null,
    showSensing: false,

    isac: null,
    showIsac: false,
    sensingCoverage: null,
    showSensingCoverage: false,
    coverageMetric: "best_snr_db",
    pdCurve: null,
    lastSensingDatasetExport: null,

    channelResult: null,
    abBaseline: null,

    sceneEpoch: 0,
    resultEpochs: {},

    pick: null,
    pickPoints: [],
    trajPreview: null,
    placeArm: null,
    gizmoDragging: false,
    sceneBounds: null,
    panelLayout: initialPanelLayout.layout,
    panelZ: initialPanelLayout.z,

    uiFresh: initialUiPrefs.fresh,
    uiLevel: initialUiPrefs.uiLevel,
    resultsTab: initialUiPrefs.resultsTab,
    revealed: {},
    firstRun: initialUiPrefs.firstRun,
    nextStepsFor: null,
    nextStepsWith: null,
    nextStepsClosed: null,

    liveMode: false,
    lastViewportShot: null,
    sendScreenshot: false,
    sendTextureCrops: false,
    aiProvider: null,
    aiModel: null,
    aiModels: [],
    aiModelsLoading: false,
    aiSettings: null,

    segPreview: null,
    segJobProgress: null,
    lastSegApply: null,
    glbEpoch: 0,

    agentJob: null,
    agentTrace: null,
    agentBatch: null,
    lastDecisionApply: null,
    radioMapIntervalSec: null,

    lastRfdataExport: null,
    lastChannelNpzExport: null,

    busy: null,
    error: null,
    notice: null,
    undoOffer: null,
    undoDepth: 0,
    redoDepth: 0,
    solveProgress: null,
    highlightedWaypoint: null,
    highlightedRouteWaypoint: null,
    routePreview: null,
    importOpen: false,

    init: async () => {
      // Health loads out-of-band: it probes the local AI providers, ~6 s while
      // LM Studio/Ollama are offline and the 30 s probe cache is cold. Awaiting
      // it kept the whole workspace on "Loading projects…" that long, so early
      // scene-tree/viewer clicks landed on nothing.
      const freshHealth = healthTicket();
      void api
        .health()
        .then((health) => {
          if (freshHealth()) set({ health });
        })
        .catch(() => undefined);
      const projects = await run("Loading projects…", async () => {
        const list = await api.listProjects();
        set({ projects: list });
        return list;
      });
      // Engine registry loads out-of-band: probing alternate venvs can take
      // tens of seconds (cold sionna.rt import) and must not block boot.
      void api
        .getEngines()
        .then((r) => set({ engines: r.engines }))
        .catch(() => set({ engines: [] }));
      if (projects && projects.length > 0) {
        // Reopen the project from last session if it still exists; otherwise
        // a fresh profile opens the Starter and an existing one falls back to
        // Sample Demo (the tutorial's starting point) over whatever user
        // project happens to sort first in projects/ (utils/projectPreference).
        let lastId: string | null = null;
        try {
          lastId = localStorage.getItem(LAST_PROJECT_KEY);
        } catch {
          // storage blocked (private mode): fall back to the default below
        }
        const preferred = preferredProjectId(projects, lastId, get().uiFresh);
        if (preferred) await get().openProject(preferred);
      }
    },

    openProject: async (projectId) => {
      pathProjectGeneration++;
      visualPoseEpoch = null;
      pendingLivePoses = null;
      clearTimeout(autoTimers.paths);
      delete autoTimers.paths;
      // A point picked against the old scene must never land in the new one.
      get().cancelPick();
      await run(`Opening ${projectId}…`, async () => {
        const [rawScene, materials] = await Promise.all([
          api.getScene(projectId),
          api.getMaterials(projectId),
        ]);
        const scene = normalizeScene(rawScene);
        // Seed both solver panels from the project's stored default config,
        // filling any missing (older-scene) fields with backend defaults.
        const stored = scene.simulation_configs[0];
        const seed = normalizeConfig(stored);
        // The environment split exists for a reason (owner directive): an
        // indoor project must OPEN with the indoor solver/grid defaults, not
        // only after the user re-picks the env dropdown. The preset overlays
        // just its env-signature fields; other stored values survive.
        const resolvedForOpen = resolveEnvironment(scene.environment, scene);
        const envPreset = presetForEnvironment(scene.environment, scene);
        const seeded = { ...seed, ...envPreset.paths };
        const seededRm = {
          ...seed,
          ...envPreset.paths,
          max_depth: ENV_RADIOMAP_DEPTH[resolvedForOpen],
          radio_map: { ...seed.radio_map, ...envPreset.radioMap },
        };
        set({
          projectId,
          scene,
          resolvedEnvironment: resolvedForOpen,
          materials,
          // Reset, then sync from the server-side history ring below: undo
          // works across sessions (snapshots live on disk), so the button must
          // reflect server truth — a client-only counter hid it after any
          // scene reload (split) or reopen while Ctrl+Z still worked.
          undoDepth: 0,
          redoDepth: 0,
          undoOffer: null,
          solveProgress: null,
          highlightedWaypoint: null,
          highlightedRouteWaypoint: null,
          routePreview: null,
          selection: [],
          selectedDeviceId: null,
          selectedActorId: null,
          validation: null,
          compileResult: null,
          suggestions: null,
          decisions: {},
          pathResults: null,
          radioMap: null,
          meshRadioMap: null,
          beamforming: null,
          selectedPathId: null,
          // Overlay visibility starts fresh per project.
          hiddenLinkDevices: [],
          materialFilter: [],
          // Show every prim the scene defines; hiding is the user's call via
          // the eye toggle (auto-hiding "helper" prims kept surprising users).
          hiddenPrims: [],
          showPaths: true,
          showRadioMap: true,
          showMeshRadioMap: true,
          showBeamforming: true,
          // OFF on open: a stored trajectory auto-loads below, and playback
          // engagement (rays toggle) carrying over would render its marker at
          // a long-gone position the moment the project appears. Every fresh
          // trajectory run turns it back on (latest computation wins).
          showTrajectoryRays: false,
          // A persisted scenario loads for playback ON DEMAND - it must not
          // take over the viewport just because the project has one stored.
          showScenario: false,
          pathsConfig: seeded,
          radioMapConfig: seededRm,
          visualPosePaths: null,
          dragPathPreview: null,
          autoPaths: explicitAutoPaths ?? true,
          autoRadioMap: false,
          autoBeamforming: false,
          autoChannel: false,
          // Trajectory playback state resets per project. The route PREVIEW
          // too: a stale preview from the last project would draw (and drape)
          // a line at the old project's coordinates.
          trajPreview: null,
          trajectory: null,
          trajFrame: 0,
          trajPlaying: false,
          trajLoop: false,
          // Scenario/channel state resets per project.
          scenario: null,
          scenarioFrame: 0,
          scenarioPlaying: false,
          scenarioLoop: false,
          channelResult: null,
          // Sensor manifest + playback pack belong to one project's frames
          // (refetched below when the new project carries sensor_data/).
          sensors: null,
          playback: null,
          playbackFrame: 0,
          playbackPlaying: false,
          playbackSegment: -1,
          showPlayback: false,
          // Sensing echoes belong to one project's targets (refetched below).
          sensing: null,
          showSensing: false,
          isac: null,
          showIsac: false,
          sensingCoverage: null,
          showSensingCoverage: false,
          // A pinned A/B baseline belongs to the previous project's scene.
          abBaseline: null,
          // The surfaced export paths belong to the previous project.
          lastRfdataExport: null,
          lastChannelNpzExport: null,
          lastSensingDatasetExport: null,
          // Live sync is opt-in and reset per project (stops any prior poll).
          liveMode: false,
          // AI model selection is per project: a model id valid for one
          // project's providers may not exist for the next, so reset to the
          // provider default and refetch the model list below.
          aiModel: null,
          aiModels: [],
          // Segmentation preview/undo state is per-project (a batch id and its
          // face mask belong to one project's mesh).
          segPreview: null,
          segJobProgress: null,
          lastSegApply: null,
          glbEpoch: 0,
          // SEAM-Agent job/trace/batch belong to one project's mesh; reset per
          // open (any in-flight poll is stopped just below).
          agentJob: null,
          agentTrace: null,
          agentBatch: null,
          lastDecisionApply: null,
          // Periodic map refresh is per-project; its timer is cleared below.
          radioMapIntervalSec: null,
          // Fresh epoch per project; persisted results are epoch-0 (fresh).
          sceneEpoch: 0,
          resultEpochs: {},
          // Pick state is per-scene; bounds refetch below.
          pick: null,
          pickPoints: [],
          sceneBounds: null,
          // Viewport lighting/helpers are per-project (localStorage-backed).
          // First open (nothing persisted): env/texture-aware defaults — the
          // same helper "Reset defaults" uses, so open and Reset agree.
          viewport: (() => {
            const vp = loadViewportSettings(projectId);
            if (!hasViewportSettings(projectId)) {
              const envDefaults = defaultViewportSettings(resolvedForOpen, {
                textured: scene.prims.some((p) => p.visual?.base_color_texture),
              });
              vp.sliceZ = envDefaults.sliceZ;
              vp.unlitTextures = envDefaults.unlitTextures;
            }
            return vp;
          })(),
        });
        // Scene bounds seed sane coordinate defaults (dataset region,
        // trajectory endpoints). 404 = no mesh/devices; leave null.
        void api
          .sceneBounds(projectId)
          .then((b) => {
            if (get().projectId === projectId) set({ sceneBounds: b });
          })
          .catch(() => undefined);
        // Undo / redo depth from the server-side history (guarded against a
        // project switch racing the response).
        void syncUndoDepth(projectId);
        // Switching projects must stop a running live poll from the old one,
        // and the remembered channel-analysis pair belongs to the old scene.
        stopLivePoll();
        // A SEAM-Agent poll from the old project must not land in the new one.
        stopAgentPoll();
        // Same for the periodic radio-map refresh timer.
        if (rmIntervalTimer) {
          clearInterval(rmIntervalTimer);
          rmIntervalTimer = null;
        }
        setLastChannelArgs(null);
        // Provider statuses: prefer the dedicated endpoint, fall back to health.
        // Out-of-band for the same cold-probe reason as health in init(): held
        // inside run() it kept busy set, disabling every inspector control.
        const freshStatus = aiStatusTicket();
        void api
          .aiStatus(projectId)
          .then((statuses) => {
            if (get().projectId === projectId && freshStatus()) set({ aiStatuses: statuses });
          })
          .catch(() => {
            if (get().projectId === projectId && freshStatus()) {
              set({ aiStatuses: get().health?.ai_providers ?? [] });
            }
          });
        // Keep them fresh so the header chip reflects a local LLM starting or
        // stopping mid-session (silent refresh; failures keep the last list).
        if (aiStatusTimer) clearInterval(aiStatusTimer);
        aiStatusTimer = setInterval(() => {
          const pid = get().projectId;
          if (!pid) return;
          const fresh = aiStatusTicket();
          api
            .aiStatus(pid)
            .then((statuses) => {
              if (get().projectId === pid && fresh()) set({ aiStatuses: statuses });
            })
            .catch(() => undefined);
        }, 45_000);
        // Latest stored results, fetched only for kinds the scene references
        // (each GET of an absent kind is a 404 in the console); the per-kind
        // state was reset above, so nothing leaks from the previous project.
        const has = (kind: ResultSetRef["kind"]) => scene.result_sets.some((r) => r.kind === kind);
        if (has("paths")) {
          try {
            set({ pathResults: restoredResult(await api.getPathResults(projectId)) });
          } catch (err) {
            if (!(err instanceof ApiError && (err.status === 404 || err.status === 501))) throw err;
          }
        }
        if (has("radio_map")) {
          try {
            set({ radioMap: restoredResult(await api.getRadioMap(projectId)) });
          } catch {
            // radio maps are a nice-to-have; ignore silently
          }
        }
        // Latest stored trajectory (404-tolerant, guide item 4).
        if (has("trajectory")) {
          try {
            set({ trajectory: await api.getTrajectory(projectId), trajFrame: 0, trajUeFrames: {} });
          } catch {
            // result file missing; ignore silently
          }
        }
        // Latest stored scenario (404-tolerant: endpoint may 404/501 or be absent).
        if (has("scenario")) {
          try {
            set({ scenario: await api.getScenario(projectId), scenarioFrame: 0 });
          } catch {
            // result file missing; ignore silently
          }
        }
        // Latest persisted channel analysis, so the Metrics dashboard opens
        // with what the user last analyzed instead of empty.
        if (has("channel")) {
          try {
            set({ channelResult: restoredResult(await api.getChannelResult(projectId)) });
          } catch {
            // result file missing; ignore silently
          }
        }
      });
      const opened = get().projectId === projectId ? get().scene : null;
      const stored = (kind: ResultSetRef["kind"]) =>
        opened?.result_sets.some((r) => r.kind === kind) ?? false;
      // Sensor manifest + latest playback pack (both 404-tolerant; the
      // playback panel only appears when the project carries sensor_data/,
      // which only /sensors can tell).
      void get().loadSensors();
      if (stored("playback")) void get().loadPlayback();
      // Latest stored sensing result: data only, the overlay stays OFF.
      if (stored("sensing")) void get().loadSensing();
      // Same for the ISAC trade-off and the sensing coverage map.
      if (stored("isac")) void get().loadIsac();
      if (stored("sensing_coverage")) void get().loadSensingCoverage();
      // Latest stored mesh radio map + live-event socket: both out-of-band and
      // fully best-effort so a missing endpoint never blocks project open.
      if (stored("mesh_radio_map")) void get().fetchLatestMeshRadioMap();
      connectEventSocket(projectId);
      // Remember the open project so the next session reopens it (only when the
      // open actually succeeded — run() leaves projectId unchanged on failure).
      if (get().projectId === projectId) {
        try {
          localStorage.setItem(LAST_PROJECT_KEY, projectId);
        } catch {
          // storage blocked: last-project memory is a nicety, not required
        }
      }
    },

    deleteCurrentProject: async () => {
      const pid = get().projectId;
      if (!pid) return;
      await run(`Deleting ${pid}…`, async () => {
        await api.deleteProject(pid);
        // Tearing down the deleted project cleanly: stop its live poll/event
        // socket before we swap in (or clear) the project so a stale socket
        // can't post into whatever opens next.
        stopLivePoll();
        stopAgentPoll();
        closeEventSocket();
        // Reload the list, then open the first survivor. openProject resets the
        // full per-project view state, so no manual scene/result cleanup here.
        const list = await api.listProjects();
        set({ projects: list });
        const next = list.find((p) => p.project_id !== pid) ?? list[0] ?? null;
        if (next) {
          await get().openProject(next.project_id);
          set({ notice: `Deleted project ${pid}` });
        } else {
          // No projects left: fall back to the empty state (mirror the fields
          // openProject would otherwise have refreshed).
          set({
            projectId: null,
            scene: null,
            materials: null,
            selection: [],
            selectedDeviceId: null,
            selectedActorId: null,
            pathResults: null,
            radioMap: null,
            meshRadioMap: null,
            beamforming: null,
            trajectory: null,
            scenario: null,
            channelResult: null,
            abBaseline: null,
            sceneBounds: null,
            agentJob: null,
            agentTrace: null,
            agentBatch: null,
            lastDecisionApply: null,
            aiStatuses: [],
            notice: `Deleted project ${pid} (no projects remaining)`,
          });
          // No project left: stop the AI-status re-poll and drop the snapshot
          // so the header chip doesn't keep showing a stale provider.
          if (aiStatusTimer) {
            clearInterval(aiStatusTimer);
            aiStatusTimer = null;
          }
        }
      });
    },

    renameCurrentProject: async (name) => {
      const pid = get().projectId;
      const trimmed = name.trim();
      if (!pid || !trimmed) return;
      await run(`Renaming project…`, async () => {
        await api.renameProject(pid, { name: trimmed });
        // Refresh the switcher list so the new name shows immediately.
        const list = await api.listProjects();
        set({ projects: list, notice: `Renamed project to "${trimmed}"` });
      });
    },

    duplicateCurrentProject: async (name) => {
      const pid = get().projectId;
      if (!pid) return;
      await run(`Duplicating project…`, async () => {
        const copy = await api.duplicateProject(pid, name ? { name } : {});
        const list = await api.listProjects();
        set({ projects: list });
        // Open the fresh copy so the user lands in the what-if branch.
        await get().openProject(copy.project_id);
        set({ notice: `Duplicated project → ${copy.project_id}` });
      });
    },

    refetchScene: async () => {
      await run("Refreshing scene…", refetchSceneInner);
    },

    setMode: (mode) => {
      // A mode switch may unmount the panel that armed an in-flight pick;
      // cancel and SAY so - a silently vanished crosshair reads as a bug.
      const hadPick = get().pick;
      get().cancelPick();
      // The device / actor selection stays: the viewport highlight, the
      // scene tree row and the POV inset show it in every tab, and the
      // Delete key acts only in the authoring tabs (utils/sceneShortcuts).
      set({ mode, ...(hadPick ? { notice: `Pick cancelled (${hadPick.label})` } : {}) });
    },

    setImportOpen: (open) => set({ importOpen: open }),

    // ---------------------------------------------------- viewport pick mode

    requestPick: (req) => {
      const prev = get().pick;
      if (prev) prev.onCancel?.();
      const id = ++pickCounter;
      // Arming a pick puts the viewport in a clean state: an active gizmo
      // would fight the capture-phase pick click for the same pointer.
      get().clearSelection();
      set({ pick: { ...req, id }, pickPoints: [] });
      return id;
    },

    addPickPoint: (p) => {
      const { pick, pickPoints } = get();
      if (!pick) return;
      const next = [...pickPoints, p];
      if (pick.count !== "multi" && next.length >= pick.count) {
        // Clear FIRST so the store is idle when the consumer's setState runs
        // (onComplete must not observe a still-active pick).
        set({ pick: null, pickPoints: [] });
        // Picked points are SURFACE hits (they match the crosshair on screen);
        // the height offset is applied here, at commit time.
        pick.onComplete(
          next
            .slice(0, pick.count)
            .map((pt): Vec3 => [pt[0], pt[1], pt[2] + pick.heightOffset]),
        );
      } else {
        set({ pickPoints: next });
      }
    },

    cancelPick: (id) => {
      const { pick } = get();
      if (!pick || (id !== undefined && pick.id !== id)) return;
      set({ pick: null, pickPoints: [] });
      pick.onCancel?.();
    },

    finishPick: () => {
      const { pick, pickPoints } = get();
      if (!pick) return;
      if (pick.count === "multi" && pickPoints.length >= (pick.minPoints ?? 2)) {
        set({ pick: null, pickPoints: [] });
        pick.onComplete(
          pickPoints.map((pt): Vec3 => [pt[0], pt[1], pt[2] + pick.heightOffset]),
        );
      } else {
        get().cancelPick();
      }
    },

    setTrajPreview: (seg) => set({ trajPreview: seg }),

    armPlacement: (kind) => {
      // Placement and pick both own viewport clicks; arming one cancels the other.
      if (kind) get().cancelPick();
      set({ placeArm: kind });
    },

    setGizmoDragging: (on) => {
      if (get().gizmoDragging !== on) set({ gizmoDragging: on });
    },

    // ------------------------------------------------------- dockable panels

    setPanelDock: (id, dock) => {
      const layout = { ...get().panelLayout };
      if (!layout[id]) return;
      layout[id] = { ...layout[id], dock };
      const panelZ = [...get().panelZ.filter((p) => p !== id), id];
      set({ panelLayout: layout, panelZ });
      savePanelLayout({ layout, z: panelZ });
      if (dock !== "right") return;
      // Docking right never hides the card (P6): select its home tab (unless
      // on All), in any mode, so it is on screen now or on the next visit; in
      // Basic the classic motion cards are revealed too (their line lives in
      // the Motion card).
      const { resultsTab, uiLevel, revealed } = get();
      const tab = tabForDockedCard(id, resultsTab, uiLevel);
      if (tab !== resultsTab) get().setResultsTab(tab);
      if (uiLevel === "basic" && (id === "trajectory" || id === "scenario") && !revealed["motion:classic"]) {
        get().toggleReveal("motion:classic");
      }
    },

    setPanelFloatRect: (id, rect) => {
      const layout = { ...get().panelLayout };
      if (!layout[id]) return;
      layout[id] = { ...layout[id], float: clampRect(rect) };
      set({ panelLayout: layout });
      savePanelLayout({ layout, z: get().panelZ });
    },

    setPanelCollapsed: (id, collapsed) => {
      const current = get().panelLayout[id];
      if (!current || current.collapsed === collapsed) return;
      const layout = { ...get().panelLayout, [id]: { ...current, collapsed } };
      set({ panelLayout: layout });
      savePanelLayout({ layout, z: get().panelZ });
    },

    raisePanel: (id) => {
      const z = get().panelZ;
      if (z[z.length - 1] === id) return;
      const panelZ = [...z.filter((p) => p !== id), id];
      set({ panelZ });
      savePanelLayout({ layout: get().panelLayout, z: panelZ });
    },

    resetPanelLayout: () => {
      const fresh = clearPanelLayout();
      set({ panelLayout: fresh.layout, panelZ: fresh.z });
      // A reset docks every card right, so like setPanelDock it must not hide
      // them all behind a tab (P6): select the home tab of Metrics, the one
      // card it leaves expanded (Links), unless the user is on All.
      const { resultsTab, uiLevel } = get();
      const tab = tabForDockedCard("metrics", resultsTab, uiLevel);
      if (tab !== resultsTab) get().setResultsTab(tab);
    },

    // ------------------------------------------- interface level and tab

    setUiLevel: (level) => {
      const tab = get().resultsTab;
      const nextTab: ResultsTab = level === "basic" && tab === "sensing" ? "links" : tab;
      set(nextTab === tab ? { uiLevel: level } : { uiLevel: level, resultsTab: nextTab });
      saveUiLevel(level);
      if (nextTab !== tab) saveResultsTab(nextTab);
    },

    setResultsTab: (tab) => {
      if (!tabsForLevel(get().uiLevel).includes(tab)) return;
      set({ resultsTab: tab });
      saveResultsTab(tab);
    },

    toggleReveal: (groupId) => {
      const current = get().revealed;
      if (current[groupId]) {
        const rest: Record<string, true> = {};
        for (const id of Object.keys(current)) if (id !== groupId) rest[id] = true;
        set({ revealed: rest });
      } else {
        set({ revealed: { ...current, [groupId]: true } });
      }
    },

    // ------------------------------------------- first-run checklist

    setFirstRunDismissed: (dismissed) => {
      const next: FirstRunState = dismissed
        ? { ...get().firstRun, dismissed: true }
        : { ...get().firstRun, dismissed: false, collapsed: false };
      set({ firstRun: next });
      saveFirstRun(next);
    },

    setFirstRunCollapsed: (collapsed) => {
      const next: FirstRunState = { ...get().firstRun, collapsed };
      set({ firstRun: next });
      saveFirstRun(next);
    },

    noteFirstRun: (id) => {
      const current = get().firstRun;
      if (current.done.includes(id)) return;
      const next: FirstRunState = { ...current, done: [...current.done, id] };
      set({ firstRun: next });
      saveFirstRun(next);
    },

    markNextStepsShown: (projectId, pathResults = null) => {
      const s = get();
      if (s.nextStepsFor !== projectId || s.nextStepsWith !== pathResults) {
        set({ nextStepsFor: projectId, nextStepsWith: pathResults });
      }
    },

    closeNextSteps: (projectId) => set({ nextStepsClosed: projectId }),

    selectPrim: (primId, additive = false) => {
      const { selection } = get();
      let next: string[];
      if (additive) {
        next = selection.includes(primId)
          ? selection.filter((id) => id !== primId)
          : [...selection, primId];
      } else {
        next = [primId];
      }
      set({ selection: next, selectedDeviceId: null, selectedActorId: null });
    },

    selectManyPrims: (primIds) =>
      set({
        selection: Array.from(new Set(primIds)),
        selectedDeviceId: null,
        selectedActorId: null,
      }),

    selectDevice: (deviceId) =>
      set({ selectedDeviceId: deviceId, selection: [], selectedActorId: null }),

    selectActor: (actorId) =>
      set({
        selectedActorId: actorId,
        selection: [],
        selectedDeviceId: null,
        // A highlight from another actor's waypoint list must not linger.
        ...(get().highlightedWaypoint?.actorId !== actorId
          ? { highlightedWaypoint: null }
          : {}),
      }),

    clearSelection: () =>
      set({
        selection: [],
        selectedDeviceId: null,
        selectedActorId: null,
        highlightedWaypoint: null,
      }),

    undo: () => historyStep("undo"),

    redo: () => historyStep("redo"),

    cancelSolve: async () => {
      const pid = get().projectId;
      if (!pid) return;
      try {
        await api.cancelSolve(pid);
        set({ notice: "Cancelling solve…" });
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    selectPath: (pathId) => set({ selectedPathId: pathId }),

    toggleOverlay: (kind) => {
      if (kind === "paths") {
        const state = get();
        set({ showPaths: !state.showPaths });
        if (!state.showPaths && state.showScenario && state.scenarioPlaying) {
          void playMotion("scenario", true);
        } else if (!state.showPaths && state.trajPlaying) {
          void playMotion("trajectory", true);
        }
      } else if (kind === "radioMap") set({ showRadioMap: !get().showRadioMap });
      else if (kind === "meshRadioMap") set({ showMeshRadioMap: !get().showMeshRadioMap });
      else if (kind === "trajectoryRays")
        set(motionLayers(get().showTrajectoryRays ? "static" : "trajectory"));
      else if (kind === "playback") set(motionLayers(get().showPlayback ? "static" : "playback"));
      else if (kind === "beamLobe") set({ showBeamLobe: !get().showBeamLobe });
      else if (kind === "sensing") set({ showSensing: !get().showSensing });
      else if (kind === "isac") set({ showIsac: !get().showIsac });
      else if (kind === "sensingCoverage")
        set({ showSensingCoverage: !get().showSensingCoverage });
      else set({ showBeamforming: !get().showBeamforming });
    },

    runValidation: async () => {
      const pid = get().projectId;
      if (!pid) return;
      await run("Validating scene…", async () => {
        set({ validation: await api.validateScene(pid) });
      });
    },

    compileRF: async () => {
      const pid = get().projectId;
      if (!pid) return;
      await run("Compiling RF projection…", async () => {
        const result = await api.compileSionna(pid);
        set({ compileResult: result });
        if (result.ok) {
          set({
            notice:
              `RF projection compiled: ${result.generated_files.length} file(s), ` +
              `${result.material_groups.length} material group(s)` +
              (result.warnings.length > 0 ? `, ${result.warnings.length} warning(s)` : ""),
          });
        } else {
          set({
            error:
              "RF compile failed" +
              (result.errors.length > 0 ? `: ${result.errors.join("; ")}` : ""),
          });
        }
      });
    },

    clearCompileResult: () => set({ compileResult: null }),

    simulatePaths: async (automatic = false) => {
      const pid = get().projectId;
      if (!pid) return;
      const generation = pathProjectGeneration;
      const solve = async () => {
        const { pathsConfig, sceneEpoch, pathResults } = get();
        const livePoses = automatic ? pendingLivePoses : null;
        const result = await api.simulatePaths(pid, {
          config: pathsConfig,
          ...(automatic && { persist: false }),
        });
        const state = get();
        if (generation !== pathProjectGeneration || state.projectId !== pid || sceneEpoch !== state.sceneEpoch) return;
        if (automatic) {
          if (!state.autoPaths || state.pathResults !== pathResults || state.pathsConfig !== pathsConfig) return;
          if (livePoses && pendingLivePoses !== livePoses) return;
          const scene = livePoses && state.scene && mergePoses(state.scene, result.metadata?.preview_poses ?? livePoses);
          if (livePoses) pendingLivePoses = null;
          set({
            ...(scene && { scene }),
            pathResults: result,
            visualPosePaths: visualPoseEpoch === sceneEpoch ? result : null,
            selectedPathId: null,
          });
        } else {
          set({
            ...motionLayers("static"),
            showPaths: true,
            mode: "results",
            ...tabPatch("paths"),
            pathResults: result,
            visualPosePaths: null,
            selectedPathId: null,
            // 0 paths because the scene lacks a TX or an RX: an error that
            // stays; otherwise the v0.1.19 notice. Such a missing-device
            // error whose cause the user has since fixed is cleared.
            ...clearResolvedDeviceError(state.error, state.scene?.devices ?? []),
            ...pathsSolveMessage(result, state.scene?.devices ?? []),
          });
        }
        stampResult("paths");
        if (!automatic) await refetchSceneInner(true);
      };
      if (automatic) {
        if (pendingPathPreview || !autoEnabled("paths")) return;
        const epoch = get().sceneEpoch;
        const task = solve().catch((err: unknown) => {
          const state = get();
          if (generation === pathProjectGeneration && pid === state.projectId && epoch === state.sceneEpoch && state.autoPaths) {
            finishLivePosesWithoutRays();
            set({ error: err instanceof Error ? err.message : String(err) });
          }
        });
        pendingPathPreview = task;
        try {
          await task;
        } finally {
          if (pendingPathPreview === task) pendingPathPreview = null;
        }
      } else {
        clearTimeout(autoTimers.paths);
        delete autoTimers.paths;
        await run("Simulating paths…", async () => {
          // A scene save still in flight answers first (a route or pose edit).
          await pendingSceneSaves;
          if (pendingPathPreview) await pendingPathPreview;
          if (generation === pathProjectGeneration && pid === get().projectId) await solve();
        });
      }
    },

    simulateRadioMap: async (automatic = false) => {
      const pid = get().projectId;
      if (!pid) return;
      await run("Simulating radio map…", async () => {
        await pendingSceneSaves;
        const result = await api.simulateRadioMap(pid, { config: get().radioMapConfig });
        const devices = get().scene?.devices ?? [];
        set({
          radioMap: result,
          // An automatic run (Auto update or the periodic refresh) passes no
          // kind: the periodic tick keeps its v0.1.19 mode switch but never
          // changes or writes the Results tab.
          ...resultsMode(automatic ? undefined : "radio_map"),
          // Empty because the scene has no transmitter: an error,
          // on a manual solve only; auto and periodic reruns keep the notice.
          // A missing-device error whose cause the user has since fixed is cleared.
          ...clearResolvedDeviceError(get().error, devices),
          ...radioMapSolveMessage(result, devices, automatic),
        });
        stampResult("radio_map");
        await refetchSceneInner();
      });
    },

    simulateMeshRadioMap: async (maxTriangles) => {
      const pid = get().projectId;
      if (!pid) return;
      const primIds = get().selection;
      if (primIds.length === 0) {
        // Guard: the button is disabled without a selection, but a keyboard/API
        // caller could still reach here. Surface the requirement, don't POST an
        // invalid (empty prim_ids) request.
        set({ error: "Select at least one surface prim before running a mesh radio map" });
        return;
      }
      await run("Simulating mesh radio map…", async () => {
        const result = await api.simulateMeshRadioMap(pid, {
          config: get().radioMapConfig,
          prim_ids: primIds,
          // Only send max_triangles when provided so the backend default holds.
          ...(maxTriangles !== undefined ? { max_triangles: maxTriangles } : {}),
        });
        const tris = result.surfaces.reduce((n, s) => n + s.triangle_count, 0);
        set({
          meshRadioMap: result,
          showMeshRadioMap: true,
          ...resultsMode("mesh_radio_map"),
          notice:
            `Mesh radio map: ${result.surfaces.length} surface(s), ${tris} triangle(s) via ` +
            `${result.backend} backend`,
        });
        stampResult("mesh_radio_map");
        await refetchSceneInner(); // a ResultSetRef (kind 'mesh_radio_map') was appended
      });
    },

    refreshAfterPrune: async (projectId, removed) => {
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
      if (get().projectId !== projectId) return;
      set((st) => ({
        pathResults: paths && restoredResult(paths),
        selectedPathId: paths ? st.selectedPathId : null,
        radioMap: rmap && restoredResult(rmap),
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
    },

    activateResult: async (ref) => {
      const pid = get().projectId;
      if (!pid) return;
      await run(`Loading ${ref.label ?? ref.result_id}…`, async () => {
        if (ref.kind === "radio_map") {
          const result = restoredResult(await api.getRadioMap(pid, ref.result_id));
          set({ radioMap: result, showRadioMap: true, ...resultsMode() });
          stampResult("radio_map");
        } else if (ref.kind === "paths") {
          const result = restoredResult(await api.getPathResults(pid, ref.result_id));
          if (get().projectId !== pid) return;
          set({
            pathResults: result,
            selectedPathId: null,
            showPaths: true,
            ...motionLayers("static"),
            ...resultsMode(),
          });
          stampResult("paths");
        } else if (ref.kind === "trajectory") {
          const result = await api.getTrajectory(pid, ref.result_id);
          if (get().projectId !== pid) return;
          set({ ...motionLayers("trajectory"), trajectory: result, trajFrame: 0, trajUeFrames: {}, trajPlaying: false, ...resultsMode() });
          stampResult("trajectory");
        } else if (ref.kind === "mesh_radio_map") {
          const result = await api.getMeshRadioMapResult(pid, ref.result_id);
          set({ meshRadioMap: result, showMeshRadioMap: true, ...resultsMode() });
          stampResult("mesh_radio_map");
        } else if (ref.kind === "channel") {
          const result = restoredResult(await api.getChannelResult(pid, ref.result_id));
          set({ channelResult: result, ...resultsMode() });
          stampResult("channel");
        } else if (ref.kind === "playback") {
          const result = await api.getPlayback(pid, ref.result_id);
          if (get().projectId !== pid) return;
          set({
            playback: result,
            playbackFrame: 0,
            playbackPlaying: false,
            ...motionLayers("playback"),
            ...resultsMode(),
          });
        } else if (ref.kind === "sensing") {
          const result = await api.getSensingResult(pid, ref.result_id);
          set({ sensing: result, showSensing: true, ...resultsMode() });
          stampResult("sensing");
        } else if (ref.kind === "isac") {
          const result = await api.getIsacResult(pid, ref.result_id);
          set({ isac: result, showIsac: true, ...resultsMode() });
          stampResult("isac");
        } else if (ref.kind === "sensing_coverage") {
          const result = await api.getSensingCoverageResult(pid, ref.result_id);
          set({ sensingCoverage: result, showSensingCoverage: true, ...resultsMode() });
          stampResult("sensing_coverage");
        } else if (ref.kind === "scenario") {
          const result = await api.getScenario(pid, ref.result_id);
          if (get().projectId !== pid) return;
          set({
            scenario: result,
            ...motionLayers("scenario"),
            scenarioFrame: 0,
            scenarioPlaying: false,
            ...resultsMode(),
          });
          stampResult("scenario");
        } else if (ref.kind === "sensing_background_ensemble") {
          // No viewer layer: it is the H0 source of a CFAR scenario run.
          const ens = await api.getSensingBackgroundEnsembleResult(pid, ref.result_id, true);
          const perturbed = ens.realizations.filter((r) => r.label === "perturbed").length;
          set({
            notice:
              `H0 ensemble ${ref.label ?? ref.result_id}: ${ens.realizations.length} realization(s)` +
              ` (${perturbed} perturbed) · ${ens.links.length} link(s) · ` +
              `${ens.noise_frames_per_realization} noise frame(s) each`,
          });
          return;
        } else {
          set({ error: `Cannot activate result of kind ${ref.kind}` });
          return;
        }
        set({ notice: `Loaded run ${ref.label ?? ref.result_id}` });
      });
    },

    fetchLatestMeshRadioMap: async () => {
      const pid = get().projectId;
      if (!pid) return;
      try {
        const result = await api.getMeshRadioMapResult(pid);
        // Guard against a project switch racing the fetch.
        if (get().projectId === pid) set({ meshRadioMap: result });
      } catch {
        // no mesh radio map yet (or endpoint not landed): ignore silently
      }
    },

    loadSensors: async () => {
      const pid = get().projectId;
      if (!pid) return;
      try {
        const sensors = await api.getSensors(pid);
        // Guard against a project switch racing the fetch.
        if (get().projectId === pid) set({ sensors });
      } catch (err) {
        // 404 = the project carries no sensor_data/; the panel hides itself.
        // Anything else (notably 422 = the manifest IS there but will not
        // parse; the detail names the offending field) must surface —
        // otherwise a broken manifest looks exactly like no sensor data.
        if (err instanceof ApiError && (err.status === 404 || err.status === 501)) return;
        if (get().projectId === pid)
          set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    runPlaybackBuild: async (req) => {
      const pid = get().projectId;
      if (!pid) return;
      await run("Building playback pack…", async () => {
        // Long-running (one paths+beamforming solve pair per frame); per-frame
        // progress + Cancel arrive over the simulation_* WS events like any
        // other solve. The live solver-panel config is inlined so every knob
        // (frequency, absorption, depth, backend) applies exactly like
        // simulatePaths — an explicit config in `req` wins.
        const result = await api.buildPlayback(pid, {
          config: get().pathsConfig,
          ...req,
        });
        if (get().projectId !== pid) return;
        set({
          playback: result,
          playbackFrame: 0,
          playbackPlaying: false,
          ...motionLayers("playback"),
          ...resultsMode("playback"),
          notice: `Playback pack built: ${result.frames.length} frame(s)`,
        });
        await refetchSceneInner(); // a ResultSetRef was appended to the scene
      });
    },

    loadPlayback: async (resultId) => {
      const pid = get().projectId;
      if (!pid) return;
      try {
        const result = await api.getPlayback(pid, resultId);
        if (get().projectId === pid)
          set({ playback: result, playbackFrame: 0, playbackPlaying: false });
      } catch {
        // no stored playback pack yet: ignore silently (project open path)
      }
    },

    runSensing: async (opts) => {
      const pid = get().projectId;
      if (!pid) return;
      const bound = (get().scene?.actors ?? []).some(
        (a) => a.sensing && a.sensing.enabled !== false,
      );
      if (!bound) {
        set({ error: "Bind an actor as a sensing target first (Inspector → Sensing target)" });
        return;
      }
      await run("Running sensing solve…", async () => {
        await pendingSceneSaves;
        const result = await api.simulateSensing(pid, {
          config: get().pathsConfig,
          include_comm_paths: opts?.includeCommPaths ?? false,
        });
        const n = result.paths.filter((p) => p.target_id != null).length;
        set({
          sensing: result,
          showSensing: true,
          ...resultsMode("sensing"),
          notice:
            `Sensing: ${n} echo path(s) from ${result.targets.length} target(s) via ` +
            `${result.backend}` +
            (result.warnings[0] ? ` · ${result.warnings[0]}` : ""),
        });
        stampResult("sensing");
        await refetchSceneInner(); // a ResultSetRef (kind 'sensing') was appended
      });
    },

    loadSensing: async (resultId) => {
      const pid = get().projectId;
      if (!pid) return;
      try {
        const result = await api.getSensingResult(pid, resultId);
        if (get().projectId === pid) set({ sensing: result });
      } catch {
        // no stored sensing result yet (or endpoint absent): ignore silently
      }
    },

    runIsac: async (req) => {
      const pid = get().projectId;
      if (!pid) return;
      const bound = (get().scene?.actors ?? []).some(
        (a) => a.sensing && a.sensing.enabled !== false,
      );
      if (!bound && !req.target_actor_ids) {
        set({ error: "Bind an actor as a sensing target first (Inspector → Sensing target)" });
        return;
      }
      await run("Running ISAC trade-off…", async () => {
        const result = await api.simulateIsac(pid, { ...req, config: get().pathsConfig });
        const deg = (v: number | null) => (v === null ? "—" : `${+v.toFixed(1)}°`);
        const beams = result.txs
          .slice(0, 4)
          .map((t) => `${t.tx_id} ${deg(t.comm_beam_angle_deg)}/${deg(t.sensing_beam_angle_deg)}`)
          .join(" · ");
        set({
          isac: result,
          showIsac: true,
          ...resultsMode("isac"),
          notice:
            `ISAC: ${result.txs.length} tx via ${result.backend} · comm/sensing beams ` +
            beams +
            (result.txs.length > 4 ? " …" : "") +
            (result.warnings[0] ? ` · ${result.warnings[0]}` : ""),
        });
        stampResult("isac");
        await refetchSceneInner(); // a ResultSetRef (kind 'isac') was appended
      });
    },

    runSensingCoverage: async (req) => {
      const pid = get().projectId;
      if (!pid) return;
      await run("Running sensing coverage…", async () => {
        const result = await api.simulateSensingCoverage(pid, {
          ...req,
          config: get().pathsConfig,
        });
        const s = result.summary;
        set({
          sensingCoverage: result,
          showSensingCoverage: true,
          ...resultsMode("sensing_coverage"),
          notice:
            `Coverage: ${s.pct_cells_detected.toFixed(1)} % detected · ` +
            `${s.pct_cells_fusion_feasible.toFixed(1)} % fusion-feasible · ` +
            `${s.num_cells} cells via ${result.backend}` +
            (result.warnings[0] ? ` · ${result.warnings[0]}` : ""),
        });
        stampResult("sensing_coverage");
        await refetchSceneInner(); // a ResultSetRef (kind 'sensing_coverage') was appended
      });
    },

    loadIsac: async (resultId) => {
      const pid = get().projectId;
      if (!pid) return;
      try {
        const result = await api.getIsacResult(pid, resultId);
        if (get().projectId === pid) set({ isac: result });
      } catch {
        // no stored ISAC result yet (or endpoint absent): ignore silently
      }
    },

    loadSensingCoverage: async (resultId) => {
      const pid = get().projectId;
      if (!pid) return;
      try {
        const result = await api.getSensingCoverageResult(pid, resultId);
        if (get().projectId === pid) set({ sensingCoverage: result });
      } catch {
        // no stored coverage map yet (or endpoint absent): ignore silently
      }
    },

    setCoverageMetric: (m) => set({ coverageMetric: m }),

    runPdCurve: async (req) => {
      const pid = get().projectId;
      if (!pid) return;
      await run("Computing Pd curve…", async () => {
        const result = await api.pdCurve(pid, req);
        const at = result.models
          .map((m) => {
            const v = m.snr_for_pd_target_db;
            return `${m.model} ${v == null ? "—" : `${v.toFixed(2)} dB`}`;
          })
          .join(" · ");
        const pfa = result.pfa < 1e-3 ? result.pfa.toExponential() : String(result.pfa);
        set({
          pdCurve: result,
          notice:
            `Pd curve: SNR for Pd ${result.pd_target} @ Pfa ${pfa}: ${at}` +
            (result.warnings[0] ? ` · ${result.warnings[0]}` : ""),
        });
      });
    },

    clearPdCurve: () => set({ pdCurve: null }),

    exportSensingDataset: async (req) => {
      const pid = get().projectId;
      if (!pid) return false;
      const res = await run("Exporting sensing dataset…", async () => {
        const r = await api.exportSensingDataset(pid, req);
        // The assets route (respects BASE) rather than the raw download_url.
        const href = api.assetUrl(pid, `${r.export_dir}/${r.zip_name}`);
        const a = document.createElement("a");
        a.href = href;
        a.download = r.zip_name;
        a.click();
        const mb = r.size_bytes / (1024 * 1024);
        const size = mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(r.size_bytes / 1024))} KB`;
        set({
          lastSensingDatasetExport: r,
          notice:
            `Sensing dataset: ${r.num_rows} link row(s)` +
            (r.num_echo_rows > 0 ? ` + ${r.num_echo_rows} echo row(s)` : "") +
            ` from ${r.result_ids.length} run(s) · ${size} · ${r.zip_name}` +
            (r.warnings[0] ? ` · ${r.warnings[0]}` : "") +
            (r.warnings.length > 1 ? ` (+${r.warnings.length - 1} more warning(s))` : ""),
        });
        return r;
      });
      return res !== undefined;
    },

    dismissSensingDatasetExport: () => set({ lastSensingDatasetExport: null }),

    setPlaybackFrame: (i) => {
      const pb = get().playback;
      const max = pb ? Math.max(0, pb.frames.length - 1) : 0;
      set({ ...motionLayers("playback"), playbackFrame: Math.max(0, Math.min(max, i)) });
    },
    setPlaybackPlaying: (v) => set({ ...(v && motionLayers("playback")), playbackPlaying: v }),
    setPlaybackSpeed: (v) => set({ playbackSpeed: Math.max(1, Math.min(30, v)) }),
    setPlaybackSegment: (i) => set({ playbackSegment: i, playbackPlaying: false }),

    removePaths: () => set({ pathResults: null, visualPosePaths: null, selectedPathId: null }),

    removeScenario: () =>
      set({ scenario: null, scenarioFrame: 0, scenarioPlaying: false, showScenario: false }),
    removeRadioMap: () => set({ radioMap: null }),
    removeMeshRadioMap: () => set({ meshRadioMap: null }),
    removeTrajectory: () =>
      set({ trajectory: null, trajFrame: 0, trajPlaying: false, trajUeFrames: {} }),

    setTrajUeFrame: (ueId, frame) => {
      const traj = get().trajectory;
      const max = traj ? Math.max(0, trajectorySteps(traj) - 1) : 0;
      set({
        ...motionLayers("trajectory"),
        trajUeFrames: {
          ...get().trajUeFrames,
          [ueId]: Math.max(0, Math.min(max, frame)),
        },
      });
    },

    exportRfdata: async () => {
      const pid = get().projectId;
      if (!pid) return;
      await run("Exporting RFData…", async () => {
        const summary = await api.exportRfdata(pid, {});
        set({
          notice:
            `Exported ${summary.files.length} RFData files to ${summary.export_dir}` +
            (summary.has_sensing ? " (incl. sensing.json)" : ""),
          lastRfdataExport: { export_dir: summary.export_dir, files: summary.files },
        });
      });
    },

    dismissRfdataExport: () => set({ lastRfdataExport: null }),

    exportChannelNpz: async () => {
      const pid = get().projectId;
      if (!pid) return;
      // Prefer a stored trajectory run's per-sample positions (many UE rows)
      // over the scene's rx devices (usually a single UE); the notice says
      // which grid was used so the choice is never silent.
      const hasTrajectory = (get().scene?.result_sets ?? []).some(
        (r) => r.kind === "trajectory",
      );
      const ue_source = hasTrajectory ? "trajectory" : "devices";
      await run("Exporting channel dataset…", async () => {
        const summary = await api.exportChannelNpz(pid, {
          config: get().pathsConfig,
          ue_source,
        });
        const from =
          ue_source === "trajectory" ? "latest trajectory" : "scene receivers";
        set({
          notice:
            `Exported ${summary.link_count} links ` +
            `(${summary.num_ue} UE x ${summary.num_tx} TX, from ${from}) ` +
            `to ${summary.export_dir}`,
          lastChannelNpzExport: {
            export_dir: summary.export_dir,
            files: summary.files,
            num_ue: summary.num_ue,
            num_tx: summary.num_tx,
            link_count: summary.link_count,
          },
        });
      });
    },

    dismissChannelNpzExport: () => set({ lastChannelNpzExport: null }),

    deleteDataset: async (datasetId) => {
      const pid = get().projectId;
      if (!pid) return false;
      const res = await run("Deleting dataset…", async () => {
        const r = await api.deleteDataset(pid, datasetId);
        set({ notice: `Deleted dataset ${datasetId}` });
        return r;
      });
      return res?.deleted ?? false;
    },

    runBeamforming: async () => {
      const pid = get().projectId;
      if (!pid) return;
      const {
        bfTxRows,
        bfTxCols,
        bfRxRows,
        bfRxCols,
        bfMode,
        bfSweepStartDeg,
        bfSweepStopDeg,
        bfSweepStepDeg,
        pathsConfig,
      } = get();
      await run("Computing beamforming…", async () => {
        const r = await api.simulateBeamforming(pid, {
          config: pathsConfig,
          tx_rows: bfTxRows,
          tx_cols: bfTxCols,
          rx_rows: bfRxRows,
          rx_cols: bfRxCols,
          mode: bfMode,
          // Sweep params only meaningful for codebook_sweep, but harmless to
          // send for the analytic modes (the backend ignores them there).
          sweep_start_deg: bfSweepStartDeg,
          sweep_stop_deg: bfSweepStopDeg,
          sweep_step_deg: bfSweepStepDeg,
        });
        const fmt = (v: number | null) => (v === null ? "n/a" : `${v.toFixed(1)} dB`);
        const parts = [
          `Beamforming ${r.tx_array[0]}x${r.tx_array[1]}→${r.rx_array[0]}x${r.rx_array[1]} (${r.backend})`,
        ];
        if (r.mode === "codebook_sweep") {
          parts.push(`codebook ${fmt(r.codebook_gain_db)}`);
          if (r.best_tx_angle_deg !== null && r.best_rx_angle_deg !== null) {
            parts.push(`best TX ${r.best_tx_angle_deg.toFixed(0)}° / RX ${r.best_rx_angle_deg.toFixed(0)}°`);
          }
        } else if (r.mode === "svd") {
          parts.push(`SVD ${fmt(r.svd_gain_db)}`);
        } else {
          parts.push(`TX-MRT ${fmt(r.tx_mrt_gain_db)}`);
        }
        if (r.warnings.length) parts.push(r.warnings[0]);
        set({ beamforming: r, showBeamforming: true, ...resultsMode("beamforming"), notice: parts.join(" · ") });
        stampResult("beamforming");
      });
    },

    assignMaterial: async (req) => {
      const pid = get().projectId;
      if (!pid) return;
      await run("Assigning RF material…", async () => {
        const resp = await api.assign(pid, req);
        await refetchSceneInner();
        if (req.assignment_status === "user_confirmed" && resp.updated_prim_ids.length > 0) {
          get().noteFirstRun("material");
        }
        const parts = [`Assigned ${req.rf_material_id} to ${resp.updated_prim_ids.length} prim(s)`];
        if (resp.skipped_prim_ids.length > 0) parts.push(`${resp.skipped_prim_ids.length} skipped`);
        if (resp.warnings.length > 0) parts.push(...resp.warnings);
        set({ notice: parts.join(" · ") });
        await revalidateIfOpen();
      });
      afterSceneEdit();
    },

    saveMaterial: async (mat) => {
      const pid = get().projectId;
      if (!pid) return;
      await run(`Saving material ${mat.id}…`, async () => {
        await api.putMaterial(pid, mat);
        set({ materials: await api.getMaterials(pid), notice: `Saved RF material ${mat.id}` });
        await revalidateIfOpen();
      });
    },

    setAiProvider: (name) => set({ aiProvider: name }),
    setAiModel: (id) => set({ aiModel: id }),

    loadAiModels: async (projectId) => {
      set({ aiModelsLoading: true });
      try {
        const resp = await api.aiModels(projectId);
        // A project switch can race the fetch: only write models that belong to
        // the project still open (mirrors the guards elsewhere in openProject).
        if (get().projectId !== projectId) return;
        const providers = resp.providers ?? [];
        set({ aiModels: providers });
        // Stale-selection guard: if the forced model is no longer offered by the
        // selected provider's refreshed list, drop back to the provider default.
        const { aiProvider, aiModel } = get();
        if (aiModel !== null) {
          const pm = providers.find((p) => p.provider === aiProvider);
          const known = pm?.models.some((m) => m.id === aiModel) ?? false;
          if (!known) set({ aiModel: null });
        }
      } catch {
        // Endpoint missing / provider probe failed: leave the picker empty
        // (the panel disables the select and the request uses the default).
        if (get().projectId === projectId) set({ aiModels: [] });
      } finally {
        if (get().projectId === projectId) set({ aiModelsLoading: false });
      }
    },

    loadAiSettings: async () => {
      try {
        set({ aiSettings: await api.getAiSettings() });
      } catch {
        // Endpoint missing (older backend) or unreachable: the dialog shows a
        // hint instead of a form. Never surfaces an error banner.
        set({ aiSettings: null });
      }
    },

    saveAiSettings: async (next) => {
      const saved = await run("Saving AI settings…", () => api.putAiSettings(next));
      if (saved === undefined) return false;
      set({ aiSettings: saved });
      // The backend cleared its 30s probe caches on write, so a refetch NOW
      // reflects the new endpoints instead of waiting for the 45s poll.
      const pid = get().projectId;
      if (pid) {
        const fresh = aiStatusTicket();
        try {
          const statuses = await api.aiStatus(pid);
          if (get().projectId === pid && fresh()) set({ aiStatuses: statuses });
        } catch {
          // keep the last known statuses
        }
        void get().loadAiModels(pid);
      } else {
        // No project open: /ai/status is project-scoped, so fall back to the
        // global health payload that also carries ai_providers.
        const fresh = healthTicket();
        const health = await api.health().catch(() => null);
        if (health && fresh()) set({ health });
      }
      return true;
    },

    suggestMaterials: async () => {
      const pid = get().projectId;
      if (!pid) return;
      const { selection, sendScreenshot, sendTextureCrops, aiProvider, aiModel } = get();
      // VLM: when the user opts in, capture 4 azimuth views around the scene
      // (paper roadmap #3) so the provider sees the geometry from every side.
      // Falls back to a single current-view capture when multi-view is
      // unavailable (no scene bounds / capture fn not registered yet). The
      // pinned SuggestMaterialsRequest carries screenshot_data_urls (multi) and
      // keeps screenshot_data_url (single) for back-compat.
      const shots = sendScreenshot ? get().captureMultiView() : [];
      const single = shots.length > 0 ? null : sendScreenshot ? get().captureViewport() : null;
      await run("Requesting RF material suggestions…", async () => {
        const resp = await api.suggestMaterials(pid, {
          prim_ids: selection.length > 0 ? selection : null,
          // null = server picks the best available provider.
          provider: aiProvider,
          // null = the provider's default model.
          model: aiModel,
          screenshot_data_url: single,
          screenshot_data_urls: shots.length > 0 ? shots : null,
          attach_texture_crops: sendTextureCrops,
        });
        set({ suggestions: resp, decisions: {} });
        // Trust warnings must be visible without scrolling the AI panel:
        // a forced provider that silently fell back, or a server that
        // answered with a different model, is not a footnote (QA a2i12).
        const fallback = resp.warnings.find((w) => w.includes("fell back to rule_based"));
        const substituted = resp.warnings.find(
          (w) => w.includes("answered with model") || w.includes("not among LM Studio"),
        );
        if (fallback) {
          get().notifyError(fallback);
        } else if (substituted) {
          get().notify(substituted);
        }
      });
    },

    setDecision: (primId, decision) => {
      const next = { ...get().decisions };
      if (decision === null) {
        delete next[primId];
      } else {
        next[primId] = decision;
      }
      set({ decisions: next });
    },

    applyDecisions: async () => {
      const pid = get().projectId;
      const { decisions, suggestions, scene } = get();
      const list = Object.values(decisions);
      if (!pid || list.length === 0 || !suggestions) return;
      // Snapshot the current RF bindings of every decided prim BEFORE the
      // apply so the user can revert an approval in one click.
      const snapshot: LastDecisionApply = {
        items: Object.keys(decisions).flatMap((primId) => {
          const prim = scene?.prims.find((p) => p.id === primId);
          if (!prim) return [];
          return [
            {
              primId,
              prev: {
                materialId: prim.rf.material_id,
                status: prim.rf.assignment_status,
                sources: prim.rf.assignment_sources,
                confidence: prim.rf.confidence,
              },
            },
          ];
        }),
      };
      await run("Applying suggestion decisions…", async () => {
        const resp = await api.applySuggestions(pid, {
          decisions: list,
          suggestions: suggestions.suggestions,
          provider: suggestions.provider,
          model: suggestions.model,
        });
        await refetchSceneInner();
        // Approve / edit decisions are written as user_confirmed (api/ai.py).
        if (list.some((d) => d.action !== "reject") && resp.updated_prim_ids.length > 0) {
          get().noteFirstRun("material");
        }
        set({
          suggestions: null,
          decisions: {},
          lastDecisionApply: snapshot.items.length > 0 ? snapshot : null,
          notice:
            `Applied ${list.length} decision(s): ${resp.updated_prim_ids.length} prim(s) updated` +
            (resp.warnings.length > 0 ? ` · ${resp.warnings.join(" · ")}` : ""),
        });
        await revalidateIfOpen();
      });
      afterSceneEdit();
    },

    setRadioMapInterval: (sec) => {
      if (rmIntervalTimer) {
        clearInterval(rmIntervalTimer);
        rmIntervalTimer = null;
      }
      const normalized = sec && sec > 0 ? sec : null;
      set({ radioMapIntervalSec: normalized });
      if (normalized) {
        rmIntervalTimer = setInterval(() => {
          const st = get();
          // Skip a tick instead of queueing when something else is running —
          // periodic refreshes must never pile up behind a slow solve.
          if (!st.projectId || st.busy !== null) return;
          void st.simulateRadioMap(true);
        }, normalized * 1000);
      }
    },

    revertDecisions: async () => {
      const pid = get().projectId;
      const last = get().lastDecisionApply;
      if (!pid || !last || last.items.length === 0) return;
      await run("Reverting applied suggestions…", async () => {
        // Prims that HAD a material go back to it (original status/sources);
        // previously-unassigned (or rejected-without-material) prims are
        // cleared back to 'unassigned'.
        const toClear = last.items
          .filter((it) => it.prev.materialId === null)
          .map((it) => it.primId);
        const toAssign = last.items.filter((it) => it.prev.materialId !== null);
        for (const it of toAssign) {
          await api.assign(pid, {
            prim_ids: [it.primId],
            rf_material_id: it.prev.materialId!,
            assignment_status:
              it.prev.status as AssignRequest["assignment_status"],
            sources: it.prev.sources.length > 0 ? it.prev.sources : ["user"],
            ...(it.prev.confidence !== null
              ? { confidence: it.prev.confidence }
              : {}),
          });
        }
        if (toClear.length > 0) await api.unassign(pid, toClear);
        await refetchSceneInner();
        set({
          lastDecisionApply: null,
          notice: `Reverted ${last.items.length} prim(s) to their previous RF binding`,
        });
        await revalidateIfOpen();
      });
      afterSceneEdit();
    },

    // ---------------------------------------------------- material segmentation

    runSegmentationPreview: async (req) => {
      const pid = get().projectId;
      if (!pid) return;
      const flipV = req.flip_v ?? true;
      // A new preview supersedes any previous one; clear job progress too.
      set({ segPreview: null, segJobProgress: null });
      try {
      await run("Computing material segmentation…", async () => {
        const resp = await api.previewSegmentation(pid, req);
        // color_heuristic / user_png answer inline; vlm_tile_vote returns a job.
        let result: SegmentationPreviewResponse;
        if ("job_id" in resp) {
          const jobId = resp.job_id;
          // Poll every 3s until the job finishes. A project switch mid-poll
          // abandons the loop (its result belongs to the old project).
          for (;;) {
            await new Promise((r) => setTimeout(r, 3000));
            if (get().projectId !== pid) return;
            const status = await api.segmentationJob(pid, jobId);
            set({
              segJobProgress: {
                progress: status.progress,
                total: status.total,
                detail: status.detail,
              },
            });
            if (status.status === "error") {
              throw new Error(status.detail || "segmentation job failed");
            }
            if (status.status === "done") {
              if (!status.result) throw new Error("segmentation job returned no result");
              result = status.result;
              break;
            }
          }
        } else {
          result = resp;
        }
        // A late-landing preview must not overwrite a newer project's state.
        if (get().projectId !== pid) return;
        set({
          segJobProgress: null,
          segPreview: {
            primId: req.prim_id,
            batchId: result.batch_id,
            maskRef: result.mask_ref,
            overlayAssetPath: result.overlay_asset_path,
            manifest: result.manifest,
            faceMaterials: result.face_materials,
            flipV,
          },
          notice:
            `Segmentation preview: ${result.manifest.length} material(s), ` +
            `${result.total_faces} face(s) — review, then Apply split`,
        });
      });
      } finally {
        // Never leave a stale progress bar after a failed/abandoned job.
        if (get().segJobProgress !== null) set({ segJobProgress: null });
      }
    },

    applySegmentation: async () => {
      const pid = get().projectId;
      const preview = get().segPreview;
      if (!pid || !preview) return;
      await run("Applying material split…", async () => {
        const resp = await api.applySegmentation(pid, {
          prim_id: preview.primId,
          mask_ref: preview.maskRef,
          flip_v: preview.flipV,
        });
        // The split is baked into the same visual GLB on disk; refresh the
        // scene (new sub-prims replaced the source) and bump glbEpoch so the
        // viewer reloads the mesh past useGLTF's URL cache.
        await refetchSceneInner();
        set({
          segPreview: null,
          segJobProgress: null,
          lastSegApply: {
            batchId: resp.batch_id,
            primId: preview.primId,
            addedPrimIds: resp.added_prim_ids,
          },
          glbEpoch: get().glbEpoch + 1,
          // The source prim was removed and replaced by the split sub-prims;
          // drop it from the selection so the inspector doesn't dangle.
          selection: get().selection.filter((id) => id !== resp.removed_prim_id),
          notice:
            `Split ${resp.removed_prim_id} into ${resp.added_prim_ids.length} material prim(s): ` +
            resp.added_prim_ids.join(", "),
        });
        await revalidateIfOpen();
      });
      // New geometry: invalidate stale results and fire enabled auto-recomputes.
      afterSceneEdit();
    },

    splitParts: async (primId, minFaces) => {
      const pid = get().projectId;
      if (!pid) return;
      await run("Splitting into connected parts…", async () => {
        const resp = await api.splitParts(pid, {
          prim_id: primId,
          min_faces: minFaces,
        });
        // Same GLB-rewrite semantics as the material split: refresh the scene
        // and bump glbEpoch so the viewer reloads past useGLTF's URL cache.
        await refetchSceneInner();
        set({
          lastSegApply: {
            batchId: resp.batch_id,
            primId,
            addedPrimIds: resp.added_prim_ids,
          },
          glbEpoch: get().glbEpoch + 1,
          selection: get().selection.filter((id) => id !== resp.removed_prim_id),
          notice:
            `Split ${resp.removed_prim_id} into ${resp.added_prim_ids.length} part(s): ` +
            resp.added_prim_ids.join(", "),
        });
        await revalidateIfOpen();
      });
      afterSceneEdit();
    },

    undoSegmentation: async (batchId) => {
      const pid = get().projectId;
      if (!pid) return;
      await run("Undoing material split…", async () => {
        const resp = await api.undoSegmentation(pid, { batch_id: batchId });
        await refetchSceneInner();
        set({
          // Only forget the remembered apply if it is the one being undone.
          lastSegApply:
            get().lastSegApply?.batchId === batchId ? null : get().lastSegApply,
          glbEpoch: get().glbEpoch + 1,
          // The split sub-prims are gone; drop them from the selection.
          selection: get().selection.filter((id) => !resp.removed_prim_ids.includes(id)),
          notice: `Undid split — restored ${resp.restored_prim_id}`,
        });
        await revalidateIfOpen();
      });
      afterSceneEdit();
    },

    clearSegPreview: () => set({ segPreview: null, segJobProgress: null }),

    // ---------------------------------------------------- SEAM-Agent

    startAgentJob: async (primId, opts) => {
      const pid = get().projectId;
      if (!pid) return;
      // A new job supersedes any previous one; stop its poll and clear trace.
      stopAgentPoll();
      set({ agentJob: null, agentTrace: null });
      await run("Starting SEAM-Agent…", async () => {
        // Capture the multi-view RGB + tri-id buffers from the live r3f scene.
        const views = agentCapture ? agentCapture(opts.meshName) : [];
        if (views.length === 0) {
          throw new Error(
            "Could not capture the prim's mesh (not loaded in the 3D viewer yet). " +
              "Open the visual scene and try again.",
          );
        }
        const resp = await api.agentStart(pid, {
          prim_id: primId,
          user_hint: opts.userHint,
          allow_web: opts.allowWeb,
          model: opts.model,
          views,
          ...(opts.budget ? { budget: opts.budget } : {}),
        });
        // A project switch can race the start; do not adopt a stale job.
        if (get().projectId !== pid) return;
        set({
          agentJob: { jobId: resp.job_id, primId },
          agentTrace: null,
          notice: `SEAM-Agent started (job ${resp.job_id}) over ${views.length} view(s)`,
        });
        // Poll the trace every 2.5s until it settles. The loop guards against a
        // project switch / job replacement (jobId mismatch) each tick.
        const jobId = resp.job_id;
        const poll = async () => {
          if (get().projectId !== pid || get().agentJob?.jobId !== jobId) return;
          try {
            const trace = await api.agentTrace(pid, jobId);
            if (get().projectId !== pid || get().agentJob?.jobId !== jobId) return;
            set({ agentTrace: trace });
            if (trace.status === "running") {
              agentPollTimer = setTimeout(() => void poll(), 2500);
            } else {
              stopAgentPoll();
            }
          } catch {
            // Transient trace fetch failure: keep the last trace and retry.
            if (get().projectId === pid && get().agentJob?.jobId === jobId) {
              agentPollTimer = setTimeout(() => void poll(), 2500);
            }
          }
        };
        // Kick off the first poll immediately (no initial 2.5s dead time).
        void poll();
      });
    },

    applyAgentSegments: async (segmentIds) => {
      const pid = get().projectId;
      const job = get().agentJob;
      if (!pid || !job || segmentIds.length === 0) return;
      await run("Applying SEAM-Agent materials…", async () => {
        const resp = await api.agentApply(pid, job.jobId, { segment_ids: segmentIds });
        // Same GLB-rewrite semantics as splitParts: refresh the scene and bump
        // glbEpoch so the viewer reloads past useGLTF's URL cache; remember the
        // batch for undo (reuses lastSegApply / undoSegmentation).
        await refetchSceneInner();
        stopAgentPoll();
        set({
          lastSegApply: {
            batchId: resp.batch_id,
            primId: job.primId,
            addedPrimIds: resp.added_prim_ids,
          },
          glbEpoch: get().glbEpoch + 1,
          selection: get().selection.filter((id) => id !== resp.removed_prim_id),
          // The job is done once its segments are baked in.
          agentJob: null,
          agentTrace: null,
          notice:
            `SEAM-Agent applied ${segmentIds.length} segment(s): split ${resp.removed_prim_id} ` +
            `into ${resp.added_prim_ids.length} prim(s): ${resp.added_prim_ids.join(", ")}`,
        });
        await revalidateIfOpen();
      });
      afterSceneEdit();
    },

    clearAgentJob: () => {
      stopAgentPoll();
      set({ agentJob: null, agentTrace: null });
    },

    cancelAgentJob: async () => {
      const pid = get().projectId;
      const job = get().agentJob;
      if (!pid || !job) return;
      try {
        const resp = await api.agentCancel(pid, job.jobId);
        set({
          notice:
            resp.status === "accepted"
              ? "Stop requested — the agent halts at the next step"
              : "The job is no longer running",
        });
        // The regular trace poll keeps running and settles as "cancelled".
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    runAgentBatch: async (primIds, opts) => {
      const pid = get().projectId;
      if (!pid || primIds.length === 0) return;
      if (get().agentBatch?.running || get().agentTrace?.status === "running") {
        set({ error: "An agent job/batch is already running — stop it first." });
        return;
      }
      stopAgentPoll();
      const scene = get().scene;
      const items: AgentBatchItem[] = primIds.map((primId) => {
        const prim = scene?.prims.find((p) => p.id === primId);
        const meshName = prim?.mesh_ref?.mesh_name ?? null;
        return meshName
          ? { primId, meshName, status: "queued", jobId: null }
          : {
              primId,
              meshName: null,
              status: "skipped",
              jobId: null,
              detail: "no mesh_ref",
            };
      });
      set({
        agentBatch: { running: true, items },
        agentJob: null,
        agentTrace: null,
        notice: `SEAM-Agent batch: ${items.filter((i) => i.status === "queued").length} building(s) queued (sequential)`,
      });
      const patch = (idx: number, p: Partial<AgentBatchItem>) => {
        const b = get().agentBatch;
        if (!b) return;
        const next = b.items.slice();
        next[idx] = { ...next[idx], ...p };
        set({ agentBatch: { ...b, items: next } });
      };
      for (let i = 0; i < items.length; i++) {
        if (get().projectId !== pid) return; // project switched: abandon
        if (!get().agentBatch?.running) break; // user stopped the batch
        const it = get().agentBatch!.items[i];
        if (it.status !== "queued" || !it.meshName) continue;
        patch(i, { status: "running" });
        try {
          const views = agentCapture ? agentCapture(it.meshName) : [];
          if (views.length === 0) {
            throw new Error("mesh not loaded in the 3D viewer");
          }
          const resp = await api.agentStart(pid, {
            prim_id: it.primId,
            user_hint: opts.userHint,
            allow_web: opts.allowWeb,
            model: opts.model,
            views,
          });
          patch(i, { jobId: resp.job_id });
          // Mirror the running item into the single-job slot so the prim's
          // SeamAgentPanel shows the live trace while the batch advances.
          set({ agentJob: { jobId: resp.job_id, primId: it.primId }, agentTrace: null });
          let cancelSent = false;
          for (;;) {
            await new Promise((r) => setTimeout(r, 2500));
            if (get().projectId !== pid) return;
            if (!get().agentBatch?.running && !cancelSent) {
              cancelSent = true;
              void api.agentCancel(pid, resp.job_id).catch(() => undefined);
            }
            let trace: AgentTrace;
            try {
              trace = await api.agentTrace(pid, resp.job_id);
            } catch {
              continue; // transient poll failure
            }
            if (get().agentJob?.jobId === resp.job_id) set({ agentTrace: trace });
            if (trace.status !== "running") {
              patch(i, {
                status: trace.status === "done" ? "needs_review" : trace.status,
                detail: trace.detail ?? undefined,
                segments: trace.segments?.length,
              });
              break;
            }
          }
        } catch (err) {
          patch(i, {
            status: "error",
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }
      const b = get().agentBatch;
      if (b) {
        const ready = b.items.filter((x) => x.status === "needs_review").length;
        set({
          agentBatch: { ...b, running: false },
          notice: `SEAM-Agent batch finished — ${ready}/${b.items.length} building(s) ready for review`,
        });
      }
    },

    stopAgentBatch: () => {
      const b = get().agentBatch;
      if (!b) return;
      // The batch loop sees running=false, cancels the in-flight job and
      // stops dequeuing; already-settled items stay reviewable.
      set({ agentBatch: { ...b, running: false } });
    },

    reviewAgentBatchItem: async (primId) => {
      const pid = get().projectId;
      const item = get().agentBatch?.items.find((x) => x.primId === primId);
      if (!pid || !item?.jobId) return;
      stopAgentPoll();
      // The proposal review lives on the prim's inspector card, which is not
      // visible from the AI Assist mode panel — jump to RF Materials so the
      // click has a visible effect (the agent card auto-opens on jobHere).
      get().setMode("rf");
      get().selectPrim(primId);
      set({ agentJob: { jobId: item.jobId, primId }, agentTrace: null });
      try {
        const trace = await api.agentTrace(pid, item.jobId);
        if (get().agentJob?.jobId === item.jobId) set({ agentTrace: trace });
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    // ---------------------------------------------------- environment

    setEnvironment: async (environment) => {
      const { projectId, scene } = get();
      if (!projectId || !scene) return;
      if (scene.environment === environment) {
        // Re-selecting the active environment is a no-op: silently re-applying
        // the preset here wiped hand-tuned solver knobs (audit M5).
        refreshResolvedEnv();
        return;
      }
      await run("Updating environment…", async () => {
        const next: Scene = { ...scene, environment };
        set({ scene: normalizeScene(await putSceneTracked(projectId, next)) });
        // Apply presets (session-only) and expose the resolved value.
        applyEnvPreset(environment);
        refreshResolvedEnv();
        await revalidateIfOpen();
        set({
          notice:
            `Environment set to ${environment} - solver defaults for this ` +
            "mode were applied to Paths/Radio map",
        });
      });
    },

    // ---------------------------------------------------- solver config

    setPathsConfig: (patch) => {
      set({ pathsConfig: patchSolverConfig(get().pathsConfig, patch) });
      if (pendingPathPreview || autoTimers.paths || explicitAutoPaths) scheduleAuto("paths");
    },
    setRadioMapConfig: (patch) => set({ radioMapConfig: patchSolverConfig(get().radioMapConfig, patch) }),

    setAuto: (target, on) => {
      if (target === "paths") {
        explicitAutoPaths = on;
        if (!on) finishLivePosesWithoutRays();
        clearTimeout(autoTimers.paths);
        delete autoTimers.paths;
        try { localStorage.setItem(AUTO_PATHS_KEY, String(on)); } catch { /* Optional preference. */ }
        set({ autoPaths: on });
      } else if (target === "radioMap") set({ autoRadioMap: on });
      else if (target === "beamforming") set({ autoBeamforming: on });
      else set({ autoChannel: on });
      // Arming a target recomputes immediately so the result matches the
      // current scene (channel silently waits for its first manual run).
      if (on) scheduleAuto(target);
    },

    saveProjectDefault: async () => {
      const { projectId, scene, pathsConfig } = get();
      if (!projectId || !scene) return;
      // Write pathsConfig back into the stored config it was loaded from (the
      // Preset select's Stored configs; the first one on project open), or
      // into simulation_configs[0] when its id matches none. The target keeps
      // its id/name so downstream config_id references stay valid, and a
      // picked `sensing_fr1` is never written over `default`.
      const found = scene.simulation_configs.findIndex((c) => c.id === pathsConfig.id);
      const target = found >= 0 ? found : 0;
      const existing = scene.simulation_configs[target];
      const label = existing ? existing.name || existing.id : pathsConfig.id;
      await run(
        target > 0 ? `Saving stored config "${label}"…` : "Saving project default config…",
        async () => {
          const merged: SimulationConfig = {
            ...pathsConfig,
            id: existing?.id ?? pathsConfig.id,
            name: existing?.name ?? pathsConfig.name,
          };
          const configs = scene.simulation_configs.length > 0
            ? scene.simulation_configs.map((c, k) => (k === target ? merged : c))
            : [merged];
          const next: Scene = { ...scene, simulation_configs: configs };
          set({
            scene: normalizeScene(await putSceneTracked(projectId, next)),
            notice:
              target > 0
                ? `Saved into stored config "${label}"`
                : "Saved as project default config",
          });
        },
      );
    },

    setBeamArray: (patch) => set(patch),
    setBeamforming: (patch) => set(patch),

    // ---------------------------------------------------- config presets

    applyConfigPreset: (id) => {
      // "Custom" is a display-only sentinel: keep whatever the user has set.
      if (id === "custom") return;
      const preset = CONFIG_PRESETS[id];
      const { pathsConfig, radioMapConfig } = get();
      // Apply the same solver fields to both configs. The radio-map grid patch
      // lands on both too: the paths solver ignores radio_map, but detectPreset
      // reads pathsConfig.radio_map, so both must carry the preset's grid for
      // the select to reflect the preset as active after applying it.
      // Backend/tx/rx selections are untouched.
      set({
        pathsConfig: {
          ...pathsConfig,
          ...preset.config,
          radio_map: { ...pathsConfig.radio_map, ...preset.radioMap },
        },
        radioMapConfig: {
          ...radioMapConfig,
          ...preset.config,
          radio_map: { ...radioMapConfig.radio_map, ...preset.radioMap },
        },
        // The overwrite must be visible (audit M5): both solver configs were
        // just replaced by the preset's fields.
        notice: `Applied preset "${preset.label}" to Paths + Radio map configs`,
      });
    },

    loadStoredConfig: (configId) => {
      const stored = get().scene?.simulation_configs?.find((c) => c.id === configId);
      if (!stored) return;
      // Verbatim, unlike project open (which overlays the environment preset):
      // picking a stored config means "solve exactly this one". Two separate
      // normalized objects, so a Paths edit never aliases into the Radio map.
      set({
        pathsConfig: normalizeConfig(stored),
        radioMapConfig: normalizeConfig(stored),
        notice: `Loaded stored config "${stored.name || stored.id}" into Paths + Radio map configs`,
      });
    },

    // ---------------------------------------------------- viewport

    setViewport: (patch) => {
      const next = { ...get().viewport, ...patch };
      set({ viewport: next });
      const pid = get().projectId;
      if (pid) saveViewportSettings(pid, next);
    },

    resetViewport: () => {
      // Reset to the SAME env/texture-aware defaults a first open would get —
      // an indoor project must not regress to the outdoor 2 m slice, and a
      // photo-textured import must keep unlit textures on (QA a0i18).
      const next = defaultViewportSettings(get().resolvedEnvironment, {
        textured:
          get().scene?.prims.some((p) => p.visual?.base_color_texture) ?? false,
      });
      set({ viewport: next });
      const pid = get().projectId;
      if (pid) saveViewportSettings(pid, next);
    },

    // ---------------------------------------------------- prim editing

    updatePrim: async (primId, patch) => {
      const scene = get().scene;
      if (!scene) return;
      const trimmed = patch.name?.trim();
      if (patch.name !== undefined && !trimmed) {
        set({ error: "Prim name cannot be empty" });
        return;
      }
      const prims = scene.prims.map((p) =>
        p.id === primId
          ? {
              ...p,
              ...(trimmed !== undefined ? { name: trimmed } : {}),
              ...(patch.semantic_tags !== undefined
                ? { semantic_tags: patch.semantic_tags }
                : {}),
            }
          : p,
      );
      await run("Updating prim…", async () => {
        await putSceneAndRefresh({ ...scene, prims });
        set({ notice: `Updated ${primId}` });
      });
      // Name/tags feed the rule-based + AI material suggesters, so an edit is
      // a real scene change (stale badges + auto targets), like device edits.
      afterSceneEdit();
    },

    // ---------------------------------------------------- device editing

    updateDevice: (deviceId, patch) =>
      saveDevicePatch(deviceId, patch, "Updating device…", (cleared) => `Updated ${deviceId}${clearedNotice(cleared)}`),

    setDeviceRoute: async (deviceId, route, opts) => {
      const scene = get().scene;
      const d = scene?.devices.find((x) => x.id === deviceId);
      if (!scene || !d) return;
      if (route) {
        const blocked = routeBlockedReason(scene, d);
        if (blocked) {
          set({ notice: blocked });
          return;
        }
      } else if (!d.route) {
        return;
      }
      const extra = opts?.notice ?? "";
      await saveDevicePatch(
        deviceId,
        { route },
        route ? `Saving the route of ${deviceId}…` : `Removing the route of ${deviceId}…`,
        (cleared) =>
          route
            ? `Route of ${deviceId} saved${clearedNotice(cleared)}${extra}`
            : `Removed the route of ${deviceId}; it is fixed at its position. Undo restores the route.`,
      );
    },

    drawDeviceRoute: (deviceId, heightOffset) => {
      const scene = get().scene;
      const d = scene?.devices.find((x) => x.id === deviceId);
      if (!scene || !d) return;
      const blocked = routeBlockedReason(scene, d);
      if (blocked) {
        set({ notice: blocked });
        return;
      }
      const start: Vec3 = [d.position[0], d.position[1], d.position[2]];
      get().requestPick({
        label: `Route for ${deviceId}`,
        count: "multi",
        // The receiver is the start: one click already makes a route.
        minPoints: 1,
        anchor: start,
        target: "surface",
        heightOffset,
        onComplete: (pts) => {
          get().selectDevice(deviceId);
          void get().setDeviceRoute(deviceId, newRoute([start, ...pts]));
        },
        onCancel: () => {
          set({ notice: "Route not saved." });
          get().selectDevice(deviceId);
        },
      });
    },

    pickDeviceRouteStartEnd: (deviceId, heightOffset) => {
      const scene = get().scene;
      const d = scene?.devices.find((x) => x.id === deviceId);
      if (!scene || !d) return;
      const blocked = routeBlockedReason(scene, d);
      if (blocked) {
        set({ notice: blocked });
        return;
      }
      get().requestPick({
        label: `Start and end for ${deviceId} (the receiver moves to the start)`,
        count: 2,
        target: "surface",
        heightOffset,
        onComplete: (pts) => {
          get().selectDevice(deviceId);
          void get().setDeviceRoute(deviceId, newRoute(pts));
        },
        onCancel: () => get().selectDevice(deviceId),
      });
    },

    importDeviceRoute: async (deviceId, parsed, aglM) => {
      const pid = get().projectId;
      if (!pid) return;
      // The same body as the UE trajectory panel's import: a bare point list
      // or an object that already carries "points" (and maybe its own agl_m).
      const body =
        parsed !== null && typeof parsed === "object" && "points" in (parsed as object)
          ? { ue_id: deviceId, agl_m: aglM, ...(parsed as object) }
          : { ue_id: deviceId, points: parsed, agl_m: aglM };
      let resp;
      try {
        resp = await api.importTrajectory(pid, body);
      } catch (err) {
        set({ error: `trajectory import failed: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
      if (resp.waypoints.length < 2) {
        set({ error: "imported trajectory has fewer than 2 usable waypoints" });
        return;
      }
      await get().setDeviceRoute(deviceId, newRoute(resp.waypoints, resp.orientations_deg), {
        notice: resp.warnings.length > 0 ? ` · ⚠ ${resp.warnings.join(" · ")}` : "",
      });
    },

    setRoutePreview: (p) => {
      const routed = p !== null && (get().scene?.devices.some((d) => d.id === p.deviceId && d.route) ?? false);
      if (!p || !routed) {
        set({ routePreview: null });
        return;
      }
      // Starting a preview leaves any clock view: one owner at a time.
      const prev = get().routePreview;
      const starting = !prev || prev.deviceId !== p.deviceId;
      set({ ...(starting ? motionLayers("static") : {}), routePreview: p });
    },

    backToScene: () => set({ ...motionLayers("static"), routePreview: null }),

    setHighlightedRouteWaypoint: (hw) => set({ highlightedRouteWaypoint: hw }),

    addDevice: async (kind, position) => {
      const scene = get().scene;
      if (!scene) return;
      const id = nextDeviceId(kind);
      const isTx = kind === "tx";
      const device: Device = {
        id,
        name: isTx ? "Transmitter" : "Receiver",
        kind,
        // Explicit position (K/L hotkey placement at the surface hit, Sionna
        // RT GUI convention) wins. The fallback is env/bounds-aware: a 10 m
        // mast default put indoor TXs above the ceiling (outside the room).
        position:
          position ??
          (() => {
            const b = get().sceneBounds;
            const indoor = get().resolvedEnvironment === "indoor";
            if (!b) return (isTx ? [0, 0, 10] : [10, 0, 1.5]) as Vec3;
            const cx = (b.min[0] + b.max[0]) / 2;
            const cy = (b.min[1] + b.max[1]) / 2;
            const txZ = indoor ? Math.min(b.max[2] - 0.3, b.min[2] + 2.5) : 10;
            const off = Math.min(5, (b.max[0] - b.min[0]) / 4);
            return (isTx
              ? [cx, cy, Math.max(b.min[2] + 0.5, txZ)]
              : [cx + off, cy, b.min[2] + 1.5]) as Vec3;
          })(),
        orientation_deg: [0, 0, 0],
        power_dbm: 30,
        antenna: {
          pattern: isTx ? "tr38901" : "iso",
          polarization: isTx ? "V" : "cross",
          num_rows: 1,
          num_cols: 1,
        },
        color: isTx ? "#ff0000" : "#2e9bff",
      };
      await run(`Adding ${id}…`, async () => {
        await putSceneAndRefresh({ ...scene, devices: [...scene.devices, device] });
        set({ selectedDeviceId: id, selection: [], notice: `Added ${id}` });
      });
      afterSceneEdit();
    },

    duplicateDevice: async (deviceId) => {
      const scene = get().scene;
      if (!scene) return;
      const src = scene.devices.find((d) => d.id === deviceId);
      if (!src) return;
      const id = nextDeviceId(src.kind);
      // Offset the copy so it does not sit exactly on the original (5 m in x,
      // clamped-free: a manual nudge is expected after duplicating anyway).
      const copy: Device = {
        ...src,
        id,
        name: `${src.name} copy`,
        position: [src.position[0] + 5, src.position[1], src.position[2]] as Vec3,
        // Deep-copy the antenna so edits to the copy don't mutate the original.
        antenna: { ...src.antenna },
        orientation_deg: [...src.orientation_deg] as Vec3,
      };
      // A routed copy takes the route along (start = the copy's position).
      if (src.route) copy.route = shiftRoute(src.route, [5, 0, 0], copy.position);
      await run(`Duplicating ${deviceId}…`, async () => {
        await putSceneAndRefresh({ ...scene, devices: [...scene.devices, copy] });
        set({ selectedDeviceId: id, selection: [], notice: `Duplicated ${deviceId} → ${id}` });
      });
      afterSceneEdit();
    },

    deleteDevice: async (deviceId) => {
      const scene = get().scene;
      if (!scene) return;
      let removed = false;
      await run(`Removing ${deviceId}…`, async () => {
        // The id also leaves every actor's attached devices (one save).
        await putSceneAndRefresh(sceneWithoutDevices(scene, new Set([deviceId])));
        removed = true;
        if (get().selectedDeviceId === deviceId) set({ selectedDeviceId: null });
        noticeRemoved(deviceId);
      });
      if (removed) afterEntityRemoval();
      else afterSceneEdit();
    },

    clearDevices: async () => {
      const scene = get().scene;
      if (!scene || scene.devices.length === 0) return;
      let removed = false;
      await run("Clearing radio devices…", async () => {
        await putSceneAndRefresh(sceneWithoutDevices(scene, new Set(scene.devices.map((d) => d.id))));
        removed = true;
        set({ selectedDeviceId: null, notice: "Cleared all radio devices" });
      });
      if (removed) afterEntityRemoval();
      else afterSceneEdit();
    },

    // ---------------------------------------------------- actor editing

    addActor: async (kind) => {
      const scene = get().scene;
      if (!scene) return;
      const id = nextActorId(kind);
      const d = ACTOR_DEFAULTS[kind];
      // Seed the kind's defaults client-side; backend re-applies them anyway.
      const actor: Actor = {
        id,
        name: kind === "car" ? "Car" : kind === "human" ? "Human" : kind === "uav" ? "UAV" : "Object",
        kind,
        shape: { type: "box", size_m: [...d.size_m], mesh_ref: null },
        rf_material_id: d.rf_material_id,
        // UAVs spawn hovering above the scene center; ground actors spawn at
        // it (actor position.z is the shape's base). The hover height is
        // bounds-aware: a fixed +15 m used to place the drone ABOVE the whole
        // geometry in indoor scenes (bounds top 14 m -> z 15 = an off-scene
        // speck; "Add UAV" looked like it did nothing).
        position: (() => {
          const c = sceneCenter();
          if (kind !== "uav") return c;
          const b = get().sceneBounds;
          const indoor = get().resolvedEnvironment === "indoor";
          if (!b) return [c[0], c[1], indoor ? 2 : 15];
          const z = indoor
            ? // just below the ceiling, but always above the floor
              Math.max(b.min[2] + 1, b.max[2] - 1)
            : // 15 m AGL, clamped to stay near the geometry it flies over
              Math.min(b.min[2] + 15, b.max[2] + 5);
          return [c[0], c[1], z];
        })(),
        orientation_deg: [0, 0, 0],
        trajectory: null,
        attached_device_ids: [],
        color: d.color,
      };
      await run(`Adding ${id}…`, async () => {
        await putSceneAndRefresh({ ...scene, actors: [...scene.actors, actor] });
        set({ selectedActorId: id, selection: [], selectedDeviceId: null, notice: `Added ${id}` });
      });
      afterSceneEdit();
    },

    updateActor: async (actorId, patch) => {
      const scene = get().scene;
      if (!scene) return;
      const prev = scene.actors.find((a) => a.id === actorId);
      const actors = scene.actors.map((a) => (a.id === actorId ? { ...a, ...patch } : a));
      // Attached devices ride along: moving the actor translates its antennas
      // by the same delta, so "UAV with an RX on top" stays a valid RF
      // endpoint after every drag (rays terminate at devices, not actors).
      let devices = scene.devices;
      if (patch.position && prev && prev.attached_device_ids.length > 0) {
        const d: Vec3 = [
          patch.position[0] - prev.position[0],
          patch.position[1] - prev.position[1],
          patch.position[2] - prev.position[2],
        ];
        devices = scene.devices.map((dev) =>
          prev.attached_device_ids.includes(dev.id)
            ? {
                ...dev,
                position: [
                  dev.position[0] + d[0],
                  dev.position[1] + d[1],
                  dev.position[2] + d[2],
                ] as Vec3,
              }
            : dev,
        );
      }
      await run("Updating actor…", async () => {
        await putSceneAndRefresh({ ...scene, actors, devices });
        set({ notice: `Updated ${actorId}` });
        afterSceneEdit(poseChanged(prev, patch));
      });
    },

    attachDeviceToActor: async (actorId, kind, existingId) => {
      const scene = get().scene;
      if (!scene) return;
      const actor = scene.actors.find((a) => a.id === actorId);
      if (!actor) return;
      const mount: Vec3 = [
        actor.position[0],
        actor.position[1],
        actor.position[2] + actor.shape.size_m[2] + 0.1,
      ];
      if (existingId !== undefined) {
        const existing = scene.devices.find((d) => d.id === existingId);
        if (!existing) return;
        if (existing.route) {
          set({ notice: `${existingId} follows its own route. Remove its route to attach it.` });
          return;
        }
        const rider = riderActorId(scene, existingId);
        if (rider) {
          set({ notice: `${existingId} rides ${rider}. Detach it in ${rider}'s Attached devices first.` });
          return;
        }
        let moved = false;
        await run(`Moving ${existingId} onto ${actorId}…`, async () => {
          await putSceneAndRefresh({
            ...scene,
            devices: scene.devices.map((d) => (d.id === existingId ? { ...d, position: mount } : d)),
            actors: scene.actors.map((a) =>
              a.id === actorId ? { ...a, attached_device_ids: [...a.attached_device_ids, existingId] } : a,
            ),
          });
          moved = true;
          set({ notice: `Moved ${existingId} onto ${actorId}. Undo puts it back.` });
        });
        afterSceneEdit(moved);
        return;
      }
      const id = nextDeviceId(kind);
      const isTx = kind === "tx";
      // Mount the antenna on top of the actor's shape so it clears the body
      // (a UAV's own airframe would otherwise occlude the boresight).
      const device: Device = {
        id,
        name: `${actor.name || actor.id} ${kind.toUpperCase()}`,
        kind,
        position: mount,
        orientation_deg: [0, 0, 0],
        power_dbm: 30,
        antenna: {
          pattern: isTx ? "tr38901" : "iso",
          polarization: isTx ? "V" : "cross",
          num_rows: 1,
          num_cols: 1,
        },
        color: isTx ? "#ff0000" : "#2e9bff",
      };
      const actors = scene.actors.map((a) =>
        a.id === actorId
          ? { ...a, attached_device_ids: [...a.attached_device_ids, id] }
          : a,
      );
      await run(`Attaching ${id} to ${actorId}…`, async () => {
        await putSceneAndRefresh({
          ...scene,
          devices: [...scene.devices, device],
          actors,
        });
        set({
          notice:
            `Attached ${id} to ${actorId} — it follows the actor and takes ` +
            `part in path simulation like any ${kind.toUpperCase()}`,
        });
      });
      afterSceneEdit();
    },

    setHighlightedWaypoint: (hw) => set({ highlightedWaypoint: hw }),

    duplicateActor: async (actorId) => {
      const scene = get().scene;
      if (!scene) return;
      const src = scene.actors.find((a) => a.id === actorId);
      if (!src) return;
      const id = nextActorId(src.kind);
      const copy: Actor = {
        ...src,
        id,
        name: `${src.name} copy`,
        position: [src.position[0] + 5, src.position[1], src.position[2]] as Vec3,
        orientation_deg: [...src.orientation_deg] as Vec3,
        // Deep-copy nested structures so editing the copy is independent.
        shape: { ...src.shape, size_m: [...src.shape.size_m] as Vec3 },
        trajectory: src.trajectory
          ? {
              ...src.trajectory,
              waypoints: src.trajectory.waypoints.map((w) => [...w] as Vec3),
            }
          : null,
        // A duplicated actor must not re-attach the original's devices (a device
        // belongs to one actor); start the copy unattached.
        attached_device_ids: [],
      };
      await run(`Duplicating ${actorId}…`, async () => {
        await putSceneAndRefresh({ ...scene, actors: [...scene.actors, copy] });
        set({
          selectedActorId: id,
          selection: [],
          selectedDeviceId: null,
          notice: `Duplicated ${actorId} → ${id}`,
        });
      });
      afterSceneEdit();
    },

    deleteActor: async (actorId) => {
      const scene = get().scene;
      if (!scene) return;
      const actors = scene.actors.filter((a) => a.id !== actorId);
      let removed = false;
      await run(`Removing ${actorId}…`, async () => {
        await putSceneAndRefresh({ ...scene, actors });
        removed = true;
        if (get().selectedActorId === actorId) set({ selectedActorId: null });
        noticeRemoved(actorId);
      });
      if (removed) afterEntityRemoval();
      else afterSceneEdit();
    },

    // ---------------------------------------------------- viewer filters

    setPathTypeFilter: (f) => set({ pathTypeFilter: f }),
    toggleLinkDevice: (id) => {
      const cur = get().hiddenLinkDevices;
      set({
        hiddenLinkDevices: cur.includes(id)
          ? cur.filter((x) => x !== id)
          : [...cur, id],
      });
    },
    setHiddenLinkDevices: (ids) => set({ hiddenLinkDevices: ids }),
    toggleMaterialFilter: (id) => {
      const cur = get().materialFilter;
      set({
        materialFilter: cur.includes(id)
          ? cur.filter((x) => x !== id)
          : [...cur, id],
      });
    },
    setMaterialFilter: (ids) => set({ materialFilter: ids }),

    togglePrimVisibility: (primId) => {
      const cur = get().hiddenPrims;
      set({
        hiddenPrims: cur.includes(primId)
          ? cur.filter((id) => id !== primId)
          : [...cur, primId],
      });
    },
    setStrongestN: (n) => set({ strongestN: n }),
    setMinPowerDbm: (p) => set({ minPowerDbm: p }),
    setColorBy: (c) => set({ colorBy: c }),
    setLineWidthByPower: (on) => set({ lineWidthByPower: on }),

    // ---------------------------------------------------- trajectory

    simulateTrajectory: async ({ start_m, end_m, num_points, dt_s, ue_id, follow_terrain, follow_height_m, routes, include_static_rx, serving_tx_id, handover }) => {
      const pid = get().projectId;
      if (!pid) return;
      await run("Simulating trajectory…", async () => {
        await pendingSceneSaves;
        const result = await api.simulateTrajectory(pid, {
          config: get().pathsConfig,
          ue_id: ue_id ?? null,
          start_m: routes ? null : start_m,
          end_m: routes ? null : end_m,
          routes: routes ?? null,
          num_points,
          dt_s,
          follow_terrain: follow_terrain ?? false,
          ...(follow_height_m !== undefined ? { follow_height_m } : {}),
          // Fixed + moving UEs in one solve (only meaningful with routes).
          ...(include_static_rx !== undefined && routes
            ? { include_static_rx }
            : {}),
          ...(serving_tx_id !== undefined ? { serving_tx_id } : {}),
          // Per-step A3 handover (serving-TX re-selection + event log).
          ...(handover ? { handover } : {}),
          // Request per-waypoint ray paths so the viewer can render live rays
          // during playback/scrub (feature: trajectory live rays).
          include_paths: true,
        });
        if (get().projectId !== pid) return;
        // Every trajectory run moves a receiver (the UE, or the receiver an
        // actor carries): the checklist's motion step is done.
        get().noteFirstRun("motion");
        set({
          ...motionLayers("trajectory"),
          trajectory: result,
          trajFrame: 0,
          trajUeFrames: {},
          trajPlaying: false,
          ...resultsMode("trajectory"),
          notice: `Trajectory: ${result.samples.length} sample(s) via ${result.backend} backend`,
        });
        stampResult("trajectory");
        await refetchSceneInner();
      });
    },

    setTrajFrame: (frame) => {
      // Master control: individual UE scrub offsets reset so "play all" /
      // the master slider always moves every UE together.
      if (Object.keys(get().trajUeFrames).length > 0) set({ trajUeFrames: {} });
      const traj = get().trajectory;
      const max = traj ? Math.max(0, trajectorySteps(traj) - 1) : 0;
      set({ ...motionLayers("trajectory"), trajFrame: Math.max(0, Math.min(max, frame)) });
    },
    setTrajPlaying: (playing) => void playMotion("trajectory", playing),
    setTrajSpeed: (speed) => set({ trajSpeed: speed }),
    setTrajLoop: (loop) => set({ trajLoop: loop }),

    // ---------------------------------------------------- scenario playback

    simulateScenario: async ({ num_frames, dt_s, include_paths, sensing, trajectory_result_id }) => {
      const pid = get().projectId;
      if (!pid) return;
      await run(sensing ? "Simulating scenario with sensing…" : "Simulating scenario…", async () => {
        await pendingSceneSaves;
        // Read before the POST: the run moves a receiver only when the scene
        // it runs on has a routed RX or an RX riding an actor with a
        // trajectory (moving only the car does not count).
        const movesReceiver = scenarioMovesReceiver(get().scene);
        const result = await api.simulateScenario(pid, {
          config: get().pathsConfig,
          num_frames,
          dt_s,
          include_paths,
          ...(trajectory_result_id && { trajectory_result_id }),
          // Key omitted when off: a pre-sensing backend rejects unknown keys.
          ...(sensing ? { sensing } : {}),
        });
        if (get().projectId !== pid) return;
        if (movesReceiver) get().noteFirstRun("motion");
        const summary = scenarioSensingSummary(result);
        set({
          scenario: result,
          ...motionLayers("scenario"),
          scenarioFrame: 0,
          scenarioPlaying: false,
          ...resultsMode("scenario"),
          notice:
            `Scenario: ${result.frames.length} frame(s) via ${result.backend} backend` +
            (summary ? formatSensingNotice(summary) : ""),
        });
        stampResult("scenario");
        await refetchSceneInner(); // a ResultSetRef (kind 'scenario') was appended
      });
    },

    retrackScenario: async (tracking, fusion) => {
      const pid = get().projectId;
      const source = get().scenario;
      if (!pid || !source) return;
      const association = tracking.association ?? "oracle";
      await run("Retracking the loaded scenario…", async () => {
        // Truth-free rows only (never the oracle picks / true SNR of a CFAR run).
        const plan = planRetrack(source, association);
        if (plan.rows === null) throw new Error(`Cannot retrack ${source.result_id}: ${plan.blocked}`);
        const detections = plan.rows;
        const result = await api.retrack(pid, source.result_id, {
          detections,
          tracking,
          ...(fusion ? { fusion } : {}),
        });
        const summary = scenarioSensingSummary(result);
        set({
          scenario: result,
          showScenario: true,
          scenarioFrame: 0,
          scenarioPlaying: false,
          ...resultsMode("scenario"),
          notice:
            `Retrack of ${source.result_id} (${association}, ${detections.length} detections)` +
            (summary ? formatSensingNotice(summary) : ""),
        });
        stampResult("scenario");
        await refetchSceneInner(); // a ResultSetRef (kind 'scenario', backend 'retrack')
      });
    },

    setScenarioFrame: (frame) => {
      const sc = get().scenario;
      const max = sc ? sc.frames.length - 1 : 0;
      set({ ...motionLayers("scenario"), scenarioFrame: Math.max(0, Math.min(max, frame)) });
    },
    setScenarioPlaying: (playing) => void playMotion("scenario", playing),
    setScenarioSpeed: (speed) => set({ scenarioSpeed: speed }),
    setScenarioLoop: (loop) => set({ scenarioLoop: loop }),

    // ---------------------------------------------------- channel analysis

    analyzeChannel: async (txId, rxId, numCfrPoints, scsKhz, opts) => {
      const pid = get().projectId;
      if (!pid) return;
      // Remember the pair (and SCS) so auto-update can re-run the same analysis
      // after scene changes (device moves, live sync, material edits).
      setLastChannelArgs({ txId, rxId, numCfrPoints, scsKhz });
      await run("Analyzing channel…", async () => {
        await pendingSceneSaves;
        const result = await api.analyzeChannel(pid, {
          config: get().pathsConfig,
          tx_id: txId,
          rx_id: rxId,
          // Only send num_cfr_points when provided so the backend default holds.
          ...(numCfrPoints !== undefined ? { num_cfr_points: numCfrPoints } : {}),
          // Likewise the SCS: omit to let the backend default (30 kHz) hold.
          ...(scsKhz !== undefined ? { subcarrier_spacing_khz: scsKhz } : {}),
          // Manual analyses persist (kind "channel") so the dashboard survives
          // reload; auto-reruns stay interactive-only to not spam results/.
          ...(opts?.persist ? { persist: true } : {}),
        });
        // A debounced/auto analysis can land AFTER a project switch; writing
        // it would show the old scene's channel in the new project (audit B4).
        if (get().projectId !== pid) return;
        set({
          channelResult: result,
          notice:
            `Channel ${result.tx_id}→${result.rx_id}: ${result.num_paths} path(s) via ` +
            `${result.backend} backend`,
        });
        stampResult("channel");
        // A persisted analysis appended a ResultSetRef -> refresh the scene so
        // the history browser shows the new run.
        if (opts?.persist) await refetchSceneInner();
      });
    },

    clearChannel: () => {
      // An explicit clear also forgets the pair so auto-update stops
      // resurrecting an analysis the user dismissed.
      setLastChannelArgs(null);
      set({ channelResult: null });
    },

    pinAbBaseline: () => {
      const { pathResults, channelResult } = get();
      if (!pathResults && !channelResult) {
        set({
          notice:
            "Nothing to pin yet — simulate paths or run a channel analysis first",
        });
        return;
      }
      set({
        abBaseline: {
          pinnedAt: new Date().toISOString(),
          paths: pathResults,
          channel: channelResult,
        },
        notice: "Pinned current results as baseline A",
      });
    },

    clearAbBaseline: () => set({ abBaseline: null, notice: "Cleared baseline A" }),

    // -------------------------------------------- live sync + screenshot

    setLiveMode: (on) => {
      set({ liveMode: on });
      if (on) startLivePoll();
      else stopLivePoll();
    },

    setSendScreenshot: (on) => set({ sendScreenshot: on }),
    setSuggestions: (resp) => set({ suggestions: resp, decisions: {} }),
    setSendTextureCrops: (on) => set({ sendTextureCrops: on }),

    registerViewportCapture: (fn) => {
      viewportCapture = fn;
    },

    captureViewport: () => {
      const shot = viewportCapture ? viewportCapture() : null;
      if (shot) set({ lastViewportShot: shot });
      return shot;
    },

    registerMultiViewCapture: (fn) => {
      multiViewCapture = fn;
    },

    captureMultiView: () => {
      const shots = multiViewCapture ? multiViewCapture() : [];
      // Remember the first view as the "last shot" thumbnail (parity with the
      // single-capture path).
      if (shots.length > 0) set({ lastViewportShot: shots[0] });
      return shots;
    },

    registerSurfaceProbe: (fn) => {
      surfaceProbe = fn;
    },
    surfaceZAt: (x, y, belowZ) => (surfaceProbe ? surfaceProbe(x, y, belowZ) : null),

    registerAgentCapture: (fn) => {
      agentCapture = fn;
    },

    captureAgentViews: (meshName) => (agentCapture ? agentCapture(meshName) : []),

    dismissError: () => set({ error: null }),
    dismissNotice: () => set({ notice: null }),
    dismissUndoOffer: () => set({ undoOffer: null }),
    notify: (message) => set({ notice: message }),
    notifyError: (message) => set({ error: message }),
    withBusy: async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
      set({ busy: label, notice: null });
      try {
        return await fn();
      } finally {
        set({ busy: null });
      }
    },
  };
}));

if (import.meta.env.DEV) {
  window.__stwStore = useAppStore;
}
