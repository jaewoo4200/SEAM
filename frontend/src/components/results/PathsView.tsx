import { useMemo } from "react";
import { useAppStore } from "../../store/appStore";
import { PATH_COLORS, SELECTED_PATH_COLOR, formatVec, materialById } from "../common";
import { exportCsv } from "../../charts";
import type { ColorBy } from "../../store/appStore";
import type { RayPath, RFMaterialLibrary } from "../../types/api";

const SELECTED_COLOR = SELECTED_PATH_COLOR;

export type SortKey = "path_id" | "path_type" | "power_dbm" | "delay_ns" | "interactions";

export function DelayPowerScatter({
  paths,
  selectedPathId,
  onSelect,
}: {
  paths: RayPath[];
  selectedPathId: string | null;
  onSelect: (pathId: string) => void;
}) {
  const W = 312;
  const H = 180;
  const L = 34; // left margin for power labels
  const B = 22; // bottom margin for delay labels

  const { dMin, dMax, pMin, pMax } = useMemo(() => {
    let dMin = Infinity, dMax = -Infinity, pMin = Infinity, pMax = -Infinity;
    for (const p of paths) {
      dMin = Math.min(dMin, p.delay_ns);
      dMax = Math.max(dMax, p.delay_ns);
      pMin = Math.min(pMin, p.power_dbm);
      pMax = Math.max(pMax, p.power_dbm);
    }
    if (!Number.isFinite(dMin)) {
      dMin = 0; dMax = 1; pMin = -100; pMax = 0;
    }
    if (dMax - dMin < 1e-9) dMax = dMin + 1;
    if (pMax - pMin < 1e-9) pMax = pMin + 1;
    return { dMin, dMax, pMin, pMax };
  }, [paths]);

  const x = (delay: number) => L + ((delay - dMin) / (dMax - dMin)) * (W - L - 10);
  const y = (power: number) => 8 + (1 - (power - pMin) / (pMax - pMin)) * (H - B - 16);

  return (
    <div className="scatter-wrap">
      <h4>Delay vs power</h4>
      <svg width={W} height={H}>
        <line className="scatter-axis" x1={L} y1={H - B} x2={W - 4} y2={H - B} />
        <line className="scatter-axis" x1={L} y1={4} x2={L} y2={H - B} />
        <text className="scatter-label" x={L} y={H - 8}>
          {dMin.toFixed(1)} ns
        </text>
        <text className="scatter-label" x={W - 8} y={H - 8} textAnchor="end">
          {dMax.toFixed(1)} ns
        </text>
        <text className="scatter-label" x={L - 4} y={14} textAnchor="end">
          {pMax.toFixed(0)}
        </text>
        <text className="scatter-label" x={L - 4} y={H - B} textAnchor="end">
          {pMin.toFixed(0)}
        </text>
        <text className="scatter-label" x={L - 4} y={(H - B) / 2} textAnchor="end">
          dBm
        </text>
        {paths.map((p) => {
          const selected = p.path_id === selectedPathId;
          return (
            <circle
              key={p.path_id}
              cx={x(p.delay_ns)}
              cy={y(p.power_dbm)}
              r={selected ? 6 : 3.5}
              fill={selected ? SELECTED_COLOR : PATH_COLORS[p.path_type]}
              stroke={selected ? "#ffffff" : "none"}
              onClick={() => onSelect(p.path_id)}
            >
              <title>
                {p.path_id}: {p.delay_ns.toFixed(1)} ns, {p.power_dbm.toFixed(1)} dBm
              </title>
            </circle>
          );
        })}
      </svg>
    </div>
  );
}

