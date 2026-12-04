/**
 * TypeScript mirror of the backend Pydantic schemas (backend/app/schemas/).
 *
 * Convention decision (HANDOFF.md section 17): JSON keys stay snake_case
 * end-to-end. These types intentionally match the wire format exactly so
 * there is no conversion boundary to drift.
 *
 * This file is the frontend's contract with the backend - edit it only
 * together with the corresponding Pydantic model.
 */

export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];

export type AssignmentStatus =
  | "unassigned"
  | "rule_suggested"
  | "rule_assigned"
  | "ai_suggested"
  | "user_confirmed"
  | "measurement_calibrated"
  | "rejected";

// ----------------------------------------------------------------- scene

export interface Transform {
  translation: Vec3;
  rotation_quat_xyzw: Vec4;
  scale: Vec3;
}

export interface CoordinateSystem {
  type: "local_enu";
  origin_lat_lon_alt: Vec3 | null;
  units: "meters";
}

export interface SceneAssets {
  visual_scene_uri: string | null;
  visual_overlay_uri: string | null;
  tileset_uri: string | null;
}

export interface MeshRef {
  asset_uri: string;
  mesh_name: string;
  primitive_index: number;
  face_group: string | null;
}

export interface VisualBinding {
  material_id: string | null;
  material_name: string | null;
  base_color_texture: string | null;
  base_color_rgba: Vec4 | null;
}

export interface RFBinding {
  material_id: string | null;
  thickness_m: number | null;
  scattering_coefficient: number | null;
  xpd_coefficient: number | null;
  assignment_status: AssignmentStatus;
  assignment_sources: string[];
  confidence: number | null;
}

export interface Prim {
  id: string;
  name: string;
  type: "mesh_primitive" | "group";
  parent_id: string | null;
  semantic_tags: string[];
  mesh_ref: MeshRef | null;
  transform: Transform;
  visual: VisualBinding | null;
  rf: RFBinding;
}

export interface Antenna {
  pattern: string;
  polarization: "V" | "H" | "VH" | "cross";
  num_rows: number;
  num_cols: number;
  // Element spacing in wavelengths (0.5 = half-wavelength); optional for
  // scenes written before the field existed (backend defaults to 0.5).
  vertical_spacing?: number;
  horizontal_spacing?: number;
}

export interface Device {
  id: string;
  name: string;
  kind: "tx" | "rx";
  position: Vec3;
  orientation_deg: Vec3;
  // [vx,vy,vz] m/s (Z-up world). Set -> solved paths carry per-path Doppler.
  velocity_m_s?: Vec3 | null;
  power_dbm: number;
  antenna: Antenna;
  color: string;
  /** The receiver's own route (receivers only). undefined / null = fixed at
   *  position. Removing a route deletes the key, so a route-free body is
   *  unchanged. */
  route?: DeviceRoute | null;
}

/** Pacing mode shared by actor trajectories and receiver routes. */
export type MotionMode = "once" | "loop" | "pingpong";

/** A receiver's own route; waypoints[0] equals Device.position (t = 0). */
export interface DeviceRoute {
  waypoints: Vec3[];
  /** Seconds per waypoint step; ignored while speed_m_s is set. */
  dt_s: number;
  /** Constant travel speed [m/s]: each segment takes length / speed. */
  speed_m_s?: number | null;
  mode: MotionMode;
  /** Parallel to waypoints; a null entry has no orientation of its own. */
  orientations_deg?: (Vec3 | null)[] | null;
}

export interface RadioMapGridConfig {
  cell_size_m: number;
  height_m: number;
  metric: "path_gain_db" | "rss_dbm" | "sinr_db";
  // Region refinement: recenter/resize the sampled patch (world XY meters).
  // null = derive from the scene bounds like before.
  center_xy?: [number, number] | null;
  size_xy?: [number, number] | null;
}

export interface SimulationConfig {
  id: string;
  name: string;
  backend: "auto" | "mock" | "sionna";
  // Compute-engine id from GET /api/engines; null/"builtin" = in-process
  // sionna-rt. Alternate engines currently apply to paths solves.
  engine?: string | null;
  frequency_hz: number;
  max_depth: number;
  tx_ids: string[] | null;
  rx_ids: string[] | null;
  los: boolean;
  reflection: boolean;
  scattering: boolean;
  refraction: boolean;
  diffraction: boolean;
  edge_diffraction: boolean;
  // sionna-rt >= 1.2: diffracted paths in the lit region too (not only shadow).
  diffraction_lit_region: boolean;
  synthetic_array: boolean;
  seed: number;
  /** PathSolver(deterministic=True) for paths solves (plain paths, comm
   *  paths of sensing / ISAC / scenarios): bit-identical path sets across
   *  runs (v0.1.17, #32(a)); each (rx, tx) block is put in a canonical
   *  order and path ids renumbered in it. Omitted = false (left out of
   *  stored configs; normalizeConfig keeps it only while true). */
  deterministic?: boolean;
  num_samples: number;
  /** Candidate budget passed to the path solver before receiver filtering. */
  max_num_paths_per_src: number;
  /** Maximum number of finished paths returned per transmitter. */
  max_returned_paths_per_tx?: number | null;
  bandwidth_hz: number;
  noise_figure_db: number;
  /** ITU-R P.676 atmospheric gas attenuation as a per-path post-process
   *  (paths/channel/trajectory/beamforming; radio maps unaffected). */
  atmospheric_absorption: boolean;
  /** Explicit dB/km override; null = built-in coarse P.676 curve (warns). */
  absorption_db_per_km: number | null;
  radio_map: RadioMapGridConfig;
}

export interface ResultSetRef {
  result_id: string;
  kind:
    | "paths"
    | "radio_map"
    | "mesh_radio_map"
    | "trajectory"
    | "scenario"
    | "channel"
    | "playback"
    | "sensing"
    | "isac"
    | "sensing_coverage"
    | "sensing_background_ensemble";
  backend: string;
  simulation_config_id: string;
  uri: string;
  created_at: string | null;
  /** User-facing run name; labeled runs are spared by results pruning. */
  label?: string | null;
  /** On-disk size of the persisted result file, stamped at save time. */
  size_bytes?: number | null;
}

// Compute engine registry entry (GET /api/engines).
export interface EngineInfo {
  id: string;
  label: string;
  kind: "builtin" | "subprocess";
  adapter: "builtin" | "sionna_rt";
  python: string | null;
  available: boolean;
  version: string | null;
  detail: string;
}

export interface EngineListResponse {
  engines: EngineInfo[];
}

export type ActorKind = "car" | "human" | "custom" | "uav";

export interface ActorShape {
  type: "box" | "mesh";
  size_m: Vec3;
  mesh_ref: MeshRef | null;
}

export interface ActorTrajectory {
  waypoints: Vec3[];
  /** Seconds per waypoint step; ignored while speed_m_s is set. */
  dt_s: number;
  /** Constant travel speed [m/s]: each segment takes length / speed. */
  speed_m_s: number | null;
  loop: boolean;
  mode: MotionMode | null;
}

/** TR 38.901 §7.9 sensing-target object types (the only strings sionna-rt 2.2
 *  accepts; "vehicle"/"agv" alone are rejected). */
export type TR38901ObjectType =
  | "uav-small-size"
  | "uav-large-size"
  | "human"
  | "vehicle-single-sp"
  | "vehicle-multi-sp"
  | "agv-single-sp"
  | "agv-multi-sp";

/** Binds an actor as a radar sensing target (POST /simulate/sensing). Fields
 *  of the other model must stay null/false — the backend rejects them. */
export interface SensingTargetSpec {
  model: "tr38901" | "constant";
  /** tr38901: null = derived from the actor kind (custom: required). */
  object_type: TR38901ObjectType | null;
  /** tr38901: null = the highest model type the object type defines. */
  model_type: 1 | 2 | null;
  /** constant: null = 0 dBsm (1 m²). */
  rcs_dbsm: number | null;
  /** constant: null = the scattering point does not depolarize. */
  xpr_db: number | null;
  /** tr38901: draw σ_S, XPR and initial phases per direction pair. */
  random_components: boolean;
  /** Target cuboid (length, width, height) m; null = actor.shape.size_m. */
  size_m: Vec3 | null;
  /** World-frame m/s; null = the trajectory tangent at t=0 (static: 0). */
  velocity_m_s: Vec3 | null;
  enabled: boolean;
}

export interface Actor {
  id: string;
  name: string;
  kind: ActorKind;
  shape: ActorShape;
  rf_material_id: string | null;
  position: Vec3;
  orientation_deg: Vec3;
  trajectory: ActorTrajectory | null;
  attached_device_ids: string[];
  color: string | null;
  /** Radar sensing-target binding; null/absent = not a target. */
  sensing?: SensingTargetSpec | null;
}

export type Environment = "auto" | "indoor" | "outdoor";

export interface Scene {
  schema_version: string;
  scene_id: string;
  name: string;
  environment: Environment;
  coordinate_system: CoordinateSystem;
  assets: SceneAssets;
  prims: Prim[];
  devices: Device[];
  actors: Actor[];
  simulation_configs: SimulationConfig[];
  result_sets: ResultSetRef[];
  /** Optimistic-concurrency counter bumped on every save. Sent back on PUT so
   *  a stale write (another tab saved meanwhile) gets a 409 instead of
   *  clobbering. null on fresh/pre-revision scenes = "skip the check". */
  revision?: number | null;
}

/** World-space AABB of the visual scene (GET /scene/bounds, Z-up meters).
 *  Seeds sampling regions, trajectory endpoints, and placement defaults. */
export interface SceneBounds {
  min: Vec3;
  max: Vec3;
}

// ---------------------------------------------------- scene undo / redo

/** Ids added / removed / changed in one scene list by an undo or redo step
 *  (backend schemas/scene_history.py). Id lists are capped at 20; the
 *  `*_count` fields hold the full totals. */
export interface EntityChange {
  added: string[];
  removed: string[];
  changed: string[];
  added_count: number;
  removed_count: number;
  changed_count: number;
}

/** Authored difference from the scene before a step to the scene after it. */
export interface SceneChangeSummary {
  devices: EntityChange;
  actors: EntityChange;
  prims: EntityChange;
  /** Other authored Scene fields that differ ("simulation_configs", ...). */
  fields_changed: string[];
}

/** GET /scene/history: undo steps that change authored content, and redo steps. */
export interface SceneHistoryDepth {
  depth: number;
  redo_depth: number;
}

/** POST /scene/undo and /scene/redo. */
export interface SceneHistoryStep {
  scene: Scene;
  change: SceneChangeSummary;
  undo_depth: number;
  redo_depth: number;
}

// ------------------------------------------------------------- materials

export interface RFMaterial {
  id: string;
  display_name: string;
  category: string;
  model: "itu_frequency_dependent" | "constant";
  itu_name: string | null;
  relative_permittivity: number | null;
  conductivity_s_per_m: number | null;
  thickness_m: number | null;
  scattering_coefficient: number;
  xpd_coefficient: number;
  transmissive: boolean;
  preview_color: string;
  notes: string;
  builtin: boolean;
}

export interface RFMaterialLibrary {
  materials: RFMaterial[];
}

export interface RFOverrides {
  thickness_m?: number | null;
  scattering_coefficient?: number | null;
  xpd_coefficient?: number | null;
}

export interface AssignRequest {
  prim_ids: string[];
  rf_material_id: string;
  assignment_status?: AssignmentStatus;
  sources?: string[];
  confidence?: number | null;
  overrides?: RFOverrides | null;
}

export interface BatchAssignRequest {
  assignments: AssignRequest[];
}

// POST /projects/{pid}/rf/unassign — clear the RF binding on these prims.
export interface UnassignRequest {
  prim_ids: string[];
}

export interface AssignResponse {
  updated_prim_ids: string[];
  skipped_prim_ids: string[];
  warnings: string[];
}

// ------------------------------------------------------------ validation

export type Severity = "error" | "warning" | "info";

export interface ValidationIssue {
  severity: Severity;
  code: string;
  message: string;
  prim_id: string | null;
  device_id: string | null;
  // Machine-actionable remediation hints (rendered by the validation panel,
  // owned by a sibling; typed here so the shape is shared).
  suggested_actions: string[];
}

export interface ValidationReport {
  ok: boolean;
  issues: ValidationIssue[];
  error_count: number;
  warning_count: number;
  info_count: number;
}

// --------------------------------------------------------------- compile

export interface MaterialGroup {
  rf_material_id: string;
  prim_ids: string[];
  mesh_file: string | null;
  face_count: number | null;
}

export interface CompileResult {
  ok: boolean;
  backend_format: string;
  scene_xml: string | null;
  manifest: string | null;
  mesh_dir: string | null;
  material_groups: MaterialGroup[];
  generated_files: string[];
  skipped_prim_ids: string[];
  validation: ValidationReport | null;
  warnings: string[];
  errors: string[];
}

// --------------------------------------------------------------- results

export type PathType =
  | "los"
  | "reflection"
  | "diffraction"
  | "scattering"
  | "transmission"
  | "mixed"
  | "sensing";

export interface PathInteraction {
  type: "reflection" | "diffraction" | "scattering" | "transmission" | "sensing";
  /** For type "sensing": the ACTOR id of the target (rf_material_id null). */
  prim_id: string | null;
  rf_material_id: string | null;
  point: Vec3;
}

export interface RayPath {
  path_id: string;
  tx_id: string;
  rx_id: string;
  path_type: PathType;
  vertices: Vec3[];
  power_dbm: number;
  // Free-space-independent channel gain of this path (dB). Null when the
  // backend cannot report it separately from power.
  path_gain_db?: number | null;
  delay_ns: number;
  phase_rad: number;
  // [azimuth_deg, elevation_deg] | null. AoD points FROM the TX toward the
  // departing ray; AoA points FROM the RX toward the incoming ray. Elevation
  // is measured up from the XY plane.
  aod_deg: [number, number] | null;
  aoa_deg: [number, number] | null;
  interactions: PathInteraction[];
  /** Per-path Doppler [Hz], positive when closing (target approaching).
   *  Filled on sensing results; paths solves keep metadata.doppler_hz. */
  doppler_hz?: number | null;
  /** Actor id of the sensing target this path scatters off (sensing only). */
  target_id?: string | null;
}

