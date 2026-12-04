import { useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../../store/appStore";
import { api, ApiError } from "../../api/client";
import type { DatasetInfo, DatasetGenerateRequest, DatasetSampling, Vec3 } from "../../types/api";
import { formatBytes, formatCreatedAt } from "./shared";

// --------------------------------------------------------- ML dataset section

/** Per-row dataset delete: two-step (× → ✓?) inline confirm, auto-reverting
 *  after ~4s. Mirrors SceneTree's RowDeleteButton armed-confirm pattern. */
function DatasetDeleteButton({
  disabled,
  onConfirm,
}: {
  disabled: boolean;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disarm = () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    setArmed(false);
  };
  useEffect(() => disarm, []);
  return (
    <button
      className={"row-del" + (armed ? " armed" : "")}
      disabled={disabled}
      title={armed ? "Confirm delete dataset" : "Delete dataset"}
      onClick={() => {
        if (armed) {
          disarm();
          onConfirm();
        } else {
          setArmed(true);
          timer.current = setTimeout(() => setArmed(false), 4000);
        }
      }}
      onBlur={disarm}
    >
      {armed ? "✓?" : "×"}
    </button>
  );
}

export function MlDatasetSection() {
  const projectId = useAppStore((s) => s.projectId);
  const deleteDataset = useAppStore((s) => s.deleteDataset);
  // READ-ONLY: passed as the solver config for dataset generation.
  const pathsConfig = useAppStore((s) => s.pathsConfig);
  const sceneBounds = useAppStore((s) => s.sceneBounds);
  const scene = useAppStore((s) => s.scene);
  const requestPick = useAppStore((s) => s.requestPick);
  const pickLabel = useAppStore((s) => s.pick?.label ?? null);

  const [name, setName] = useState("dataset");
  const [mode, setMode] = useState<DatasetSampling["mode"]>("random");
  const [numSamples, setNumSamples] = useState(256);
  const [cfrPoints, setCfrPoints] = useState(128);
  const [heightM, setHeightM] = useState(1.5);
  // Region min/max XY for random/grid. Seeded from the real scene bounds when
  // they arrive (audit blocker: the old ±50 m constants sampled outside every
  // indoor scene, producing all-zero datasets).
  const [regionMinX, setRegionMinX] = useState(-50);
  const [regionMinY, setRegionMinY] = useState(-50);
  const [regionMaxX, setRegionMaxX] = useState(50);
  const [regionMaxY, setRegionMaxY] = useState(50);
  const [gridSpacing, setGridSpacing] = useState(2);
  // trajectory start/end XYZ.
  const [start, setStart] = useState<Vec3>([-50, 0, 1.5]);
  const [end, setEnd] = useState<Vec3>([50, 0, 1.5]);
  const [seed, setSeed] = useState(0);
  const [includePaths, setIncludePaths] = useState(false);
  const [followTerrain, setFollowTerrain] = useState(false);
  // Sample along a scene actor's authored trajectory (its own dt/speed). When
  // set it overrides the region / start-end below (precedence: actor > region).
  const [actorId, setActorId] = useState("");
  // Finite-difference step behind the velocity/doppler labels the backend adds.
  const [dtS, setDtS] = useState(0.1);
  const actorsWithTrajectory = useMemo(
    () => (scene?.actors ?? []).filter((a) => a.trajectory !== null),
    [scene],
  );

  const touched = useRef(false);
  const fitToScene = () => {
    const b = useAppStore.getState().sceneBounds;
    if (!b) return;
    // Nudge 0.3 m inside the AABB so wall-hugging samples don't start embedded
    // in the boundary geometry.
    const pad = Math.min(0.3, (b.max[0] - b.min[0]) / 10, (b.max[1] - b.min[1]) / 10);
    const r2 = (v: number) => Math.round(v * 100) / 100;
    setRegionMinX(r2(b.min[0] + pad));
    setRegionMinY(r2(b.min[1] + pad));
    setRegionMaxX(r2(b.max[0] - pad));
    setRegionMaxY(r2(b.max[1] - pad));
    // UE height: 1.5 m if it fits inside the scene's Z range, else mid-height.
    const h = b.min[2] + 1.5 < b.max[2] ? 1.5 : Math.max(0.1, (b.max[2] - b.min[2]) / 2);
    setHeightM(r2(h));
    // Grid spacing scales with the region: a fixed 2 m grid in a 6 m room
    // yields ~9 points; ~20 cells across the larger side is a useful sweep.
    const ext = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]);
    setGridSpacing(r2(Math.min(5, Math.max(0.25, ext / 20))));
    // Trajectory default: diagonal across the region at UE height.
    setStart([r2(b.min[0] + pad), r2(b.min[1] + pad), r2(h)]);
    setEnd([r2(b.max[0] - pad), r2(b.max[1] - pad), r2(h)]);
  };
  // Bounds arrive async after project open; seed once unless the user
  // already edited the coordinates.
  useEffect(() => {
    if (sceneBounds && !touched.current) fitToScene();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneBounds]);

  const pickRegion = () => {
    requestPick({
      label: "Dataset region (two corners)",
      count: 2,
      target: "surface",
      heightOffset: 0,
      onComplete: ([a, b]) => {
        touched.current = true;
        setRegionMinX(Math.min(a[0], b[0]));
        setRegionMaxX(Math.max(a[0], b[0]));
        setRegionMinY(Math.min(a[1], b[1]));
        setRegionMaxY(Math.max(a[1], b[1]));
      },
    });
  };
  const pickPath = () => {
    requestPick({
      label: "Dataset path start → end",
      count: 2,
      target: "surface",
      heightOffset: heightM,
      onComplete: (pts) => {
        touched.current = true;
        setStart(pts[0]);
        setEnd(pts[1]);
      },
    });
  };

  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [genWarnings, setGenWarnings] = useState<string[]>([]);
  const [listError, setListError] = useState<string | null>(null);

  // Fetch existing datasets on mount / project change.
  useEffect(() => {
    if (!projectId) {
      setDatasets([]);
      return;
    }
    let cancelled = false;
    setListError(null);
    api
      .listDatasets(projectId)
      .then((res) => {
        if (!cancelled) setDatasets(res.datasets);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setListError(err instanceof ApiError ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const numField = (
    label: string,
    value: number,
    onChange: (v: number) => void,
    opts: { min?: number; max?: number; step?: number; unit?: string } = {},
  ) => (
    <label className="solver-field">
      <span className="solver-field-label">{label}</span>
      <span className="solver-field-input">
        <input
          type="number"
          min={opts.min}
          max={opts.max}
          step={opts.step ?? 1}
          value={value}
          disabled={generating}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        {opts.unit && <span className="solver-unit">{opts.unit}</span>}
      </span>
    </label>
  );

  const vecField = (label: string, v: Vec3, onChange: (v: Vec3) => void) => (
    <label className="solver-field">
      <span className="solver-field-label">{label}</span>
      <span className="traj-vec">
        {[0, 1, 2].map((i) => (
          <input
            key={i}
            type="number"
            step={1}
            value={v[i]}
            disabled={generating}
            onChange={(e) => {
              const next: Vec3 = [...v];
              next[i] = Number(e.target.value);
              onChange(next);
            }}
          />
        ))}
      </span>
    </label>
  );

  const onGenerate = async () => {
    if (!projectId) return;
    setGenerating(true);
    setGenError(null);
    setGenWarnings([]);
    const sampling: DatasetSampling = {
      mode,
      height_m: heightM,
      num_samples: numSamples,
      grid_spacing_m: gridSpacing,
      seed,
      follow_terrain: followTerrain,
      dt_s: dtS,
    };
    if (actorId) {
      // Actor flight path wins (precedence: waypoints > actor_id > start/end);
      // leave region/start-end unset so the backend samples the actor's route.
      sampling.actor_id = actorId;
    } else if (mode === "random" || mode === "grid") {
      sampling.region_min = [regionMinX, regionMinY, 0];
      sampling.region_max = [regionMaxX, regionMaxY, heightM + 1];
    } else {
      sampling.start_m = start;
      sampling.end_m = end;
    }
    const req: DatasetGenerateRequest = {
      name,
      config: pathsConfig,
      sampling,
      num_cfr_points: cfrPoints,
      include_paths: includePaths,
    };
    try {
      const info = await api.generateDataset(projectId, req);
      setDatasets((prev) => [info, ...prev]);
      setGenWarnings(info.warnings);
    } catch (err: unknown) {
      setGenError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  };

  const regionMode = mode === "random" || mode === "grid";

  return (
    <div className="traj-section">
      <label className="solver-field">
        <span className="solver-field-label">Name</span>
        <span className="solver-field-input">
          <input
            type="text"
            value={name}
            disabled={generating}
            onChange={(e) => setName(e.target.value)}
          />
        </span>
      </label>
      <label className="solver-field">
        <span className="solver-field-label">Sampling mode</span>
        <select
          value={mode}
          disabled={generating}
          onChange={(e) => setMode(e.target.value as DatasetSampling["mode"])}
        >
          <option value="random">random</option>
          <option value="grid">grid</option>
          <option value="trajectory">trajectory</option>
        </select>
      </label>
      <label className="solver-field">
        <span className="solver-field-label">Actor flight path</span>
        <select
          value={actorId}
          disabled={generating}
          title="Sample along a scene actor's authored trajectory (overrides region / start-end)"
          onChange={(e) => setActorId(e.target.value)}
        >
          <option value="">— none —</option>
          {actorsWithTrajectory.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name || a.id}
            </option>
          ))}
        </select>
      </label>
      {actorsWithTrajectory.length === 0 && (
        <p className="hint">No actors with a trajectory — assign one in Visual mode to enable flight-path sampling.</p>
      )}
      {numField("dt", dtS, (v) => setDtS(v), { min: 0.001, step: 0.05, unit: "s" })}
      <p className="hint">
        Sampling precedence: waypoints &gt; actor flight path &gt; start/end (or region).
        dt is the finite-difference step behind the velocity / Doppler labels.
        {actorId && " Actor flight path is active — the region / start-end below are ignored."}
      </p>
      {numField("Num samples", numSamples, (v) => setNumSamples(v), { min: 1, max: 20000 })}
      {numField("CFR points", cfrPoints, (v) => setCfrPoints(v), { min: 2, max: 4096 })}
      {numField("Height", heightM, (v) => setHeightM(v), { step: 0.1, unit: "m" })}

      {regionMode && (
        <>
          <div className="panel-actions">
            <button
              className={pickLabel === "Dataset region (two corners)" ? "picking" : ""}
              disabled={generating}
              title="Click two opposite corners of the UE sampling region in the 3D view (Esc cancels)"
              onClick={pickRegion}
            >
              {pickLabel === "Dataset region (two corners)"
                ? "Click 2 corners… (Esc)"
                : "⌖ Pick region in viewport"}
            </button>
            <button
              disabled={generating || !sceneBounds}
              title={
                sceneBounds
                  ? "Set the region and height to cover the whole scene"
                  : "Scene bounds unavailable (no visual mesh)"
              }
              onClick={() => {
                touched.current = true;
                fitToScene();
              }}
            >
              Fit to scene
            </button>
          </div>
          <div className="solver-array-grid">
            <span className="solver-array-label">Region min</span>
            <span className="traj-vec">
              <input
                type="number"
                step={1}
                value={regionMinX}
                disabled={generating}
                onChange={(e) => {
                  touched.current = true;
                  setRegionMinX(Number(e.target.value));
                }}
              />
              <input
                type="number"
                step={1}
                value={regionMinY}
                disabled={generating}
                onChange={(e) => {
                  touched.current = true;
                  setRegionMinY(Number(e.target.value));
                }}
              />
            </span>
            <span className="solver-array-label">Region max</span>
            <span className="traj-vec">
              <input
                type="number"
                step={1}
                value={regionMaxX}
                disabled={generating}
                onChange={(e) => {
                  touched.current = true;
                  setRegionMaxX(Number(e.target.value));
                }}
              />
              <input
                type="number"
                step={1}
                value={regionMaxY}
                disabled={generating}
                onChange={(e) => {
                  touched.current = true;
                  setRegionMaxY(Number(e.target.value));
                }}
              />
            </span>
          </div>
          {sceneBounds && (
            <p className="hint">
              Scene spans [{sceneBounds.min[0].toFixed(1)}, {sceneBounds.min[1].toFixed(1)}]
              …[{sceneBounds.max[0].toFixed(1)}, {sceneBounds.max[1].toFixed(1)}] m — samples
              outside it get zero paths.
            </p>
          )}
          {mode === "grid" &&
            numField("Grid spacing", gridSpacing, (v) => setGridSpacing(v), {
              min: 0.1,
              step: 0.5,
              unit: "m",
            })}
        </>
      )}

      {mode === "trajectory" && (
        <>
          <div className="panel-actions">
            <button
              className={pickLabel === "Dataset path start → end" ? "picking" : ""}
              disabled={generating}
              title="Click the path start, then the end, in the 3D view (Esc cancels)"
              onClick={pickPath}
            >
              {pickLabel === "Dataset path start → end"
                ? "Click start, then end… (Esc)"
                : "⌖ Pick path in viewport"}
            </button>
          </div>
          {vecField("Start", start, (v) => {
            touched.current = true;
            setStart(v);
          })}
          {vecField("End", end, (v) => {
            touched.current = true;
            setEnd(v);
          })}
        </>
      )}

      {numField("Seed", seed, (v) => setSeed(v), { min: 0 })}
      <label className="solver-check">
        <input
          type="checkbox"
          checked={includePaths}
          disabled={generating}
          onChange={(e) => setIncludePaths(e.target.checked)}
        />
        Include paths
      </label>
      <label className="solver-check">
        <input
          type="checkbox"
          checked={followTerrain}
          disabled={generating}
          onChange={(e) => setFollowTerrain(e.target.checked)}
        />
        Follow terrain
        <span className="hint" style={{ marginLeft: 6 }}>
          snap sample heights to the surface below (outdoor slopes)
        </span>
      </label>

      <div className="panel-actions">
        <button
          className="primary"
          disabled={!projectId || generating}
          onClick={() => void onGenerate()}
        >
          {generating ? "Generating…" : "Generate dataset"}
        </button>
        {generating && <span className="hint">Generating…</span>}
      </div>

      {genError && <p className="hint">Generate failed: {genError}</p>}
      {genWarnings.length > 0 && (
        <div className={"ai-note" + (genWarnings.some((w) => w.includes("zero paths")) ? " warn" : "")}>
          {genWarnings.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>
      )}

      {listError && <p className="hint">Could not load datasets: {listError}</p>}
      {!listError && datasets.length === 0 && (
        <p className="hint">No datasets yet.</p>
      )}
      {datasets.length > 0 && (
        <div className="table-scroll">
          <table className="results-table">
            <thead>
              <tr>
                <th>name</th>
                <th>#</th>
                <th>created</th>
                <th>size</th>
                <th>files</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {datasets.map((d) => {
                const zeroRaw = d.metadata?.num_zero_path_samples;
                const zero = typeof zeroRaw === "number" ? zeroRaw : 0;
                return (
                <tr key={d.dataset_id}>
                  <td className="mono">
                    {d.name}
                    {zero > 0 && (
                      <span
                        className="dataset-flag"
                        title={`${zero}/${d.num_samples} samples have zero paths (UE outside the scene or occluded)`}
                      >
                        ⚠ {zero} zero-path
                      </span>
                    )}
                  </td>
                  <td className="mono">{d.num_samples}</td>
                  <td className="mono">{formatCreatedAt(d.created_at)}</td>
                  <td className="mono">{formatBytes(d.size_bytes)}</td>
                  <td>
                    {["dataset.npz", "metadata.json"]
                      .filter((f) => d.files.includes(f))
                      .map((f) => (
                        <a
                          key={f}
                          className="mono"
                          href={projectId ? api.datasetFileUrl(projectId, d.dataset_id, f) : "#"}
                          download
                          style={{ marginRight: 8 }}
                        >
                          {f === "dataset.npz" ? "npz" : "json"}
                        </a>
                      ))}
                  </td>
                  <td>
                    <DatasetDeleteButton
                      disabled={generating}
                      onConfirm={() => {
                        void deleteDataset(d.dataset_id).then((ok) => {
                          if (ok) {
                            setDatasets((prev) =>
                              prev.filter((x) => x.dataset_id !== d.dataset_id),
                            );
                          }
                        });
                      }}
                    />
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