export function PathDetail({ path }: { path: RayPath }) {
  const selectPrim = useAppStore((s) => s.selectPrim);
  // Em-dash when an angle pair is unavailable (backend could not report it).
  const deg = (v: number | null | undefined) =>
    v === null || v === undefined ? "—" : `${v.toFixed(1)}°`;
  const aod = path.aod_deg;
  const aoa = path.aoa_deg;
  return (
    <div className="path-detail">
      <h4>
        {path.path_id} · <span style={{ color: PATH_COLORS[path.path_type] }}>{path.path_type}</span>
      </h4>
      <div className="results-meta">
        <span className="mono">{path.tx_id}</span> → <span className="mono">{path.rx_id}</span> ·{" "}
        {path.power_dbm.toFixed(1)} dBm
        {path.path_gain_db !== null && path.path_gain_db !== undefined && (
          <> · gain {path.path_gain_db.toFixed(1)} dB</>
        )}{" "}
        · {path.delay_ns.toFixed(1)} ns · phase {path.phase_rad.toFixed(2)} rad
      </div>
      <div className="results-meta">
        AoD az/el <span className="mono">{deg(aod?.[0])}</span> /{" "}
        <span className="mono">{deg(aod?.[1])}</span> · AoA az/el{" "}
        <span className="mono">{deg(aoa?.[0])}</span> / <span className="mono">{deg(aoa?.[1])}</span>
      </div>
      <h4>Vertices ({path.vertices.length})</h4>
      <ol>
        {path.vertices.map((v, i) => (
          <li key={i}>{formatVec(v)}</li>
        ))}
      </ol>
      {path.interactions.length > 0 && (
        <>
          <h4>Interactions</h4>
          {path.interactions.map((it, i) => (
            <div key={i} className="issue-row" style={{ cursor: it.prim_id ? "pointer" : "default" }}>
              <span className="issue-code">{it.type}</span>
              <span>
                {it.prim_id ? (
                  <span
                    className="issue-prim"
                    onClick={() => it.prim_id && selectPrim(it.prim_id)}
                    title="Select prim"
                  >
                    {it.prim_id}
                  </span>
                ) : (
                  <span style={{ color: "var(--muted)" }}>unmapped surface</span>
                )}
                {it.rf_material_id && <span className="mono"> · {it.rf_material_id}</span>}
                <span className="mono" style={{ color: "var(--muted)" }}>
                  {" "}
                  @ {formatVec(it.point)}
                </span>
              </span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------- viewer render controls

export function ViewerControls({ range }: { range: { min: number; max: number } }) {
  const strongestN = useAppStore((s) => s.strongestN);
  const setStrongestN = useAppStore((s) => s.setStrongestN);
  const minPowerDbm = useAppStore((s) => s.minPowerDbm);
  const setMinPowerDbm = useAppStore((s) => s.setMinPowerDbm);
  const colorBy = useAppStore((s) => s.colorBy);
  const setColorBy = useAppStore((s) => s.setColorBy);
  const lineWidthByPower = useAppStore((s) => s.lineWidthByPower);
  const setLineWidthByPower = useAppStore((s) => s.setLineWidthByPower);

  const minEnabled = minPowerDbm !== null;
  // Store sentinel 0 = unlimited ("All"). The slider (min 5) can't express it,
  // so an "All" checkbox toggles the sentinel and disables the slider; any
  // slider change re-enables it with a concrete value.
  const showAll = strongestN === 0;

  return (
    <div className="viewer-controls">
      <div className="strongest-n-row">
        <label className="solver-slider">
          <span className="solver-slider-head">
            <span>Strongest N</span>
            <span className="mono solver-slider-value">{showAll ? "all" : strongestN}</span>
          </span>
          <input
            type="range"
            min={5}
            max={200}
            step={5}
            value={showAll ? 5 : strongestN}
            disabled={showAll}
            onChange={(e) => setStrongestN(Number(e.target.value))}
          />
        </label>
        <label className="solver-check strongest-n-all">
          <input
            type="checkbox"
            checked={showAll}
            onChange={(e) => setStrongestN(e.target.checked ? 0 : 5)}
          />
          All
        </label>
      </div>

      <label className="solver-check">
        <input
          type="checkbox"
          checked={minEnabled}
          onChange={(e) =>
            setMinPowerDbm(e.target.checked ? Math.round(range.min) : null)
          }
        />
        Min power
        <input
          type="number"
          className="min-power-input"
          value={minEnabled ? minPowerDbm : ""}
          step={1}
          disabled={!minEnabled}
          onChange={(e) => {
            // Clearing the field must not snap to 0 dBm (which would hide rays).
            // Ignore empty input and keep the current threshold until a real
            // number is entered.
            const raw = e.target.value;
            if (raw === "") return;
            setMinPowerDbm(Number(raw));
          }}
        />
        <span className="solver-unit">dBm</span>
      </label>

      <label className="solver-field">
        <span className="solver-field-label">Color by</span>
        <select value={colorBy} onChange={(e) => setColorBy(e.target.value as ColorBy)}>
          <option value="type">type</option>
          <option value="power">power</option>
          <option value="depth">depth</option>
        </select>
      </label>

      <label className="solver-check">
        <input
          type="checkbox"
          checked={lineWidthByPower}
          onChange={(e) => setLineWidthByPower(e.target.checked)}
        />
        Line width by power
      </label>
    </div>
  );
}

// ------------------------------------------------- filtered-paths CSV export

/** Export the CURRENT filtered path set as CSV (same download helper as the
 *  paper charts). One row per path; interaction materials are joined. */
export function exportFilteredPathsCsv(paths: RayPath[]): void {
  const num = (v: number | null | undefined) =>
    v === null || v === undefined ? null : Math.round(v * 1000) / 1000;
  const rows = paths.map((p) => {
    const mats = [
      ...new Set(
        p.interactions.map((it) => it.rf_material_id).filter((m): m is string => m !== null),
      ),
    ].join(" ");
    return [
      p.path_id,
      p.tx_id,
      p.rx_id,
      p.path_type,
      num(p.power_dbm),
      num(p.path_gain_db),
      num(p.delay_ns),
      num(p.aod_deg?.[0] ?? null),
      num(p.aod_deg?.[1] ?? null),
      num(p.aoa_deg?.[0] ?? null),
      num(p.aoa_deg?.[1] ?? null),
      p.interactions.length,
      mats,
    ] as (string | number | null)[];
  });
  exportCsv(
    "filtered_paths",
    [
      "path_id",
      "tx",
      "rx",
      "type",
      "power_dbm",
      "path_gain_db",
      "delay_ns",
      "aod_az",
      "aod_el",
      "aoa_az",
      "aoa_el",
      "n_interactions",
      "interaction_materials",
    ],
    rows,
  );
}

// ----------------------------------------------- material-hit filter chips

/** Toggleable chips of the distinct interaction materials in the current
 *  result. Empty selection = all (mirrors the pathType "all" chip pattern). */
export function MaterialFilterChips({
  present,
  materialFilter,
  toggle,
  clearAll,
  library,
}: {
  present: string[];
  materialFilter: string[];
  toggle: (id: string) => void;
  clearAll: () => void;
  library: RFMaterialLibrary | null;
}) {
  if (present.length === 0) return null;
  const allActive = materialFilter.length === 0;
  return (
    <div className="chips">
      <span className="overlay-toggles-label">Materials:</span>
      <span
        className={"chip clickable" + (allActive ? " active" : "")}
        onClick={clearAll}
      >
        all
      </span>
      {present.map((id) => {
        const mat = materialById(library, id);
        const color = mat?.preview_color ?? "#3a4450";
        const on = materialFilter.includes(id);
        return (
          <span
            key={id}
            className={"chip clickable" + (on ? " active" : "")}
            style={on ? { borderColor: color, color } : {}}
            title={mat ? `${mat.display_name} (${id})` : id}
            onClick={() => toggle(id)}
          >
            <span className="dot" style={{ background: color }} /> {mat?.display_name ?? id}
          </span>
        );
      })}
    </div>
  );
}