export interface PathResultSet {
  result_id: string;
  kind: "paths";
  backend: string;
  simulation_config_id: string;
  created_at: string | null;
  paths: RayPath[];
  warnings: string[];
  metadata: Record<string, unknown> & { preview_poses?: ScenePositions };
}

export interface RadioMapGrid {
  origin: Vec3;
  cell_size_m: number;
  nx: number;
  ny: number;
  height_m: number;
}

export interface RadioMapResultSet {
  result_id: string;
  kind: "radio_map";
  backend: string;
  simulation_config_id: string;
  created_at: string | null;
  tx_id: string;
  // Every TX contributing to the map (single-element for the legacy 1-TX case).
  tx_ids: string[];
  metric: "path_gain_db" | "rss_dbm" | "sinr_db";
  grid: RadioMapGrid;
  values: (number | null)[][];
  // Per-cell serving-TX association: index into tx_ids (null = no serving TX).
  // Only populated for multi-TX maps; null otherwise.
  serving_tx?: (number | null)[][] | null;
  warnings: string[];
  metadata: Record<string, unknown>;
}

export interface SimulateRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
}

export interface PathSimulateRequest extends SimulateRequest {
  persist?: boolean;
  preview_move?: { kind: "device" | "actor"; id: string; position: Vec3 };
}

export interface FrameRayGeometry {
  paths: RayPath[][];
  warnings: string[];
}

// ------------------------------------------------------- mesh radio map
// Radio-map samples projected ONTO the triangles of specific surfaces
// (a "material response" heatmap draped on the geometry), rather than on a
// flat sampling plane.

export interface MeshRadioMapRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  // The prims whose surfaces to sample (at least one).
  prim_ids: string[];
  tx_id?: string | null;
  metric?: "path_gain_db" | "rss_dbm";
  // Cap the sampled triangles per surface (uniform stride to stay under it).
  max_triangles?: number;
  // Lift sample points off the surface along the normal (meters) so the source
  // ray does not start embedded in the wall.
  offset_m?: number;
}

export interface MeshRadioMapSurface {
  prim_id: string;
  mesh_ref?: string | null;
  triangle_count: number;
  // One entry per sampled triangle: face centroid, outward normal, metric value.
  centers: Vec3[];
  normals: Vec3[];
  values: (number | null)[];
  // Stride used to subsample triangles (1 = every triangle).
  sample_stride: number;
}

export interface MeshRadioMapResultSet {
  result_id: string;
  kind: "mesh_radio_map";
  backend: string;
  simulation_config_id: string;
  created_at?: string | null;
  tx_id: string;
  metric: "path_gain_db" | "rss_dbm";
  surfaces: MeshRadioMapSurface[];
  warnings: string[];
  metadata: Record<string, unknown>;
}

// GET /api/backends entry: which solver backends exist, whether they can run,
// and a free-form capability bag (has_radio_map, mesh_radio_map, sinr, ...).
export interface BackendCapabilities {
  name: string;
  available: boolean;
  detail: string;
  capabilities: Record<string, unknown>;
}

export interface TrajectorySample {
  time_s: number;
  ue_id: string;
  position: Vec3;
  orientation_deg?: Vec3 | null;
  rss_dbm: number | null;
  path_gain_db: number | null;
  /** Narrowband coherent received power (fading nulls included) — what a CW
   *  receiver measures, vs the wideband-average rss_dbm. */
  rss_coherent_dbm?: number | null;
  sinr_db: number | null;
  interference_dbm?: number | null;
  rms_delay_spread_ns: number | null;
  path_count: number;
  strongest_delay_ns: number | null;
  paths: RayPath[] | null;
  /** Serving cell used for this sample's link budget. In handover mode it is
   *  the per-step A3 re-selection; otherwise the one requested serving TX. */
  serving_tx_id?: string | null;
}

export interface TrajectoryResultSet {
  result_id: string;
  kind: "trajectory";
  backend: string;
  simulation_config_id: string;
  created_at: string | null;
  ue_id: string;
  samples: TrajectorySample[];
  warnings: string[];
  metadata: Record<string, unknown>;
}

/** POST /projects/import-osm — build a project from OpenStreetMap building
 *  footprints in a rectangle around a coordinate (needs internet). */
export interface OsmImportRequest {
  project_id?: string | null;
  name: string;
  lat: number;
  lon: number;
  width_m?: number;
  height_m?: number;
  default_building_material?: string;
  ground_material?: string;
  default_building_height_m?: number;
}

export interface OsmImportResponse {
  project_id: string;
  num_buildings: number;
  num_skipped: number;
  warnings: string[];
}

/** One routed UE for a multi-UE trajectory: resampled to num_points steps
 *  along its polyline by arc length at solve time. */
export interface UERoute {
  ue_id: string;
  waypoints: number[][];
  /** Optional per-waypoint [yaw, pitch, roll] degrees (parallel to waypoints;
   *  entries may be null). Aims the moving UE's antenna per step. */
  orientations_deg?: (number[] | null)[] | null;
}

export interface TrajectorySimulateRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  ue_id?: string | null;
  serving_tx_id?: string | null;
  waypoints?: number[][] | null;
  start_m?: number[] | null;
  end_m?: number[] | null;
  // Multi-UE: when set, the legacy single-UE fields above are ignored; all
  // routed UEs move together per step (one solve per step, per-UE metrics).
  routes?: UERoute[] | null;
  num_points?: number;
  dt_s?: number;
  include_paths?: boolean;
  follow_terrain?: boolean;
  follow_height_m?: number;
  /** Multi-UE only: also solve every un-routed RX at its fixed position each
   *  step (fixed + moving UEs share one per-frame link table). */
  include_static_rx?: boolean;
  /** When set, the serving TX is re-selected per step (3GPP A3 with
   *  hysteresis + time-to-trigger); serving_tx_id above only picks the
   *  INITIAL cell. Metadata gains a per-UE handover event log + per-TX RSS. */
  handover?: HandoverConfig | null;
}

/** Per-step serving-TX re-selection along a trajectory (3GPP A3-style). */
export interface HandoverConfig {
  hysteresis_db?: number;
  time_to_trigger_steps?: number;
}

/** One A3 handover event on a trajectory (from the result metadata). */
export interface HandoverEvent {
  step: number;
  time_s: number;
  from_tx: string;
  to_tx: string;
}

/** Per-UE handover summary in TrajectoryResultSet.metadata.handover[ue_id]. */
export interface HandoverSummary {
  events: HandoverEvent[];
  count: number;
  ping_pongs: number;
}

export interface RFDataExportSummary {
  export_dir: string;
  files: string[];
  has_paths: boolean;
  has_radio_map: boolean;
  has_trajectory: boolean;
  /** sensing.json written (a stored sensing result with paths existed). */
  has_sensing?: boolean;
}

/** Where POST /export/channel-npz takes its UE grid from. */
export type ChannelNpzUeSource = "explicit" | "devices" | "trajectory";

/** Body for POST /export/channel-npz (AODT/HYRAY-layout channel dataset). */
export interface ChannelNpzExportRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  /** TRP axis; null = every tx device in scene order. */
  tx_ids?: string[] | null;
  ue_source?: ChannelNpzUeSource;
  /** Required when ue_source is "explicit". */
  ue_positions?: [number, number, number][] | null;
  /** ue_source "trajectory": which stored result; null = latest. */
  ue_result_id?: string | null;
  max_paths?: number;
  /** dB folded into every amplitude; -5.06 reproduces the AODT convention. */
  normalization_db?: number;
  batch?: number;
  ue_ids?: number[] | null;
  time_idx?: number[] | null;
  /** Append a stored sensing result's echo paths to the UE x TX link whose
   *  UE sits at the echo's RX (1 mm match). */
  include_sensing?: boolean;
  /** Which sensing result; null = latest. Ignored unless include_sensing. */
  sensing_result_id?: string | null;
}

export interface ChannelNpzExportSummary {
  export_dir: string;
  files: string[];
  /** Array name -> shape, e.g. sorted_dataset_ampl: [U, T, P]. */
  shapes: Record<string, number[]>;
  num_tx: number;
  num_ue: number;
  link_count: number;
  path_count: number;
  max_paths: number;
  size_bytes: number;
  elapsed_s: number;
  warnings: string[];
  /** Sensing echo paths matched into links (include_sensing). */
  sensing_path_count?: number;
}

/** What POST /export/aodt turns into the AODT time axis: one snapshot of a
 *  paths or sensing result, or one time index per playback frame. */
export type AodtExportSource = "paths" | "playback" | "sensing";

/** Body for POST /projects/{pid}/export/aodt (needs pyarrow: 409 otherwise). */
export interface AodtExportRequest {
  config_id?: string | null;
  source?: AodtExportSource;
  /** Stored result of that kind; null = the latest (404 when none). */
  result_id?: string | null;
  fft_size?: number;
  subcarrier_spacing_hz?: number;
}

export interface AodtExportSummary {
  export_dir: string;
  files: string[];
  /** AODT table name -> rows written. */
  tables: Record<string, number>;
  warnings: string[];
}

export type AodtImportKind = "paths" | "radio_map";

/** Body for POST /projects/{pid}/results/import-aodt. source_dir is a folder
 *  on the machine running the backend, not an upload. */
export interface ImportAodtRequest {
  source_dir: string;
  kinds?: AodtImportKind[];
}

export interface ImportedResult {
  kind: string;
  result_id: string;
}

export interface ImportAodtResponse {
  imported: ImportedResult[];
  warnings: string[];
}

// ------------------------------------------------------- scenario / live

export interface ActorState {
  id: string;
  position: Vec3;
  orientation_deg: Vec3;
}

export interface DeviceState {
  id: string;
  position: Vec3;
  orientation_deg?: Vec3 | null;
  velocity_m_s?: Vec3 | null;
}

export interface LinkMetrics {
  tx_id: string;
  rx_id: string;
  rss_dbm: number | null;
  path_gain_db: number | null;
  interference_dbm?: number | null;
  sinr_db: number | null;
  rms_delay_spread_ns: number | null;
  path_count: number;
}

export interface ScenarioFrame {
  time_s: number;
  actor_states: ActorState[];
  device_states: DeviceState[];
  links: LinkMetrics[];
  paths: RayPath[] | null;
  /** Per-frame sensing (request.sensing.enabled); null/absent otherwise. */
  sensing?: SensingFrame | null;
}

export interface ScenarioResultSet {
  result_id: string;
  kind: "scenario";
  backend: string;
  simulation_config_id: string;
  created_at: string | null;
  frames: ScenarioFrame[];
  warnings: string[];
  metadata: Record<string, unknown>;
}

export interface ScenarioSimulateRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  num_frames?: number;
  dt_s?: number;
  include_paths?: boolean;
  trajectory_result_id?: string | null;
  /** null / absent / enabled=false: no sensing (frames as in v0.1.10). */
  sensing?: SensingTrackOptions | null;
}

export interface LiveStateUpdate {
  timestamp?: string | null;
  devices?: DeviceState[];
  actors?: ActorState[];
  resimulate?: boolean;
  persist?: boolean;
}

export interface LiveStateResponse {
  applied_devices: string[];
  applied_actors: string[];
  unknown_ids: string[];
  links: LinkMetrics[];
  warnings: string[];
}

// --------------------------------------------------------------- channel

export type PathLossModelName =
  | "fspl"
  | "tr38901_uma_los"
  | "tr38901_uma_nlos"
  | "tr38901_umi_los"
  | "tr38901_umi_nlos"
  | "tr38901_inh_los"
  | "tr38901_inh_nlos"
  | "ci_n2"
  | "ci_n3";

export interface CirTap {
  doppler_hz?: number | null;
  delay_ns: number;
  power_dbm: number;
  phase_rad: number;
  path_type: string;
}

export interface PathLossModelResult {
  model: PathLossModelName;
  path_loss_db: number | null;
  delta_vs_rt_db: number | null;
  valid: boolean;
  notes: string;
}

export interface ChannelAnalysisRequest {
  num_time_steps?: number;
  sampling_frequency_hz?: number | null;
  config_id?: string | null;
  config?: SimulationConfig | null;
  tx_id?: string | null;
  rx_id?: string | null;
  num_cfr_points?: number;
  // OFDM subcarrier spacing for RSRP/RSSI/RSRQ (kHz; 30 = 5G FR1, 15 = LTE).
  subcarrier_spacing_khz?: number;
  /** Set (v0.1.16): the RSRP/RSRQ grid is waveform.n_active_sc subcarriers at
   *  waveform.scs_hz instead of int(B / (12 scs)) resource blocks. */
  waveform?: WaveformOptions | null;
  /** Persist as a stored run (kind "channel") so the Metrics dashboard
   *  survives reload. Off for auto-reruns to avoid spamming results/. */
  persist?: boolean;
}

export interface ChannelAnalysisResult {
  /** "unsaved" for interactive analyses; a real id when persisted. */
  result_id?: string;
  created_at?: string | null;
  doppler_spread_hz?: number | null;
  mean_doppler_hz?: number | null;
  max_doppler_hz?: number | null;
  coherence_time_ms?: number | null;
  cir_time_s?: number[];
  cir_time_envelope_db?: number[];
  tx_id: string;
  rx_id: string;
  backend: string;
  frequency_hz: number;
  bandwidth_hz: number;
  distance_3d_m: number;
  rss_dbm: number | null;
  rt_path_loss_db: number | null;
  snr_db: number | null;
  // Co-channel interference: summed ray-traced power of every OTHER TX at the
  // RX (null when single TX / nothing else reaches). sinr_db == snr_db then.
  interference_dbm?: number | null;
  num_interferers?: number;
  sinr_db?: number | null;
  shannon_capacity_mbps: number | null;
  // 3GPP measurement quantities (TS 38.215-style) over an OFDM grid.
  rsrp_dbm?: number | null;
  rssi_dbm?: number | null;
  rsrq_db?: number | null;
  num_resource_blocks?: number | null;
  subcarrier_spacing_khz?: number;
  num_paths: number;
  k_factor_db: number | null;
  mean_delay_ns: number | null;
  rms_delay_spread_ns: number | null;
  coherence_bandwidth_mhz: number | null;
  cir: CirTap[];
  cfr_freq_offset_hz: number[];
  cfr_mag_db: number[];
  pl_models: PathLossModelResult[];
  warnings: string[];
  metadata: Record<string, unknown>;
}

