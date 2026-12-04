/**
 * The hidden-knob rule (blueprint 1.3, principle P6). Basic hides solver
 * knobs that are still sent with every request; the Simulation card shows a
 * chip naming those whose live value differs from every accepted source:
 * the stored config it was loaded from (or the backend defaults), the
 * environment overlay of open / env change, and any preset the config
 * matches. Pure; never mutates its input.
 */

import { CONFIG_PRESETS } from "../configPresets";
import type { ConfigPreset } from "../configPresets";
import { defaultSimConfig, normalizeConfig } from "../simConfig";
import type { SimulationConfig } from "../types/api";
import type { AdvancedGroupId } from "../advancedGroups";

export interface HiddenKnobInput {
  pathsConfig: SimulationConfig;
  radioMapConfig: SimulationConfig;
  /** scene.simulation_configs ([] without a scene). */
  storedConfigs: SimulationConfig[];
  /** The `paths` overlay the open / env-change path applies. */
  envOverlay: Partial<SimulationConfig>;
  radioMapIntervalSec: number | null;
  liveMode: boolean;
  sendScreenshot: boolean;
  /** A revealed group's names are on screen, so they are not reported. */
  revealed: Readonly<Record<string, true>>;
}

type HiddenKey =
  | "engine"
  | "seed"
  | "max_num_paths_per_src"
  | "max_returned_paths_per_tx"
  | "synthetic_array"
  | "deterministic"
  | "los"
  | "reflection"
  | "scattering"
  | "refraction"
  | "diffraction"
  | "edge_diffraction"
  | "diffraction_lit_region"
  | "atmospheric_absorption"
  | "absorption_db_per_km";

/** The hidden config keys in table order, with their chip names. */
const HIDDEN_KEYS: readonly { key: HiddenKey; name: string }[] = [
  { key: "engine", name: "Engine" },
  { key: "seed", name: "Seed" },
  { key: "max_num_paths_per_src", name: "Candidate paths / source" },
  { key: "max_returned_paths_per_tx", name: "Keep paths / TX" },
  { key: "synthetic_array", name: "Synthetic array" },
  { key: "deterministic", name: "Deterministic" },
  { key: "los", name: "Line of sight" },
  { key: "reflection", name: "Specular reflection" },
  { key: "scattering", name: "Diffuse reflection" },
  { key: "refraction", name: "Refraction" },
  { key: "diffraction", name: "Diffraction" },
  { key: "edge_diffraction", name: "Edge diffraction" },
  { key: "diffraction_lit_region", name: "Lit-region diffraction" },
  // The α field belongs to the absorption row: one name for both keys.
  { key: "atmospheric_absorption", name: "Atmospheric absorption" },
  { key: "absorption_db_per_km", name: "Atmospheric absorption" },
];

/** Global writes these to both configs: reported once, without a suffix. */
const GLOBAL_KEYS: ReadonlySet<HiddenKey> = new Set(["engine", "seed"]);

/** Values normalizeConfig drops (or never sets) at their defaults. */
const DROPPED_DEFAULTS: Partial<Record<HiddenKey, unknown>> = {
  deterministic: false,
  max_returned_paths_per_tx: null,
  engine: null,
  absorption_db_per_km: null,
};

const RADIO_MAP_SUFFIX = " (radio map)";

function valueOf(c: Partial<SimulationConfig>, k: HiddenKey): unknown {
  const v = (c as Record<string, unknown>)[k];
  return v === undefined ? DROPPED_DEFAULTS[k] : v;
}

function declares(o: object, k: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, k) && (o as Record<string, unknown>)[k] !== undefined;
}

/** A preset matches when every field it declares equals the config's,
 *  except Max depth and Samples (the Accuracy buttons change those after a
 *  preset; they are visible and play no part). Comparing frequency,
 *  bandwidth and the grid as well as the hidden keys tells a ticked box
 *  from an applied preset whose mechanisms happen to be the same. */
function presetMatches(c: SimulationConfig, p: ConfigPreset): boolean {
  const cfg = c as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(p.config)) {
    if (k === "max_depth" || k === "num_samples") continue;
    if (cfg[k] !== v) return false;
  }
  const grid = (c.radio_map ?? {}) as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(p.radioMap)) {
    if (grid[k] !== v) return false;
  }
  return true;
}

/** The hidden keys of one live config whose value no source accounts for. */
function deviatingKeys(
  c: SimulationConfig,
  storedConfigs: SimulationConfig[],
  envOverlay: Partial<SimulationConfig>,
): Set<HiddenKey> {
  const base = normalizeConfig(storedConfigs.find((s) => s.id === c.id) ?? defaultSimConfig());
  const live = normalizeConfig(c);
  const matching = Object.values(CONFIG_PRESETS).filter((p) => presetMatches(c, p));
  const out = new Set<HiddenKey>();
  for (const { key } of HIDDEN_KEYS) {
    const accepted: unknown[] = [valueOf(base, key)];
    if (declares(envOverlay, key)) accepted.push(valueOf(envOverlay, key));
    for (const p of matching) {
      if (declares(p.config, key)) accepted.push((p.config as Record<string, unknown>)[key]);
    }
    if (!accepted.includes(valueOf(live, key))) out.add(key);
  }
  return out;
}

/** Names of hidden knobs in use, in the table order, without duplicates.
 *  Pure; never mutates input. */
export function hiddenKnobsInUse(i: HiddenKnobInput): string[] {
  const paths = deviatingKeys(i.pathsConfig, i.storedConfigs, i.envOverlay);
  const radioMap = deviatingKeys(i.radioMapConfig, i.storedConfigs, i.envOverlay);
  const shown = (group: AdvancedGroupId) => i.revealed[group] === true;
  const names: string[] = [];
  const add = (name: string, group: AdvancedGroupId) => {
    if (!shown(group) && !names.includes(name)) names.push(name);
  };
  for (const { key, name } of HIDDEN_KEYS) {
    if (GLOBAL_KEYS.has(key)) {
      if (paths.has(key) || radioMap.has(key)) add(name, "solver:global");
      continue;
    }
    if (paths.has(key)) add(name, "solver:paths");
    if (radioMap.has(key)) add(name + RADIO_MAP_SUFFIX, "solver:radiomap");
  }
  if (i.radioMapIntervalSec !== null) add("Radio map every", "solver:radiomap");
  if (i.liveMode) add("Live sync", "solver:live");
  if (i.sendScreenshot) add("Attach viewport to AI", "solver:live");
  return names;
}
