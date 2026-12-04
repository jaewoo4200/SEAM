import { useAppStore } from "../../store/appStore";
import { Collapsible } from "../common";
import type {
  AchievedPfa,
  BackgroundMode,
  ScenarioResultSet,
  ScenarioSensingSummary,
  SensingDetection,
  SensingFrame,
  SensingLinkReport,
  TargetEstimate,
  TrackStatus,
} from "../../types/api";

// ------------------------------------------------- scenario sensing (ISAC)

function fmtOr(v: number | null | undefined, digits: number, unit = ""): string {
  return v == null || !Number.isFinite(v) ? "—" : `${v.toFixed(digits)}${unit}`;
}

function fmtPct(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? "—" : `${Math.round(v * 100)}%`;
}

const ESTIMATE_STATUS_LABEL: Record<TargetEstimate["status"], string> = {
  ok: "ok",
  insufficient_links: "insufficient links",
  diverged: "diverged",
};

const LINK_RESULT_LABEL: Record<SensingLinkReport["reason"], string> = {
  detected: "✓",
  mti_rejected: "MTI",
  below_threshold: "<thr",
  no_echo: "no echo",
  cfar_miss: "CFAR miss",
};

/** Sensing part of the scenario playback panel: layer toggle, run summary
 *  and the current frame's readout. Rendered only for runs with sensing. */
export function ScenarioSensingBlock({
  scenario,
  summary,
  sensing,
}: {
  scenario: ScenarioResultSet;
  summary: ScenarioSensingSummary;
  sensing: SensingFrame | null;
}) {
  const showScenarioSensing = useAppStore((s) => s.showScenarioSensing);
  const sensingWarnings = scenario.warnings.filter((w) => w.startsWith("sensing"));
  return (
    <div className="sensing-readout">
      <h4 style={{ marginTop: 8 }}>Sensing (ISAC)</h4>
      <label
        className="solver-check"
        title="Per-frame echoes (Doppler colors), estimated position marker, dashed estimated track and the true track"
      >
        <input
          type="checkbox"
          checked={showScenarioSensing}
          onChange={() => useAppStore.setState({ showScenarioSensing: !showScenarioSensing })}
        />
        Sensing layer
      </label>
      <ScenarioSensingSummaryTable summary={summary} />
      <h4 style={{ marginTop: 8 }}>This frame</h4>
      {sensing ? (
        <ScenarioSensingReadout sensing={sensing} />
      ) : (
        <p className="hint">No sensing in this frame.</p>
      )}
      {sensingWarnings.length > 0 && (
        <p className="hint" title={sensingWarnings.join("\n")}>
          {sensingWarnings[0]}
          {sensingWarnings.length > 1 && ` (+${sensingWarnings.length - 1} more)`}
        </p>
      )}
    </div>
  );
}

