import { useMemo, useState } from "react";
import { useAppStore } from "../../store/appStore";
import { api, ApiError } from "../../api/client";
import { Collapsible, NumericInput } from "../common";
import { LineChart } from "../../charts";
import { meshRadioMapRange } from "../MeshRadioMapOverlay";
import type { RadioMapResultSet, RadioMapSweepResult } from "../../types/api";
import { StaleChip, formatCreatedAt } from "./shared";
import { clampNum } from "../../utils/clampNum";
import {
  jet,
  diverging,
  radioMapStats,
  gridRange,
  HeatmapCanvas,
  downloadRadioMapPng,
} from "./radioMapCanvas";

// ------------------------------------------------------- mesh radio map

/** "Mesh radio map" section: run over the current selection, toggle the
 *  overlay, and show a jet legend with the metric range + tx/backend line. */
export function MeshRadioMapSection() {
  const meshRadioMap = useAppStore((s) => s.meshRadioMap);
  const simulateMeshRadioMap = useAppStore((s) => s.simulateMeshRadioMap);
  const removeMeshRadioMap = useAppStore((s) => s.removeMeshRadioMap);
  const showMeshRadioMap = useAppStore((s) => s.showMeshRadioMap);
  const toggleOverlay = useAppStore((s) => s.toggleOverlay);
  const selection = useAppStore((s) => s.selection);
  const projectId = useAppStore((s) => s.projectId);
  const busy = useAppStore((s) => s.busy);
  const disabled = !projectId || busy !== null;
  const noSelection = selection.length === 0;

  // Per-surface triangle cap sent as max_triangles (default 2000). Larger
  // budgets paint denser but cost more; the backend subsamples with a uniform
  // stride to stay under it.
  const [maxTriangles, setMaxTriangles] = useState(2000);

  const range = meshRadioMap ? meshRadioMapRange(meshRadioMap) : null;
  const unit = meshRadioMap?.metric === "rss_dbm" ? "dBm" : "dB";
  const totalTris = meshRadioMap
    ? meshRadioMap.surfaces.reduce((n, s) => n + s.triangle_count, 0)
    : 0;

  return (
    <Collapsible title="Mesh radio map">
      <p className="hint">
        Samples the RF metric on the triangles of the selected surface prims and
        drapes it on the geometry (distinct from the flat radio-map plane).
      </p>
      <label className="solver-field">
        <span className="solver-field-label">Triangle budget</span>
        <span className="solver-field-input">
          <NumericInput
            min={1}
            max={20000}
            step={100}
            value={maxTriangles}
            disabled={disabled}
            onChange={setMaxTriangles}
            clamp={(v) => Math.round(clampNum(v, 1, 20000, 2000))}
          />
        </span>
      </label>
      <p className="hint">
        Large meshes are subsampled; raise the budget for denser paint.
      </p>
      <div className="panel-actions">
        <button
          className="primary"
          disabled={disabled || noSelection}
          title={
            noSelection
              ? "Select one or more surface prims first (in Visual/RF mode)"
              : `Run over ${selection.length} selected prim(s)`
          }
          onClick={() => void simulateMeshRadioMap(maxTriangles)}
        >
          Run mesh radio map
        </button>
        {meshRadioMap && meshRadioMap.surfaces.length > 0 && (
          <button
            disabled={disabled}
            title="Discard the mesh radio map result"
            onClick={removeMeshRadioMap}
          >
            Clear
          </button>
        )}
      </div>
      {noSelection && (
        <p className="hint">No surfaces selected — the run button is disabled.</p>
      )}
      {meshRadioMap && meshRadioMap.surfaces.length > 0 && (
        <>
          <div className="overlay-toggles">
            <span className="overlay-toggles-label">Show:</span>
            <label>
              <input
                type="checkbox"
                checked={showMeshRadioMap}
                onChange={() => toggleOverlay("meshRadioMap")}
              />{" "}
              Mesh map
            </label>
          </div>
          <div className="results-meta">
            <StaleChip kind="mesh_radio_map" /> · tx{" "}
            <span className="mono">{meshRadioMap.tx_id}</span> · backend{" "}
            <span className="mono">{meshRadioMap.backend}</span> ·{" "}
            {meshRadioMap.surfaces.length} surface(s) · {totalTris} triangle(s)
          </div>
          {range && (
            <div className="results-meta">
              {meshRadioMap.metric === "rss_dbm" ? "RSS" : "Path gain"} range{" "}
              <span className="mono">
                {range[0].toFixed(1)} … {range[1].toFixed(1)} {unit}
              </span>{" "}
              (jet: low → high)
            </div>
          )}
          {meshRadioMap.warnings.length > 0 && (
            <div className="ai-note">
              {meshRadioMap.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}
        </>
      )}
    </Collapsible>
  );
}

// ------------------------------------------------- A/B radio-map compare

/** Pick two stored radio_map runs and render A, B, and the per-cell B−A delta
 *  as small heatmaps, with coverage/mean summary + a config-provenance chip.
 *  Also exports the currently-loaded radio map (store `radioMap`) as a PNG. */
export function RadioMapCompareSection() {
  const scene = useAppStore((s) => s.scene);
  const projectId = useAppStore((s) => s.projectId);
  const radioMap = useAppStore((s) => s.radioMap);
  const notifyError = useAppStore((s) => s.notifyError);

  const radioRefs = useMemo(() => {
    const refs = (scene?.result_sets ?? []).filter((r) => r.kind === "radio_map");
    return [...refs].sort(
      (a, b) => (Date.parse(b.created_at ?? "") || 0) - (Date.parse(a.created_at ?? "") || 0),
    );
  }, [scene]);

  const [aId, setAId] = useState("");
  const [bId, setBId] = useState("");
  const [gridA, setGridA] = useState<RadioMapResultSet | null>(null);
  const [gridB, setGridB] = useState<RadioMapResultSet | null>(null);
  const [threshold, setThreshold] = useState("-90");
  const [loading, setLoading] = useState(false);

  const thresholdVal = threshold.trim() === "" ? null : Number(threshold);

  const compare = async () => {
    if (!projectId || !aId || !bId) return;
    setLoading(true);
    try {
      const [ra, rb] = await Promise.all([
        api.getRadioMap(projectId, aId),
        api.getRadioMap(projectId, bId),
      ]);
      setGridA(ra);
      setGridB(rb);
    } catch (err) {
      notifyError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const dimsMatch =
    gridA !== null &&
    gridB !== null &&
    gridA.grid.nx === gridB.grid.nx &&
    gridA.grid.ny === gridB.grid.ny;

  // Shared jet scale so A and B are directly comparable; symmetric diverging
  // scale for the delta.
  const shared = useMemo(() => {
    if (!gridA || !gridB) return null;
    const [aMin, aMax] = gridRange(gridA);
    const [bMin, bMax] = gridRange(gridB);
    return { min: Math.min(aMin, bMin), max: Math.max(aMax, bMax) };
  }, [gridA, gridB]);

  const delta = useMemo(() => {
    if (!gridA || !gridB || !dimsMatch) return null;
    const nx = gridA.grid.nx;
    const ny = gridA.grid.ny;
    const cells: (number | null)[][] = [];
    let m = 0;
    for (let iy = 0; iy < ny; iy++) {
      const rowA = gridA.values[iy] ?? [];
      const rowB = gridB.values[iy] ?? [];
      const out: (number | null)[] = [];
      for (let ix = 0; ix < nx; ix++) {
        const a = rowA[ix];
        const b = rowB[ix];
        if (a === null || a === undefined || b === null || b === undefined) {
          out.push(null);
        } else {
          const d = b - a;
          out.push(d);
          m = Math.max(m, Math.abs(d));
        }
      }
      cells.push(out);
    }
    return { cells, nx, ny, m: m > 0 ? m : 1 };
  }, [gridA, gridB, dimsMatch]);

  const statA = gridA ? radioMapStats(gridA, thresholdVal) : null;
  const statB = gridB ? radioMapStats(gridB, thresholdVal) : null;
  const configSame =
    gridA && gridB ? gridA.simulation_config_id === gridB.simulation_config_id : null;

  const pct = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(1)}%`);
  const dbm = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)} dBm`);

  return (
    <Collapsible title="A/B radio-map compare">
      <p className="hint">
        Pick two stored radio-map runs and diff them cell-by-cell. Delta is B−A
        (diverging blue → white → red); A and B share one jet scale.
      </p>
      {radioMap && (
        <div className="panel-actions">
          <button
            title="Export the currently-loaded radio map as a jet heatmap PNG"
            onClick={() => downloadRadioMapPng(radioMap)}
          >
            Download current map PNG
          </button>
        </div>
      )}
      {radioRefs.length < 2 ? (
        <p className="hint">Need at least two stored radio-map runs to compare.</p>
      ) : (
        <>
          <label className="solver-field">
            <span className="solver-field-label">Run A</span>
            <select value={aId} disabled={loading} onChange={(e) => setAId(e.target.value)}>
              <option value="">— pick a run —</option>
              {radioRefs.map((r) => (
                <option key={r.result_id} value={r.result_id}>
                  {r.label ?? r.result_id} · {formatCreatedAt(r.created_at)}
                </option>
              ))}
            </select>
          </label>
          <label className="solver-field">
            <span className="solver-field-label">Run B</span>
            <select value={bId} disabled={loading} onChange={(e) => setBId(e.target.value)}>
              <option value="">— pick a run —</option>
              {radioRefs.map((r) => (
                <option key={r.result_id} value={r.result_id}>
                  {r.label ?? r.result_id} · {formatCreatedAt(r.created_at)}
                </option>
              ))}
            </select>
          </label>
          <label className="solver-field">
            <span className="solver-field-label">Coverage ≥</span>
            <span className="solver-field-input">
              <input
                type="number"
                step={1}
                value={threshold}
                disabled={loading}
                onChange={(e) => setThreshold(e.target.value)}
              />
              <span className="solver-unit">dBm</span>
            </span>
          </label>
          <div className="panel-actions">
            <button
              className="primary"
              disabled={loading || !aId || !bId || aId === bId}
              onClick={() => void compare()}
            >
              {loading ? "Loading…" : "Compare"}
            </button>
          </div>
        </>
      )}

      {gridA && gridB && !dimsMatch && (
        <p className="hint">
          Grids differ in size ({gridA.grid.nx}×{gridA.grid.ny} vs {gridB.grid.nx}×
          {gridB.grid.ny}); cannot diff cell-by-cell.
        </p>
      )}

      {gridA && gridB && dimsMatch && shared && delta && (
        <>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 8 }}>
            <div>
              <div className="hint">A</div>
              <HeatmapCanvas
                values={gridA.values}
                nx={gridA.grid.nx}
                ny={gridA.grid.ny}
                min={shared.min}
                max={shared.max}
                colorFn={jet}
                title={
                  radioRefs.find((r) => r.result_id === gridA.result_id)?.label ??
                  gridA.result_id
                }
              />
            </div>
            <div>
              <div className="hint">B</div>
              <HeatmapCanvas
                values={gridB.values}
                nx={gridB.grid.nx}
                ny={gridB.grid.ny}
                min={shared.min}
                max={shared.max}
                colorFn={jet}
                title={
                  radioRefs.find((r) => r.result_id === gridB.result_id)?.label ??
                  gridB.result_id
                }
              />
            </div>
            <div>
              <div className="hint">Δ B−A (±{delta.m.toFixed(1)} dB)</div>
              <HeatmapCanvas
                values={delta.cells}
                nx={delta.nx}
                ny={delta.ny}
                min={-delta.m}
                max={delta.m}
                colorFn={diverging}
                title="B − A (dB)"
              />
            </div>
          </div>
          <div className="results-meta">
            A: coverage <span className="mono">{pct(statA?.coverage ?? null)}</span> · mean{" "}
            <span className="mono">{dbm(statA?.mean ?? null)}</span> · B: coverage{" "}
            <span className="mono">{pct(statB?.coverage ?? null)}</span> · mean{" "}
            <span className="mono">{dbm(statB?.mean ?? null)}</span>
          </div>
          <div className="results-meta">
            <span
              className="chip"
              title="Both runs used the same simulation config id"
              style={configSame ? { borderColor: "#66bb6a", color: "#66bb6a" } : {}}
            >
              {configSame ? "config identical" : "config differs"}
            </span>
          </div>
        </>
      )}
    </Collapsible>
  );
}

