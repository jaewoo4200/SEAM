/**
 * Thin typed fetch wrappers for every backend endpoint.
 *
 * All URLs are relative "/api/..." so the Vite dev proxy (and any production
 * reverse proxy) can route them to the FastAPI backend without CORS.
 * Non-2xx responses throw ApiError carrying the backend's `detail` message.
 */

import type {
  AgentApplyRequest,
  AgentApplyResponse,
  AgentCancelResponse,
  AgentStartRequest,
  AgentStartResponse,
  AgentTrace,
  AIModelsResponse,
  AIProviderStatus,
  AISettings,
  AISettingsUpdate,
  AodtExportRequest,
  AodtExportSummary,
  ImportAodtRequest,
  ImportAodtResponse,
  MeasurementImportRequest,
  MeasurementImportResponse,
  ApplyRulesRequest,
  ApplySuggestionsRequest,
  AssignRequest,
  AssignResponse,
  ExplainValidationResponse,
  GenerateRulesRequest,
  GenerateRulesResponse,
  BackendCapabilities,
  DeviceImportResponse,
  EngineListResponse,
  BatchAssignRequest,
  BeamformingRequest,
  BeamformingResult,
  ChannelAnalysisRequest,
  ChannelAnalysisResult,
  CompileResult,
  DatasetDeleteResponse,
  DatasetGenerateRequest,
  DatasetInfo,
  DatasetListResponse,
  DisambiguationReport,
  DisambiguationRequest,
  HealthResponse,
  MaterialImpactReport,
  MaterialImpactRequest,
  MaskUploadResponse,
  MaterialSuggestionResponse,
  MeshRadioMapRequest,
  MeshRadioMapResultSet,
  OsmImportRequest,
  OsmImportResponse,
  PathResultSet,
  PathSimulateRequest,
  FrameRayGeometry,
  PdCurveRequest,
  PdCurveResult,
  PlaybackBuildRequest,
  PlaybackResultSet,
  SensorManifestResponse,
  ProjectCreateRequest,
  ProjectDeleteResponse,
  ProjectInfo,
  RadioMapResultSet,
  ResultsPruneRequest,
  ResultsPruneResponse,
  RFDataExportSummary,
  ChannelNpzExportRequest,
  ChannelNpzExportSummary,
  RFMaterial,
  RFMaterialLibrary,
  ChannelSweepRequest,
  ChannelSweepResult,
  ImportJobStatus,
  MaterialImportRequest,
  MaterialImportResponse,
  ProjectDuplicateRequest,
  ProjectRenameRequest,
  RadioMapSweepRequest,
  RadioMapSweepResult,
  ResultLabelRequest,
  ResultSetRef,
  RetrackRequest,
  SceneImportResult,
  ISACRequest,
  ISACResultSet,
  BackgroundEnsembleRequest,
  SensingBackgroundEnsembleResultSet,
  SensingCoverageRequest,
  SensingCoverageResultSet,
  SensingDatasetExportRequest,
  SensingDatasetExportResult,
  SensingResultSet,
  SensingSimulateRequest,
  ScenarioResultSet,
  ScenarioSimulateRequest,
  Scene,
  SceneBounds,
  SceneHistoryDepth,
  SceneHistoryStep,
  ScenePositions,
  SpectrogramRequest,
  SpectrogramResult,
  TrajectoryValidationReport,
  TrajectoryValidationRequest,
  SegmentationApplyRequest,
  SegmentationApplyResponse,
  SegmentationJobStart,
  SegmentationJobStatus,
  SegmentationPreviewRequest,
  SegmentationPreviewResponse,
  SegmentationUndoRequest,
  SegmentationUndoResponse,
  SimulateRequest,
  SplitPartsRequest,
  SplitPartsResponse,
  SuggestMaterialsRequest,
  TrajectoryImportResponse,
  TrajectoryResultSet,
  TrajectorySimulateRequest,
  ValidationReport,
} from "../types/api";

const BASE = "/api";

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/**
 * A FastAPI validation detail (a list of {loc, msg}) as one readable line:
 * the first entry's msg without pydantic's "Value error, " prefix. When its
 * loc names a device index (["body", "devices", 1, "route"]) and the text
 * does not already start with that device's id (taken from the request
 * body), it reads "devices[1]: <msg>". Null when `d` is not such a list.
 */
