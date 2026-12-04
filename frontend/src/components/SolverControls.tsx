import type { ReactNode } from "react";
import { useAppStore } from "../store/appStore";
import type { BeamformingMode, SimulationConfig } from "../types/api";
import { PRESETS, detectPreset } from "../configPresets";
import type { ConfigPresetId } from "../configPresets";
import { sameSolverConfig } from "../simConfig";
import { EpochStaleChip, NumericInput } from "./common";
import { useSectionOpen } from "../utils/sectionOpenMemory";
import { SIMULATE_PATHS_LABEL, SIMULATE_RADIO_MAP_LABEL } from "../utils/solveActionLabels";
import { ADVANCED_GROUPS } from "../advancedGroups";
import { Advanced, AdvancedLine, TabGate } from "./Advanced";
import type { ResultsTab } from "../uiPrefs";
import HiddenKnobChip from "./HiddenKnobChip";

/** Results tabs whose solves read the Simulation card (every request sends
 *  pathsConfig or radioMapConfig); on Data the whole card is hidden. */
const SOLVE_TABS: ResultsTab[] = ["links", "coverage", "motion", "sensing"];

/** Preset-select value prefix for the scene's stored configs (never a preset id). */
const STORED_PREFIX = "stored:";

// ------------------------------------------------------------ primitives

/** Collapsible solver section (exported for the render tests). The open flag
 *  lives in the session memory keyed by title, so an expanded section stays
 *  expanded after a round trip through another mode tab (App unmounts
 *  SolverControls outside Results); a reload starts from defaultOpen. */
export function Section({
  title,
  actions,
  collapsedActions,
  defaultOpen = true,
  children,
}: {
  title: string;
  actions?: ReactNode;
  /** Header content shown only while the section is collapsed (a status
   *  the open body already shows, e.g. the LIVE badge). */
  collapsedActions?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, toggle] = useSectionOpen(`solver:${title}`, defaultOpen);
  return (
    <div className="solver-section">
      <div className="solver-section-head">
        <button className="solver-caret" aria-expanded={open} data-seam-target={`solver:${title}`} onClick={toggle}>
          <span className="caret">{open ? "▾" : "▸"}</span>
          {title}
        </button>
        {(actions || (!open && collapsedActions)) && (
          <span className="solver-section-actions">
            {actions}
            {!open && collapsedActions}
          </span>
        )}
      </div>
      {/* display:none (not unmount), like PanelHost: a collapsed section
          keeps its fields' local text and anything they start. */}
      <div className="solver-section-body" style={open ? undefined : { display: "none" }}>
        {children}
      </div>
    </div>
  );
}

/** Number field bound to a config value with a unit suffix and optional scale.
 *  Partial text ("", "-", "0." of "0.5") stays local; `clamp` applies on blur,
 *  so the store only ever receives in-range values. */
