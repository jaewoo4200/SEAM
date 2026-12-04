// Over the 800-line soft ceiling on purpose: ScenarioSection is one 903-line
// function whose state and request builder belong together; splitting it is a behaviour
// change outside the no-op split.
import { useMemo, useState } from "react";
import { motionLayers, useAppStore } from "../../store/appStore";
import { EpochStaleChip, NumericInput } from "../common";
import type {
  AssociationMethod,
  BackgroundMode,
  BistaticDirectMode,
  ColocatedDirectMode,
  ProcessModel,
  RcsSeedPolicy,
  TieBreak,
  TrackFilter,
  TrackingOptions,
} from "../../types/api";
import { scenarioDurationHint } from "../../utils/motionPanels";
import { defaultReceiverRoute, scenarioRunArgs } from "../../utils/motionCard";
import { ASSOCIATION_METHODS, TRACK_FILTERS } from "../../types/api";
import { planRetrack, retrackFusion } from "../../utils/scenarioSensing";
import { WAVEFORM_PRESETS, previewNumerology, type WaveformPresetId } from "../../sensingDefaults";
import { clampNum } from "../../utils/clampNum";
import { BACKGROUND_MODE_LABEL } from "./scenarioSensingReadout";
import { ScenarioPlayback } from "./ScenarioPlayback";
import { Advanced, AdvancedChip, AdvancedLine } from "../Advanced";

// -------------------------------------------------------- scenario section

const ASSOCIATION_LABEL: Record<AssociationMethod, string> = {
  oracle: "Oracle (labels)",
  nn: "NN",
  gnn: "GNN",
  jpda: "JPDA",
};

const SENSING_TRACK_HINT =
  "MTI rejects |f_D| < 1/CPI; needs ≥1 actor bound as sensing target";

const SENSING_TARGETLESS_HINT =
  "No actor is bound as a sensing target: this runs the background (clutter) solve only";

const BACKGROUND_HINT =
  "TX → sensing-RX clutter paths per frame (PathSolver, diffuse on). H0 removes the " +
  "target actors, H1 keeps them as absorbers; static nodes solve once and reuse it. " +
  "The CFAR map adds H1 (else H0) to the echoes.";

const DIRECT_PATH_HINT =
  "Direct path in the CFAR map, the H0 calibration and the channel export (#25). Keep: the " +
  "background's LoS as solved (v0.1.16): no leakage at an RX on the TX position, the full " +
  "free-space leakage 1 µm to 1 m away. Ideal cancel removes it; residual / reference " +
  "cancel leave it at its power + residual dB (a co-located RX without a solved LoS gets a " +
  "-30 dB coupling; a bistatic RX without any background a free-space LoS)";

const CFAR_HINT =
  "CA-CFAR (guard 1×1, train 8×4) on each link's Hann-windowed delay-Doppler map " +
  "(echo + background + thermal noise per RE); needs a waveform preset. With a " +
  "background the static clutter and direct path sit at 0 Hz and mask nearby echoes: " +
  "clutter removal (mean subtract) takes them out";

const CLUTTER_HINT =
  "Mean subtract removes each subcarrier's slow-time mean (everything static, 0 Hz) " +
  "before the Doppler FFT; 0 Hz is then not tested. Auto: on when Background is on";

const SENSING_RX_HINT =
  "Auto: RX within 1 m of a TX (monostatic/TRP receivers); if none, every RX. " +
  "Other RX keep their comm links.";

/** Backend COLOCATED_SENSING_RX_M: an rx this close to a tx is its radar receiver. */
const COLOCATED_SENSING_RX_M = 1.0;

