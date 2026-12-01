/**
 * Helpers for the SimulationConfig solver surface.
 *
 * The scene's stored simulation_configs may predate newer fields (the backend
 * Pydantic model fills defaults on load, but an older scene.sionnatwin.json can
 * still round-trip a partial object into the frontend). `normalizeConfig` fills
 * every field so the object we send back on PUT/simulate exactly matches the
 * StrictModel contract (no missing keys, no extras).
 */

import type { RadioMapGridConfig, SimulationConfig } from "./types/api";

/** Backend RadioMapGridConfig defaults (schemas/simulation.py). */
export function defaultRadioMapGrid(): RadioMapGridConfig {
  return { cell_size_m: 2.0, height_m: 1.5, metric: "path_gain_db" };
}

/**
 * Backend SimulationConfig defaults (schemas/simulation.py). Single source of
 * truth for a fresh solver config when a scene has none.
 */
export function defaultSimConfig(): SimulationConfig {
  return {
    id: "default",
    name: "Default",
    backend: "auto",
    frequency_hz: 28e9,
    max_depth: 3,
    tx_ids: null,
    rx_ids: null,
    los: true,
    reflection: true,
    scattering: false,
    refraction: false,
    diffraction: false,
    edge_diffraction: false,
    diffraction_lit_region: false,
    atmospheric_absorption: false,
    absorption_db_per_km: null,
    engine: null,
    synthetic_array: true,
    seed: 42,
    num_samples: 1_000_000,
    max_num_paths_per_src: 1_000_000,
    // max_returned_paths_per_tx: unset = no limit (the backend default).
    bandwidth_hz: 100e6,
    noise_figure_db: 7.0,
    radio_map: defaultRadioMapGrid(),
  };
}

/**
 * Merge a possibly-partial stored config onto the full default set so every
 * field is present and typed. Unknown extra keys are dropped (we rebuild the
 * object field-by-field), keeping the PUT body StrictModel-clean. The
 * optional `deterministic` flag is kept only when true and the optional
 * `max_returned_paths_per_tx` only when set (the backend leaves both out of
 * dumps otherwise), so an untouched stored config round-trips unchanged.
 */
export function normalizeConfig(
  raw: Partial<SimulationConfig> | null | undefined,
): SimulationConfig {
  const d = defaultSimConfig();
  if (!raw) return d;
  const rm = raw.radio_map ?? undefined;
  return {
    id: raw.id ?? d.id,
    name: raw.name ?? d.name,
    backend: raw.backend ?? d.backend,
    frequency_hz: raw.frequency_hz ?? d.frequency_hz,
    max_depth: raw.max_depth ?? d.max_depth,
    tx_ids: raw.tx_ids ?? d.tx_ids,
    rx_ids: raw.rx_ids ?? d.rx_ids,
    los: raw.los ?? d.los,
    reflection: raw.reflection ?? d.reflection,
    scattering: raw.scattering ?? d.scattering,
    refraction: raw.refraction ?? d.refraction,
    diffraction: raw.diffraction ?? d.diffraction,
    edge_diffraction: raw.edge_diffraction ?? d.edge_diffraction,
    diffraction_lit_region: raw.diffraction_lit_region ?? d.diffraction_lit_region,
    atmospheric_absorption: raw.atmospheric_absorption ?? d.atmospheric_absorption,
    absorption_db_per_km: raw.absorption_db_per_km ?? d.absorption_db_per_km,
    engine: raw.engine ?? d.engine,
    synthetic_array: raw.synthetic_array ?? d.synthetic_array,
    seed: raw.seed ?? d.seed,
    num_samples: raw.num_samples ?? d.num_samples,
    // The solver's candidate budget (bounds GPU memory and time): kept as
    // stored, never reset, so config_snapshot / sim_config_hash stay those of
    // the release that saved it.
    max_num_paths_per_src: raw.max_num_paths_per_src ?? d.max_num_paths_per_src,
    // Returned-path limit (strongest N completed paths per TX): carried only
    // while set, so a body without it is the v0.1.16 / v0.1.17 body.
    ...(raw.max_returned_paths_per_tx != null
      ? { max_returned_paths_per_tx: raw.max_returned_paths_per_tx }
      : {}),
    bandwidth_hz: raw.bandwidth_hz ?? d.bandwidth_hz,
    noise_figure_db: raw.noise_figure_db ?? d.noise_figure_db,
    // v0.1.17 (#32(a)): carried only while on, so a v0.1.16 body stays
    // unchanged and open / pick / save keep a stored deterministic config.
    ...(raw.deterministic ? { deterministic: true } : {}),
    radio_map: {
      cell_size_m: rm?.cell_size_m ?? d.radio_map.cell_size_m,
      height_m: rm?.height_m ?? d.radio_map.height_m,
      metric: rm?.metric ?? d.radio_map.metric,
      // Optional explicit extent (settable over the API): carried through so
      // opening, picking and saving a stored config never drops it.
      center_xy: rm?.center_xy ?? null,
      size_xy: rm?.size_xy ?? null,
    },
  };
}

/**
 * Do two configs solve identically? Compares every field `normalizeConfig`
 * keeps except the `id` / `name` labels, so a stored config and the live
 * solver config loaded from it stay equal until a knob is edited.
 */
export function sameSolverConfig(
  a: Partial<SimulationConfig> | null | undefined,
  b: Partial<SimulationConfig> | null | undefined,
): boolean {
  // normalizeConfig rebuilds the object field by field in a fixed order, so
  // the serialized forms are directly comparable.
  const key = (c: Partial<SimulationConfig> | null | undefined) =>
    JSON.stringify({ ...normalizeConfig(c), id: "", name: "" });
  return key(a) === key(b);
}

/**
 * Apply a Paths / Radio map panel edit without mutating `config`. Clearing the
 * returned-path limit (null) removes the key instead of sending null, so the
 * config stays equal to one that never had a limit.
 */
export function patchSolverConfig(
  config: SimulationConfig,
  patch: Partial<SimulationConfig>,
): SimulationConfig {
  const { max_returned_paths_per_tx: limit, ...rest } = { ...config, ...patch };
  return limit == null ? rest : { ...rest, max_returned_paths_per_tx: limit };
}

/** Body of POST .../frame-rays: the returned-path limit only when one is set
 *  (absent = every completed path, as for a solve without the limit). */
export function frameRaysRequest(
  config: Pick<SimulationConfig, "max_returned_paths_per_tx">,
): { max_returned_paths_per_tx?: number } {
  const limit = config.max_returned_paths_per_tx;
  return limit == null ? {} : { max_returned_paths_per_tx: limit };
}