export type BeamformingMode = "codebook_sweep" | "tx_mrt" | "svd";

export interface BeamformingRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  tx_id?: string | null;
  rx_id?: string | null;
  tx_rows?: number;
  tx_cols?: number;
  rx_rows?: number;
  rx_cols?: number;
  mode?: BeamformingMode;
  /** True: honor Device.orientation_deg (broadside-relative codebook angles,
   *  comparable to fixed-bearing BS datasets). False/omitted: panels auto-aim
   *  at each other (look_at) — the lab-preset behavior. */
  use_device_orientation?: boolean;
  sweep_start_deg?: number;
  sweep_stop_deg?: number;
  sweep_step_deg?: number;
}

export interface BeamformingResult {
  backend: string;
  simulation_config_id: string;
  tx_id: string;
  rx_id: string;
  frequency_hz: number;
  tx_array: [number, number];
  rx_array: [number, number];
  num_paths: number;
  single_element_dbm: number | null;
  tx_mrt_gain_db: number | null;
  svd_gain_db: number | null;
  mode: string;
  codebook_gain_db: number | null;
  best_tx_angle_deg: number | null;
  best_rx_angle_deg: number | null;
  sweep_angles_deg: number[];
  sweep_gain_db: (number | null)[][] | null;
  warnings: string[];
  metadata: Record<string, unknown>;
}

// -------------------------------------------------------------- datasets

export interface DatasetSampling {
  mode: "random" | "grid" | "trajectory";
  region_min?: Vec3 | null;
  region_max?: Vec3 | null;
  height_m: number;
  num_samples: number;
  grid_spacing_m: number;
  start_m?: Vec3 | null;
  end_m?: Vec3 | null;
  seed: number;
  // Snap sampled z to the scene surface underneath + height_m (outdoor terrain).
  follow_terrain?: boolean;
  /** Explicit flight-path polyline (>=2 pts), arc-length resampled to
   *  num_samples. Precedence: waypoints > actor_id > start_m/end_m. */
  waypoints?: Vec3[] | null;
  /** Sample along a scene actor's authored trajectory (its own dt/speed). */
  actor_id?: string | null;
  /** Finite-difference time step behind the ue_velocity labels. */
  dt_s?: number;
}

export interface DatasetGenerateRequest {
  name: string;
  config_id?: string | null;
  config?: SimulationConfig | null;
  tx_id?: string | null;
  rx_id?: string | null;
  sampling: DatasetSampling;
  num_cfr_points: number;
  include_paths: boolean;
}

export interface DatasetInfo {
  dataset_id: string;
  name: string;
  num_samples: number;
  num_cfr_points: number;
  created_at?: string | null;
  files: string[];
  size_bytes: number;
  warnings: string[];
  metadata: Record<string, unknown>;
}

export interface DatasetListResponse {
  datasets: DatasetInfo[];
}

// DELETE /projects/{pid}/datasets/{dataset_id} — remove a dataset's files.
export interface DatasetDeleteResponse {
  deleted: boolean;
  dataset_id: string;
}

// -------------------------------------------------------------------- ai

/** One selectable model for an AI provider (GET /ai/models). */
export interface AIModelInfo {
  id: string;
  label: string;
  is_default: boolean;
  // False when the configured default was injected into the list but a
  // reachable server's discovery did not include it (picking it will likely
  // make the server substitute a loaded model).
  is_available?: boolean;
}

/** Models available for a single provider ("local_openai", "ollama_text"),
 *  plus whether the provider is reachable right now. `default_model` is the id
 *  the backend uses when the request omits `model` (null = provider decides). */
export interface ProviderModels {
  provider: string;
  available: boolean;
  models: AIModelInfo[];
  default_model: string | null;
  detail: string;
}

export interface AIModelsResponse {
  providers: ProviderModels[];
}

/** GET/PUT /api/settings/ai — global local-AI endpoints + default models.
 *  Values are the EFFECTIVE ones (overlay > env > built-in default).
 *  `overlay_fields` names the fields coming from ~/.seam/settings.json;
 *  `env_fields` names the fields that also have a SEAM_* env var set (the
 *  overlay wins over it — the dialog shows a hint). */
export interface AISettings {
  ollama_url: string;
  text_model: string;
  openai_url: string;
  openai_model: string;
  overlay_fields: string[];
  env_fields: string[];
  overlay_path: string;
  warnings: string[];
}

/** PUT body: a FULL replacement of the AI overlay. An empty string clears
 *  that field back to the env value / built-in default. */
export interface AISettingsUpdate {
  ollama_url: string;
  text_model: string;
  openai_url: string;
  openai_model: string;
}

export interface MaterialAlternative {
  rf_material_id: string;
  confidence: number;
}

export interface MaterialSuggestion {
  prim_id: string;
  recommended_rf_material_id: string;
  confidence: number;
  evidence: string[];
  alternatives: MaterialAlternative[];
  needs_user_confirmation: boolean;
}

/** One VLM evidence crop: the texture region the model actually saw for a
 *  prim, as a project-relative asset path (servable via GET .../assets/...). */
export interface EvidenceImage {
  prim_id: string;
  asset_path: string;
}

export interface MaterialSuggestionResponse {
  suggestions: MaterialSuggestion[];
  provider: string;
  model: string | null;
  prompt_version: string | null;
  warnings: string[];
  evidence_images?: EvidenceImage[] | null;
}

export interface SuggestMaterialsRequest {
  prim_ids?: string[] | null;
  provider?: string | null;
  // Explicit model id within the chosen provider; null = the provider default.
  model?: string | null;
  screenshot_data_url?: string | null;
  // Multi-view capture (up to 6): the old single-image field stays for
  // back-compat and is treated by the backend as a one-item list.
  screenshot_data_urls?: string[] | null;
  attach_texture_crops?: boolean;
}

export interface SuggestionDecision {
  prim_id: string;
  action: "approve" | "reject" | "edit";
  rf_material_id?: string | null;
}

/** POST /ai/generate-rules — natural-language → assignment rules. `provider`
 *  and `model` are both optional (null = server picks the best provider / the
 *  provider default model). */
export interface GenerateRulesRequest {
  instruction: string;
  provider?: string | null;
  model?: string | null;
}

/** One name-match rule: any prim whose name contains one of
 *  `match_name_contains` gets `rf_material_id`. */
export interface AssignmentRule {
  id: string;
  match_name_contains: string[];
  rf_material_id: string;
  note?: string | null;
}

export interface GenerateRulesResponse {
  rules: AssignmentRule[];
  provider: string;
  model?: string | null;
  warnings: string[];
}

/** POST /ai/apply-rules — evaluate edited rules into reviewable suggestions
 *  (nothing touches the scene until the user applies decisions). */
export interface ApplyRulesRequest {
  rules: AssignmentRule[];
}

/** POST /ai/explain-validation — plain-language walk-through of the current
 *  validation report (read-only). */
export interface ExplainValidationResponse {
  explanation: string;
  provider: string;
  model?: string | null;
  warnings: string[];
}

// -------------------------------------------------- calibration (RF disambig)

/** One measured link: RX position + measured path gain (dB). Also the row
 *  shape for flight-log validation (optional capture time orders the replay). */
export interface MeasurementSample {
  measurement_id?: string | null;
  time_s?: number | null;
  rx_position: Vec3;
  tx_id?: string | null;
  measured_path_gain_db: number;
  measured_rms_delay_spread_ns?: number | null;
}

/** POST /calibrate/measurements/import-csv: the CSV is stored verbatim and
 *  re-parsed by GET /calibrate/measurements (404 when none was imported). */
export interface MeasurementImportRequest {
  csv_text: string;
}

export interface MeasurementImportResponse {
  measurements: MeasurementSample[];
  /** Rows missing a coordinate / the gain, or with unparseable numbers. */
  skipped: number;
  warnings: string[];
}

/** RF-sensing disambiguation (Dai et al., JSTEAP 2025): which candidate
 *  material best explains the measurements for these prims? */
export interface DisambiguationRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  prim_ids: string[];
  candidate_material_ids: string[];
  measurements: MeasurementSample[];
}

export interface DisambiguationCandidate {
  material_id: string;
  rmse_db?: number | null;
  mean_abs_error_db?: number | null;
  level_offset_db?: number | null;
  n_links: number;
}

export interface DisambiguationReport {
  prim_ids: string[];
  candidates: DisambiguationCandidate[];
  best_material_id?: string | null;
  backend: string;
  warnings: string[];
}

// ------------------------------------------------ material-impact analysis

/** Material-aware vs single-material-baseline channel impact (Lee et al.,
 *  KICS 2026): NMSE / cosine / dRSS / capacity along a set of positions. */
export interface MaterialImpactRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  tx_id?: string | null;
  rx_id?: string | null;
  waypoints?: Vec3[] | null;
  baseline_material_id?: string;
  num_cfr_points?: number;
  sensitive_nmse_db?: number;
}

export interface PositionImpact {
  position: Vec3;
  nmse_db?: number | null;
  cosine_similarity?: number | null;
  delta_rss_db?: number | null;
  rss_material_dbm?: number | null;
  rss_baseline_dbm?: number | null;
  material_sensitive: boolean;
}

export interface MaterialImpactReport {
  baseline_material_id: string;
  tx_id: string;
  rx_id: string;
  global_nmse_db?: number | null;
  mean_cosine_similarity?: number | null;
  mean_delta_rss_db?: number | null;
  mean_capacity_material_mbps?: number | null;
  mean_capacity_baseline_mbps?: number | null;
  material_sensitive_count: number;
  positions: PositionImpact[];
  backend: string;
  warnings: string[];
}

export interface ApplySuggestionsRequest {
  decisions: SuggestionDecision[];
  suggestions: MaterialSuggestion[];
  provider: string;
  model?: string | null;
}

// ------------------------------------------------ material segmentation
// Multi-material building split: a mask + per-face material assignment is
// previewed (reviewable overlay), then physically baked into the visual GLB
// as per-material sub-prims (apply), with a GLB backup for undo.

export type MaskSource = "color_heuristic" | "vlm_tile_vote" | "user_png";

export interface SegmentationPreviewRequest {
  prim_id: string;
  mask_source: MaskSource;
  // Mask images are top-left-origin, GLB UVs bottom-left; leave true unless
  // the atlas was authored with an already-flipped V.
  flip_v?: boolean;
  // vlm_tile_vote tuning (ignored for the other sources).
  tile_px?: number;
  max_tiles?: number;
  // null = the provider default model (same convention as suggest-materials).
  model?: string | null;
  // user_png: project-relative path returned by upload-mask.
  mask_asset_path?: string | null;
}

/** One material region in the split (material_id is the mask id, not an RF id). */
export interface SegmentationRegion {
  material_id: number;
  name: string;
  rf_material_id: string;
  face_count: number;
}

export interface SegmentationPreviewResponse {
  batch_id: string;
  // Project-relative refs servable via GET /projects/{id}/assets/{path}.
  mask_ref: string;
  overlay_asset_path: string;
  manifest: SegmentationRegion[];
  // Per-face material id in mesh face order (can be ~700k entries).
  face_materials: number[];
  total_faces: number;
}

/** vlm_tile_vote kicks off an async job instead of answering inline. */
export interface SegmentationJobStart {
  job_id: string;
}

export interface SegmentationJobStatus {
  status: "running" | "done" | "error";
  progress: number;
  total: number;
  detail: string;
  result?: SegmentationPreviewResponse | null;
}

export interface SegmentationApplyRequest {
  prim_id: string;
  // The preview's mask_ref (material_mask_ids.png under the batch dir).
  mask_ref: string;
  flip_v?: boolean;
}

export interface SegmentationApplyResponse {
  added_prim_ids: string[];
  removed_prim_id: string;
  backup_glb: string;
  batch_id: string;
}

export interface SplitPartsRequest {
  prim_id: string;
  // Components below min_faces (and beyond the max_parts largest) pool into
  // one "rest" sub-mesh; new prims inherit the source RF binding verbatim.
  min_faces?: number;
  max_parts?: number;
}

export interface SplitPartsResponse {
  added_prim_ids: string[];
  removed_prim_id: string;
  backup_glb: string;
  batch_id: string;
  part_face_counts: Record<string, number>;
}

export interface SegmentationUndoRequest {
  batch_id: string;
}

export interface SegmentationUndoResponse {
  restored_prim_id: string;
  removed_prim_ids: string[];
}

export interface MaskUploadResponse {
  // Project-relative path to pass back as mask_asset_path.
  mask_asset_path: string;
  width: number;
  height: number;
}

/** Material classes for the segmentation overlay tint (id → name → color).
 *  Matches the backend heuristic classes; unknown ids fall back to class 0. */
export const SEGMENTATION_CLASSES: { id: number; name: string; color: string }[] = [
  { id: 0, name: "unknown", color: "#282828" },
  { id: 1, name: "concrete", color: "#69a98e" },
  { id: 2, name: "glass", color: "#4a7cb0" },
  { id: 3, name: "metal", color: "#d97706" },
  { id: 4, name: "ground", color: "#b0833e" },
];

export function segmentationClassColor(materialId: number): string {
  return (
    SEGMENTATION_CLASSES.find((c) => c.id === materialId)?.color ??
    SEGMENTATION_CLASSES[0].color
  );
}

// ------------------------------------------------ SEAM-Agent (AI material authoring)
// An agentic material-authoring job: the frontend captures multi-view RGB +
// triangle-id buffers of one prim's mesh and POSTs them to the backend agent,
// which segments the surface, gathers web/image evidence, and proposes an
// RF-material assignment per segment. The trace endpoint streams a live
// activity log (steps + evidence + segments) polled until the job settles;
// apply bakes the accepted segments into the visual GLB (reusing the same
// per-material sub-prim machinery + undo as the material segmentation split).

/** One captured view of the target prim's mesh. `tri_id_png_data_url` encodes
 *  faceIndex as a uint24 RGB (r<<16|g<<8|b), background 0xFFFFFF, so the agent
 *  can map any pixel it reasons about back to a triangle. */