export function validationDetailText(d: unknown, requestBody?: unknown): string | null {
  if (!Array.isArray(d) || d.length === 0) return null;
  const first: unknown = d[0];
  if (first === null || typeof first !== "object" || typeof (first as { msg?: unknown }).msg !== "string") {
    return null;
  }
  const msg = (first as { msg: string }).msg.replace(/^Value error, /, "");
  const loc = (first as { loc?: unknown }).loc;
  const at = Array.isArray(loc) ? loc.indexOf("devices") : -1;
  const index = at >= 0 ? (loc as unknown[])[at + 1] : undefined;
  if (typeof index !== "number") return msg;
  const devices = (requestBody as { devices?: unknown } | null | undefined)?.devices;
  const id = Array.isArray(devices) ? (devices[index] as { id?: unknown } | undefined)?.id : undefined;
  if (typeof id === "string" && msg.startsWith(id)) return msg;
  return `devices[${index}]: ${msg}`;
}

async function parseError(res: Response, requestBody?: unknown): Promise<ApiError> {
  let detail = `${res.status} ${res.statusText}`;
  try {
    const data: unknown = await res.json();
    if (data !== null && typeof data === "object" && "detail" in data) {
      const d = (data as { detail: unknown }).detail;
      const listed = validationDetailText(d, requestBody);
      // Some endpoints (e.g. delete-conflict) return a structured detail with
      // a human message + prim_ids; surface the message when present.
      if (typeof d === "string") detail = d;
      else if (listed !== null) detail = listed;
      else if (d !== null && typeof d === "object" && "message" in d) {
        detail = String((d as { message: unknown }).message);
      } else detail = JSON.stringify(d);
    }
  } catch {
    // non-JSON error body; keep the status text
  }
  return new ApiError(res.status, detail);
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  let res: Response;
  try {
    res = await fetch(BASE + path, init);
  } catch (err) {
    throw new ApiError(0, `backend unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) throw await parseError(res, body);
  return (await res.json()) as T;
}

/** Multipart POST (FormData). Do NOT set Content-Type: the browser adds the
 *  multipart boundary. Used by the scene-import upload. */
async function postForm<T>(path: string, form: FormData): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, { method: "POST", body: form });
  } catch (err) {
    throw new ApiError(0, `backend unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as T;
}

export const api = {
  // health
  health: () => request<HealthResponse>("GET", "/health"),

  // solver backends + their capability bags (GET /api/backends).
  listBackends: () => request<BackendCapabilities[]>("GET", "/backends"),

  // compute engines
  getEngines: (refresh = false) =>
    request<EngineListResponse>("GET", `/engines${refresh ? "?refresh=true" : ""}`),

  // projects
  listProjects: () => request<ProjectInfo[]>("GET", "/projects"),
  createProject: (req: ProjectCreateRequest) => request<ProjectInfo>("POST", "/projects", req),
  getProject: (pid: string) => request<ProjectInfo>("GET", `/projects/${pid}`),
  // Permanently remove a project folder (404 on unknown id).
  deleteProject: (pid: string) =>
    request<ProjectDeleteResponse>("DELETE", `/projects/${pid}`),
  // Rename a project's display name (folder id is unchanged).
  renameProject: (pid: string, req: ProjectRenameRequest) =>
    request<ProjectInfo>("PATCH", `/projects/${pid}`, req),
  // Deep-copy a project folder into a new project (what-if experiments).
  duplicateProject: (pid: string, req: ProjectDuplicateRequest = {}) =>
    request<ProjectInfo>("POST", `/projects/${pid}/duplicate`, req),
  // Import a Mitsuba/Sionna scene XML (+ optional companion mesh files) as a
  // new project. `form` carries: file (the .xml), project_id, name,
  // environment, and zero or more `meshes` file parts.
  importScene: (form: FormData) => postForm<SceneImportResult>("/projects/import", form),
  // Background import: start returns a job id immediately (no frozen button
  // during a minutes-long campus bundle); poll importSceneJob until it leaves
  // "running" (phases: extracting -> parsing -> converting -> writing).
  importSceneStart: (form: FormData) =>
    postForm<{ job_id: string }>("/projects/import/start", form),
  importSceneJob: (jobId: string) =>
    request<ImportJobStatus>("GET", `/projects/import/jobs/${encodeURIComponent(jobId)}`),
  // One-shot OpenStreetMap import: building footprints in a rectangle around
  // a lat/lon, extruded + RF-preassigned (needs internet for Overpass).
  importOsm: (req: OsmImportRequest) =>
    request<OsmImportResponse>("POST", "/projects/import-osm", req),

  // scene
  getScene: (pid: string) => request<Scene>("GET", `/projects/${pid}/scene`),
  // Positions-only live feed for the 2s Live-sync poll (device/actor poses
  // with live-state overlay applied; ~100 bytes vs the multi-MB full scene).
  scenePositions: (pid: string) =>
    request<ScenePositions>("GET", `/projects/${pid}/scene/positions`),
  sceneBounds: (pid: string) => request<SceneBounds>("GET", `/projects/${pid}/scene/bounds`),
  putScene: (pid: string, scene: Scene) => request<Scene>("PUT", `/projects/${pid}/scene`, scene),
  // How many undo / redo steps the server-side history holds (survives scene
  // reloads that a client-side counter would miss, e.g. after a split).
  // Only steps that change authored content count.
  sceneHistoryDepth: (pid: string) =>
    request<SceneHistoryDepth>("GET", `/projects/${pid}/scene/history`),
  // Undo / redo one authored edit; the response says what changed. 404 =
  // nothing left. Result references are never touched by either.
  undoScene: (pid: string) => request<SceneHistoryStep>("POST", `/projects/${pid}/scene/undo`),
  redoScene: (pid: string) => request<SceneHistoryStep>("POST", `/projects/${pid}/scene/redo`),
  // v0.1.17 route kept for scripts: N undos, bare Scene response.
  restoreScene: (pid: string, steps = 1) =>
    request<Scene>("POST", `/projects/${pid}/scene/restore?steps=${steps}`),
  validateScene: (pid: string) =>
    request<ValidationReport>("POST", `/projects/${pid}/scene/validate`),

  // rf materials + assignment
  getMaterials: (pid: string) => request<RFMaterialLibrary>("GET", `/projects/${pid}/rf/materials`),
  putMaterial: (pid: string, mat: RFMaterial) =>
    request<RFMaterialLibrary>("PUT", `/projects/${pid}/rf/materials/${mat.id}`, mat),
  deleteMaterial: (pid: string, materialId: string) =>
    request<RFMaterialLibrary>("DELETE", `/projects/${pid}/rf/materials/${materialId}`),
  // Portable material library: export the whole library, or merge one in
  // (colliding ids are renamed, not overwritten).
  exportMaterials: (pid: string) =>
    request<RFMaterialLibrary>("GET", `/projects/${pid}/rf/materials/export`),
  importMaterials: (pid: string, req: MaterialImportRequest) =>
    request<MaterialImportResponse>("POST", `/projects/${pid}/rf/materials/import`, req),
  assign: (pid: string, req: AssignRequest) =>
    request<AssignResponse>("POST", `/projects/${pid}/rf/assign`, req),
  unassign: (pid: string, primIds: string[]) =>
    request<AssignResponse>("POST", `/projects/${pid}/rf/unassign`, { prim_ids: primIds }),
  batchAssign: (pid: string, req: BatchAssignRequest) =>
    request<AssignResponse>("POST", `/projects/${pid}/rf/batch-assign`, req),

  // ai
  // Global local-AI endpoints/models, persisted server-side in
  // ~/.seam/settings.json. PUT applies without a backend restart.
  getAiSettings: () => request<AISettings>("GET", "/settings/ai"),
  putAiSettings: (req: AISettingsUpdate) =>
    request<AISettings>("PUT", "/settings/ai", req),
  aiStatus: (pid: string) => request<AIProviderStatus[]>("GET", `/projects/${pid}/ai/status`),
  // Per-provider selectable models (drives the model picker in the AI panel).
  aiModels: (pid: string) => request<AIModelsResponse>("GET", `/projects/${pid}/ai/models`),
  // AI rule authoring + validation explains (natural-language flows).
  aiGenerateRules: (pid: string, req: GenerateRulesRequest) =>
    request<GenerateRulesResponse>("POST", `/projects/${pid}/ai/generate-rules`, req),
  aiApplyRules: (pid: string, req: ApplyRulesRequest) =>
    request<MaterialSuggestionResponse>("POST", `/projects/${pid}/ai/apply-rules`, req),
  aiExplainValidation: (pid: string) =>
    request<ExplainValidationResponse>(
      "POST",
      `/projects/${pid}/ai/explain-validation`,
      {},
    ),
  suggestMaterials: (pid: string, req: SuggestMaterialsRequest) =>
    request<MaterialSuggestionResponse>("POST", `/projects/${pid}/ai/suggest-materials`, req),
  applySuggestions: (pid: string, req: ApplySuggestionsRequest) =>
    request<AssignResponse>("POST", `/projects/${pid}/ai/apply-suggestions`, req),

  // material segmentation (multi-material building split)
  // color_heuristic / user_png answer inline (SegmentationPreviewResponse);
  // vlm_tile_vote returns a {job_id} to poll via segmentationJob.
  previewSegmentation: (pid: string, req: SegmentationPreviewRequest) =>
    request<SegmentationPreviewResponse | SegmentationJobStart>(
      "POST",
      `/projects/${pid}/segmentation/preview`,
      req,
    ),
  segmentationJob: (pid: string, jobId: string) =>
    request<SegmentationJobStatus>("GET", `/projects/${pid}/segmentation/jobs/${jobId}`),
  uploadSegmentationMask: (pid: string, form: FormData) =>
    postForm<MaskUploadResponse>(`/projects/${pid}/segmentation/upload-mask`, form),
  applySegmentation: (pid: string, req: SegmentationApplyRequest) =>
    request<SegmentationApplyResponse>("POST", `/projects/${pid}/segmentation/apply`, req),
  splitParts: (pid: string, req: SplitPartsRequest) =>
    request<SplitPartsResponse>("POST", `/projects/${pid}/segmentation/split-parts`, req),
  undoSegmentation: (pid: string, req: SegmentationUndoRequest) =>
    request<SegmentationUndoResponse>("POST", `/projects/${pid}/segmentation/undo`, req),

  // Device / trajectory JSON import (cartesian or geographic, auto-detected).
  importDevices: (pid: string, body: unknown) =>
    request<DeviceImportResponse>("POST", `/projects/${pid}/import/devices`, body),
  importTrajectory: (pid: string, body: unknown) =>
    request<TrajectoryImportResponse>("POST", `/projects/${pid}/import/trajectory`, body),
  importTemplates: () => request<unknown>("GET", `/import/templates`),

  // SEAM-Agent (AI material authoring): start an agentic job over multi-view
  // captures of one prim, poll its live activity trace, then apply the accepted
  // segments (same GLB-rewrite + undo semantics as the material split).
  agentStart: (pid: string, req: AgentStartRequest) =>
    request<AgentStartResponse>("POST", `/projects/${pid}/agent/material-assignment/start`, req),
  agentTrace: (pid: string, jobId: string) =>
    request<AgentTrace>("GET", `/projects/${pid}/agent/material-assignment/${jobId}/trace`),
  agentCancel: (pid: string, jobId: string) =>
    request<AgentCancelResponse>(
      "POST",
      `/projects/${pid}/agent/material-assignment/${jobId}/cancel`,
    ),
  agentApply: (pid: string, jobId: string, req: AgentApplyRequest) =>
    request<AgentApplyResponse>(
      "POST",
      `/projects/${pid}/agent/material-assignment/${jobId}/apply`,
      req,
    ),

  // calibration: RF-sensing disambiguation (rank candidate materials by fit).
  disambiguate: (pid: string, req: DisambiguationRequest) =>
    request<DisambiguationReport>("POST", `/projects/${pid}/calibrate/disambiguate`, req),

  // analysis: material-aware vs single-material baseline channel impact.
  materialImpact: (pid: string, req: MaterialImpactRequest) =>
    request<MaterialImpactReport>("POST", `/projects/${pid}/analyze/material-impact`, req),

  // Measurement log (flight/drive CSV) stored per project; the flight-log
  // validation falls back to it when no rows are pasted. GET 404 = none yet.
  importMeasurementsCsv: (pid: string, req: MeasurementImportRequest) =>
    request<MeasurementImportResponse>(
      "POST",
      `/projects/${pid}/calibrate/measurements/import-csv`,
      req,
    ),
  getMeasurements: (pid: string) =>
    request<MeasurementImportResponse>("GET", `/projects/${pid}/calibrate/measurements`),

  // compile
  compileSionna: (pid: string) => request<CompileResult>("POST", `/projects/${pid}/compile/sionna`),

  // simulation + results
  simulatePaths: (pid: string, req: PathSimulateRequest = {}) =>
    request<PathResultSet>("POST", `/projects/${pid}/simulate/paths`, req),
  // body: simConfig.frameRaysRequest (the limit only when one is set).
  frameRays: (
    pid: string,
    source: "trajectory" | "scenario",
    resultId: string,
    body: { max_returned_paths_per_tx?: number },
  ) =>
    request<FrameRayGeometry>(
      "POST",
      `/projects/${encodeURIComponent(pid)}/results/${source}/${encodeURIComponent(resultId)}/frame-rays`,
      body,
    ),
  simulateRadioMap: (pid: string, req: SimulateRequest = {}) =>
    request<RadioMapResultSet>("POST", `/projects/${pid}/simulate/radio-map`, req),
  // Altitude sweep: one planar radio map per height, auto-labeled + persisted;
  // returns the run ids and a coverage-vs-altitude summary.
  simulateRadioMapSweep: (pid: string, req: RadioMapSweepRequest) =>
    request<RadioMapSweepResult>("POST", `/projects/${pid}/simulate/radio-map-sweep`, req),
  // GET the latest stored result, or a specific historical run by result_id
  // (the result-history browser + A/B compare load older runs this way).
  getPathResults: (pid: string, resultId?: string) =>
    request<PathResultSet>(
      "GET",
      `/projects/${pid}/results/paths${resultId ? `?result_id=${encodeURIComponent(resultId)}` : ""}`,
    ),
  // Latest (or specific) persisted channel analysis — reloads the Metrics
  // dashboard after a refresh instead of starting empty.
  getChannelResult: (pid: string, resultId?: string) =>
    request<ChannelAnalysisResult>(
      "GET",
      `/projects/${pid}/results/channel${resultId ? `?result_id=${encodeURIComponent(resultId)}` : ""}`,
    ),
  getRadioMap: (pid: string, resultId?: string) =>
    request<RadioMapResultSet>(
      "GET",
      `/projects/${pid}/results/radio-map${resultId ? `?result_id=${encodeURIComponent(resultId)}` : ""}`,
    ),
  // Prune stored result files: keep the newest `keep_latest` per kind (0 = drop
  // all), `kinds` null = every kind. Returns the removed/kept result uris.
  pruneResults: (pid: string, req: ResultsPruneRequest = {}) =>
    request<ResultsPruneResponse>("POST", `/projects/${pid}/results/prune`, req),
  // Name / clear the label on a stored run (labeled runs survive pruning).
  labelResult: (pid: string, resultId: string, req: ResultLabelRequest) =>
    request<ResultSetRef>(
      "PATCH",
      `/projects/${pid}/results/${encodeURIComponent(resultId)}/label`,
      req,
    ),
  // Cooperative-cancel the project's in-flight solve at its next checkpoint.
  cancelSolve: (pid: string) =>
    request<Record<string, unknown>>("POST", `/projects/${pid}/simulate/cancel`),

  // mesh radio map: metric draped onto the triangles of selected surfaces.
  simulateMeshRadioMap: (pid: string, req: MeshRadioMapRequest) =>
    request<MeshRadioMapResultSet>("POST", `/projects/${pid}/simulate/mesh-radio-map`, req),
  getMeshRadioMapResult: (pid: string, resultId?: string) =>
    request<MeshRadioMapResultSet>(
      "GET",
      `/projects/${pid}/results/mesh-radio-map${resultId ? `?result_id=${encodeURIComponent(resultId)}` : ""}`,
    ),
  simulateTrajectory: (pid: string, req: TrajectorySimulateRequest) =>
    request<TrajectoryResultSet>("POST", `/projects/${pid}/simulate/trajectory`, req),
  getTrajectory: (pid: string, resultId?: string) =>
    request<TrajectoryResultSet>(
      "GET",
      `/projects/${pid}/results/trajectory${resultId ? `?result_id=${encodeURIComponent(resultId)}` : ""}`,
    ),

  // scenario playback (V2X): actors + devices moved per frame, links + optional paths.
  simulateScenario: (pid: string, req: ScenarioSimulateRequest = {}) =>
    request<ScenarioResultSet>("POST", `/projects/${pid}/simulate/scenario`, req),
  getScenario: (pid: string, resultId?: string) =>
    request<ScenarioResultSet>(
      "GET",
      `/projects/${pid}/results/scenario${resultId ? `?result_id=${encodeURIComponent(resultId)}` : ""}`,
    ),
  // Retrack (#28, v0.1.17): the fusion + tracker of a stored scenario run on
  // external detections (no solve); stored as a new scenario result
  // (backend "retrack", metadata.retrack).
  retrack: (pid: string, resultId: string, req: RetrackRequest) =>
    request<ScenarioResultSet>(
      "POST",
      `/projects/${pid}/results/${encodeURIComponent(resultId)}/retrack`,
      req,
    ),

  // channel analysis: link budget + CIR/CFR + 38.901 path-loss comparison.
  analyzeChannel: (pid: string, req: ChannelAnalysisRequest = {}) =>
    request<ChannelAnalysisResult>("POST", `/projects/${pid}/analyze/channel`, req),
  // Sweep one config field (frequency/power/bandwidth/noise) and chart the
  // link metrics vs that field.
  analyzeChannelSweep: (pid: string, req: ChannelSweepRequest) =>
    request<ChannelSweepResult>("POST", `/projects/${pid}/analyze/channel-sweep`, req),
  // Doppler-time spectrogram (STFT of h(t)) — the first ISAC-facing product.
  analyzeSpectrogram: (pid: string, req: SpectrogramRequest = {}) =>
    request<SpectrogramResult>("POST", `/projects/${pid}/analyze/spectrogram`, req),
  // Flight-log validation: replay measured RX positions, compare measured vs
  // predicted path gain (level-offset aligned, shared calibration math).
  validateTrajectory: (pid: string, req: TrajectoryValidationRequest = {}) =>
    request<TrajectoryValidationReport>(
      "POST",
      `/projects/${pid}/calibrate/validate-trajectory`,
      req,
    ),

  simulateBeamforming: (pid: string, req: BeamformingRequest = {}) =>
    request<BeamformingResult>("POST", `/projects/${pid}/simulate/beamforming`, req),

  // AODT RFData export
  exportRfdata: (pid: string, req: SimulateRequest = {}) =>
    request<RFDataExportSummary>("POST", `/projects/${pid}/export/rfdata`, req),

  // NVIDIA AODT results-schema parquet (409 without pyarrow, 404 without a
  // stored result of the chosen source kind).
  exportAodt: (pid: string, req: AodtExportRequest = {}) =>
    request<AodtExportSummary>("POST", `/projects/${pid}/export/aodt`, req),
  // Import AODT parquet tables from a folder on the BACKEND machine; each kind
  // is persisted as a result set (backend "aodt_import").
  importAodt: (pid: string, req: ImportAodtRequest) =>
    request<ImportAodtResponse>("POST", `/projects/${pid}/results/import-aodt`, req),

  // Per-link channel dataset npz in the AODT/HYRAY layout (one paths solve
  // per UE position; progress arrives over the event socket).
  exportChannelNpz: (pid: string, req: ChannelNpzExportRequest) =>
    request<ChannelNpzExportSummary>(
      "POST", `/projects/${pid}/export/channel-npz`, req,
    ),

  // ML ground-truth datasets: sweep a UE, solve per-position, export arrays.
  generateDataset: (pid: string, req: DatasetGenerateRequest) =>
    request<DatasetInfo>("POST", `/projects/${pid}/datasets/generate`, req),
  listDatasets: (pid: string) =>
    request<DatasetListResponse>("GET", `/projects/${pid}/datasets`),
  // Permanently remove a dataset's files (404 on unknown id).
  deleteDataset: (pid: string, datasetId: string) =>
    request<DatasetDeleteResponse>("DELETE", `/projects/${pid}/datasets/${datasetId}`),
  datasetFileUrl: (pid: string, datasetId: string, filename: string) =>
    `${BASE}/projects/${pid}/datasets/${datasetId}/files/${filename}`,

  // Mitsuba path-traced render of the RF scene; resolves to an object URL.
  renderScene: async (
    pid: string,
    req: { camera_position: number[]; look_at: number[]; fov_deg?: number; width?: number; height?: number; spp?: number },
  ): Promise<string> => {
    const res = await fetch(`${BASE}/projects/${pid}/render`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      let detail = `${res.status} ${res.statusText}`;
      try {
        const data = (await res.json()) as { detail?: unknown };
        if (typeof data.detail === "string") detail = data.detail;
      } catch { /* non-JSON */ }
      throw new ApiError(res.status, detail);
    }
    return URL.createObjectURL(await res.blob());
  },

  // Frame-indexed multimodal sensor data (sensor_data/manifest.json) plus
  // detected drive segments; 404 when the project carries none.
  getSensors: (pid: string) =>
    request<SensorManifestResponse>("GET", `/projects/${pid}/sensors`),
  // Build the GT-vs-DT playback pack: one paths+beamforming solve per
  // manifest frame (long; progress arrives over the simulation_* WS events).
  buildPlayback: (pid: string, req: PlaybackBuildRequest) =>
    request<PlaybackResultSet>("POST", `/projects/${pid}/simulate/playback`, req),
  getPlayback: (pid: string, resultId?: string) =>
    request<PlaybackResultSet>(
      "GET",
      `/projects/${pid}/results/playback${resultId ? `?result_id=${encodeURIComponent(resultId)}` : ""}`,
    ),

  // Radar sensing (RCS): echo paths off every actor bound as a sensing target.
  simulateSensing: (pid: string, req: SensingSimulateRequest = {}) =>
    request<SensingResultSet>("POST", `/projects/${pid}/simulate/sensing`, req),
  getSensingResult: (pid: string, resultId?: string) =>
    request<SensingResultSet>(
      "GET",
      `/projects/${pid}/results/sensing${resultId ? `?result_id=${encodeURIComponent(resultId)}` : ""}`,
    ),
  // ISAC beam trade-off: per-TX comm vs sensing beam and the Pd-rate Pareto.
  simulateIsac: (pid: string, req: ISACRequest = {}) =>
    request<ISACResultSet>("POST", `/projects/${pid}/simulate/isac`, req),
  getIsacResult: (pid: string, resultId?: string) =>
    request<ISACResultSet>(
      "GET",
      `/projects/${pid}/results/isac${resultId ? `?result_id=${encodeURIComponent(resultId)}` : ""}`,
    ),
  // Multistatic sensing coverage of a virtual point target over a height plane.
  simulateSensingCoverage: (pid: string, req: SensingCoverageRequest = {}) =>
    request<SensingCoverageResultSet>("POST", `/projects/${pid}/simulate/sensing-coverage`, req),
  getSensingCoverageResult: (pid: string, resultId?: string) =>
    request<SensingCoverageResultSet>(
      "GET",
      `/projects/${pid}/results/sensing-coverage${resultId ? `?result_id=${encodeURIComponent(resultId)}` : ""}`,
    ),
  // H0 calibration ensemble (#30): background-only re-solves of one scenario
  // frame (perturbed materials / node poses / CFO); the CFAR h0_calibrated source.
  simulateSensingBackgroundEnsemble: (pid: string, req: BackgroundEnsembleRequest) =>
    request<SensingBackgroundEnsembleResultSet>(
      "POST",
      `/projects/${pid}/simulate/sensing-background-ensemble`,
      req,
    ),
  // summary: realizations without their background_h0 paths (GB for a big ensemble).
  getSensingBackgroundEnsembleResult: (pid: string, resultId?: string, summary = false) => {
    const q = new URLSearchParams();
    if (resultId) q.set("result_id", resultId);
    if (summary) q.set("summary", "true");
    const qs = q.toString();
    return request<SensingBackgroundEnsembleResultSet>(
      "GET",
      `/projects/${pid}/results/sensing-background-ensemble${qs ? `?${qs}` : ""}`,
    );
  },

  // Pd vs SNR per detector model (+ Monte Carlo check); pure, not persisted.
  pdCurve: (pid: string, req: PdCurveRequest = {}) =>
    request<PdCurveResult>("POST", `/projects/${pid}/analysis/pd-curve`, req),
  // Scenario sensing frames as an ML dataset zip (links / echoes tables);
  // download it through assetUrl(pid, `${export_dir}/${zip_name}`).
  exportSensingDataset: (pid: string, req: SensingDatasetExportRequest = {}) =>
    request<SensingDatasetExportResult>("POST", `/projects/${pid}/export/sensing-dataset`, req),

  // static project assets (GLB, textures)
  assetUrl: (pid: string, uri: string) => `${BASE}/projects/${pid}/assets/${uri}`,
};