// ----------------------------------------------- radio-map altitude sweep

/** Solve a planar radio map at several altitudes in one call, then chart
 *  coverage-vs-altitude. The persisted per-height runs auto-appear in the run
 *  history (labeled "h=X m" server-side) after the scene refresh. */
export function AltitudeSweepSection() {
  const projectId = useAppStore((s) => s.projectId);
  const notify = useAppStore((s) => s.notify);
  const notifyError = useAppStore((s) => s.notifyError);
  const refetchScene = useAppStore((s) => s.refetchScene);
  const busy = useAppStore((s) => s.busy);

  const [heightsStr, setHeightsStr] = useState("30,60,90,120");
  const [thresholdStr, setThresholdStr] = useState("-90");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<RadioMapSweepResult | null>(null);

  const heights = useMemo(
    () =>
      heightsStr
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((v) => Number.isFinite(v)),
    [heightsStr],
  );
  const disabled = !projectId || busy !== null || running || heights.length === 0;

  const run = async () => {
    if (!projectId || heights.length === 0) return;
    setRunning(true);
    try {
      const threshold_db = thresholdStr.trim() === "" ? null : Number(thresholdStr);
      const res = await api.simulateRadioMapSweep(projectId, {
        heights_m: heights,
        threshold_db,
      });
      setResult(res);
      notify(`Altitude sweep: ${res.runs.length} run(s) at ${heights.join(", ")} m`);
      await refetchScene();
    } catch (err) {
      notifyError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  // Coverage-vs-altitude series (null threshold → no coverage, chart omitted).
  const coverageSeries = useMemo(() => {
    if (!result) return null;
    const pts = result.coverage.filter((c) => c.coverage !== null);
    if (pts.length === 0) return null;
    return [
      {
        label: "coverage %",
        x: pts.map((c) => c.height_m),
        y: pts.map((c) => (c.coverage === null ? null : c.coverage * 100)),
      },
    ];
  }, [result]);

  return (
    <Collapsible title="Radio-map altitude sweep">
      <p className="hint">
        One planar radio-map solve per altitude. Persisted runs appear in the run
        history labeled <span className="mono">h=X m</span>.
      </p>
      <label className="solver-field">
        <span className="solver-field-label">Heights</span>
        <span className="solver-field-input">
          <input
            type="text"
            value={heightsStr}
            disabled={running}
            placeholder="30,60,90,120"
            onChange={(e) => setHeightsStr(e.target.value)}
          />
          <span className="solver-unit">m</span>
        </span>
      </label>
      <label className="solver-field">
        <span className="solver-field-label">Coverage ≥</span>
        <span className="solver-field-input">
          <input
            type="number"
            step={1}
            value={thresholdStr}
            disabled={running}
            onChange={(e) => setThresholdStr(e.target.value)}
          />
          <span className="solver-unit">dBm</span>
        </span>
      </label>
      <div className="panel-actions">
        <button className="primary" disabled={disabled} onClick={() => void run()}>
          {running ? "Sweeping…" : "Run altitude sweep"}
        </button>
      </div>
      {result && (
        <>
          {coverageSeries ? (
            <LineChart
              title="Coverage vs altitude"
              name="coverage_vs_altitude"
              xLabel="Altitude (m)"
              yLabel="Coverage (%)"
              series={coverageSeries}
              width={420}
              height={220}
            />
          ) : (
            <p className="hint">No threshold set — coverage not computed. Run ids below.</p>
          )}
          <div className="table-scroll">
            <table className="results-table">
              <thead>
                <tr>
                  <th>height</th>
                  <th>result_id</th>
                </tr>
              </thead>
              <tbody>
                {result.runs.map((r) => (
                  <tr key={r.result_id}>
                    <td className="mono">{r.height_m} m</td>
                    <td className="mono">{r.result_id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Collapsible>
  );
}