export interface AgentView {
  view_id: string;
  /** JPEG data URL, ~768px longest side. */
  rgb_data_url: string;
  /** PNG data URL: RGB = faceIndex uint24, background = white (0xFFFFFF). */
  tri_id_png_data_url: string;
  width: number;
  height: number;
}

/** Optional caps on the agent's tool usage / runtime (backend defaults apply
 *  to any omitted field). */
export interface AgentBudget {
  max_web_searches?: number;
  max_image_searches?: number;
  max_vlm_calls?: number;
  /** Zoomed re-queries for low-confidence regions (0 disables refinement). */
  max_refine_calls?: number;
  max_runtime_sec?: number;
}

export interface AgentStartRequest {
  prim_id: string;
  user_hint?: string | null;
  allow_web: boolean;
  /** null = provider default (same convention as suggest-materials). */
  model?: string | null;
  views: AgentView[];
  budget?: AgentBudget;
}

export interface AgentStartResponse {
  job_id: string;
}

export type AgentStatus = "running" | "needs_review" | "error" | "done" | "cancelled";

/** One step in the agent's activity trace (the "thinking" visibility). */
export interface AgentStep {
  step_id: string;
  status: "running" | "done" | "error";
  summary: string;
  /** Search/tool queries issued in this step (rendered as chips). */
  queries?: string[];
}

/** One piece of gathered evidence (a web result, image match, datasheet…). */
export interface AgentEvidence {
  evidence_id: string;
  type: string;
  claim: string;
  source_url?: string;
  page_url?: string;
  /** Project-relative asset path (serve via api.assetUrl). */
  thumb_asset_path?: string;
  query?: string;
}

/** A proposed material assignment for one surface segment. */
export interface AgentSegment {
  segment_id: string;
  semantic_label: string;
  face_count: number;
  rf_material_id: string;
  confidence: number;
  alternatives?: { rf_material_id: string; confidence: number }[];
  evidence_ids: string[];
  /** Tinted render crop showing exactly which faces this segment covers. */
  preview_asset_path?: string | null;
}

/** Live pipeline progress (stage + counters + measured ETA). */
export interface AgentProgress {
  stage: string;
  stage_index?: number;
  total_stages?: number;
  views_done?: number;
  views_total?: number;
  vlm_calls?: number;
  elapsed_sec?: number;
  eta_sec?: number | null;
}

/** A per-view render the agent saved for review (what the VLM saw). */
export interface AgentViewAsset {
  view_id: string;
  asset_path: string;
}

export interface AgentTrace {
  status: AgentStatus;
  detail?: string;
  steps: AgentStep[];
  evidence: AgentEvidence[];
  segments?: AgentSegment[];
  progress?: AgentProgress | null;
  views?: AgentViewAsset[];
}

export interface AgentCancelResponse {
  status: "accepted" | "not_running";
}

// ------------------------------------------- device / trajectory JSON import
//
// Request bodies are user-authored JSON (cartesian [x,y,z] / {x,y,z} or
// geographic {lat,lon, alt_m|agl_m}, auto-detected per point) — the FE passes
// the parsed file through untouched; the backend validates and normalizes.

export interface DeviceImportResponse {
  added_ids: string[];
  updated_ids: string[];
  warnings: string[];
}

export interface TrajectoryImportResponse {
  ue_id: string | null;
  /** Fully-cartesian Z-up waypoints, ready for the trajectory routes UI. */
  waypoints: Vec3[];
  /** Per-waypoint [yaw, pitch, roll] degrees (parallel to waypoints; null
   *  where a point gave none). Null when no waypoint carried an orientation. */
  orientations_deg?: (Vec3 | null)[] | null;
  warnings: string[];
}

export interface AgentApplyRequest {
  segment_ids: string[];
}

export interface AgentApplyResponse {
  added_prim_ids: string[];
  removed_prim_id: string;
  backup_glb: string;
  batch_id: string;
}

// -------------------------------------------------------------- projects

export interface ProjectInfo {
  project_id: string;
  name: string;
  path: string;
  scene_id: string | null;
  created_at: string | null;
  modified_at: string | null;
}

/** POST /projects/import — the created project plus non-fatal import warnings
 *  (skipped meshes, out-of-band material remaps) so they can be surfaced
 *  instead of buried in provenance.json. */
export interface SceneImportResult extends ProjectInfo {
  warnings: string[];
}

/** GET /projects/import/jobs/{job_id} — background scene-import job status.
 *  POST /projects/import/start returns { job_id }; the UI polls this until
 *  status leaves "running" (phases: extracting → parsing → converting →
 *  writing). `project` and `warnings` are set on "done"; `error` on "error". */
export interface ImportJobStatus {
  job_id: string;
  status: "running" | "done" | "error";
  phase: string;
  done: number;
  total: number;
  project: ProjectInfo | null;
  warnings: string[];
  error: string | null;
}

/** GET /projects/{id}/scene/positions — positions-only live feed (the 2s
 *  Live-sync poll uses this instead of downloading the whole scene). */
export interface ScenePositions {
  devices: { id: string; position: Vec3; orientation_deg: Vec3 }[];
  actors: { id: string; position: Vec3; orientation_deg: Vec3 }[];
}

export interface ProjectCreateRequest {
  name: string;
  project_id?: string | null;
  template?: "empty" | "demo" | "starter";
}

// DELETE /projects/{pid} — permanently removes the project folder.
export interface ProjectDeleteResponse {
  deleted: boolean;
  project_id: string;
}

// POST /projects/{pid}/results/prune — remove result files + their
// ResultSetRef entries, keeping the newest `keep_latest` per kind. `kinds`
// null = every kind.
export interface ResultsPruneRequest {
  keep_latest?: number;
  kinds?: ResultSetRef["kind"][] | null;
}

export interface ResultsPruneResponse {
  removed: string[];
  kept: string[];
}

export interface HealthBackendStatus {
  name: string;
  available: boolean;
  detail: string;
}

export interface AIProviderStatus {
  name: string;
  available: boolean;
  model: string | null;
  detail: string;
}

export interface HealthResponse {
  status: "ok";
  app: string;
  version: string;
  schema_version: string;
  sionna_available: boolean;
  backends: HealthBackendStatus[];
  ai_providers: AIProviderStatus[];
  project_roots: string[];
}

// ---------------------------------------------------- session-wave additions

/** PATCH /projects/{id}/results/{result_id}/label — name/clear a stored run. */
export interface ResultLabelRequest {
  label?: string | null;
}

/** POST /projects/{id}/duplicate — deep-copy a project folder. */
export interface ProjectDuplicateRequest {
  new_id?: string | null;
  name?: string | null;
}

/** PATCH /projects/{id} — rename the project (display name only). */
export interface ProjectRenameRequest {
  name: string;
}

/** POST /rf/materials/import — merge a material library into the project. */
export interface MaterialImportRequest {
  materials: RFMaterial[];
}

export interface MaterialImportResponse {
  imported: string[];
  /** Map of requested id -> id it was renamed to on collision. */
  renamed: Record<string, string>;
  skipped: string[];
}

/** POST /simulate/radio-map-sweep — one planar solve per altitude. */
export interface RadioMapSweepRequest {
  heights_m: number[];
  threshold_db?: number | null;
  config_id?: string | null;
  config?: SimulationConfig | null;
}

export interface RadioMapSweepRun {
  height_m: number;
  result_id: string;
}

export interface RadioMapSweepCoveragePoint {
  height_m: number;
  /** Fraction of solved cells >= threshold_db; null when no threshold given. */
  coverage: number | null;
}

export interface RadioMapSweepResult {
  runs: RadioMapSweepRun[];
  coverage: RadioMapSweepCoveragePoint[];
}

/** POST /analyze/channel-sweep — link metrics vs one swept config field. */
export interface ChannelSweepRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  tx_id?: string | null;
  rx_id?: string | null;
  num_cfr_points?: number;
  num_time_steps?: number;
  sampling_frequency_hz?: number | null;
  subcarrier_spacing_khz?: number;
  sweep_field: "frequency_hz" | "tx_power_dbm" | "bandwidth_hz" | "noise_figure_db";
  sweep_values: number[];
}

export interface ChannelSweepPoint {
  value: number;
  path_loss_db: number | null;
  rss_dbm: number | null;
  snr_db: number | null;
  sinr_db: number | null;
  rms_delay_spread_ns: number | null;
  k_factor_db: number | null;
}

export interface ChannelSweepResult {
  tx_id: string;
  rx_id: string;
  backend: string;
  sweep_field: string;
  rows: ChannelSweepPoint[];
  warnings: string[];
}

/** POST /analyze/spectrogram — Doppler-time STFT of the channel h(t). */
export interface SpectrogramRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  tx_id?: string | null;
  rx_id?: string | null;
  duration_s?: number;
  sampling_frequency_hz?: number;
  window?: number;
  hop?: number | null;
}

export interface SpectrogramResult {
  tx_id: string;
  rx_id: string;
  backend: string;
  frequency_hz: number;
  sampling_frequency_hz: number;
  window: number;
  hop: number;
  num_paths: number;
  times_s: number[];
  doppler_hz: number[];
  /** magnitude_db[frame][bin], fftshifted so 0 Hz sits at window/2. */
  magnitude_db: number[][];
  warnings: string[];
  metadata: Record<string, unknown>;
}

// MeasurementSample (shared with calibration, declared above) is the row
// shape for the flight-log validation request below.

/** POST /calibrate/validate-trajectory — replay measured RX positions and
 *  compare measured vs predicted path gain along the flight. */
export interface TrajectoryValidationRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  tx_id?: string | null;
  measurements?: MeasurementSample[] | null;
  max_points?: number;
  /** "noncoherent" (power sum — RSRP-like wideband logs, default) or
   *  "coherent" (CW/narrowband drive tests, fading nulls included). */
  metric?: "noncoherent" | "coherent";
}

export interface TrajectoryValidationPoint {
  index: number;
  time_s: number | null;
  position: number[];
  measured_db: number;
  // Null when the point produced zero ray paths (excluded from the stats but
  // now INCLUDED in points[] so failures are visible).
  predicted_db: number | null;
  aligned_predicted_db: number | null;
  error_db: number | null;
  path_count: number;
}

export interface TrajectoryValidationStats {
  level_offset_db: number;
  rmse_db: number;
  mean_abs_error_db: number;
  n: number;
}

export interface TrajectoryValidationReport {
  tx_id: string;
  points: TrajectoryValidationPoint[];
  stats: TrajectoryValidationStats;
  backend: string;
  warnings: string[];
}

/* ------------------------------------------------------------------ *
 * Multimodal sensor data + GT-vs-DT playback (issue #3)
 * ------------------------------------------------------------------ */

export interface SensorChannel {
  key: string;
  kind: "image" | "pointcloud" | "beam_profile" | "json";
  label: string;
}

export interface SensorFramePose {
  position: Vec3;
  orientation_deg: Vec3;
}

export interface SensorGtMetrics {
  rss_dbm: number | null;
  rss_coherent_dbm: number | null;
  tau_rms_ns: number | null;
  n_paths: number | null;
  best_beam_deg: number | null;
}

export interface SensorFrame {
  index: number;
  time_s: number | null;
  // channel key -> project-relative file path (serve via api.assetUrl).
  files: Record<string, string>;
  pose: SensorFramePose | null;
  gt: SensorGtMetrics | null;
}

export interface SensorManifest {
  version: number;
  entity_id: string | null;
  channels: SensorChannel[];
  frames: SensorFrame[];
}

export interface SensorSegment {
  label: string;
  // Inclusive positions into the sorted frames array (not frame indices).
  start: number;
  end: number;
}

export interface SensorManifestResponse {
  manifest: SensorManifest;
  segments: SensorSegment[];
  warnings: string[];
}

// GT beam_profile channel file payload ({azimuth_deg, power_dbm}).
export interface BeamProfile {
  azimuth_deg: number[];
  power_dbm: (number | null)[];
}

export interface PlaybackFrame {
  index: number;
  time_s: number | null;
  rx_position: Vec3;
  // World azimuth (deg) per sweep sample; power is absolute dBm.
  beam_azimuth_deg: number[];
  beam_power_dbm: (number | null)[];
  best_beam_deg: number | null;
  rss_dbm: number | null;
  rss_coherent_dbm: number | null;
  tau_rms_ns: number | null;
  n_paths: number;
  paths: RayPath[];
}

export interface PlaybackResultSet {
  result_id: string;
  kind: "playback";
  backend: string;
  simulation_config_id: string;
  created_at: string | null;
  tx_id: string;
  rx_id: string;
  frames: PlaybackFrame[];
  warnings: string[];
  metadata: Record<string, unknown>;
}

export interface PlaybackBuildRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  tx_id?: string | null;
  rx_id?: string | null;
  frame_stride?: number;
  max_frames?: number;
  tx_rows?: number;
  tx_cols?: number;
  rx_rows?: number;
  rx_cols?: number;
  use_device_orientation?: boolean;
  sweep_start_deg?: number;
  sweep_stop_deg?: number;
  sweep_step_deg?: number;
  max_paths_per_frame?: number;
}

// --------------------------------------------------------------- sensing

export interface SensingTargetSummary {
  actor_id: string;
  model: "tr38901" | "constant";
  object_type: string | null;
  model_type: number | null;
  num_scattering_points: number;
  /** World xyz of every scattering point (markers in the viewer). */
  scattering_points: Vec3[];
  /** World center of the target cuboid (actor base + height/2). */
  position: Vec3;
  /** Cuboid [yaw, pitch, roll] deg (yaw from the trajectory at t=0 when the velocity is). */
  orientation_deg?: Vec3;
  velocity_m_s: Vec3;
  size_m: Vec3;
  /** constant: the bound value; tr38901: the spec's mean monostatic σ_M. */
  rcs_dbsm: number | null;
  /** tr38901 only: largest monostatic RCS the model can return (model 1 σ_M,
   * model 2 largest G_max) for σ_S = 1. Absent for constant targets and older
   * results. */
  rcs_model_peak_dbsm?: number;
  /** tr38901 only: σ_S, XPR and phases drawn per direction pair, so an echo can
   * exceed rcs_model_peak_dbsm. Absent = false. */
  random_components?: boolean;
  path_count: number;
}

