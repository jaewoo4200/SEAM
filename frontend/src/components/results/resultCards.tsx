import { useMemo } from "react";
import BeamSweepHeatmap from "../BeamSweepHeatmap";
import type { BeamformingResult, SensingResultSet } from "../../types/api";
import { dopplerColor, sensingDopplerRange } from "../../utils/dopplerColor";
import { RCS_GUIDE_REF, rcsLabel } from "../../utils/rcsLabel";
import { StaleChip } from "./shared";

// ------------------------------------------------------- beamforming card

/** Mode-aware beamforming result card. For codebook_sweep it shows the best
 *  TX/RX beam angles + codebook gain and a jet heatmap of the sweep grid; for
 *  the analytic modes it shows the single-element reference and the mode gain. */
export function BeamformingCard({ beamforming: b }: { beamforming: BeamformingResult }) {
  const dB = (v: number | null, signed = true) =>
    v === null ? "—" : `${signed && v >= 0 ? "+" : ""}${v.toFixed(1)} dB`;
  const isSweep = b.mode === "codebook_sweep";

  return (
    <div className="beamforming-card">
      <h4>
        Beamforming {b.tx_array[0]}×{b.tx_array[1]} → {b.rx_array[0]}×{b.rx_array[1]}
        <span className="mono"> · {b.mode} · {b.backend}</span>
      </h4>
      <div className="results-meta">
        single element{" "}
        <span className="mono">
          {b.single_element_dbm === null ? "—" : `${b.single_element_dbm.toFixed(1)} dBm`}
        </span>{" "}
        {isSweep ? (
          <>
            · codebook <span className="mono">{dB(b.codebook_gain_db)}</span>
            {b.best_tx_angle_deg !== null && b.best_rx_angle_deg !== null && (
              <>
                {" "}
                · best TX{" "}
                <span className="mono">{b.best_tx_angle_deg.toFixed(0)}°</span> / RX{" "}
                <span className="mono">{b.best_rx_angle_deg.toFixed(0)}°</span>
              </>
            )}
          </>
        ) : b.mode === "svd" ? (
          <>
            · SVD <span className="mono">{dB(b.svd_gain_db)}</span>
          </>
        ) : (
          <>
            · TX-MRT <span className="mono">{dB(b.tx_mrt_gain_db)}</span>
          </>
        )}{" "}
        · {b.num_paths} path(s)
      </div>
      {isSweep && b.sweep_gain_db && b.sweep_gain_db.length > 0 && (
        <BeamSweepHeatmap result={b} />
      )}
      {b.warnings.length > 0 && (
        <div className="ai-note">
          {b.warnings.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------------- sensing card

/** Sensing (RCS) result card: per-target summary and the strongest echo
 *  paths with their Doppler (same diverging colors as the viewport rays). */
export function SensingCard({ sensing }: { sensing: SensingResultSet }) {
  const echoes = useMemo(
    () => sensing.paths.filter((p) => p.target_id != null),
    [sensing],
  );
  const strongest = useMemo(
    () => [...echoes].sort((a, b) => b.power_dbm - a.power_dbm).slice(0, 10),
    [echoes],
  );
  const maxAbs = useMemo(() => sensingDopplerRange(sensing.paths), [sensing]);
  const commCount = sensing.paths.length - echoes.length;
  const fmt = (v: number | null | undefined, digits: number) =>
    v == null || !Number.isFinite(v) ? "—" : v.toFixed(digits);

  return (
    <div className="beamforming-card sensing-card">
      <h4>
        Sensing (RCS)
        <span className="mono">
          {" "}
          · {sensing.result_id} · {sensing.backend}
        </span>{" "}
        <StaleChip kind="sensing" />
      </h4>
      <div className="results-meta">
        {sensing.targets.length} target(s) · {echoes.length} echo path(s)
        {commCount > 0 && <> · {commCount} comm path(s)</>}
      </div>
      {sensing.targets.length > 0 && (
        <div className="table-scroll">
          <table className="results-table">
            <thead>
              <tr>
                <th>actor</th>
                <th>model</th>
                <th title="Scattering points">SPs</th>
                <th title={`constant: bound RCS · TR 38.901: σ_M (model 1 mean) and, for model 2, the lobe peak. ${RCS_GUIDE_REF}`}>
                  RCS
                </th>
                <th>paths</th>
              </tr>
            </thead>
            <tbody>
              {sensing.targets.map((t) => (
                <tr key={t.actor_id}>
                  <td className="mono">{t.actor_id}</td>
                  <td className="mono">
                    {t.model === "tr38901"
                      ? `${t.object_type ?? "?"}${t.model_type != null ? ` (m${t.model_type})` : ""}`
                      : "constant"}
                  </td>
                  <td className="mono">{t.num_scattering_points}</td>
                  <td className="mono" title={rcsLabel(t).title}>
                    {rcsLabel(t).text}
                  </td>
                  <td className="mono">{t.path_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {strongest.length > 0 && (
        <>
          <div className="results-meta">
            strongest {strongest.length} echo path(s) · Doppler + = approaching
          </div>
          <div className="table-scroll">
            <table className="results-table">
              <thead>
                <tr>
                  <th>path</th>
                  <th>tx→rx</th>
                  <th>target</th>
                  <th>dBm</th>
                  <th>ns</th>
                  <th>Doppler Hz</th>
                </tr>
              </thead>
              <tbody>
                {strongest.map((p) => (
                  <tr key={p.path_id}>
                    <td className="mono">{p.path_id}</td>
                    <td className="mono">
                      {p.tx_id}→{p.rx_id}
                    </td>
                    <td className="mono">{p.target_id}</td>
                    <td className="mono">{fmt(p.power_dbm, 1)}</td>
                    <td className="mono">{fmt(p.delay_ns, 1)}</td>
                    <td className="mono" style={{ color: dopplerColor(p.doppler_hz, maxAbs) }}>
                      {p.doppler_hz != null && p.doppler_hz > 0 ? "+" : ""}
                      {fmt(p.doppler_hz, 1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {sensing.warnings.length > 0 && (
        <p className="hint" title={sensing.warnings.join("\n")}>
          {sensing.warnings[0]}
          {sensing.warnings.length > 1 && ` (+${sensing.warnings.length - 1} more)`}
        </p>
      )}
    </div>
  );
}
