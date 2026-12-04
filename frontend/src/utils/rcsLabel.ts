/**
 * Label of a sensing target's RCS, so that σ_M (the TR 38.901 model-1 mean
 * that `rcs_dbsm` reports for every TR 38.901 target) never stands alone for
 * a model-2 target, whose echo follows lobes that peak at G_max.
 *
 * Wording follows docs/guides/sensing.md §2, "Predicting the echo level of a
 * TR 38.901 target" ("Which number to read").
 */

import type { TR38901ObjectType } from "../types/api";
import { TR38901_MODEL_TYPES, TR38901_NOMINAL_RCS_DBSM } from "../sensingDefaults";

/** Largest lobe G_max of the model-2 tables [dBsm] (backend
 * schemas/sensing.py TR38901_MODEL2_PEAK_RCS_DBSM). */
export const TR38901_MODEL2_PEAK_RCS_DBSM: Partial<Record<TR38901ObjectType, number>> = {
  "uav-large-size": 13.55,
  human: 2.14,
  "vehicle-single-sp": 21.26,
  "vehicle-multi-sp": 21.12,
  "agv-single-sp": 13.02,
  "agv-multi-sp": 13.0,
};

export const RCS_GUIDE_REF =
  'Sensing guide §2, "Predicting the echo level of a TR 38.901 target".';
export const RCS_MOCK_NOTE =
  "The mock backend and the coverage map use σ_M for both models; the peak is what the model can return on Sionna, not what the mock used.";

/** Largest monostatic RCS the model can return (σ_M for model 1, the largest
 * G_max for model 2); null when the pair is unknown or undefined. */
export function modelPeakDbsm(
  objectType: string | null | undefined,
  modelType: number | null | undefined,
): number | null {
  if (!objectType || !(objectType in TR38901_MODEL_TYPES)) return null;
  const type = objectType as TR38901ObjectType;
  if (!(TR38901_MODEL_TYPES[type] as number[]).includes(modelType ?? -1)) return null;
  if (modelType === 1) return TR38901_NOMINAL_RCS_DBSM[type];
  return TR38901_MODEL2_PEAK_RCS_DBSM[type] ?? null;
}

/** dB value with two decimals and a real minus sign. */
export function fmtDb(v: number): string {
  return v.toFixed(2).replace("-", "−");
}

export interface RcsTargetLike {
  model: "tr38901" | "constant";
  object_type?: string | null;
  model_type?: number | null;
  rcs_dbsm: number | null;
  /** Absent for constant targets and in results stored before the field existed. */
  rcs_model_peak_dbsm?: number | null;
  /** σ_S, XPR and phases drawn per direction pair; absent = false. */
  random_components?: boolean;
}

/** Tooltip sentence for a target with random components. */
export const RCS_RANDOM_NOTE =
  "Random components: σ_S is drawn per direction pair (log-normal, linear mean 1, capped 3 standard deviations above its mean, about +10 dB for a human), so a single echo can exceed the σ_S = 1 level by that much.";

export interface RcsLabel {
  text: string;
  title: string;
}

/** Short text plus tooltip for the RCS of one target. A result without
 * `rcs_model_peak_dbsm` (stored earlier) takes the peak from the tables. */
export function rcsLabel(t: RcsTargetLike): RcsLabel {
  if (t.model !== "tr38901") {
    const v = t.rcs_dbsm ?? 0;
    return { text: `${fmtDb(v)} dBsm`, title: "Constant RCS: the bound value (blank = 0 dBsm)." };
  }
  const sigmaM = t.rcs_dbsm;
  if (sigmaM == null) return { text: "—", title: RCS_GUIDE_REF };
  const mean = `σ_M ${fmtDb(sigmaM)}`;
  const peak = t.rcs_model_peak_dbsm ?? modelPeakDbsm(t.object_type, t.model_type);
  const random = t.random_components === true;
  const suffix = random ? " + random σ_S" : "";
  if (t.model_type === 2 && peak != null) {
    const bound = random
      ? `its σ_S = 1 level peaks at ${fmtDb(peak)} dBsm (largest G_max), lower by the aspect ` +
        `and elevation terms. ${RCS_RANDOM_NOTE}`
      : `at most ${fmtDb(peak)} dBsm (largest G_max, σ_S = 1), lower by the aspect and ` +
        `elevation terms.`;
    return {
      text: `${mean} (model 1 mean) · model 2 peak ${fmtDb(peak)} dBsm${suffix}`,
      title:
        `rcs_dbsm = σ_M, the TR 38.901 model-1 mean. This target uses model 2: its ` +
        `monostatic RCS follows the lobes; ${bound} ${RCS_MOCK_NOTE} ${RCS_GUIDE_REF}`,
    };
  }
  if (t.model_type === 1) {
    return {
      text: `${mean} dBsm (model 1 mean)${suffix}`,
      title: random
        ? `Model 1: σ_M at every aspect for σ_S = 1. ${RCS_RANDOM_NOTE} ${RCS_GUIDE_REF}`
        : `Model 1: σ_M at every aspect (monostatic, no random components). ${RCS_GUIDE_REF}`,
    };
  }
  return {
    text: `${mean} dBsm (model 1 mean)`,
    title: `rcs_dbsm = σ_M, the TR 38.901 model-1 mean; the model type is unknown. ${RCS_GUIDE_REF}`,
  };
}