export interface SensingResultSet {
  result_id: string;
  kind: "sensing";
  backend: string;
  simulation_config_id: string;
  created_at: string | null;
  /** Sensing paths first (path_type "sensing", target_id set), then the comm
   *  paths when the request set include_comm_paths. */
  paths: RayPath[];
  targets: SensingTargetSummary[];
  warnings: string[];
  metadata: Record<string, unknown>;
}

/** Body for POST /projects/{pid}/simulate/sensing. */
export interface SensingSimulateRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  tx_ids?: string[] | null;
  rx_ids?: string[] | null;
  /** null = every actor whose sensing binding is enabled. */
  target_actor_ids?: string[] | null;
  /** Also run the normal paths solve and append its RayPaths. */
  include_comm_paths?: boolean;
  samples_per_sp?: number;
  /** RCSSolver depth (counts the scattering event); null = max(1, config). */
  max_depth?: number | null;
  /** RCSSolver construction (v0.1.17, #32(a)); omitted = the v0.1.16 solver. */
  rcs_solver?: RCSSolverOptions;
}

/** sionna.rt.rcs.RCSSolver construction (#32(a)). */
export interface RCSSolverOptions {
  /** Deterministic candidate generator: bit-identical echoes across runs. */
  deterministic?: boolean;
}

/** Seed of each frame's echo (RCSSolver) solve (#17): fixed = every frame
 *  with rcs_seed (null = config.seed, v0.1.16); per_frame = a SeedSequence
 *  draw per frame; per_cpi = per_frame (one CPI per frame). */
export type RcsSeedPolicy = "fixed" | "per_frame" | "per_cpi";
export const RCS_SEED_POLICIES: RcsSeedPolicy[] = ["fixed", "per_frame", "per_cpi"];

/** sensing.direct_path (v0.1.17, #25): TX leakage into a co-located RX
 *  (within 1 m of its TX) and the TX -> bistatic RX direct path in the CFAR
 *  map, the H0 calibration and the channel export. keep = v0.1.16 (the
 *  background's LoS as solved; none without a background). */
export type ColocatedDirectMode = "keep" | "ideal_cancel" | "residual";
export type BistaticDirectMode = "keep" | "reference_cancel";
export interface DirectPathOptions {
  colocated?: {
    mode?: ColocatedDirectMode;
    /** Direct-path power + residual_db (residual mode); default -60. */
    residual_db?: number;
  };
  bistatic?: {
    mode?: BistaticDirectMode;
    /** Direct-path power + residual_db (reference_cancel); default -40. */
    residual_db?: number;
  };
}

/** metadata.sensing.direct_path (any mode not "keep"). Powers in dB re the
 *  TX power (10 log10 sum |a|^2) of the first frame with the link. */
export interface DirectPathSummary {
  colocated: { mode: ColocatedDirectMode; residual_db: number };
  bistatic: { mode: BistaticDirectMode; residual_db: number };
  /** Coupling of a synthesized co-located direct path [dB]. */
  coupling_db: number;
  note: string;
  links: Record<
    string,
    {
      colocated: boolean;
      mode: ColocatedDirectMode | BistaticDirectMode;
      residual_db: number;
      /** background: the solved LoS; synthesized: from the nodes; none. */
      source: "background" | "synthesized" | "none";
      direct_power_db_before: number | null;
      direct_power_db_after: number | null;
      frames: number;
    }
  >;
}

/** metadata.echo_model / metadata.sensing.echo_model (v0.1.17, #32(c)). */
export interface EchoModel {
  legs: string[];
  rotational_doppler: boolean;
  note: string;
}

/** One solver call of metadata.solver_inputs (v0.1.17, #34). */
export interface SolverInputsSolver {
  name: string;
  role: string;
  kwargs: Record<string, unknown>;
  deterministic: boolean;
  seed: number | null;
  tx_ids: string[];
  rx_ids: string[];
  hidden_actors: string[];
  /** Alternate engine path only: false when per-frame actor_states were
   *  passed but the worker solved the baked pose (review fix S-11..13). */
  actor_states_applied?: boolean;
  [extra: string]: unknown;
}

/** metadata.solver_inputs (v0.1.17, #34): what every solve was given — the
 *  RF projection (sha256), the radio materials as applied, solver kwargs,
 *  arrays, devices, targets and actors; scenarios add per-frame diffs. */
export interface SolverInputs {
  version: number;
  backend: string;
  frequency_hz: number;
  projection: {
    xml_path: string;
    xml_sha256: string | null;
    manifest_path: string;
    manifest_sha256: string | null;
  } | null;
  radio_materials: Record<string, Record<string, number | string | null>> | null;
  solvers: SolverInputsSolver[];
  arrays: Record<string, unknown>;
  devices: Record<string, unknown>[];
  targets: Record<string, unknown>[];
  actors: Record<string, unknown>[];
  units: Record<string, string>;
  frames?: Record<string, unknown>[];
  frames_truncated?: number;
  realizations?: Record<string, unknown>[];
}

// ------------------------------------------- detector models (Phase C)

/** Target fluctuation of the square-law detector: Swerling 0 = steady,
 *  1 = Rayleigh scan-to-scan (the v0.1.12 numbers), 3 = one dominant scatterer. */
export type DetectorModel = "swerling0" | "swerling1" | "swerling3";
export const DETECTOR_MODELS: DetectorModel[] = ["swerling0", "swerling1", "swerling3"];
/** schemas/sensing.py: Monte Carlo trials per Pd estimate / per request. */
export const MAX_MC_TRIALS = 2_000_000;
export const MAX_MC_TOTAL_TRIALS = 200_000_000;

export interface DetectorOptions {
  model?: DetectorModel;
  /** 0 = analytic Pd only. */
  monte_carlo_trials?: number;
  /** Threshold from a noise-only run instead of -ln(Pfa); needs trials >= 20 / pfa. */
  empirical_threshold?: boolean;
  seed?: number;
}

/** Constant-velocity EKF over the scenario frames. */
export interface TrackingOptions {
  enabled?: boolean;
  /** White (piecewise-constant) acceleration std of the process noise. */
  process_accel_sigma_m_s2?: number;
  /** Mahalanobis gate per scalar measurement (chi-square, 1 dof). */
  gate_chi2?: number;
  init_from?: "fusion";
  /** Consecutive frames without an accepted update before the track is dropped. */
  coast_max_frames?: number;
  /** The track is also dropped once its posterior sqrt(trace(P_pos)) exceeds this (m). */
  max_position_std_m?: number;
  /** Seed the next frame's Gauss-Newton fusion with the predicted position. */
  use_as_prior?: boolean;
  /** v0.1.17 (#26): oracle = the ray tracer's target / direct labels
   *  (v0.1.16); nn / gnn / jpda = truth-free association of the unlabelled
   *  measurements (CFAR: the truth-blind stored detections, per link the
   *  first max_detections_per_link, at their map peaks; threshold mode: the
   *  detected link reports) with R from their estimated SNR. Tracks start
   *  from G link ellipsoids with free measurements: G = 3 (or no 4
   *  independent range sums) fuses the strongest per link, else 4 anchors
   *  plus min(2, G - 4) supporting ones, after range and Doppler fit tests. */
  association?: AssociationMethod;
  /** Gate on the joint (range sum, Doppler) innovation d^2 (chi-square,
   *  one dof per component; 9.21 = 2 dof, 99 %); a row without Doppler is
   *  gated at the same tail probability for its one dof. */
  association_gate_chi2?: number;
  /** Innovation components of that gate (either or both). */
  association_measurements?: AssociationComponent[];
  /** v0.1.17 (#27): R = r_inflation x the measurement variances. */
  r_inflation?: number;
  /** dwna (v0.1.16) or singer (Singer acceleration increments, no
   *  acceleration state; time constant singer_tau_s). */
  process_model?: ProcessModel;
  /** >= SINGER_TAU_MIN_S (1e-3 s; 422 below). */
  singer_tau_s?: number;
  /** ekf (v0.1.16), iekf (iekf_iterations linearizations per scalar) or
   *  ukf (sigma points, alpha 1, beta 2, kappa 0). */
  filter?: TrackFilter;
  iekf_iterations?: number;
  /** Store covariance, innovations, NIS and (evaluation) NEES per frame. */
  diagnostics?: boolean;
}

export type AssociationMethod = "oracle" | "nn" | "gnn" | "jpda";
export const ASSOCIATION_METHODS: AssociationMethod[] = ["oracle", "nn", "gnn", "jpda"];
export type AssociationComponent = "range" | "doppler";
export type ProcessModel = "dwna" | "singer";
export type TrackFilter = "ekf" | "iekf" | "ukf";
export const TRACK_FILTERS: TrackFilter[] = ["ekf", "iekf", "ukf"];
export type TieBreak = "highest" | "ground" | "prior";

/** Fusion root tie-break without a prior (v0.1.17, #26). ground: toward
 *  z = 0 for car / human actors (v0.1.16, uses the actor kind = oracle);
 *  highest; prior: nearest prior_z_m (truth-free). */
export interface FusionOptions {
  tie_break?: TieBreak;
  /** Altitude [m] of tie_break "prior"; null = 0. */
  prior_z_m?: number | null;
}

// ------------------------------- signal-level sensing (Track B, v0.1.16)

export type CyclicPrefix = "normal" | "extended";
export type PilotPattern = "comb" | "block";

/** Pilot lattice of the sensing waveform: every subcarrier_step-th active
 *  subcarrier of every symbol_step-th symbol, both from index 0 ("block":
 *  subcarrier_step 1). K x N pilot REs per CPI are the coherent integration. */
export interface PilotOptions {
  pattern?: PilotPattern;
  subcarrier_step?: number;
  symbol_step?: number;
}

/** OFDM numerology of the sensing waveform (#23). Derives cpi_pulses (pilot
 *  REs per CPI), B_occ = n_active_sc * scs_hz, the noise floor over B_occ and
 *  the delay / Doppler resolution. n_fft is required. */
export interface WaveformOptions {
  scs_hz?: number;
  n_fft: number;
  n_active_sc?: number;
  cp?: CyclicPrefix;
  /** Average symbol duration incl. CP [s]; null = from scs_hz and cp. */
  symbol_duration_s?: number | null;
  /** null = floor(cpi_s / symbol duration). */
  symbols_per_cpi?: number | null;
  pilot?: PilotOptions;
}

export type BackgroundMode = "off" | "h1_absorber" | "h0_removed" | "both";

/** TX -> sensing-RX background (clutter) solve per frame (#21): H1 = targets
 *  as absorbers (meshes hidden), H0 = target actors removed. */
export interface BackgroundOptions {
  mode?: BackgroundMode;
  diffuse_reflection?: boolean;
  diffraction?: boolean;
  edge_diffraction?: boolean;
  /** null = config.max_depth / config.num_samples. */
  max_depth?: number | null;
  num_samples?: number | null;
  deterministic?: boolean;
  /** Keep the strongest paths per link (default 256); null = every path. */
  max_paths_per_link?: number | null;
  /** static_nodes: one solve per distinct node / actor / option key per run. */
  cache?: "per_frame" | "static_nodes";
  /** Hypotheses the result keeps: h0 (default; H1 feeds the CFAR map in
   *  memory only), both, none. */
  store?: "h0" | "both" | "none";
}

export type CfarType = "ca" | "os";

/** Delay-Doppler map of one link's pilot channel H[n, k] (#24). */
export interface DetectionMapOptions {
  window?: "hann" | "rect";
  /** FFT length = zero_pad x K (delay) and x N (Doppler); 1..8. */
  zero_pad?: number;
  /** mean_subtract also notches 0 Hz and keeps the rows it empties out of
   *  the CFAR training. */
  clutter_removal?: "none" | "mean_subtract";
  /** Coarse Doppler bins -k..k are neither tested nor training; null = no
   *  notch (0 with mean_subtract). */
  zero_doppler_notch_bins?: number | null;
}

/** 2-D CFAR on the map's square-law cells; guard / train are [delay, Doppler]
 *  half-widths in map cells. */
export interface CfarOptions {
  type?: CfarType;
  guard?: [number, number];
  train?: [number, number];
  /** OS rank (1-based, ascending); null = ceil(0.75 * N_train). type "os" only. */
  os_rank?: number | null;
  /** Analytic cell false-alarm probability, (0, 1). */
  pfa_cell?: number;
}

/** sensing.detection (#24). threshold: v0.1.15 snr_db >= threshold_db + MTI;
 *  cfar: CA/OS-CFAR on each link's delay-Doppler map (needs sensing.waveform). */
export interface DetectionOptions {
  mode?: "threshold" | "cfar";
  map?: DetectionMapOptions;
  cfar?: CfarOptions;
  /** h0_calibrated: quantile of the CFAR statistic over h0_result_id's H0 frames. */
  threshold?: "analytic" | "h0_calibrated";
  /** A sensing_background_ensemble result or a scenario result with H0 frames. */
  h0_result_id?: string | null;
  /** h0_calibrated only: threshold the per-frame max statistic over every link. */
  system_pfa?: number | null;
  /** Oracle association gate (coarse cells around the true echo). */
  oracle_gate_cells?: number;
  max_detections_per_link?: number;
}

/** One CFAR detection on one TX -> RX delay-Doppler map. No truth fields:
 *  the oracle match is SensingLinkReport.detection_index. */
export interface SensingDetection {
  tx_id: string;
  rx_id: string;
  /** Delay index u in [0, K'); signed Doppler index v in [-N'/2, N'/2). */
  cell_tau: number;
  cell_nu: number;
  /** Parabolically interpolated peak. */
  delay_ns: number;
  range_sum_m: number;
  doppler_hz: number;
  /** |Z|^2 over the CFAR noise estimate; detected when > threshold. */
  statistic: number;
  threshold: number;
  /** 10log10 of the normalized cell power (noise cells average 0 dB). */
  power_db: number;
  snr_est_db?: number | null;
}