/** Whole-run sensing statistics per target, plus the run's detection constants. */
function ScenarioSensingSummaryTable({ summary }: { summary: ScenarioSensingSummary }) {
  const tracked = summary.target_ids.some(
    (id) => summary.targets[id]?.tracked_frames != null,
  );
  return (
    <>
      {summary.target_ids.length === 0 && (
        <p className="hint">No sensing targets: background-only run.</p>
      )}
      {summary.target_ids.length > 0 && (
        <div className="table-scroll">
          <table className="results-table">
            <thead>
              <tr>
                <th>target</th>
                <th title="Frames with at least one detected link">det</th>
                <th title="Frames with ≥3 geometrically distinct direct-echo links fused">≥3 links</th>
                <th title="Median position error over frames with an ok estimate">med err</th>
                <th title="90th-percentile position error over ok frames">p90 err</th>
                <th title="Median velocity error over ok frames">med v err</th>
                <th title="Median GDOP: position error per metre of range error">GDOP</th>
              </tr>
            </thead>
            <tbody>
              {summary.target_ids.map((id) => {
                const t = summary.targets[id];
                if (!t) return null;
                return (
                  <tr key={id}>
                    <td className="mono">{id}</td>
                    <td
                      className="mono"
                      title={`${t.detected_frames}/${t.frames} frames · per-link detection ${fmtPct(t.link_detection_rate)}`}
                    >
                      {fmtPct(t.detection_rate)}
                    </td>
                    <td
                      className="mono"
                      title={`${t.frames_ge3_links}/${t.frames} frames · ${t.ok_frames} ok estimate(s)`}
                    >
                      {fmtPct(t.frames_ge3_links_rate)}
                    </td>
                    <td className="mono">{fmtOr(t.median_position_error_m, 2, " m")}</td>
                    <td className="mono">{fmtOr(t.p90_position_error_m, 2, " m")}</td>
                    <td className="mono">{fmtOr(t.median_velocity_error_m_s, 2, " m/s")}</td>
                    <td className="mono">{fmtOr(t.median_gdop, 2)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {tracked && (
        <div className="table-scroll">
          <table className="results-table track-summary" title={summary.tracking_model ?? undefined}>
            <thead>
              <tr>
                <th title="EKF (filtered track)">EKF</th>
                <th title="Frames with a live track (init / tracking / coasting)">tracked</th>
                <th title="Frames predicted without an accepted measurement">coast</th>
                <th title="Frames whose track was dropped (after coast_max_frames, or σ above max_position_std_m)">
                  lost
                </th>
                <th title="Median filtered position error over tracked frames">med err</th>
                <th title="90th-percentile filtered position error">p90 err</th>
                <th title="Median filtered velocity error">med v err</th>
                <th title="Frames where the fusion was ok and the filtered error is below it · frames with a track but no ok fusion">
                  better / no fix
                </th>
              </tr>
            </thead>
            <tbody>
              {summary.target_ids.map((id) => {
                const t = summary.targets[id];
                if (!t || t.tracked_frames == null) return null;
                return (
                  <tr key={id}>
                    <td className="mono">{id}</td>
                    <td className="mono">
                      {t.tracked_frames}/{t.frames}
                    </td>
                    <td className="mono">{t.coasting_frames ?? "—"}</td>
                    <td
                      className="mono"
                      title={
                        t.lost_by_std_frames != null
                          ? `${t.lost_by_std_frames} drop(s) by the σ cap`
                          : undefined
                      }
                    >
                      {t.lost_frames ?? "—"}
                    </td>
                    <td className="mono">{fmtOr(t.median_track_position_error_m, 2, " m")}</td>
                    <td className="mono">{fmtOr(t.p90_track_position_error_m, 2, " m")}</td>
                    <td className="mono">{fmtOr(t.median_track_velocity_error_m_s, 2, " m/s")}</td>
                    <td className="mono">
                      {t.frames_improved_over_fusion ?? "—"} / {t.frames_track_without_fusion ?? "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {tracked && <TrackingExtrasLine summary={summary} />}
      {summary.sensing_rx_ids && summary.sensing_rx_ids.length > 0 && (
        <div
          className="results-meta"
          title="Bistatic radar receivers of this run; the comm link tables still cover every RX"
        >
          radar RX <span className="mono">{summary.sensing_rx_ids.join(", ")}</span>
          {summary.sensing_rx_rule && (
            <> ({SENSING_RX_RULE_LABEL[summary.sensing_rx_rule] ?? summary.sensing_rx_rule})</>
          )}
        </div>
      )}
      <div
        className="results-meta"
        title={
          `${summary.num_links} link(s) · range cell ${fmtOr(summary.bistatic_range_resolution_m, 2, " m")} (range sum)` +
          ` · Doppler cell ${fmtOr(summary.doppler_resolution_hz, 1, " Hz")}`
        }
      >
        noise <span className="mono">{fmtOr(summary.noise_floor_dbm, 1, " dBm")}</span> · gain{" "}
        <span className="mono">+{fmtOr(summary.integration_gain_db, 1, " dB")}</span> · thr{" "}
        <span className="mono">{fmtOr(summary.threshold_db, 1, " dB")}</span> · MTI{" "}
        <span className="mono">|f_D| &lt; {fmtOr(summary.mti_min_doppler_hz, 1, " Hz")}</span> (blind{" "}
        <span className="mono">{fmtOr(summary.mti_blind_speed_m_s, 2, " m/s")}</span>) · λ{" "}
        <span className="mono">
          {fmtOr(summary.wavelength_m != null ? summary.wavelength_m * 1000 : null, 1, " mm")}
        </span>
      </div>
      {summary.echo_model && (
        <div
          className="results-meta"
          title={
            summary.echo_model.note + (summary.link_rule ? `\nLink reports: ${summary.link_rule}.` : "")
          }
        >
          echo legs <span className="mono">{summary.echo_model.legs.join(" / ")}</span>
          {!summary.echo_model.rotational_doppler && " · rigid body (no micro-Doppler)"}
          {summary.rcs_seed_policy && (
            <>
              {" "}
              · RCS seed <span className="mono">{summary.rcs_seed_policy.policy}</span> (base{" "}
              <span className="mono">{summary.rcs_seed_policy.base_seed}</span>)
            </>
          )}
        </div>
      )}
      {summary.direct_path && <DirectPathLine summary={summary.direct_path} />}
      <SignalLevelSummary summary={summary} />
    </>
  );
}

/** "1.2e-4" style for small rates; "0" stays "0". */
function fmtRate(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (v === 0) return "0";
  return v >= 0.01 ? v.toFixed(3) : v.toExponential(1);
}

function AchievedPfaCell({ label, a, title }: { label: string; a?: AchievedPfa; title: string }) {
  if (!a) return null;
  const ci = a.ci95 ? ` [${fmtRate(a.ci95[0])}, ${fmtRate(a.ci95[1])}]` : "";
  return (
    <span title={`${title}: ${a.false_alarms} false alarm(s) in ${a.trials} trial(s), Clopper–Pearson 95 %${ci}`}>
      {label} <span className="mono">{fmtRate(a.pfa)}</span>
      <span className="hint">{ci}</span>
    </span>
  );
}

/** Track B run constants (v0.1.16): waveform numerology, background solve and
 *  the CFAR detector with its achieved false-alarm rates. Renders nothing for
 *  runs without those options. */
function SignalLevelSummary({ summary }: { summary: ScenarioSensingSummary }) {
  const num = summary.numerology;
  const bg = summary.background;
  const det = summary.detection;
  if (!num && !bg && !det) return null;
  const achieved = det?.achieved;
  return (
    <>
      {num && (
        <div
          className="results-meta"
          title={
            `${num.scs_hz / 1e3} kHz × ${num.n_active_sc} SC, ${num.symbols_per_cpi} symbols ` +
            `(${(num.cpi_eff_s * 1e3).toFixed(2)} ms) · pilots every ${num.subcarrier_step} SC / ` +
            `${num.symbol_step} symbol(s) · unambiguous ${(num.unambiguous_delay_s * 1e6).toFixed(2)} µs, ` +
            `±${(num.unambiguous_doppler_hz / 2).toFixed(0)} Hz`
          }
        >
          waveform <span className="mono">{num.grid_k}×{num.grid_n}</span> ={" "}
          <span className="mono">{num.n_re_per_cpi}</span> pilot REs · B_occ{" "}
          <span className="mono">{(num.b_occ_hz / 1e6).toFixed(2)} MHz</span> · range-sum cell{" "}
          <span className="mono">{fmtOr(num.bistatic_range_resolution_m, 2, " m")}</span>
        </div>
      )}
      {bg && (
        <div
          className="results-meta"
          title={
            `mechanisms: ${(bg.mechanisms ?? []).join(", ") || "—"} · depth ${bg.max_depth ?? "—"} · ` +
            `${bg.num_samples ?? "—"} samples · seed ${bg.seed ?? "—"} · cache ${bg.cache ?? "—"} · ` +
            `${bg.paths_stored ?? 0} path(s) stored (store ${bg.store ?? "both"}) · ` +
            `${bg.paths_dropped ?? 0} dropped (max ${bg.max_paths_per_link ?? "all"} per link)` +
            ((bg.failed_solves_h0 ?? 0) + (bg.failed_solves_h1 ?? 0) > 0
              ? ` · ${(bg.failed_solves_h0 ?? 0) + (bg.failed_solves_h1 ?? 0)} failed solve(s)`
              : "")
          }
        >
          background <span className="mono">{BACKGROUND_MODE_LABEL[bg.mode] ?? bg.mode}</span> ·
          solves H0 <span className="mono">{bg.solves_h0 ?? 0}</span> / H1{" "}
          <span className="mono">{bg.solves_h1 ?? 0}</span> · cache hits{" "}
          <span className="mono">{(bg.cache_hits_h0 ?? 0) + (bg.cache_hits_h1 ?? 0)}</span> ·{" "}
          <span className="mono">{fmtOr(bg.solve_s_total, 1, " s")}</span>
        </div>
      )}
      {det && (
        <div
          className="results-meta"
          title={
            `${det.detections_total ?? 0} detection(s), ${det.detections_stored ?? 0} stored · ` +
            `map ${det.map?.shape ? det.map.shape.join("×") : "—"} (${det.map?.window ?? "—"}, ` +
            `zero-pad ${det.map?.zero_pad ?? 1}) · false alarms include clutter and multipath ghosts`
          }
        >
          CFAR <span className="mono">{(det.cfar?.type ?? "ca").toUpperCase()}</span> ·{" "}
          {det.threshold?.kind === "h0_calibrated" ? "H0-calibrated" : "analytic"} thr{" "}
          <span className="mono">{fmtOr(det.threshold?.value, 2)}</span> · P_FA cell{" "}
          <span className="mono">{fmtRate(det.threshold?.pfa_cell)}</span>
          {det.threshold?.system_pfa != null && (
            <>
              {" "}
              · system <span className="mono">{fmtRate(det.threshold.system_pfa)}</span>
            </>
          )}
        </div>
      )}
      {achieved && (
        <div className="results-meta achieved-pfa">
          achieved P_FA{" "}
          <AchievedPfaCell label="cell" a={achieved.cell} title="Per tested map cell" />
          {achieved.link_frame && (
            <>
              {" · "}
              <AchievedPfaCell
                label="link·frame"
                a={achieved.link_frame}
                title="Maps (link × frame) with ≥1 false alarm"
              />
            </>
          )}
          {achieved.system && (
            <>
              {" · "}
              <AchievedPfaCell label="frame" a={achieved.system} title="Frames with ≥1 false alarm on any link" />
            </>
          )}
        </div>
      )}
    </>
  );
}

/** Current frame: one line per target plus the collapsible link table. */
const DIRECT_MODE_LABEL: Record<string, string> = {
  keep: "kept",
  ideal_cancel: "cancelled",
  residual: "residual",
  reference_cancel: "reference cancel",
};

/** metadata.sensing.direct_path (#25): the modes and, per link, the direct
 *  path's power before / after the treatment (dB re the TX power). */
function DirectPathLine({ summary }: { summary: NonNullable<ScenarioSensingSummary["direct_path"]> }) {
  const fmt = (v: number | null) => (v == null ? "—" : `${v.toFixed(1)} dB`);
  const title = [
    summary.note,
    ...Object.entries(summary.links).map(
      ([link, r]) =>
        `${link} (${r.colocated ? "co-located" : "bistatic"}, ${r.source}): ` +
        `${fmt(r.direct_power_db_before)} → ${fmt(r.direct_power_db_after)}`,
    ),
  ].join("\n");
  const mode = (m: string, r: number) =>
    DIRECT_MODE_LABEL[m] + (m === "residual" || m === "reference_cancel" ? ` ${r} dB` : "");
  return (
    <div className="results-meta" title={title}>
      direct path · co-located{" "}
      <span className="mono">{mode(summary.colocated.mode, summary.colocated.residual_db)}</span> ·
      bistatic <span className="mono">{mode(summary.bistatic.mode, summary.bistatic.residual_db)}</span>
    </div>
  );
}

function ScenarioSensingReadout({ sensing }: { sensing: SensingFrame }) {
  const multiTarget = new Set(sensing.links.map((l) => l.target_id)).size > 1;
  return (
    <>
      {sensing.estimates.length === 0 && <p className="hint">No target estimates this frame.</p>}
      {sensing.estimates.map((e) => {
        const n = sensing.links.filter((l) => l.target_id === e.target_id).length;
        return (
          <div
            key={e.target_id}
            className={"mono " + (e.status === "ok" ? "sensing-ok" : "sensing-miss")}
            title={e.links_used.length > 0 ? `fused: ${e.links_used.join(", ")}` : undefined}
          >
            {e.target_id}: {e.n_links_detected}/{n} links · {e.n_links_used} fused ·{" "}
            {ESTIMATE_STATUS_LABEL[e.status] ?? e.status} · err {fmtOr(e.position_error_m, 2, " m")} · v
            err {fmtOr(e.velocity_error_m_s, 2, " m/s")} · GDOP {fmtOr(e.gdop, 2)}
            {e.track_status != null && <TrackReadout e={e} />}
          </div>
        );
      })}
      <Collapsible title={`Link detections (${sensing.links.length})`}>
        <SensingLinkTable links={sensing.links} showTarget={multiTarget} />
      </Collapsible>
      {sensing.background_meta && <BackgroundFrameLine sensing={sensing} />}
      {sensing.rcs_seed != null && (
        <div className="results-meta" title="Seed of this frame's echo (RCS) solve (sensing.rcs_seed_policy)">
          echo seed <span className="mono">{sensing.rcs_seed}</span>
        </div>
      )}
      {sensing.detections != null && (
        <Collapsible title={`CFAR detections (${sensing.detections.length})`}>
          <CfarDetectionTable detections={sensing.detections} links={sensing.links} />
        </Collapsible>
      )}
    </>
  );
}

/** This frame's background solve: path counts and where the paths live
 *  (a static_nodes cache hit reuses an earlier frame's lists). */
function BackgroundFrameLine({ sensing }: { sensing: SensingFrame }) {
  const meta = sensing.background_meta!;
  const part = (name: string, h: typeof meta.h0) => {
    if (!h) return null;
    const powers = Object.entries(h.total_power_db ?? {})
      .map(([k, v]) => `${k} ${fmtOr(v, 1, " dB")}`)
      .join("\n");
    return (
      <span title={powers || undefined}>
        {name} <span className="mono">{h.num_paths ?? 0}</span> path(s)
        {h.cache_hit ? ` (frame ${h.source_frame})` : h.solved ? ` (${fmtOr(h.solve_s, 2, " s")})` : ""}
      </span>
    );
  };
  return (
    <div
      className="results-meta"
      title={`${(meta.mechanisms ?? []).join(", ")} · depth ${meta.max_depth} · ${meta.num_samples} samples`}
    >
      background {part("H0", meta.h0)}
      {meta.h0 && meta.h1 && " · "}
      {part("H1", meta.h1)}
    </div>
  );
}

/** One frame's CFAR detections (strongest first per link); "target" marks the
 *  detection a link report matched inside its oracle gate. */
function CfarDetectionTable({
  detections,
  links,
}: {
  detections: SensingDetection[];
  links: SensingLinkReport[];
}) {
  if (detections.length === 0) return <p className="hint">No CFAR detections this frame.</p>;
  const matched = new Map<number, string>();
  for (const l of links) {
    if (l.detection_index != null) matched.set(l.detection_index, l.target_id);
  }
  return (
    <div className="table-scroll">
      <table className="results-table">
        <thead>
          <tr>
            <th>tx</th>
            <th>rx</th>
            <th title="Interpolated bistatic range sum c·τ">R m</th>
            <th title="Interpolated Doppler, + = closing">f_D Hz</th>
            <th title="CFAR statistic over its threshold">stat/thr dB</th>
            <th title="Estimated cell SNR (unbiased noise mean)">SNR dB</th>
            <th title="Target whose oracle gate matched this detection; blank = false alarm or ghost">match</th>
          </tr>
        </thead>
        <tbody>
          {detections.map((d, i) => (
            <tr key={`${d.tx_id}_${d.rx_id}_${d.cell_tau}_${d.cell_nu}_${i}`}>
              <td className="mono">{d.tx_id}</td>
              <td className="mono">{d.rx_id}</td>
              <td className="mono" title={`cell τ ${d.cell_tau} · ${fmtOr(d.delay_ns, 1, " ns")}`}>
                {fmtOr(d.range_sum_m, 2)}
              </td>
              <td className="mono" title={`cell ν ${d.cell_nu}`}>
                {d.doppler_hz > 0 ? "+" : ""}
                {fmtOr(d.doppler_hz, 1)}
              </td>
              <td className="mono">
                {fmtOr(d.threshold > 0 ? 10 * Math.log10(d.statistic / d.threshold) : null, 1)}
              </td>
              <td className="mono">{fmtOr(d.snr_est_db, 1)}</td>
              <td className={"mono " + (matched.has(i) ? "sensing-ok" : "")}>
                {matched.get(i) ?? ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const TRACK_STATUS_TITLE: Record<TrackStatus, string> = {
  none: "no track yet (waiting for an ok fusion)",
  init: "track started from this frame's fusion",
  tracking: "≥1 range/Doppler measurement accepted this frame",
  coasting: "prediction only: no accepted measurement this frame",
  lost: "dropped after too many frames without an accepted measurement",
};

/** "N frames (N_eff 12.3 effective)": the ANEES interval is chi-square over
 *  the effective sample N_eff = N (1 - rho) / (1 + rho) (lag-1 correlation);
 *  runs stored before nees_n_eff existed show N only. */
function neesSampleText(frames: number | undefined, nEff: number | null | undefined): string {
  const n = `${frames ?? "—"} frames`;
  return nEff != null ? `${n} (N_eff ${fmtOr(nEff, 1)} effective)` : n;
}

/** Run-level truth-free association (#26) and NIS / NEES consistency (#27)
 *  of a tracked scenario; nothing for a v0.1.16-style run. */
function TrackingExtrasLine({ summary }: { summary: ScenarioSensingSummary }) {
  const assoc = summary.association;
  const rows = summary.target_ids
    .map((id) => [id, summary.targets[id]] as const)
    .filter(([, t]) => t && (t.assoc_assigned != null || t.anees != null));
  if (!assoc && rows.length === 0) return null;
  return (
    <>
      {assoc && (
        <div className="results-meta" title={assoc.note}>
          association <span className="mono">{assoc.method.toUpperCase()}</span> · gate χ²{" "}
          <span className="mono">{assoc.gate_chi2}</span> ({assoc.measurements.join(" + ")}) ·{" "}
          {assoc.tracks_started} track(s) started, {assoc.false_tracks} false
        </div>
      )}
      {rows.map(([id, t]) => (
        <div
          key={id}
          className="results-meta"
          title={
            t.anees_interval_95
              ? `ANEES 95 % interval over ${neesSampleText(t.nees_frames, t.nees_n_eff)}: ${fmtOr(t.anees_interval_95[0], 2)}–${fmtOr(t.anees_interval_95[1], 2)} (6 dof); position ${fmtOr(t.anees_pos_interval_95?.[0] ?? null, 2)}–${fmtOr(t.anees_pos_interval_95?.[1] ?? null, 2)} (3 dof${t.nees_pos_n_eff != null ? `, N_eff ${fmtOr(t.nees_pos_n_eff, 1)}` : ""})`
              : undefined
          }
        >
          <span className="mono">{id}</span>
          {t.assoc_assigned != null && (
            <>
              {" "}
              · taken {t.assoc_assigned}, misassoc. {t.assoc_misassociated ?? 0}, missed{" "}
              {t.assoc_missed ?? 0}
              {(t.duplicate_track_frames ?? 0) > 0 && (
                <span title="Frames with more than one live track labelled with this target (the reported one has the most measurements that frame)">
                  , duplicate-track frames {t.duplicate_track_frames}
                </span>
              )}
            </>
          )}
          {t.anees != null && (
            <>
              {" "}
              · ANEES {fmtOr(t.anees, 2)} (pos {fmtOr(t.anees_pos ?? null, 2)}) · NEES in 95 %{" "}
              {fmtPct(t.nees_in_95 ?? 0)} · mean NIS {fmtOr(t.mean_nis ?? null, 1)} /{" "}
              {fmtOr(t.mean_nis_dof ?? null, 1)} dof
            </>
          )}
        </div>
      ))}
    </>
  );
}

/** EKF part of a frame's target line: status, filtered error (next to the
 *  fusion error), expected RMS error and accepted / gated measurements. */
function TrackReadout({ e }: { e: TargetEstimate }) {
  const st = e.track_status!;
  const tip =
    `${TRACK_STATUS_TITLE[st] ?? st}` +
    ` · v err ${fmtOr(e.track_velocity_error_m_s, 2, " m/s")}` +
    ` · ${e.track_updates ?? 0} update(s), ${e.track_gated ?? 0} gated` +
    (e.track_id != null
      ? `\n${e.track_id}: ${e.assoc_assigned ?? 0} measurement(s) taken, ` +
        `${e.assoc_misassociated ?? 0} not this target's, ${e.assoc_missed ?? 0} link(s) missed (truth-scored)`
      : "") +
    (e.track_nees != null
      ? `\nNEES ${fmtOr(e.track_nees, 2)} (6 dof) · position ${fmtOr(e.track_nees_pos, 2)} (3 dof)`
      : "");
  return (
    <span className={"track-readout track-" + st} title={tip}>
      {" "}
      · EKF {st}
      {e.track_position_error_m != null && <> · err {fmtOr(e.track_position_error_m, 2, " m")}</>}
      {e.track_position_std_m != null && <> (σ {fmtOr(e.track_position_std_m, 2, " m")})</>}
      {e.track_nis != null && (
        <> · NIS {fmtOr(e.track_nis, 1)}/{e.track_nis_dof ?? 0}</>
      )}
      {e.assoc_misassociated != null && e.assoc_misassociated > 0 && (
        <> · {e.assoc_misassociated} misassoc.</>
      )}
    </span>
  );
}

/** Per-link detection table of one frame (exact solver values; the noisy
 *  measurement fusion used is in the cell tooltip). */
function SensingLinkTable({
  links,
  showTarget,
}: {
  links: SensingLinkReport[];
  showTarget: boolean;
}) {
  if (links.length === 0) return <p className="hint">No sensing links this frame.</p>;
  const hasPd = links.some((l) => l.pd != null);
  const hasPdMc = links.some((l) => l.pd_mc != null);
  return (
    <div className="table-scroll">
      <table className="results-table">
        <thead>
          <tr>
            <th>tx</th>
            <th>rx</th>
            {showTarget && <th>target</th>}
            <th title="Bistatic range sum c·τ of the reported echo">R m</th>
            <th title="Doppler, + = closing">f_D Hz</th>
            <th title="Post-integration SNR">SNR dB</th>
            {hasPd && (
              <th title="Pd of this SNR under the run's detector model at its Pfa (detection itself stays SNR ≥ threshold)">
                Pd
              </th>
            )}
            {hasPdMc && <th title="Monte Carlo estimate of Pd">Pd MC</th>}
            <th title="✓ detected · MTI rejected by the MTI notch · <thr below threshold · CFAR miss: no CFAR detection inside the oracle gate · mp = multipath echo (not fused)">
              result
            </th>
          </tr>
        </thead>
        <tbody>
          {links.map((l, i) => (
            <tr key={`${l.tx_id}_${l.rx_id}_${l.target_id}_${i}`}>
              <td className="mono">{l.tx_id}</td>
              <td className="mono">{l.rx_id}</td>
              {showTarget && <td className="mono">{l.target_id}</td>}
              <td className="mono" title={`measured ${fmtOr(l.measured_range_m, 2, " m")}`}>
                {fmtOr(l.bistatic_range_m, 2)}
              </td>
              <td className="mono" title={`measured ${fmtOr(l.measured_doppler_hz, 1, " Hz")}`}>
                {l.doppler_hz != null && l.doppler_hz > 0 ? "+" : ""}
                {fmtOr(l.doppler_hz, 1)}
              </td>
              <td className="mono">{fmtOr(l.snr_db, 1)}</td>
              {hasPd && <td className="mono">{fmtOr(l.pd, 3)}</td>}
              {hasPdMc && <td className="mono">{fmtOr(l.pd_mc, 3)}</td>}
              <td className={"mono " + (l.detected ? "sensing-ok" : "sensing-miss")}>
                {LINK_RESULT_LABEL[l.reason] ?? l.reason}
                {l.multipath && " mp"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const BACKGROUND_MODE_LABEL: Record<BackgroundMode, string> = {
  off: "Off",
  h0_removed: "H0 (removed)",
  h1_absorber: "H1 (absorber)",
  both: "H0 + H1",
};

const SENSING_RX_RULE_LABEL: Record<string, string> = {
  explicit: "selected",
  colocated: "auto: within 1 m of a TX",
  all_rx: "auto: every RX",
};