function NumField({
  label,
  value,
  unit,
  step,
  min,
  onChange,
  clamp,
  disabled,
  title,
}: {
  label: string;
  value: number;
  unit?: string;
  step?: number;
  min?: number;
  onChange: (v: number) => void;
  clamp?: (v: number) => number;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <label className="solver-field" title={title}>
      <span className="solver-field-label">{label}</span>
      <span className="solver-field-input">
        <NumericInput
          value={value}
          step={step}
          min={min}
          disabled={disabled}
          onChange={onChange}
          clamp={clamp}
        />
        {unit && <span className="solver-unit">{unit}</span>}
      </span>
    </label>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  return (
    <label className="solver-slider">
      <span className="solver-slider-head">
        <span>{label}</span>
        <span className="mono solver-slider-value">{display}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

function Check({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="solver-check">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

// The five (+edge) interaction mechanisms, matching the Polyscope panel order.
const MECHANISMS: { key: keyof SimulationConfig; label: string }[] = [
  { key: "los", label: "Line of sight" },
  { key: "reflection", label: "Specular reflection" },
  { key: "scattering", label: "Diffuse reflection" },
  { key: "refraction", label: "Refraction" },
  { key: "diffraction", label: "Diffraction" },
  { key: "edge_diffraction", label: "Edge diffraction" },
  { key: "diffraction_lit_region", label: "Lit-region diffraction" },
];

/** log10 of num_samples clamped to the 10^4..10^7 slider range. */
function samplesLog10(config: SimulationConfig): number {
  const x = Math.log10(Math.max(1, config.num_samples));
  return Math.min(7, Math.max(4, Math.round(x)));
}

function Mechanisms({
  config,
  patch,
  disabled,
}: {
  config: SimulationConfig;
  patch: (p: Partial<SimulationConfig>) => void;
  disabled: boolean;
}) {
  return (
    <div className="solver-mechanisms">
      {MECHANISMS.map((m) => (
        <Check
          key={m.key}
          label={m.label}
          checked={config[m.key] as boolean}
          disabled={disabled}
          onChange={(v) => patch({ [m.key]: v } as Partial<SimulationConfig>)}
        />
      ))}
      <Check
        label="Atmospheric absorption"
        checked={config.atmospheric_absorption}
        disabled={disabled}
        onChange={(v) => patch({ atmospheric_absorption: v })}
      />
      {config.atmospheric_absorption && (
        <label
          className="solver-check"
          title="ITU-R P.676 gas attenuation applied per path (paths / channel / trajectory / beamforming; radio maps unaffected). Empty = built-in coarse curve (the solve warns); set dB/km explicitly for quantitative work — 60 GHz oxygen band is ~14-15 dB/km."
        >
          α
          <input
            type="number"
            min={0}
            step={0.1}
            value={config.absorption_db_per_km ?? ""}
            placeholder="auto"
            disabled={disabled}
            style={{ width: 64 }}
            onChange={(e) =>
              patch({
                absorption_db_per_km:
                  e.target.value === "" ? null : Number(e.target.value),
              })
            }
          />
          dB/km
        </label>
      )}
    </div>
  );
}

// Accuracy presets: coarse "how hard should the solver work" knob mapping to a
// (num_samples, max_depth) pair. Highlighted when the live config matches one.
const ACCURACY_PRESETS: { id: string; label: string; num_samples: number; max_depth: number }[] = [
  { id: "preview", label: "Preview", num_samples: 1e5, max_depth: 2 },
  { id: "balanced", label: "Balanced", num_samples: 1e6, max_depth: 3 },
  { id: "high", label: "High", num_samples: 5e6, max_depth: 5 },
];

/** Which accuracy preset the live config matches ("custom" if none). */
function detectAccuracy(config: SimulationConfig): string {
  const hit = ACCURACY_PRESETS.find(
    (p) => config.num_samples === p.num_samples && config.max_depth === p.max_depth,
  );
  return hit ? hit.id : "custom";
}

/** [Preview | Balanced | High] segmented control that patches both
 *  num_samples and max_depth at once. */
function AccuracyPresets({
  config,
  patch,
  disabled,
}: {
  config: SimulationConfig;
  patch: (p: Partial<SimulationConfig>) => void;
  disabled: boolean;
}) {
  const active = detectAccuracy(config);
  return (
    <div className="solver-field">
      <span className="solver-field-label">Accuracy</span>
      <div className="accuracy-preset" role="group" aria-label="Accuracy preset">
        {ACCURACY_PRESETS.map((p) => (
          <button
            key={p.id}
            className={"accuracy-btn" + (active === p.id ? " active" : "")}
            aria-pressed={active === p.id}
            disabled={disabled}
            title={`${p.num_samples.toLocaleString()} samples/it · depth ${p.max_depth}`}
            onClick={() => patch({ num_samples: p.num_samples, max_depth: p.max_depth })}
          >
            {p.label}
          </button>
        ))}
        {active === "custom" && (
          <span className="accuracy-btn accuracy-custom" title="Config does not match a preset">
            Custom
          </span>
        )}
      </div>
    </div>
  );
}

/** Max depth + samples-log10 sliders shared by both solver sections (they
 *  follow the Accuracy presets in each section). */
function DepthSliders({
  config,
  patch,
  disabled,
}: {
  config: SimulationConfig;
  patch: (p: Partial<SimulationConfig>) => void;
  disabled: boolean;
}) {
  const log = samplesLog10(config);
  return (
    <>
      <Slider
        label="Max depth"
        value={config.max_depth}
        min={0}
        max={12}
        step={1}
        display={String(config.max_depth)}
        disabled={disabled}
        onChange={(v) => patch({ max_depth: v })}
      />
      <Slider
        label="Samples / it (log 10)"
        value={log}
        min={4}
        max={7}
        step={1}
        display={`10^${log} = ${(10 ** log).toLocaleString()}`}
        disabled={disabled}
        onChange={(v) => patch({ num_samples: 10 ** v })}
      />
    </>
  );
}

// -------------------------------------------------------------- sections

function GlobalSection() {
  const pathsConfig = useAppStore((s) => s.pathsConfig);
  const setPathsConfig = useAppStore((s) => s.setPathsConfig);
  const setRadioMapConfig = useAppStore((s) => s.setRadioMapConfig);
  const busy = useAppStore((s) => s.busy);
  const engines = useAppStore((s) => s.engines);
  const disabled = busy !== null;

  // Global fields live on both configs so backend/frequency/etc. stay in sync.
  const patchBoth = (p: Partial<SimulationConfig>) => {
    setPathsConfig(p);
    setRadioMapConfig(p);
  };

  const applyConfigPreset = useAppStore((s) => s.applyConfigPreset);
  const loadStoredConfig = useAppStore((s) => s.loadStoredConfig);
  const radioMapConfig = useAppStore((s) => s.radioMapConfig);
  const storedConfigs = useAppStore((s) => s.scene?.simulation_configs);
  // Which named preset the live paths config currently matches ("custom" if
  // none). The select reflects it and re-derives on every config edit.
  const activePreset = detectPreset(pathsConfig);
  // A scene with several stored configs (the Sample Demo's `default` and
  // `sensing_fr1`) lists them above the presets; with one the select is
  // unchanged. The live configs carry the id of the stored config they were
  // loaded from (the first one on project open) and every solve sends them,
  // so results are stamped with that id. The select shows the stored config
  // while both live configs still equal it; any edit falls back to the
  // matching preset or Custom, as before (the id is kept either way).
  const stored = storedConfigs && storedConfigs.length > 1 ? storedConfigs : [];
  const baseStored = stored.find((c) => c.id === pathsConfig.id);
  const storedActive =
    baseStored != null &&
    sameSolverConfig(pathsConfig, baseStored) &&
    sameSolverConfig(radioMapConfig, baseStored);
  const selectValue = storedActive ? STORED_PREFIX + baseStored.id : activePreset;
  const globalLineNames = ADVANCED_GROUPS["solver:global"].names.filter(
    (n) => n !== "Engine" || engines.length > 1,
  );
  const presetOptions = PRESETS.map((p) => (
    <option key={p.id} value={p.id}>
      {p.label}
    </option>
  ));

  return (
    <Section title="Global">
      <label className="solver-field">
        <span className="solver-field-label">Preset</span>
        <select
          value={selectValue}
          disabled={disabled}
          onChange={(e) => {
            const v = e.target.value;
            if (v.startsWith(STORED_PREFIX)) loadStoredConfig(v.slice(STORED_PREFIX.length));
            else applyConfigPreset(v as ConfigPresetId);
          }}
          title={
            stored.length > 0
              ? "Load one of the scene's stored configs, or apply a canonical solver configuration, to both Paths and Radio map"
              : "Apply a canonical solver configuration to both Paths and Radio map"
          }
        >
          {stored.length > 0 ? (
            <>
              <optgroup label="Stored configs">
                {stored.map((c) => (
                  <option key={c.id} value={STORED_PREFIX + c.id}>
                    {c.name || c.id}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Presets">{presetOptions}</optgroup>
            </>
          ) : (
            presetOptions
          )}
          <option value="custom">Custom</option>
        </select>
      </label>
      {stored.length > 0 && (
        // Always rendered with stored configs, so the line never appears
        // mid-edit and shifts the fields below under the cursor.
        <p
          className="hint"
          style={{ margin: "0 0 4px" }}
          title="Every solve sends this config inline; its result's simulation_config_id is this id"
        >
          Results tagged <span className="mono">{pathsConfig.id}</span>
          {storedActive ? "" : " (edited)"}
        </p>
      )}
      <label className="solver-field">
        <span className="solver-field-label">Backend</span>
        <select
          value={pathsConfig.backend}
          disabled={disabled}
          onChange={(e) => patchBoth({ backend: e.target.value as SimulationConfig["backend"] })}
          title="auto: Sionna when installed, else mock. mock: fast synthetic rays for trying the UI."
        >
          <option value="auto">auto</option>
          <option value="mock">mock</option>
          <option value="sionna">sionna</option>
        </select>
      </label>
      <Advanced group="solver:global" part={1}>
        {engines.length > 1 && (
          <label className="solver-field">
            <span className="solver-field-label">Engine</span>
            <select
              value={pathsConfig.engine ?? "builtin"}
              disabled={disabled}
              onChange={(e) =>
                patchBoth({ engine: e.target.value === "builtin" ? null : e.target.value })
              }
              title="Sionna version the paths solve runs on (alternate versions run in their own venv; see docs/sionna_versions.md)"
            >
              {engines.map((eng) => (
                <option key={eng.id} value={eng.id} disabled={!eng.available}>
                  {eng.label}
                  {eng.available ? "" : " (not installed)"}
                </option>
              ))}
            </select>
          </label>
        )}
      </Advanced>
      <NumField
        label="Frequency"
        unit="GHz"
        step={0.1}
        min={0}
        value={pathsConfig.frequency_hz / 1e9}
        disabled={disabled}
        onChange={(v) => patchBoth({ frequency_hz: v * 1e9 })}
      />
      <NumField
        label="Bandwidth"
        unit="MHz"
        step={1}
        min={0}
        value={pathsConfig.bandwidth_hz / 1e6}
        disabled={disabled}
        onChange={(v) => patchBoth({ bandwidth_hz: v * 1e6 })}
      />
      <NumField
        label="Noise figure"
        unit="dB"
        step={0.5}
        min={0}
        value={pathsConfig.noise_figure_db}
        disabled={disabled}
        onChange={(v) => patchBoth({ noise_figure_db: v })}
      />
      <Advanced group="solver:global" part={2}>
        <NumField
          label="Seed"
          step={1}
          min={0}
          value={pathsConfig.seed}
          disabled={disabled}
          onChange={(v) => patchBoth({ seed: v })}
          clamp={(v) => Math.max(0, Math.round(v))}
        />
      </Advanced>
      {/* Engine is named only when its row would render. */}
      <AdvancedLine group="solver:global" names={globalLineNames} />
    </Section>
  );
}

/** Beamforming array, mode, sweep, run button and Auto update: its own
 *  collapsed section (UX audit 4.4; was a sub-heading inside Global). The
 *  values live in the store (bf*), so collapsing changes nothing that is
 *  sent; Auto update sits in the header like Paths and Radio map. */
function BeamformingSection() {
  const busy = useAppStore((s) => s.busy);
  const runBeamforming = useAppStore((s) => s.runBeamforming);
  const projectId = useAppStore((s) => s.projectId);
  const bfTxRows = useAppStore((s) => s.bfTxRows);
  const bfTxCols = useAppStore((s) => s.bfTxCols);
  const bfRxRows = useAppStore((s) => s.bfRxRows);
  const bfRxCols = useAppStore((s) => s.bfRxCols);
  const setBeamArray = useAppStore((s) => s.setBeamArray);
  const bfMode = useAppStore((s) => s.bfMode);
  const bfSweepStartDeg = useAppStore((s) => s.bfSweepStartDeg);
  const bfSweepStopDeg = useAppStore((s) => s.bfSweepStopDeg);
  const bfSweepStepDeg = useAppStore((s) => s.bfSweepStepDeg);
  const setBeamforming = useAppStore((s) => s.setBeamforming);
  const autoBeamforming = useAppStore((s) => s.autoBeamforming);
  const setAuto = useAppStore((s) => s.setAuto);
  const disabled = busy !== null;

  // 16 is the upper bound BeamformingRequest accepts, and the ULA size the
  // DeepVerse-style drive datasets are recorded with.
  const arraySizes = [1, 2, 4, 8, 16];
  // The row text ("TX rows × cols") is a sibling span, so each select is
  // named on its own.
  const arraySelect = (
    label: string,
    value: number,
    onChange: (v: number) => void,
  ) => (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      {arraySizes.map((n) => (
        <option key={n} value={n}>
          {n}
        </option>
      ))}
    </select>
  );

  return (
    <Section
      title="Beamforming"
      defaultOpen={false}
      actions={
        <label className="solver-auto">
          <input
            type="checkbox"
            checked={autoBeamforming}
            disabled={disabled}
            onChange={(e) => setAuto("beamforming", e.target.checked)}
          />
          Auto update
        </label>
      }
    >
      <div className="solver-subhead">Beamforming array</div>
      <div className="solver-array-grid">
        <span className="solver-array-label">TX rows × cols</span>
        <span className="solver-array-selects">
          {arraySelect("TX rows", bfTxRows, (v) => setBeamArray({ bfTxRows: v }))}
          <span className="solver-times">×</span>
          {arraySelect("TX cols", bfTxCols, (v) => setBeamArray({ bfTxCols: v }))}
        </span>
        <span className="solver-array-label">RX rows × cols</span>
        <span className="solver-array-selects">
          {arraySelect("RX rows", bfRxRows, (v) => setBeamArray({ bfRxRows: v }))}
          <span className="solver-times">×</span>
          {arraySelect("RX cols", bfRxCols, (v) => setBeamArray({ bfRxCols: v }))}
        </span>
      </div>
      <label className="solver-field">
        <span className="solver-field-label">Mode</span>
        <select
          value={bfMode}
          disabled={disabled}
          onChange={(e) => setBeamforming({ bfMode: e.target.value as BeamformingMode })}
        >
          <option value="codebook_sweep">codebook sweep</option>
          <option value="tx_mrt">TX-MRT</option>
          <option value="svd">SVD</option>
        </select>
      </label>
      {bfMode === "codebook_sweep" && (
        <div className="solver-sweep-grid">
          <NumField
            label="Sweep start"
            unit="°"
            step={5}
            value={bfSweepStartDeg}
            disabled={disabled}
            onChange={(v) => setBeamforming({ bfSweepStartDeg: v })}
          />
          <NumField
            label="Sweep stop"
            unit="°"
            step={5}
            value={bfSweepStopDeg}
            disabled={disabled}
            onChange={(v) => setBeamforming({ bfSweepStopDeg: v })}
          />
          <NumField
            label="Sweep step"
            unit="°"
            step={1}
            min={0.5}
            value={bfSweepStepDeg}
            disabled={disabled}
            onChange={(v) => setBeamforming({ bfSweepStepDeg: v })}
            clamp={(v) => Math.max(0.5, v)}
          />
        </div>
      )}
      <div className="panel-actions">
        <button
          disabled={!projectId || disabled}
          onClick={() => void runBeamforming()}
          title="MIMO beamforming gain (codebook sweep, TX-MRT, or both-ends SVD) over the first TX→RX link"
        >
          Beamforming
        </button>
      </div>
    </Section>
  );
}

/** Live sync and "Attach viewport to AI": a collapsed section of their own
 *  (were a sub-heading inside Global). The header shows the LIVE badge while
 *  Live sync polls, so the background refresh stays visible when closed. */
function LiveAiSection() {
  const projectId = useAppStore((s) => s.projectId);
  const liveMode = useAppStore((s) => s.liveMode);
  const setLiveMode = useAppStore((s) => s.setLiveMode);
  const sendScreenshot = useAppStore((s) => s.sendScreenshot);
  const setSendScreenshot = useAppStore((s) => s.setSendScreenshot);
  return (
    <Section
      title="Live & AI"
      defaultOpen={false}
      // Only while collapsed: the open body shows LIVE next to Live sync.
      collapsedActions={liveMode ? <span className="live-badge">LIVE</span> : undefined}
    >
      <label className="solver-check">
        <input
          type="checkbox"
          checked={liveMode}
          disabled={!projectId}
          onChange={(e) => setLiveMode(e.target.checked)}
        />
        Live sync
        {liveMode && <span className="live-badge">LIVE</span>}
      </label>
      <p className="hint" style={{ margin: "0 0 4px" }}>
        Polls the scene every 2&nbsp;s and refreshes device/actor positions in the viewer.
      </p>
      <label className="solver-check">
        <input
          type="checkbox"
          checked={sendScreenshot}
          onChange={(e) => setSendScreenshot(e.target.checked)}
        />
        Attach viewport to AI
      </label>
    </Section>
  );
}

function PathsSection() {
  const config = useAppStore((s) => s.pathsConfig);
  const patch = useAppStore((s) => s.setPathsConfig);
  const simulatePaths = useAppStore((s) => s.simulatePaths);
  const removePaths = useAppStore((s) => s.removePaths);
  const autoPaths = useAppStore((s) => s.autoPaths);
  const setAuto = useAppStore((s) => s.setAuto);
  const busy = useAppStore((s) => s.busy);
  const projectId = useAppStore((s) => s.projectId);
  const disabled = busy !== null;

  return (
    <Section
      title="Paths"
      actions={
        <label className="solver-auto">
          <input
            type="checkbox"
            checked={autoPaths}
            disabled={disabled}
            onChange={(e) => setAuto("paths", e.target.checked)}
          />
          Auto update
        </label>
      }
    >
      <div className="panel-actions">
        <button className="primary" disabled={!projectId || disabled} onClick={() => void simulatePaths()}>
          {SIMULATE_PATHS_LABEL}
        </button>
        <button disabled={disabled} onClick={() => removePaths()} title="Clear the ray overlay">
          Remove
        </button>
      </div>
      <AccuracyPresets config={config} patch={patch} disabled={disabled} />
      <Advanced group="solver:paths" part={1}>
        <DepthSliders config={config} patch={patch} disabled={disabled} />
      </Advanced>
      <Advanced group="solver:paths" part={2}>
        {/* PathSolver only: RadioMapSolver has no per-source path cap. */}
        <NumField
          label="Candidate paths / source"
          title="Solver search budget (max_num_paths_per_src): candidate paths traced per source (per transmitter; per antenna element with Synthetic array off) before they are validated. Bounds solver memory and time; too low can miss valid paths."
          step={1}
          min={1}
          value={config.max_num_paths_per_src}
          disabled={disabled}
          onChange={(v) => patch({ max_num_paths_per_src: v })}
          clamp={(v) => Math.max(1, Math.round(v))}
        />
        {/* Optional: empty = keep every completed path (the key is not sent). */}
        <label
          className="solver-field"
          title="Returned-path limit (max_returned_paths_per_tx): keep only the strongest N completed paths per transmitter, across all its receivers, in the result and the ray view. Empty = keep all."
        >
          <span className="solver-field-label">Keep paths / TX</span>
          <span className="solver-field-input">
            <input
              type="number"
              min={1}
              step={1}
              value={config.max_returned_paths_per_tx ?? ""}
              placeholder="all"
              disabled={disabled}
              onChange={(e) => {
                if (e.target.value === "") {
                  patch({ max_returned_paths_per_tx: null });
                  return;
                }
                const v = Math.round(Number(e.target.value));
                if (Number.isFinite(v) && v >= 1) patch({ max_returned_paths_per_tx: v });
              }}
            />
          </span>
        </label>
        <Check
          label="Synthetic array"
          checked={config.synthetic_array}
          disabled={disabled}
          onChange={(v) => patch({ synthetic_array: v })}
        />
        {/* PathSolver(deterministic=True): bit-identical paths across runs (#32(a)). */}
        <Check
          label="Deterministic"
          checked={config.deterministic ?? false}
          disabled={disabled}
          onChange={(v) => patch({ deterministic: v })}
        />
        <div className="solver-subhead">Mechanisms</div>
        <Mechanisms config={config} patch={patch} disabled={disabled} />
      </Advanced>
      <AdvancedLine group="solver:paths" />
    </Section>
  );
}

function RadioMapSection() {
  const config = useAppStore((s) => s.radioMapConfig);
  const patch = useAppStore((s) => s.setRadioMapConfig);
  const simulateRadioMap = useAppStore((s) => s.simulateRadioMap);
  const removeRadioMap = useAppStore((s) => s.removeRadioMap);
  const autoRadioMap = useAppStore((s) => s.autoRadioMap);
  const setAuto = useAppStore((s) => s.setAuto);
  const radioMapIntervalSec = useAppStore((s) => s.radioMapIntervalSec);
  const setRadioMapInterval = useAppStore((s) => s.setRadioMapInterval);
  const busy = useAppStore((s) => s.busy);
  const projectId = useAppStore((s) => s.projectId);
  const disabled = busy !== null;

  const patchGrid = (p: Partial<SimulationConfig["radio_map"]>) =>
    patch({ radio_map: { ...config.radio_map, ...p } });

  return (
    <Section
      title="Radio map"
      // Starts collapsed (UX audit 4.2): Results opens on Global + Paths.
      // The header keeps Auto update, "every" and the stale chip visible.
      defaultOpen={false}
      actions={
        <>
          <EpochStaleChip kind="radio_map" />
          <label className="solver-auto" title="Recompute whenever the scene/assignment changes (live)">
            <input
              type="checkbox"
              checked={autoRadioMap}
              disabled={disabled}
              onChange={(e) => setAuto("radioMap", e.target.checked)}
            />
            Auto update
          </label>
          <Advanced group="solver:radiomap" part={1}>
            <label
              className="solver-auto"
              title="Also re-solve on a fixed period — for dynamic environments fed by live sensing (/live/state), where positions change without a scene edit"
            >
              every
              <select
                value={radioMapIntervalSec ?? 0}
                onChange={(e) => setRadioMapInterval(Number(e.target.value) || null)}
              >
                <option value={0}>—</option>
                <option value={10}>10 s</option>
                <option value={30}>30 s</option>
                <option value={60}>1 min</option>
                <option value={300}>5 min</option>
              </select>
            </label>
          </Advanced>
        </>
      }
    >
      <div className="panel-actions">
        <button
          className="primary"
          disabled={!projectId || disabled}
          onClick={() => void simulateRadioMap()}
        >
          {SIMULATE_RADIO_MAP_LABEL}
        </button>
        <button disabled={disabled} onClick={() => removeRadioMap()} title="Clear the radio-map overlay">
          Remove
        </button>
      </div>
      <NumField
        label="Cell size"
        unit="m"
        step={0.5}
        min={0}
        value={config.radio_map.cell_size_m}
        disabled={disabled}
        onChange={(v) => patchGrid({ cell_size_m: v })}
      />
      <NumField
        label="Height"
        unit="m"
        step={0.5}
        value={config.radio_map.height_m}
        disabled={disabled}
        onChange={(v) => patchGrid({ height_m: v })}
      />
      <label className="solver-field">
        <span className="solver-field-label">Metric</span>
        <select
          value={config.radio_map.metric}
          disabled={disabled}
          onChange={(e) =>
            patchGrid({ metric: e.target.value as SimulationConfig["radio_map"]["metric"] })
          }
        >
          <option value="path_gain_db">Path gain (dB)</option>
          <option value="rss_dbm">RSS (dBm)</option>
          <option value="sinr_db">SINR (multi-TX)</option>
        </select>
      </label>
      <AccuracyPresets config={config} patch={patch} disabled={disabled} />
      <Advanced group="solver:radiomap" part={2}>
        <DepthSliders config={config} patch={patch} disabled={disabled} />
      </Advanced>
      <Advanced group="solver:radiomap" part={3}>
        <div className="solver-subhead">Mechanisms</div>
        <Mechanisms config={config} patch={patch} disabled={disabled} />
      </Advanced>
      <AdvancedLine group="solver:radiomap" />
    </Section>
  );
}

export default function SolverControls() {
  const saveProjectDefault = useAppStore((s) => s.saveProjectDefault);
  const busy = useAppStore((s) => s.busy);
  const projectId = useAppStore((s) => s.projectId);
  const activeId = useAppStore((s) => s.pathsConfig.id);
  const storedConfigs = useAppStore((s) => s.scene?.simulation_configs);
  // Same target saveProjectDefault picks: the stored config the live config
  // was loaded from. Only a non-first one changes the label.
  const target = storedConfigs?.findIndex((c) => c.id === activeId) ?? -1;
  const targetConfig = target > 0 ? storedConfigs?.[target] : undefined;
  const targetLabel = targetConfig ? targetConfig.name || targetConfig.id : null;

  // Tab gates (blueprint stage 3): each section shows on the tabs whose
  // solves it configures; All shows the v0.1.19 card. A gate only hides, so
  // section state and every config value stay as they are (P2, P3).
  return (
    <TabGate tabs={SOLVE_TABS}>
      <div className="panel solver-controls">
        <h3 className="panel-title">Simulation</h3>
        <HiddenKnobChip />
        <TabGate tabs={SOLVE_TABS}>
          <GlobalSection />
        </TabGate>
        <TabGate tabs={["links"]}>
          <PathsSection />
        </TabGate>
        <TabGate tabs={["coverage"]}>
          <RadioMapSection />
        </TabGate>
        <TabGate tabs={["links"]}>
          <BeamformingSection />
        </TabGate>
        <TabGate tabs={["links"]}>
          <Advanced group="solver:live" part={1}>
            <LiveAiSection />
          </Advanced>
          <AdvancedLine group="solver:live" />
        </TabGate>
        {/* Saves pathsConfig only, so it belongs to Links. */}
        <TabGate tabs={["links"]}>
          <div className="panel-actions">
            <button
              disabled={!projectId || busy !== null}
              onClick={() => void saveProjectDefault()}
              title={
                targetLabel
                  ? `Write the Paths config into the scene's stored config "${targetLabel}" (${activeId}) and save`
                  : "Write the Paths config into the scene's default simulation config and save"
              }
            >
              {targetLabel ? `Save to stored config "${targetLabel}"` : "Save as project default"}
            </button>
          </div>
        </TabGate>
      </div>
    </TabGate>
  );
}