/** One background hypothesis (H0 or H1) of one frame. */
export interface BackgroundHypothesisMeta {
  /** false: reused from source_frame (static_nodes cache hit). */
  solved: boolean;
  cache_hit?: boolean;
  /** Frame whose background_h0 / background_h1 holds the paths. */
  source_frame: number;
  cache_key: string;
  solve_s?: number;
  num_paths?: number;
  dropped_paths?: number;
  /** "tx_id>rx_id" -> 10log10(sum |a|^2) of the kept paths (null: no path). */
  total_power_db?: Record<string, number | null>;
  /** false: the paths fed the CFAR map but are not in the result (store). */
  stored?: boolean;
  /** The solve failed (backend warning); absent otherwise. */
  error?: string;
}

/** How SensingFrame.background_h0 / background_h1 were solved (#21). */
export interface BackgroundMeta {
  mode: Exclude<BackgroundMode, "off">;
  /** los, specular_reflection, diffuse_reflection, refraction, diffraction, edge_diffraction. */
  mechanisms?: string[];
  max_depth: number;
  num_samples: number;
  seed: number;
  deterministic: boolean;
  h0?: BackgroundHypothesisMeta | null;
  h1?: BackgroundHypothesisMeta | null;
}

/** services/numerology.py Numerology.as_dict() (metadata "numerology"). */
export interface NumerologySummary {
  scs_hz: number;
  n_fft: number;
  n_active_sc: number;
  cp: CyclicPrefix;
  symbol_duration_s: number;
  symbols_per_cpi: number;
  cpi_s: number;
  cpi_eff_s: number;
  subcarrier_step: number;
  symbol_step: number;
  grid_k: number;
  grid_n: number;
  n_re_per_cpi: number;
  pilot_fraction: number;
  b_occ_hz: number;
  pilot_spacing_hz: number;
  pilot_period_s: number;
  delay_bin_s: number;
  unambiguous_delay_s: number;
  doppler_resolution_hz: number;
  unambiguous_doppler_hz: number;
  range_resolution_m: number;
  bistatic_range_resolution_m: number;
  integration_gain_db: number;
  pilot_pattern?: PilotPattern;
}

/** Achieved false-alarm rate with its Clopper-Pearson 95 % interval (cell:
 *  at the effective sample n / dispersion). */
export interface AchievedPfa {
  false_alarms: number;
  trials: number;
  pfa: number | null;
  ci95: [number, number] | null;
  /** cell only: Pearson dispersion of the per-map counts (>= 1). */
  dispersion?: number;
}

/** metadata.sensing.detection (sensing.detection.mode "cfar"). */
export interface ScenarioDetectionSummary {
  mode: "cfar";
  map?: DetectionMapOptions & {
    shape?: [number, number];
    notch_bins?: number | null;
    notched_rows?: number[];
    non_training_rows?: number[];
  };
  cfar?: CfarOptions & { n_train?: number; alpha?: number | null };
  threshold?: {
    kind: "analytic" | "h0_calibrated";
    value?: number | null;
    pfa_cell?: number | null;
    system_pfa?: number | null;
    source?: Record<string, unknown> | null;
  };
  noise?: {
    seed?: number;
    n0_dbm_per_re?: number;
    sigma_h2_db?: Record<string, number>;
    key?: string;
  };
  /** False alarms: detections outside every oracle gate (clutter and
   *  multipath ghosts included). */
  achieved?: {
    cell?: AchievedPfa;
    link_frame?: AchievedPfa;
    system?: AchievedPfa;
  };
  detections_total?: number;
  detections_stored?: number;
  frames?: number;
  /** How SensingFrame.detections was selected (written only by unreleased
   *  pre-review v0.1.17 builds; current runs omit it for v0.1.16 parity: take
   *  the cap from options.detection, default 256). Per link
   *  the first max_detections_per_link stored detections are truth-blind;
   *  the rest were kept only by a truth-built oracle gate (evaluation only). */
  stored_selection?: {
    max_detections_per_link: number;
    truth_blind: string;
    gate_forced: string;
    /** Gate-forced detections stored over the run. */
    gate_forced_stored: number;
    helper: string;
  };
}

/** metadata.sensing.background (sensing.background enabled). */
export interface ScenarioBackgroundSummary {
  mode: Exclude<BackgroundMode, "off">;
  mechanisms?: string[];
  max_depth?: number;
  num_samples?: number;
  seed?: number;
  deterministic?: boolean;
  cache?: "per_frame" | "static_nodes";
  store?: "h0" | "both" | "none";
  max_paths_per_link?: number | null;
  solves_h0?: number;
  solves_h1?: number;
  cache_hits_h0?: number;
  cache_hits_h1?: number;
  failed_solves_h0?: number;
  failed_solves_h1?: number;
  solve_s_total?: number;
  paths_stored?: number;
  paths_dropped?: number;
}

// ------------------------------------------- sensing over time (scenario)

/** ScenarioSimulateRequest.sensing: a sensing solve in every scenario frame,
 *  turned into per-link detections and a fused target estimate. */
export interface SensingTrackOptions {
  enabled?: boolean;
  /** Detection threshold on the post-integration SNR [dB]. */
  threshold_db?: number;
  /** Coherent processing interval [s]; Doppler resolution = 1 / cpi_s. */
  cpi_s?: number;
  /** Coherently integrated pulses / OFDM samples: gain 10*log10(cpi_pulses). */
  cpi_pulses?: number;
  /** MTI notch: |f_D| below this is rejected. null = 1 / cpi_s; 0 = MTI off. */
  mti_min_doppler_hz?: number | null;
  /** Also solve the comm paths (targets as absorbers) into echoes (target_id null). */
  include_comm_paths?: boolean;
  /** null = every actor whose sensing binding is enabled. */
  target_actor_ids?: string[] | null;
  /** Bistatic radar receivers; comm links still cover every rx. null = auto:
   *  the rx within 1 m of a tx when one exists, else every rx (v0.1.14). */
  sensing_rx_ids?: string[] | null;
  samples_per_sp?: number;
  max_depth?: number | null;
  /** Gaussian noise (sigma = cell / sqrt(2 SNR)) on the fused range / Doppler. */
  measurement_noise?: boolean;
  noise_seed?: number;
  /** null or enabled=false: no tracking (v0.1.12 output). */
  tracking?: TrackingOptions | null;
  /** Pd model of the link reports (needs pfa); detection stays snr_db >= threshold_db. */
  detector?: DetectorOptions;
  /** null: link reports carry no Pd. */
  pfa?: number | null;
  /** null: cpi_pulses free, gain 10log10(cpi_pulses), noise over the config
   *  bandwidth (v0.1.15). Set: cpi_pulses, noise floor and resolutions derive
   *  from it and cpi_s (#23); an explicit cpi_pulses is overridden. */
  waveform?: WaveformOptions | null;
  /** null / mode "off": no background solve (#21). Any other mode also
   *  allows a run without sensing targets. */
  background?: BackgroundOptions | null;
  /** null / mode "threshold": v0.1.15 detection (#24). */
  detection?: DetectionOptions | null;
  /** RCSSolver of the per-frame echo solve (v0.1.17, #32(a)). */
  rcs_solver?: RCSSolverOptions;
  /** Echo-solve seed per frame (v0.1.17, #17); comm paths and the
   *  background keep config.seed. */
  rcs_seed_policy?: RcsSeedPolicy;
  /** Base seed of rcs_seed_policy; null = config.seed. */
  rcs_seed?: number | null;
  /** Direct path / TX leakage residual (v0.1.17, #25); both "keep" = v0.1.16. */
  direct_path?: DirectPathOptions;
  /** Fusion tie-break without a prior (v0.1.17, #26); "ground" = v0.1.16. */
  fusion?: FusionOptions;
}

/** cfar_miss: detection.mode "cfar" and no detection inside the oracle gate. */
export type SensingDetectionReason =
  | "detected"
  | "no_echo"
  | "below_threshold"
  | "mti_rejected"
  | "cfar_miss";

/** Detection of one target on one TX->RX link in one scenario frame. */
export interface SensingLinkReport {
  tx_id: string;
  rx_id: string;
  target_id: string;
  /** Strongest DIRECT echo; without one, the strongest echo of any kind. */
  path_id: string | null;
  num_echoes: number;
  /** The reported echo is not a direct one (excluded from fusion). */
  multipath: boolean;
  /** c * tau of the reported echo (|TX - p| + |p - RX| when direct) [m]. */
  bistatic_range_m: number | null;
  doppler_hz: number | null;
  echo_power_dbm: number | null;
  /** echo_power - noise_floor + integration_gain [dB]. */
  snr_db: number | null;
  /** What fusion consumed (exact values plus noise when measurement_noise). */
  measured_range_m: number | null;
  measured_doppler_hz: number | null;
  range_bin: number | null;
  doppler_bin: number | null;
  detected: boolean;
  reason: SensingDetectionReason;
  /** Pd of snr_db under sensing.detector.model at sensing.pfa; null when the
   *  run set no pfa. pd_mc: its Monte Carlo (trials > 0 and an echo). */
  pd?: number | null;
  pd_mc?: number | null;
  /** cfar mode: index into SensingFrame.detections of the gated detection
   *  that detected this link (absent otherwise). */
  detection_index?: number | null;
}

export type TargetEstimateStatus = "ok" | "insufficient_links" | "diverged";

/** EKF track state of one target in one frame (tracking enabled). */
export type TrackStatus = "none" | "init" | "tracking" | "coasting" | "lost";

/** One accepted scalar update of a track (tracking.diagnostics, #27). */
export interface TrackInnovation {
  kind: "range" | "doppler";
  tx_id: string;
  rx_id: string;
  /** z - h(x) at the scalar's sequential prior [m or Hz]. */
  nu: number;
  /** Innovation variance H P H^T + R (ukf: sigma-point variance + R). */
  s: number;
  /** jpda: the measurement's association probability. */
  beta?: number;
}

/** One unlabelled measurement of a non-oracle association frame (#26). */
export interface AssociationMeasurement {
  index: number;
  /** cfar: SensingFrame.detections index; threshold: links index; retrack: row. */
  source_index?: number | null;
  tx_id: string;
  rx_id: string;
  range_sum_m: number;
  doppler_hz?: number | null;
  snr_db?: number | null;
  sigma_range_m: number;
  sigma_doppler_hz: number;
  /** Evaluation only: target id, "multipath:<id>", null = false alarm. */
  origin?: string | null;
}

export interface AssociationTrack {
  track_id: string;
  /** Evaluation only: the target the track reports for (null = false track). */
  label?: string | null;
  status: TrackStatus;
  assigned: number[];
  beta?: number[];
  predicted_state?: number[];
  predicted_covariance?: number[];
}

/** tracking.association nn / gnn / jpda (v0.1.17, #26). */
export interface AssociationFrame {
  method: "nn" | "gnn" | "jpda";
  measurements: AssociationMeasurement[];
  tracks: AssociationTrack[];
  unassigned: number[];
  initiated: string[];
}

/** Multistatic position/velocity estimate of one target in one frame. */
export interface TargetEstimate {
  target_id: string;
  status: TargetEstimateStatus;
  n_links_detected: number;
  /** Geometrically distinct detected direct echoes that entered the fusion. */
  n_links_used: number;
  /** "tx_id>rx_id" of each fused link, highest SNR first. */
  links_used: string[];
  /** Ground truth: target cuboid center + velocity the solve used. */
  position_true: Vec3;
  velocity_true: Vec3;
  position_est: Vec3 | null;
  velocity_est: Vec3 | null;
  position_error_m: number | null;
  velocity_error_m_s: number | null;
  /** Position error per metre of range error at the estimate. */
  gdop: number | null;
  rms_residual_m: number | null;
  iterations: number;
  /** EKF track (sensing.tracking enabled); every field null otherwise. */
  track_status?: TrackStatus | null;
  /** Posterior state at this frame (null for none / lost). */
  track_position?: Vec3 | null;
  track_velocity?: Vec3 | null;
  track_position_error_m?: number | null;
  track_velocity_error_m_s?: number | null;
  /** sqrt(trace(P_pos)): RMS of the 3-D position error the filter expects. */
  track_position_std_m?: number | null;
  /** Scalar measurements (range, Doppler) accepted / gated out this frame. */
  track_updates?: number | null;
  track_gated?: number | null;
  /** v0.1.17 (#26), association nn / gnn / jpda: the reported track and,
   *  scored against the truth (evaluation), its measurements this frame. */
  track_id?: string;
  assoc_measurements?: number[];
  assoc_assigned?: number;
  assoc_misassociated?: number;
  assoc_missed?: number;
  /** v0.1.17 (#27), tracking.diagnostics: 21 upper-triangle entries of the
   *  6x6 P (row-major), accepted innovations, NIS / dof, NEES (evaluation). */
  track_covariance?: number[];
  track_innovation?: TrackInnovation[];
  track_nis?: number;
  track_nis_dof?: number;
  track_nees?: number;
  track_nees_pos?: number;
}

/** A TX/RX device as one sensing frame used it. */
export interface SensingNodeState {
  id: string;
  position: Vec3;
  velocity: Vec3;
}

export interface SensingFrame {
  /** Echo paths (path_type "sensing", target_id set), then comm paths when
   *  include_comm_paths (target_id null). */
  echoes: RayPath[];
  links: SensingLinkReport[];
  estimates: TargetEstimate[];
  /** Every selected TX and RX at this frame (v0.1.13+; null in older results). */
  nodes?: SensingNodeState[] | null;
  /** sensing.background (v0.1.16): TX -> sensing-RX paths with the targets
   *  removed (H0) / as absorbers (H1). Absent when not solved or reused
   *  (background_meta.h0/h1.source_frame names the frame holding them). */
  background_h0?: RayPath[] | null;
  background_h1?: RayPath[] | null;
  background_meta?: BackgroundMeta | null;
  /** detection.mode "cfar" (v0.1.16): every link's stored detections, link by
   *  link (tx-major), strongest statistic first. */
  detections?: SensingDetection[] | null;
  /** Seed of this frame's echo solve (v0.1.17, #17); absent = config.seed. */
  rcs_seed?: number | null;
  /** tracking.association nn / gnn / jpda (v0.1.17, #26). */
  association?: AssociationFrame;
}