export function ScenarioSection() {
  const scenario = useAppStore((s) => s.scenario);
  const simulateScenario = useAppStore((s) => s.simulateScenario);
  const removeScenario = useAppStore((s) => s.removeScenario);
  const showScenario = useAppStore((s) => s.showScenario);
  const busy = useAppStore((s) => s.busy);
  const projectId = useAppStore((s) => s.projectId);
  const disabled = busy !== null;

  const [numFrames, setNumFrames] = useState(20);
  const [dt, setDt] = useState(0.1);
  const scene = useAppStore((s) => s.scene);
  const receiverRuns = (scene?.result_sets ?? []).filter((ref) => ref.kind === "trajectory").reverse();
  const scenarioId = scenario?.result_id ?? null;
  const [routeSelection, setRouteSelection] = useState<{
    projectId: string | null;
    scenarioId: string | null;
    routeId: string;
  } | null>(null);
  // The user's pick (for this project and loaded scenario), else the default
  // rule the Motion card shares (defaultReceiverRoute).
  const receiverRoute = routeSelection && routeSelection.projectId === projectId && routeSelection.scenarioId === scenarioId
    ? receiverRuns.find((ref) => ref.result_id === routeSelection.routeId)?.result_id ?? ""
    : defaultReceiverRoute(scene, scenario);
  // The frames' span vs the longest route or actor pass (Fit sets dt only).
  const durationHint = scenarioDurationHint(
    scene,
    Math.round(clampNum(numFrames, 1, 500, 20)),
    clampNum(dt, 0.001, 1e6, 0.1),
  );
  const sensingAvailable = (scene?.actors ?? []).some(
    (a) => a.sensing != null && a.sensing.enabled !== false,
  );
  const [sensingOn, setSensingOn] = useState(false);
  // Basic hides the sensing block (scenario:sensing); a ticked box is still
  // sent, so the chip names it while the group is not revealed.
  const sensingRevealed = useAppStore((s) => s.revealed["scenario:sensing"] === true);
  const [thresholdDb, setThresholdDb] = useState(13);
  const [cpiMs, setCpiMs] = useState(10);
  // UI default only (the schema default stays 1): +36 dB lets the Sample
  // Demo's 3.5 GHz sensing config detect its drone out of the box.
  const [cpiPulses, setCpiPulses] = useState(4096);
  const [measurementNoise, setMeasurementNoise] = useState(false);
  // v0.1.17 (#32(a), #17): RCSSolver determinism and the echo-solve seed.
  const [rcsDeterministic, setRcsDeterministic] = useState(false);
  const [rcsSeedPolicy, setRcsSeedPolicy] = useState<RcsSeedPolicy>("fixed");
  // v0.1.17 (#25): direct path / TX leakage in the map; keep = v0.1.16.
  const [coDirect, setCoDirect] = useState<ColocatedDirectMode>("keep");
  const [coResidual, setCoResidual] = useState(-60);
  const [biDirect, setBiDirect] = useState<BistaticDirectMode>("keep");
  const [biResidual, setBiResidual] = useState(-40);
  const [trackingOn, setTrackingOn] = useState(false);
  const [accelSigma, setAccelSigma] = useState(2);
  const [gateChi2, setGateChi2] = useState(16);
  const [maxStd, setMaxStd] = useState(25);
  // v0.1.17 (#26, #27): association, filter options, diagnostics, fusion tie-break.
  const [association, setAssociation] = useState<AssociationMethod>("oracle");
  const [assocGate, setAssocGate] = useState(9.21);
  // association_measurements: both components (default, key not sent) or range only.
  const [assocRangeOnly, setAssocRangeOnly] = useState(false);
  const [rInflation, setRInflation] = useState(1);
  const [trackFilter, setTrackFilter] = useState<TrackFilter>("ekf");
  const [processModel, setProcessModel] = useState<ProcessModel>("dwna");
  const [singerTau, setSingerTau] = useState(2);
  const [diagnostics, setDiagnostics] = useState(false);
  const [tieBreak, setTieBreak] = useState<TieBreak>("ground");
  const retrackScenario = useAppStore((s) => s.retrackScenario);
  // Explicit radar receivers; empty = Auto (the key is not sent).
  const [sensingRxIds, setSensingRxIds] = useState<string[]>([]);
  // Track B (v0.1.16): waveform numerology, background solve, CFAR detection.
  const [waveformPreset, setWaveformPreset] = useState<WaveformPresetId>("none");
  const [backgroundMode, setBackgroundMode] = useState<BackgroundMode>("off");
  const [detectionMode, setDetectionMode] = useState<"threshold" | "cfar">("threshold");
  const [pfaCell, setPfaCell] = useState(1e-4);
  // auto: mean_subtract when a background is solved (direct-path masking).
  const [clutterRemoval, setClutterRemoval] = useState<"auto" | "none" | "mean_subtract">(
    "auto",
  );
  // "" = analytic threshold from pfaCell; else a stored H0 ensemble or
  // background-only scenario result id.
  const [h0ResultId, setH0ResultId] = useState("");
  // Without a sensing target only a background-only run is possible, so the
  // background cannot be off then.
  const effectiveBackground: BackgroundMode =
    !sensingAvailable && backgroundMode === "off" ? "h0_removed" : backgroundMode;
  const sensingActive = sensingOn;
  const preset = waveformPreset === "none" ? null : WAVEFORM_PRESETS[waveformPreset];
  const cfarActive = preset !== null && detectionMode === "cfar";
  const cpiS = clampNum(cpiMs, 0.1, 10000, 10) / 1000;
  const numerology = useMemo(
    () => (preset ? previewNumerology(preset.waveform, cpiS) : null),
    [preset, cpiS],
  );
  const effectiveClutter =
    clutterRemoval === "auto"
      ? effectiveBackground !== "off"
        ? "mean_subtract"
        : "none"
      : clutterRemoval;
  // A scenario run qualifies when it stored H0 frames; the backend answers
  // 400 ("no H0 background frames") for one that did not.
  const h0Sources = (scene?.result_sets ?? []).filter(
    (r) => r.kind === "sensing_background_ensemble" || r.kind === "scenario",
  );
  const h0Source = h0Sources.some((r) => r.result_id === h0ResultId) ? h0ResultId : "";

  // The solve's selected devices (config tx_ids / rx_ids; null = all), as the
  // backend resolves them: only these rx may be named in sensing_rx_ids.
  const pathsConfig = useAppStore((s) => s.pathsConfig);
  const { rxDevices, autoRx } = useMemo(() => {
    const devices = scene?.devices ?? [];
    const txs = devices.filter(
      (d) => d.kind === "tx" && (pathsConfig.tx_ids == null || pathsConfig.tx_ids.includes(d.id)),
    );
    const rxs = devices.filter(
      (d) => d.kind === "rx" && (pathsConfig.rx_ids == null || pathsConfig.rx_ids.includes(d.id)),
    );
    const colocated = rxs.filter((r) =>
      txs.some(
        (t) =>
          Math.hypot(
            r.position[0] - t.position[0],
            r.position[1] - t.position[1],
            r.position[2] - t.position[2],
          ) <= COLOCATED_SENSING_RX_M,
      ),
    );
    return { rxDevices: rxs, autoRx: colocated.length > 0 ? colocated : rxs };
  }, [scene, pathsConfig.tx_ids, pathsConfig.rx_ids]);
  // Ids of deleted / deselected devices drop out (back to Auto when none is left).
  const pickedRxIds = rxDevices.map((d) => d.id).filter((id) => sensingRxIds.includes(id));
  const autoColocated = autoRx.length > 0 && autoRx.length < rxDevices.length;

  // The tracking block (v0.1.17 keys only when not at their defaults: a
  // pre-v0.1.17 backend rejects unknown keys).
  const trackingOptions = (): TrackingOptions => ({
    enabled: true,
    process_accel_sigma_m_s2: clampNum(accelSigma, 0.01, 1000, 2),
    gate_chi2: clampNum(gateChi2, 0.1, 1e6, 16),
    max_position_std_m: clampNum(maxStd, 0.1, 1e6, 25),
    ...(association !== "oracle"
      ? {
          association,
          association_gate_chi2: clampNum(assocGate, 0.1, 1e6, 9.21),
          ...(assocRangeOnly ? { association_measurements: ["range" as const] } : {}),
        }
      : {}),
    ...(rInflation !== 1 ? { r_inflation: clampNum(rInflation, 1e-3, 1e6, 1) } : {}),
    ...(trackFilter !== "ekf" ? { filter: trackFilter } : {}),
    ...(processModel !== "dwna"
      ? { process_model: processModel, singer_tau_s: clampNum(singerTau, 1e-3, 1e6, 2) }
      : {}),
    ...(diagnostics ? { diagnostics: true } : {}),
  });
  const loadedSensing = scenario?.frames.some((f) => f.sensing != null) ?? false;
  // Why the loaded run cannot give truth-free retrack rows (null = it can).
  const retrackBlocked = useMemo(
    () => (scenario && loadedSensing ? planRetrack(scenario, association).blocked : null),
    [scenario, loadedSensing, association],
  );
  // The form is the authority: its tie-break is always sent (an omitted
  // fusion would inherit the source run's).
  const retrack = () => void retrackScenario(trackingOptions(), retrackFusion(tieBreak));

  const simulate = () =>
    void simulateScenario(scenarioRunArgs({
      numFrames,
      dt,
      receiverRoute,
      sensing: sensingActive
        ? {
            enabled: true,
            threshold_db: clampNum(thresholdDb, -30, 60, 13),
            cpi_s: cpiS,
            // With a waveform the backend derives it (K x N pilot REs); an
            // explicit value would only be overridden with a warning.
            ...(preset ? {} : { cpi_pulses: Math.round(clampNum(cpiPulses, 1, 1e8, 4096)) }),
            // The CFAR map supplies the measurement noise (the flag is ignored there).
            measurement_noise: cfarActive ? false : measurementNoise,
            // Omitted on Auto: a pre-v0.1.14 backend rejects unknown keys.
            ...(pickedRxIds.length > 0 ? { sensing_rx_ids: pickedRxIds } : {}),
            // Omitted at their defaults: a pre-v0.1.16 backend rejects unknown keys.
            ...(preset ? { waveform: preset.waveform } : {}),
            // v0.1.17 keys, likewise omitted at their defaults.
            ...(rcsDeterministic ? { rcs_solver: { deterministic: true } } : {}),
            ...(rcsSeedPolicy !== "fixed" ? { rcs_seed_policy: rcsSeedPolicy } : {}),
            ...(coDirect !== "keep" || biDirect !== "keep"
              ? {
                  direct_path: {
                    colocated: { mode: coDirect, residual_db: clampNum(coResidual, -300, 0, -60) },
                    bistatic: { mode: biDirect, residual_db: clampNum(biResidual, -300, 0, -40) },
                  },
                }
              : {}),
            ...(effectiveBackground !== "off" ? { background: { mode: effectiveBackground } } : {}),
            ...(cfarActive
              ? {
                  detection: {
                    mode: "cfar" as const,
                    ...(effectiveClutter !== "none"
                      ? { map: { clutter_removal: effectiveClutter } }
                      : {}),
                    cfar: { pfa_cell: clampNum(pfaCell, 1e-12, 0.5, 1e-4) },
                    ...(h0Source !== ""
                      ? { threshold: "h0_calibrated" as const, h0_result_id: h0Source }
                      : {}),
                  },
                }
              : {}),
            // Key omitted when off: a pre-v0.1.13 backend rejects unknown keys.
            ...(trackingOn ? { tracking: trackingOptions() } : {}),
            ...(tieBreak !== "ground" ? { fusion: { tie_break: tieBreak } } : {}),
          }
        : null,
    }));

  return (
    <div className="traj-section">
      <p className="hint">
        Receivers with a route move along it on the scenario clock. A trajectory result
        replaces the routes of the receivers it contains.
      </p>
      {receiverRuns.length > 0 && (
        <label className="solver-field">
          <span className="solver-field-label">Receiver motion</span>
          <select value={receiverRoute} disabled={disabled}
            onChange={(e) => setRouteSelection({ projectId, scenarioId, routeId: e.target.value })}>
            <option value="">Scene routes and actors (default)</option>
            {receiverRuns.map((ref) => (
              <option key={ref.result_id} value={ref.result_id}>
                {`Override with trajectory ${ref.label ? `${ref.label} (${ref.result_id})` : ref.result_id}`}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="solver-field">
        <span className="solver-field-label">Num frames</span>
        <span className="solver-field-input">
          <NumericInput
            min={1}
            max={500}
            step={1}
            value={numFrames}
            disabled={disabled}
            onChange={setNumFrames}
            clamp={(v) => Math.round(clampNum(v, 1, 500, 20))}
          />
        </span>
      </label>
      <label className="solver-field">
        <span className="solver-field-label">dt</span>
        <span className="solver-field-input">
          <NumericInput
            min={0.001}
            step={0.05}
            value={dt}
            disabled={disabled}
            onChange={setDt}
            clamp={(v) => clampNum(v, 0.001, 1e6, 0.1)}
          />
          <span className="solver-unit">s</span>
        </span>
      </label>
      {durationHint && (
        <p className="hint">
          {durationHint.text}{" "}
          {durationHint.fitDtS !== null && (
            <button
              disabled={disabled}
              title={`Set dt to ${durationHint.fitDtS.toFixed(3)} s so the last frame reaches the end of the longest pass`}
              onClick={() => {
                if (durationHint.fitDtS !== null) setDt(durationHint.fitDtS);
              }}
            >
              Fit to routes
            </button>
          )}
        </p>
      )}
      <Advanced group="scenario:sensing" part={1}>
        <label
          className="solver-check"
          title={
            sensingAvailable
              ? "Run a sensing solve in every frame: per-link SNR + MTI detection and a multistatic position/velocity estimate"
              : `${SENSING_TRACK_HINT}. ${SENSING_TARGETLESS_HINT}.`
          }
        >
          <input
            type="checkbox"
            checked={sensingActive}
            disabled={disabled}
            onChange={(e) => setSensingOn(e.target.checked)}
          />
          Sensing (ISAC)
          {!sensingAvailable && <span className="solver-unit">no target: background only</span>}
        </label>
        {sensingActive && (
          <>
            <div className="sensing-rx-field" role="group" aria-label="Sensing receivers">
              <span className="solver-field-label">Sensing receivers</span>
              {rxDevices.length === 0 ? (
                <span className="hint">No RX device in the scene.</span>
              ) : (
                <div className="sensing-rx-list">
                  <label
                    className="solver-check"
                    title={`Auto now resolves to: ${autoRx.map((d) => d.id).join(", ")}`}
                  >
                    <input
                      type="checkbox"
                      checked={pickedRxIds.length === 0}
                      disabled={disabled}
                      onChange={() => setSensingRxIds([])}
                    />
                    <span>
                      Auto{" "}
                      <span className="hint">
                        ({autoColocated ? `${autoRx.length} co-located` : "every RX"})
                      </span>
                    </span>
                  </label>
                  {rxDevices.map((d) => (
                    <label key={d.id} className="solver-check" title={d.id}>
                      <input
                        type="checkbox"
                        checked={pickedRxIds.includes(d.id)}
                        disabled={disabled}
                        onChange={(e) =>
                          setSensingRxIds(
                            e.target.checked
                              ? [...pickedRxIds, d.id]
                              : pickedRxIds.filter((id) => id !== d.id),
                          )
                        }
                      />
                      <span>
                        {d.name} <span className="mono hint">{d.id}</span>
                      </span>
                    </label>
                  ))}
                </div>
              )}
              <p className="hint">{SENSING_RX_HINT}</p>
            </div>
            <label
              className="solver-field"
              title={
                preset
                  ? `${preset.title}. The integrated REs, noise floor (over B_occ) and resolutions follow it and the CPI.`
                  : "None: integrated pulses are free and the noise floor uses the config bandwidth (v0.1.15)"
              }
            >
              <span className="solver-field-label">Waveform</span>
              <span className="solver-field-input">
                <select
                  value={waveformPreset}
                  disabled={disabled}
                  onChange={(e) => setWaveformPreset(e.target.value as WaveformPresetId)}
                >
                  <option value="none">None (v0.1.15)</option>
                  {(Object.keys(WAVEFORM_PRESETS) as (keyof typeof WAVEFORM_PRESETS)[]).map((id) => (
                    <option key={id} value={id} title={WAVEFORM_PRESETS[id].title}>
                      {WAVEFORM_PRESETS[id].label}
                    </option>
                  ))}
                </select>
              </span>
            </label>
            <label
              className="solver-field"
              title={
                "Threshold: post-integration SNR ≥ threshold + MTI notch (v0.1.15). " +
                `CFAR: ${CFAR_HINT}.`
              }
            >
              <span className="solver-field-label">Detection</span>
              <span className="solver-field-input">
                <select
                  value={cfarActive ? "cfar" : "threshold"}
                  disabled={disabled}
                  onChange={(e) => setDetectionMode(e.target.value as "threshold" | "cfar")}
                >
                  <option value="threshold">Threshold</option>
                  <option value="cfar" disabled={preset === null}>
                    CFAR{preset === null ? " (waveform)" : ""}
                  </option>
                </select>
              </span>
            </label>
            {cfarActive ? (
              <>
                <label
                  className="solver-field"
                  title="Cell false-alarm probability: sets the analytic CA-CFAR α, or the H0 quantile when calibrated"
                >
                  <span className="solver-field-label">P_FA per cell</span>
                  <span className="solver-field-input">
                    <NumericInput
                      step="any"
                      value={pfaCell}
                      disabled={disabled}
                      onChange={setPfaCell}
                      clamp={(v) => clampNum(v, 1e-12, 0.5, 1e-4)}
                    />
                  </span>
                </label>
                <label className="solver-field" title={CLUTTER_HINT}>
                  <span className="solver-field-label">Clutter removal</span>
                  <span className="solver-field-input">
                    <select
                      value={clutterRemoval}
                      disabled={disabled}
                      onChange={(e) =>
                        setClutterRemoval(e.target.value as "auto" | "none" | "mean_subtract")
                      }
                    >
                      <option value="auto">
                        Auto ({effectiveBackground !== "off" ? "mean subtract" : "none"})
                      </option>
                      <option value="none">None</option>
                      <option value="mean_subtract">Mean subtract</option>
                    </select>
                  </span>
                </label>
                <label
                  className="solver-field"
                  title={
                    "Analytic: α from P_FA per cell. An H0 ensemble or a background-only (H0) " +
                    "run: the threshold is the P_FA quantile of the CFAR statistic over its H0 " +
                    "frames (runs without stored H0 frames answer 400)"
                  }
                >
                  <span className="solver-field-label">CFAR threshold</span>
                  <span className="solver-field-input">
                    <select
                      value={h0Source}
                      disabled={disabled || h0Sources.length === 0}
                      onChange={(e) => setH0ResultId(e.target.value)}
                    >
                      <option value="">Analytic</option>
                      {h0Sources.map((r) => (
                        <option key={r.result_id} value={r.result_id} title={r.result_id}>
                          {r.kind === "scenario" ? "H0 run" : "H0 ensemble"}:{" "}
                          {r.label ?? r.result_id}
                        </option>
                      ))}
                    </select>
                  </span>
                </label>
              </>
            ) : (
              <label className="solver-field">
                <span className="solver-field-label">Threshold</span>
                <span className="solver-field-input">
                  <NumericInput
                    min={-30}
                    max={60}
                    step={1}
                    value={thresholdDb}
                    disabled={disabled}
                    onChange={setThresholdDb}
                    clamp={(v) => clampNum(v, -30, 60, 13)}
                  />
                  <span className="solver-unit">dB</span>
                </span>
              </label>
            )}
            <label className="solver-field">
              <span className="solver-field-label">CPI</span>
              <span className="solver-field-input">
                <NumericInput
                  // No min: it would be the step base (0.1, 1.1, …); clampNum keeps ≥ 0.1 ms.
                  max={10000}
                  step={1}
                  value={cpiMs}
                  disabled={disabled}
                  onChange={setCpiMs}
                  clamp={(v) => clampNum(v, 0.1, 10000, 10)}
                />
                <span className="solver-unit">ms</span>
              </span>
            </label>
            {preset ? (
              <div
                className="solver-field"
                title={
                  numerology
                    ? `${numerology.gridK} subcarriers × ${numerology.gridN} symbols of pilots ` +
                      `(${numerology.symbols} symbols per CPI) · B_occ ` +
                      `${(numerology.bOccHz / 1e6).toFixed(2)} MHz · range-sum cell ` +
                      `${numerology.rangeSumCellM.toFixed(2)} m · Doppler cell ` +
                      `${numerology.dopplerResolutionHz.toFixed(1)} Hz`
                    : "The backend rejects a CPI shorter than one OFDM symbol"
                }
              >
                <span className="solver-field-label">Integrated REs</span>
                <span className={"solver-field-input mono" + (numerology ? "" : " sensing-miss")}>
                  {numerology
                    ? `${numerology.nRe} · +${numerology.gainDb.toFixed(1)} dB`
                    : "CPI < 1 symbol"}
                </span>
              </div>
            ) : (
              <label className="solver-field" title="Coherent integration gain = 10·log10(pulses)">
                <span className="solver-field-label">Integrated pulses</span>
                <span className="solver-field-input">
                  <NumericInput
                    min={1}
                    max={100000000}
                    step={1}
                    value={cpiPulses}
                    disabled={disabled}
                    onChange={setCpiPulses}
                    clamp={(v) => Math.round(clampNum(v, 1, 1e8, 4096))}
                  />
                </span>
              </label>
            )}
            <label className="solver-field" title={BACKGROUND_HINT}>
              <span className="solver-field-label">Background</span>
              <span className="solver-field-input">
                <select
                  value={effectiveBackground}
                  disabled={disabled}
                  onChange={(e) => setBackgroundMode(e.target.value as BackgroundMode)}
                >
                  {(Object.keys(BACKGROUND_MODE_LABEL) as BackgroundMode[]).map((m) => (
                    <option key={m} value={m} disabled={m === "off" && !sensingAvailable}>
                      {BACKGROUND_MODE_LABEL[m]}
                    </option>
                  ))}
                </select>
              </span>
            </label>
            {!sensingAvailable && <p className="hint">{SENSING_TARGETLESS_HINT}.</p>}
            <label className="solver-field" title={DIRECT_PATH_HINT}>
              <span className="solver-field-label">Co-located leak</span>
              <span className="solver-field-input">
                <select
                  value={coDirect}
                  disabled={disabled}
                  onChange={(e) => setCoDirect(e.target.value as ColocatedDirectMode)}
                >
                  <option value="keep">Keep (v0.1.16)</option>
                  <option value="ideal_cancel">Ideal cancel</option>
                  <option value="residual">Residual</option>
                </select>
                {coDirect === "residual" && (
                  <NumericInput
                    min={-300}
                    max={0}
                    step={1}
                    value={coResidual}
                    disabled={disabled}
                    onChange={setCoResidual}
                    clamp={(v) => clampNum(v, -300, 0, -60)}
                  />
                )}
              </span>
            </label>
            <label className="solver-field" title={DIRECT_PATH_HINT}>
              <span className="solver-field-label">Bistatic direct</span>
              <span className="solver-field-input">
                <select
                  value={biDirect}
                  disabled={disabled}
                  onChange={(e) => setBiDirect(e.target.value as BistaticDirectMode)}
                >
                  <option value="keep">Keep (v0.1.16)</option>
                  <option value="reference_cancel">Reference cancel</option>
                </select>
                {biDirect === "reference_cancel" && (
                  <NumericInput
                    min={-300}
                    max={0}
                    step={1}
                    value={biResidual}
                    disabled={disabled}
                    onChange={setBiResidual}
                    clamp={(v) => clampNum(v, -300, 0, -40)}
                  />
                )}
              </span>
            </label>
            <label
              className={"solver-check" + (cfarActive ? " disabled" : "")}
              title={
                cfarActive
                  ? "CFAR: the delay-Doppler map supplies the measurement (with its thermal noise)"
                  : "Seeded Gaussian noise (σ = resolution cell / √(2·SNR)) on the range / Doppler fed to fusion"
              }
            >
              <input
                type="checkbox"
                checked={cfarActive ? false : measurementNoise}
                disabled={disabled || cfarActive}
                onChange={(e) => setMeasurementNoise(e.target.checked)}
              />
              Measurement noise
            </label>
            <label
              className="solver-check"
              title={
                "RCSSolver(deterministic=True): the same frame gives bit-identical echo paths and " +
                "powers on every run (more GPU memory). Off: the v0.1.16 solver (~1e-6 dB jitter, " +
                "up to ~0.1 dB near beam nulls)"
              }
            >
              <input
                type="checkbox"
                checked={rcsDeterministic}
                disabled={disabled}
                onChange={(e) => setRcsDeterministic(e.target.checked)}
              />
              Deterministic RCS solver
            </label>
            <label
              className="solver-field"
              title={
                "Seed of each frame's echo (RCS) solve. Fixed: config seed every frame (v0.1.16) — a " +
                "hovering TR 38.901 target with random components shows the same RCS draw every frame. " +
                "Per frame / per CPI (one CPI per frame): a new SeedSequence draw per frame, recorded " +
                "per frame. Comm paths and the background keep the config seed."
              }
            >
              <span className="solver-field-label">RCS seed</span>
              <span className="solver-field-input">
                <select
                  value={rcsSeedPolicy}
                  disabled={disabled}
                  onChange={(e) => setRcsSeedPolicy(e.target.value as RcsSeedPolicy)}
                >
                  <option value="fixed">Fixed (v0.1.16)</option>
                  <option value="per_frame">Per frame</option>
                  <option value="per_cpi">Per CPI</option>
                </select>
              </span>
            </label>
            <label
              className="solver-field"
              title="Fusion root tie-break without a prior (every frame's fusion, with or without tracking; Retrack loaded run always sends it). Ground: toward z = 0 for car / human actors (v0.1.16; uses the actor kind, i.e. oracle). Highest / Prior (z = 0): truth-free"
            >
              <span className="solver-field-label">Tie-break</span>
              <span className="solver-field-input">
                <select
                  value={tieBreak}
                  disabled={disabled}
                  onChange={(e) => setTieBreak(e.target.value as TieBreak)}
                >
                  <option value="ground">Ground (actor kind)</option>
                  <option value="highest">Highest</option>
                  <option value="prior">Prior z = 0</option>
                </select>
              </span>
            </label>
            <label
              className="solver-check"
              title="Constant-velocity EKF per target: sequential range / Doppler updates with a χ² gate, so frames with only 1–2 detected links still update the track"
            >
              <input
                type="checkbox"
                checked={trackingOn}
                disabled={disabled}
                onChange={(e) => setTrackingOn(e.target.checked)}
              />
              Tracking (EKF)
            </label>
            {trackingOn && (
              <>
                <label
                  className="solver-field"
                  title="Process noise: std of the piecewise-constant white acceleration (DWNA)"
                >
                  <span className="solver-field-label">Accel σ</span>
                  <span className="solver-field-input">
                    <NumericInput
                      step={0.5}
                      value={accelSigma}
                      disabled={disabled}
                      onChange={setAccelSigma}
                      clamp={(v) => clampNum(v, 0.01, 1000, 2)}
                    />
                    <span className="solver-unit">m/s²</span>
                  </span>
                </label>
                <label
                  className="solver-field"
                  title="Mahalanobis gate per scalar measurement, χ²(1 dof): 16 = 4σ"
                >
                  <span className="solver-field-label">Gate χ²</span>
                  <span className="solver-field-input">
                    <NumericInput
                      step={1}
                      value={gateChi2}
                      disabled={disabled}
                      onChange={setGateChi2}
                      clamp={(v) => clampNum(v, 0.1, 1e6, 16)}
                    />
                  </span>
                </label>
                <label
                  className="solver-field"
                  title="Drop the track (lost) once its position σ = √trace(P_pos) exceeds this: long stretches on 1–2 links drift unobserved"
                >
                  <span className="solver-field-label">Max σ</span>
                  <span className="solver-field-input">
                    <NumericInput
                      step={5}
                      value={maxStd}
                      disabled={disabled}
                      onChange={setMaxStd}
                      clamp={(v) => clampNum(v, 0.1, 1e6, 25)}
                    />
                    <span className="solver-unit">m</span>
                  </span>
                </label>
                <label
                  className="solver-field"
                  title={
                    "Oracle: the ray tracer's target labels pick each target's links (v0.1.16). NN / GNN / JPDA: " +
                    "truth-free association of the unlabelled measurements (CFAR: per link the first " +
                    "max_detections_per_link stored cells at their map peaks; threshold mode: the detected links, " +
                    "whose SNR is the true one), R from their estimated SNR. A track starts from the free " +
                    "measurements of G link ellipsoids: with G = 3 (or no 4 independent range sums) the fusion of " +
                    "the strongest measurement per link; else 4 anchor ellipsoids whose root explains min(2, G − 4) " +
                    "more, after chi-square range and Doppler fit tests"
                  }
                >
                  <span className="solver-field-label">Association</span>
                  <span className="solver-field-input">
                    <select
                      value={association}
                      disabled={disabled}
                      onChange={(e) => setAssociation(e.target.value as AssociationMethod)}
                    >
                      {ASSOCIATION_METHODS.map((m) => (
                        <option key={m} value={m}>
                          {ASSOCIATION_LABEL[m]}
                        </option>
                      ))}
                    </select>
                  </span>
                </label>
                {association !== "oracle" && (
                  <label
                    className="solver-field"
                    title="Gate on the innovation d² = νᵀS⁻¹ν of the gate components, χ² with one dof per component (9.21 = 99 % at 2 dof); a row without Doppler is gated at the same tail probability for its one dof"
                  >
                    <span className="solver-field-label">Assoc. gate χ²</span>
                    <span className="solver-field-input">
                      <NumericInput
                        step={1}
                        value={assocGate}
                        disabled={disabled}
                        onChange={setAssocGate}
                        clamp={(v) => clampNum(v, 0.1, 1e6, 9.21)}
                      />
                    </span>
                  </label>
                )}
                {association !== "oracle" && (
                  <label
                    className="solver-field"
                    title="Innovation components of the association gate (association_measurements). Range only drops the Doppler from the gate (one dof), a guide recipe for truth-free CFAR runs whose Doppler peaks scatter wide; the filter still updates with both"
                  >
                    <span className="solver-field-label">Gate on</span>
                    <span className="solver-field-input">
                      <select
                        value={assocRangeOnly ? "range" : "both"}
                        disabled={disabled}
                        onChange={(e) => setAssocRangeOnly(e.target.value === "range")}
                      >
                        <option value="both">Range + Doppler</option>
                        <option value="range">Range only</option>
                      </select>
                    </span>
                  </label>
                )}
                <label
                  className="solver-field"
                  title="R = factor × the measurement variances (cell / √(2 SNR))². CFAR peaks scatter wider than that rule (Grid S Doppler ≈ 5×): ~25 keeps a truth-free CFAR track in its gates on the mock Grid S run; on Sionna NR maps it keeps one track but also takes clutter peaks, and the filter stays inconsistent (see the sensing guide; gating on range only is the other recipe)"
                >
                  <span className="solver-field-label">R inflation</span>
                  <span className="solver-field-input">
                    <NumericInput
                      step={1}
                      value={rInflation}
                      disabled={disabled}
                      onChange={setRInflation}
                      clamp={(v) => clampNum(v, 1e-3, 1e6, 1)}
                    />
                    <span className="solver-unit">×</span>
                  </span>
                </label>
                <label
                  className="solver-field"
                  title="EKF: one linearization per scalar (v0.1.16); IEKF: 3 linearizations per scalar (1 = EKF); UKF: sigma points over the 6-D state (α 1, β 2, κ 0)"
                >
                  <span className="solver-field-label">Filter</span>
                  <span className="solver-field-input">
                    <select
                      value={trackFilter}
                      disabled={disabled}
                      onChange={(e) => setTrackFilter(e.target.value as TrackFilter)}
                    >
                      {TRACK_FILTERS.map((f) => (
                        <option key={f} value={f}>
                          {f.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </span>
                </label>
                <label
                  className="solver-field"
                  title="DWNA: piecewise-constant white acceleration (v0.1.16). Singer: the position / velocity increments of a Gauss-Markov acceleration with time constant τ (no acceleration state)"
                >
                  <span className="solver-field-label">Process</span>
                  <span className="solver-field-input">
                    <select
                      value={processModel}
                      disabled={disabled}
                      onChange={(e) => setProcessModel(e.target.value as ProcessModel)}
                    >
                      <option value="dwna">DWNA</option>
                      <option value="singer">Singer</option>
                    </select>
                    {processModel === "singer" && (
                      <>
                        <NumericInput
                          step={0.5}
                          value={singerTau}
                          disabled={disabled}
                          onChange={setSingerTau}
                          clamp={(v) => clampNum(v, 1e-3, 1e6, 2)}
                        />
                        <span className="solver-unit">s τ</span>
                      </>
                    )}
                  </span>
                </label>
                <label
                  className="solver-check"
                  title="Store each frame's posterior covariance, innovations, NIS and (evaluation, from the truth) NEES, with their run statistics"
                >
                  <input
                    type="checkbox"
                    checked={diagnostics}
                    disabled={disabled}
                    onChange={(e) => setDiagnostics(e.target.checked)}
                  />
                  Diagnostics (NIS / NEES)
                </label>
              </>
            )}
          </>
        )}
        {sensingActive && sensingAvailable && <p className="hint">{SENSING_TRACK_HINT}</p>}
        {trackingOn && loadedSensing && retrackBlocked !== null && (
          <p className="hint sensing-miss">
            Retrack loaded run ({association.toUpperCase()}) is off: {retrackBlocked}.
          </p>
        )}
      </Advanced>
      <AdvancedLine group="scenario:sensing" />
      <AdvancedChip names={sensingOn && !sensingRevealed ? ["Sensing (ISAC)"] : []} />
      <div className="panel-actions">
        <button className="primary" disabled={!projectId || disabled} onClick={simulate}>
          Simulate scenario
        </button>
        <Advanced group="scenario:sensing" part={2}>
          {trackingOn && loadedSensing && (
            <button
              disabled={!projectId || disabled || retrackBlocked !== null}
              title={
                retrackBlocked !== null
                  ? `Retrack with ${association.toUpperCase()} is unavailable for the loaded run: ${retrackBlocked}`
                  : "Rerun only the fusion + tracker of the loaded scenario (no solve) with these tracking options and tie-break; stored as a new run (backend retrack). Oracle replays its labelled link reports; NN / GNN / JPDA send truth-free rows: its stored association measurements, else (CFAR) per link the first max_detections_per_link stored detections at their map peaks with the estimated SNR, else (threshold) its detected links"
              }
              onClick={retrack}
            >
              Retrack loaded run
            </button>
          )}
        </Advanced>
        {scenario && scenario.frames.length > 0 && (
          <>
            <button
              disabled={disabled}
              title="Hand the viewport to scenario playback / give it back to the static scene"
              onClick={() => useAppStore.setState(motionLayers(showScenario ? "static" : "scenario"))}
            >
              {showScenario ? "Hide playback" : "Show playback"}
            </button>
            <button
              disabled={disabled}
              title="Discard the loaded scenario result (viewport returns to normal)"
              onClick={removeScenario}
            >
              Clear
            </button>
            <EpochStaleChip kind="scenario" />
          </>
        )}
      </div>

      {scenario && scenario.frames.length > 0 && <ScenarioPlayback scenario={scenario} />}
    </div>
  );
}