/** Per-target run summary in ScenarioResultSet.metadata.sensing.targets. */
export interface ScenarioSensingTargetSummary {
  frames: number;
  detected_frames: number;
  detection_rate: number;
  link_detection_rate: number;
  frames_ge3_links: number;
  frames_ge3_links_rate: number;
  ok_frames: number;
  median_position_error_m: number | null;
  p90_position_error_m: number | null;
  median_velocity_error_m_s: number | null;
  median_gdop: number | null;
  /** tr38901 only: largest monostatic RCS the model can return (model 1 σ_M,
   * model 2 largest G_max). Absent for constant targets and older results;
   * a retrack copies its source's. */
  rcs_model_peak_dbsm?: number;
  // Tracking enabled only (absent otherwise).
  /** Frames with status init / tracking / coasting. */
  tracked_frames?: number;
  coasting_frames?: number;
  lost_frames?: number;
  /** Frames whose track the max_position_std_m cap dropped. */
  lost_by_std_frames?: number;
  median_track_position_error_m?: number | null;
  p90_track_position_error_m?: number | null;
  median_track_velocity_error_m_s?: number | null;
  /** Fusion ok and the track error below the fusion error. */
  frames_improved_over_fusion?: number;
  /** Track state present while the fusion was not ok. */
  frames_track_without_fusion?: number;
  // association nn / gnn / jpda only (v0.1.17, #26; evaluation).
  assoc_assigned?: number;
  assoc_misassociated?: number;
  assoc_missed?: number;
  /** Every track labelled with this target, in start order (the reported
   *  estimate is the labelled track with the most measurements that frame). */
  track_ids?: string[];
  /** Frames with more than one live track labelled with this target. */
  duplicate_track_frames?: number;
  // tracking.diagnostics only (v0.1.17, #27).
  nis_frames?: number;
  mean_nis?: number | null;
  mean_nis_dof?: number | null;
  nis_in_95?: number | null;
  nees_frames?: number;
  anees?: number | null;
  nees_in_95?: number | null;
  /** chi2(dof N_eff) / N_eff, N_eff = nees_n_eff (lag-1 autocorrelation). */
  anees_interval_95?: [number, number] | null;
  nees_n_eff?: number | null;
  anees_pos?: number | null;
  nees_pos_in_95?: number | null;
  anees_pos_interval_95?: [number, number] | null;
  nees_pos_n_eff?: number | null;
}

/** ScenarioResultSet.metadata.sensing (present only when sensing ran). */
export interface ScenarioSensingSummary {
  options: SensingTrackOptions;
  frequency_hz: number;
  wavelength_m: number;
  bandwidth_hz: number;
  noise_figure_db: number;
  noise_floor_dbm: number;
  integration_gain_db: number;
  threshold_db: number;
  cpi_s: number;
  mti_min_doppler_hz: number;
  /** c / 2B (monostatic range cell). */
  range_resolution_m: number;
  /** c / B (bistatic range-sum cell). */
  bistatic_range_resolution_m: number;
  doppler_resolution_hz: number;
  velocity_resolution_m_s: number;
  /** Monostatic radial speed at the MTI notch edge: lambda * f_min / 2. */
  mti_blind_speed_m_s: number;
  num_links: number;
  /** Resolved radar receivers and how (v0.1.14+; absent on older runs). */
  sensing_rx_ids?: string[];
  sensing_rx_rule?: "explicit" | "colocated" | "all_rx";
  target_ids: string[];
  targets: Record<string, ScenarioSensingTargetSummary>;
  detection_rate: number;
  frames_ge3_links_rate: number;
  median_position_error_m: number | null;
  median_velocity_error_m_s: number | null;
  /** Tracking enabled only. */
  median_track_position_error_m?: number | null;
  tracking_model?: string;
  // sensing.waveform set (v0.1.16): noise_floor_dbm, integration_gain_db and
  // the resolutions above come from the numerology; these are appended.
  /** Effective cpi_pulses = n_re_per_cpi (K x N pilot REs). */
  cpi_pulses?: number;
  b_occ_hz?: number;
  n_re_per_cpi?: number;
  symbols_per_cpi?: number;
  symbol_duration_s?: number;
  pilot_fraction?: number;
  grid_k?: number;
  grid_n?: number;
  n0_dbm_per_re?: number;
  numerology?: NumerologySummary;
  /** waveform / background / cfar runs (v0.1.16). */
  sensing_tx_ids?: string[];
  background?: ScenarioBackgroundSummary;
  detection?: ScenarioDetectionSummary;
  /** v0.1.17: what the echo solve models (#32(c)) and which echo a link
   *  report describes (#36); absent on older runs. */
  echo_model?: EchoModel;
  link_rule?: string;
  /** rcs_seed_policy not "fixed" (or rcs_seed set) only (#17). */
  rcs_seed_policy?: {
    policy: RcsSeedPolicy;
    base_seed: number;
    rule: string;
    note: string;
  };
  /** sensing.direct_path with a mode other than "keep" only (#25). */
  direct_path?: DirectPathSummary;
  /** association nn / gnn / jpda only (v0.1.17, #26). */
  association?: {
    method: AssociationMethod;
    gate_chi2: number;
    measurements: AssociationComponent[];
    tracks_started: number;
    false_tracks: number;
    note: string;
  };
  /** tracking.diagnostics only (v0.1.17, #27): what the stored fields mean. */
  diagnostics?: string;
}

/** One external detection of a stored frame (POST .../retrack, #28). R
 *  comes from sigma_* when given, else from snr_db (the estimated SNR, never
 *  the truth); both are then scaled by sqrt(tracking.r_inflation). One row =
 *  one measurement: CFAR rows must be one per map peak. Bounds: |snr_db| <=
 *  300, sigma_* <= 1e6, |range_sum_m| <= 1e8, |doppler_hz| <= 1e9 (422). */
export interface RetrackDetection {
  frame_index: number;
  tx_id: string;
  rx_id: string;
  range_sum_m: number;
  doppler_hz?: number | null;
  snr_db?: number | null;
  sigma_range_m?: number | null;
  sigma_doppler_hz?: number | null;
  /** Replay / evaluation labels (not in the published schema): oracle
   *  association selects by target_id; nn / gnn / jpda only score with it. */
  target_id?: string | null;
  multipath?: boolean;
}

/** Body of POST /projects/{id}/results/{result_id}/retrack (#28). */
export interface RetrackRequest {
  detections: RetrackDetection[];
  /** null = the source run's tracking options. */
  tracking?: TrackingOptions | null;
  /** Overrides tracking.association. */
  association?: AssociationMethod | null;
  /** null = the source run's fusion options. */
  fusion?: FusionOptions | null;
}

/** ScenarioResultSet.metadata.retrack of a retrack result (#28). */
export interface RetrackMeta {
  source_result_id: string;
  source_backend: string;
  n_detections: number;
  detections_sha256: string;
  association: AssociationMethod;
  tracking: TrackingOptions;
  fusion: FusionOptions;
  /** Fusion of noisy measurements (review fix TR-04): "source" = the source
   *  run's flag (a noisy / CFAR source, or rows repeating its own stored
   *  measurements); "rows" = external rows on a noise-free source. */
  measurement_noise?: boolean;
  measurement_noise_rule?: "source" | "rows";
  /** Evaluation labels: "request" = the rows' target_id; "truth_gate" = every
   *  nn / gnn / jpda row unlabelled, labelled server-side by the truth gate
   *  (3 sigma_r + one range cell), never read by the filter. */
  labels?: "request" | "truth_gate";
  note: string;
  source_scene_hash?: string;
}

/** schemas/sensing.py limits of POST .../retrack (review fix TR-03 / TR-09);
 *  the per-(frame, link) cap is MAX_RETRACK_ROWS_PER_LINK in
 *  utils/scenarioSensing.ts. */
export const MAX_RETRACK_DETECTIONS = 100_000;
export const RETRACK_SNR_DB_LIMIT = 300;
export const RETRACK_SIGMA_MAX = 1e6;
export const RETRACK_RANGE_SUM_MAX_M = 1e8;
export const RETRACK_DOPPLER_MAX_HZ = 1e9;
/** TrackingOptions.singer_tau_s minimum (schemas/sensing.py SINGER_TAU_MIN_S). */
export const SINGER_TAU_MIN_S = 1e-3;

// ------------------------------------------------ ISAC beam trade-off (B1)

export type SharingMode = "time_sharing" | "dual_function";
export type UeAssociation = "serving" | "all";

/** Body for POST /projects/{pid}/simulate/isac. */
export interface ISACRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  /** null = every tx device. */
  tx_ids?: string[] | null;
  /** Both null: an rx within 1 m of a selected tx is its sensing receiver,
   *  every other rx is a UE. */
  ue_rx_ids?: string[] | null;
  sensing_rx_ids?: string[] | null;
  /** null = every actor whose sensing binding is enabled. */
  target_actor_ids?: string[] | null;
  /** serving: each UE belongs to its strongest tx; all: every tx serves every UE. */
  ue_association?: UeAssociation;
  tx_rows?: number;
  tx_cols?: number;
  /** Sensing-RX array; null = the tx array. UEs are always single element. */
  rx_rows?: number | null;
  rx_cols?: number | null;
  /** false is rejected (400): one look_at panel cannot aim at UEs and targets. */
  use_device_orientation?: boolean;
  sweep_start_deg?: number;
  sweep_stop_deg?: number;
  sweep_step_deg?: number;
  cpi_pulses?: number;
  /** Metadata only (resolutions). */
  cpi_s?: number;
  /** Per-beam "detected" flag. */
  threshold_db?: number;
  pfa?: number;
  /** Pareto summary operating point. */
  pd_target?: number;
  /** Fractions of slots/pulses spent sensing; the backend sorts and dedupes. */
  slot_ratios?: number[];
  sharing_mode?: SharingMode;
  samples_per_sp?: number;
  max_depth?: number | null;
  /** Store the echo + comm paths of the solve in the result (echoes first). */
  include_paths?: boolean;
  /** Elevation sweep of a 2-D codebook (local elevation of the panel). All
   *  three null: azimuth-only codebook. Beams: k = i_el * n_az + i_az. */
  elevation_start_deg?: number | null;
  elevation_stop_deg?: number | null;
  elevation_step_deg?: number | null;
  /** Inter-TX interference in the UE SINR (ue_association "serving" only). */
  interference?: boolean;
  detector?: DetectorOptions;
  /** Set (v0.1.16): cpi_pulses and the noise floor derive from it with cpi_s (#23). */
  waveform?: WaveformOptions | null;
}

/** One codebook beam of one tx, used full time for comm OR sensing (rho = 1). */
export interface ISACBeam {
  angle_deg: number;
  /** Local elevation of a 2-D codebook beam; null = azimuth-only codebook. */
  elevation_deg?: number | null;
  /** Per UE of this tx: SINR dB; null = no path. Equals the SNR without
   *  interference; with it the other txs radiate their comm beams. */
  ue_sinr_db: Record<string, number | null>;
  /** request.interference only: interference-free SNR and the comm-slot
   *  interference power (null: no interferer reaches the UE). */
  ue_snr_db?: Record<string, number | null> | null;
  ue_interference_dbm?: Record<string, number | null> | null;
  /** Sum over this tx's UEs of log2(1 + SINR) [bit/s/Hz]. */
  sum_rate_bps_hz: number;
  /** Per target: echo SNR with this TX beam and the best RX beam, full CPI. */
  target_snr_db: Record<string, number | null>;
  target_best_rx_angle_deg: Record<string, number | null>;
  /** 2-D codebook only: elevation of that best RX beam. */
  target_best_rx_elevation_deg?: Record<string, number | null> | null;
  /** Weakest target (null if any target has no echo). */
  sensing_snr_db: number | null;
  /** Pd of sensing_snr_db under request.detector.model (pfa when null). */
  pd: number;
  /** Monte Carlo of pd (detector.monte_carlo_trials > 0 and an echo). */
  pd_mc?: number | null;
  detected: boolean;
}

export interface ISACPoint {
  /** Fraction of slots/pulses spent sensing. */
  rho: number;
  /** Sensing-slot beam; null for rho == 0 (comm only). */
  beam_idx: number | null;
  sum_rate_bps_hz: number;
  ue_rates_bps_hz: Record<string, number>;
  /** Weakest target, rho * cpi_pulses integrated. */
  sensing_snr_db: number | null;
  pd: number;
  /** Monte Carlo of pd: Pareto points only (detector.monte_carlo_trials > 0). */
  pd_mc?: number | null;
  pareto: boolean;
}

export interface ISACParetoSummary {
  /** rho = 0: comm beam full time. */
  comm_only_rate_bps_hz: number;
  max_pd: number;
  pd_target: number;
  /** Max rate over points with pd >= pd_target. */
  rate_at_pd_target_bps_hz: number | null;
  rho_at_pd_target: number | null;
  beam_idx_at_pd_target: number | null;
  /** comm_only - rate_at_pd_target. */
  rate_loss_at_pd_target_bps_hz: number | null;
  /** Max pd over points with rate >= 0.95 * comm_only. */
  pd_at_95pct_rate: number;
  num_pareto_points: number;
}

export interface ISACTxResult {
  tx_id: string;
  sensing_rx_id: string;
  /** 0 ~ monostatic. */
  sensing_baseline_m: number;
  /** UEs this tx serves. */
  ue_ids: string[];
  target_ids: string[];
  /** [rows, cols] */
  tx_array: [number, number];
  rx_array: [number, number];
  /** Codebook, local azimuth, aligned with beams. */
  angles_deg: number[];
  /** 2-D codebook only: local elevation per beam, aligned with beams. */
  elevations_deg?: number[] | null;
  beams: ISACBeam[];
  comm_beam_idx: number | null;
  sensing_beam_idx: number | null;
  comm_beam_angle_deg: number | null;
  sensing_beam_angle_deg: number | null;
  /** Azimuth gap. */
  angle_gap_deg: number | null;
  comm_beam_elevation_deg?: number | null;
  sensing_beam_elevation_deg?: number | null;
  elevation_gap_deg?: number | null;
  /** request.interference only: per served UE, the interference power while
   *  every other tx radiates its sensing beam (sensing slots). */
  ue_interference_sensing_dbm?: Record<string, number | null> | null;
  /** Hand-check anchors: 1x1 both ends. */
  ue_single_element_rss_dbm: Record<string, number | null>;
  target_single_element_snr_db: Record<string, number | null>;
  points: ISACPoint[];
  pareto: ISACParetoSummary;
  warnings: string[];
}

export interface ISACResultSet {
  result_id: string;
  kind: "isac";
  backend: string;
  simulation_config_id: string;
  created_at: string | null;
  frequency_hz: number;
  sharing_mode: SharingMode;
  ue_association: UeAssociation;
  /** Sorted, deduped. */
  slot_ratios: number[];
  noise_floor_dbm: number;
  /** UE id -> serving tx id (null = no path to any selected tx). */
  ue_serving_tx: Record<string, string | null>;
  txs: ISACTxResult[];
  /** include_paths: echoes, then comm. */
  paths?: RayPath[] | null;
  warnings: string[];
  metadata: Record<string, unknown>;
}

// --------------------------------------------- sensing coverage map (B2)

export type SensingCoverageMetric =
  | "best_snr_db"
  | "n_links_detected"
  | "pd_best"
  | "fusion_feasible";

/** Body for POST /projects/{pid}/simulate/sensing-coverage. */
export interface SensingCoverageRequest {
  config_id?: string | null;
  config?: SimulationConfig | null;
  tx_ids?: string[] | null;
  /** null = rx devices co-located (<= 1 m) with a selected tx. */
  sensing_rx_ids?: string[] | null;
  /** Point target RCS; both null = TR 38.901 uav-small-size nominal (-12.81 dBsm). */
  rcs_dbsm?: number | null;
  object_type?: TR38901ObjectType | null;
  height_m?: number;
  cell_size_m?: number;
  /** Explicit extent (RadioMapGridConfig semantics); null = scene bounds. */
  center_xy?: [number, number] | null;
  size_xy?: [number, number] | null;
  threshold_db?: number;
  cpi_pulses?: number;
  pfa?: number;
  array_gain?: "none" | "steered";
  tx_rows?: number;
  tx_cols?: number;
  /** null = tx */
  rx_rows?: number | null;
  rx_cols?: number | null;
  min_links_for_fusion?: number;
  /** pd_best uses detector.model; Monte Carlo only spot-checks 5 cells. */
  detector?: DetectorOptions;
  /** Set (v0.1.16): cpi_pulses and the noise floor derive from it with cpi_s (#23). */
  waveform?: WaveformOptions | null;
  /** CPI [s] of the waveform numerology; unused without waveform. */
  cpi_s?: number;
}

export interface SensingCoverageLink {
  tx_id: string;
  rx_id: string;
  /** Links with the same foci (either order) share a group. */
  geometry_group: number;
  baseline_m: number;
  /** Cells with both legs LOS. */
  los_fraction: number;
  /** Cells with SNR >= threshold. */
  detected_fraction: number;
}

export interface SensingCoverageSummary {
  num_cells: number;
  num_links: number;
  num_geometries: number;
  /** 0..100: >= 1 link with both legs LOS. */
  pct_cells_los: number;
  /** >= 1 detected link. */
  pct_cells_detected: number;
  pct_cells_fusion_feasible: number;
  /** Over cells with an echo. */
  median_best_snr_db: number | null;
  /** detector.monte_carlo_trials > 0: 5 cells at the 0/25/50/75/100 %
   *  quantiles of best_snr_db over the cells with an echo. */
  mc_spot_check?: PdMcSpotCheck[] | null;
}

/** One coverage cell's analytic pd_best against a Monte Carlo of it. */
export interface PdMcSpotCheck {
  /** [ix, iy] (row-major index iy * nx + ix). */
  cell: [number, number];
  snr_db: number;
  pd: number;
  pd_mc: number;
  ci_low: number;
  ci_high: number;
}

export interface SensingCoverageResultSet {
  result_id: string;
  kind: "sensing_coverage";
  backend: string;
  simulation_config_id: string;
  created_at: string | null;
  frequency_hz: number;
  rcs_dbsm: number;
  /** 0 (none) or 10log10(Ntx)+10log10(Nrx). */
  array_gain_db: number;
  tx_ids: string[];
  sensing_rx_ids: string[];
  grid: RadioMapGrid;
  /** Row-major [ny][nx] like RadioMapResultSet.values, one array per metric:
   *  best_snr_db / pd_best null where no link has an echo; n_links_detected
   *  0..num_links; fusion_feasible 0 / 1 (never null). */
  values: Record<SensingCoverageMetric, (number | null)[][]>;
  links: SensingCoverageLink[];
  summary: SensingCoverageSummary;
  warnings: string[];
  metadata: Record<string, unknown>;
}

// ------------------------------------------- Pd curve (Phase C, not persisted)

/** Body for POST /projects/{pid}/analysis/pd-curve. snr_db is the
 *  post-integration SNR; cpi_pulses only changes how the Monte Carlo builds it. */
export interface PdCurveRequest {
  pfa?: number;
  snr_min_db?: number;
  snr_max_db?: number;
  step_db?: number;
  /** Deduplicated, order kept. */
  models?: DetectorModel[];
  monte_carlo_trials?: number;
  empirical_threshold?: boolean;
  seed?: number;
  cpi_pulses?: number;
  pd_target?: number;
  /** Set (v0.1.16): cpi_pulses derives from it with cpi_s (#23). */
  waveform?: WaveformOptions | null;
  cpi_s?: number;
}

/** schemas/sensing.py MAX_PD_CURVE_POINTS. */
export const MAX_PD_CURVE_POINTS = 1001;

export interface PdCurveModel {
  model: DetectorModel;
  /** Analytic, aligned with PdCurveResult.snr_db. */
  pd: number[];
  /** Monte Carlo (trials > 0): estimate and Wilson 95 % interval per point. */
  pd_mc?: number[] | null;
  pd_mc_ci_low?: number[] | null;
  pd_mc_ci_high?: number[] | null;
  /** Analytic SNR reaching pd_target (null: pd_target <= pfa). */
  snr_for_pd_target_db?: number | null;
  /** max |pd_mc - pd| and the fraction of points whose interval holds pd. */
  mc_max_abs_deviation?: number | null;
  mc_within_ci_fraction?: number | null;
}

/** POST /analysis/pd-curve response. */
export interface PdCurveResult {
  pfa: number;
  pd_target: number;
  cpi_pulses: number;
  monte_carlo_trials: number;
  seed: number;
  snr_db: number[];
  /** Analytic threshold -ln(pfa) on the noise-normalized integrated power. */
  threshold: number;
  /** empirical_threshold: the (1 - pfa) quantile of a noise-only run. */
  empirical_threshold?: number | null;
  /** trials > 0: false alarms of an independent noise-only run against the
   *  threshold in use, with its Wilson 95 % interval. */
  pfa_measured?: number | null;
  pfa_measured_ci?: [number, number] | null;
  models: PdCurveModel[];
  warnings: string[];
  metadata: Record<string, unknown>;
}

// ----------------------------------------- sensing dataset export (Phase C)

export type SensingDatasetFormat = "npz" | "csv" | "parquet";

/** frame: every row of one (result, frame) in one split (v0.1.16);
 *  result: every frame of a result; trajectory: every result flying one
 *  target trajectory (v0.1.17, #29). */
export type SensingDatasetSplitUnit = "frame" | "result" | "trajectory";

/** Train/val/test split over units (fractions sum to 1). */
export interface SensingDatasetSplit {
  train?: number;
  val?: number;
  test?: number;
  seed?: number;
  unit?: SensingDatasetSplitUnit;
}

/** combined: links.* (v0.1.16); separate: observations.* (+ the CFAR
 *  detections) and truth.*, joined on (result_id, frame_index, tx_id,
 *  rx_id, row) (v0.1.17, #29). */
export type SensingDatasetLayout = "combined" | "separate";

/** Body for POST /projects/{pid}/export/sensing-dataset. */
export interface SensingDatasetExportRequest {
  /** null = every stored scenario result that has sensing frames. */
  result_ids?: string[] | null;
  /** With result_ids: skip a listed result without sensing frames (named in warnings) instead of 400. */
  skip_without_sensing?: boolean;
  /** Also write one row per echo path (echoes.* tables). */
  include_echo_paths?: boolean;
  /** parquet needs pyarrow (the `parquet` extra) on the backend (400 otherwise). */
  formats?: SensingDatasetFormat[];
  /** null = one split "all". */
  split?: SensingDatasetSplit | null;
  /** Also write channel.npz (slow-time CFR tensors, #22). Set (or
   *  include_background_paths): echo rows gain the channel columns and the
   *  manifest schema_version is 2. */
  include_channel?: ChannelExportOptions | null;
  /** Also write one row per H0 / H1 background path (background.* tables, #21). */
  include_background_paths?: boolean;
  layout?: SensingDatasetLayout;
}

/** direct (v0.1.17, #25): the map's direct path alone after sensing.direct_path. */
export type ChannelComponent = "echo" | "background_h0" | "background_h1" | "total" | "direct";
/** schemas/sensing.py MAX_CHANNEL_EXPORT_ELEMENTS (complex64 elements). */
export const MAX_CHANNEL_EXPORT_ELEMENTS = 200_000_000;

/** Thermal noise per resource element of the channel export (#22). */
export interface ChannelNoiseOptions {
  enabled?: boolean;
  /** null = -174 dBm/Hz + 10log10(scs_hz) + noise_figure_db. */
  n0_dbm_per_re?: number | null;
  /** null = each result's sensing.noise_seed (the noise its CFAR map used). */
  seed?: number | null;
}

/** Slow-time channel tensors per (frame, sensing link) in channel.npz (#22):
 *  H[row, symbol, subcarrier], complex64, one array per component. */
export interface ChannelExportOptions {
  kind?: "cfr";
  /** pilot: the K x N pilot lattice; active: every active subcarrier and symbol. */
  subcarriers?: "active" | "pilot";
  /** null = the run's sensing.waveform, else Grid S (K 256, N 16). */
  waveform?: WaveformOptions | null;
  /** Deduplicated, order kept. total = echo + background (H1, else H0). */
  components?: ChannelComponent[];
  noise?: ChannelNoiseOptions;
  /** Also write H_ls = H_total + noise (needs noise.enabled). */
  pilot_ls?: boolean;
  /** Every array of channel.npz together (400 beyond). */
  max_elements?: number;
}

export interface SensingDatasetExportResult {
  /** Project-relative directory of the zip ("export/sensing_dataset"). */
  export_dir: string;
  zip_name: string;
  download_url: string;
  /** Entries inside the zip. */
  files: string[];
  result_ids: string[];
  num_rows: number;
  rows_per_result: Record<string, number>;
  rows_per_split: Record<string, number>;
  num_echo_rows: number;
  /** include_background_paths: background.* rows (v0.1.16). */
  num_background_rows?: number;
  /** include_channel: (frame, link) rows of channel.npz and its complex64 elements. */
  num_channel_rows?: number;
  channel_elements?: number;
  /** Fraction of link rows with detected = true (null: no rows). */
  detected_fraction: number | null;
  size_bytes: number;
  elapsed_s: number;
  warnings: string[];
}

// ------------------------------------- H0 background ensemble (#30, v0.1.16)

/** schemas/sensing.py MAX_ENSEMBLE_REALIZATIONS / MAX_ENSEMBLE_NOISE_FRAMES. */
export const MAX_ENSEMBLE_REALIZATIONS = 200;
export const MAX_ENSEMBLE_NOISE_FRAMES = 100_000;

/** The scenario frame whose node poses the ensemble re-solves. */
export interface EnsembleSource {
  result_id: string;
  frame_index: number;
}

/** Per realization, every radio material's eps_r and sigma scale by (1 + d),
 *  d ~ N(0, (pct / 100)^2). scope "prim" answers 400 in v0.1.16. */
export interface MaterialPerturbation {
  eps_r_pct?: number;
  sigma_pct?: number;
  scope?: "material" | "prim";
}

export interface EnsemblePerturbation {
  material?: MaterialPerturbation;
  /** Per realization and site: N(0, sigma^2 I3) offset of TX / sensing RX [m]. */
  node_pos_sigma_m?: number;
  /** Per realization and bistatic sensing RX: CFO ~ N(0, cfo_hz^2) [Hz]. */
  cfo_hz?: number;
}

/** Body for POST /projects/{pid}/simulate/sensing-background-ensemble. */
export interface BackgroundEnsembleRequest {
  source: EnsembleSource;
  n_realizations: number;
  perturb?: EnsemblePerturbation;
  /** H0 noise frames per realization; drawn from the seed on demand. */
  noise_frames_per_realization: number;
  seed?: number;
  /** null = the source run's sensing.background; mode must be "h0_removed". */
  background?: BackgroundOptions | null;
}

export interface EnsembleMaterialDraw {
  eps_r_scale: number;
  sigma_scale: number;
}

export interface EnsembleLink {
  tx_id: string;
  rx_id: string;
}

/** One H0 background realization of a sensing_background_ensemble. */
export interface BackgroundRealization {
  index: number;
  /** nominal: no perturbation; perturbed: at least one nonzero draw. */
  label: "nominal" | "perturbed";
  /** Solver radio material name -> scales applied to eps_r and sigma. */
  material_draws?: Record<string, EnsembleMaterialDraw>;
  /** Node id -> position offset [m]. */
  node_offsets_m?: Record<string, Vec3>;
  /** Sensing RX id -> CFO [Hz] (a Doppler offset on every path). */
  cfo_hz?: Record<string, number>;
  /** null: the paths of realization source_realization. */
  background_h0?: RayPath[] | null;
  source_realization: number;
  solve_s?: number;
  num_paths?: number;
  dropped_paths?: number;
  /** "tx_id>rx_id" -> 10log10(sum |a|^2) (null: no path). */
  total_power_db?: Record<string, number | null>;
  warnings?: string[];
}

export interface SensingBackgroundEnsembleResultSet {
  result_id: string;
  kind: "sensing_background_ensemble";
  backend: string;
  simulation_config_id: string;
  created_at: string | null;
  source: EnsembleSource;
  seed: number;
  noise_frames_per_realization: number;
  /** The background solver options the realizations used (mode h0_removed). */
  background: BackgroundOptions;
  /** Sensing links in solve order (tx-major), and the nominal node states. */
  links: EnsembleLink[];
  nodes: SensingNodeState[];
  realizations: BackgroundRealization[];
  warnings: string[];
  metadata: Record<string, unknown>;
}
