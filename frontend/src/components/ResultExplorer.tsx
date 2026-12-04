import { useMemo, useState } from "react";
import { useAppStore } from "../store/appStore";
import { useCommunicationRayResult } from "../communicationRays";
import { api } from "../api/client";
import AngularPlot from "./AngularPlot";
import PlaybackPanel from "./PlaybackPanel";
import { Collapsible, PATH_COLORS } from "./common";
import { IsacTradeoffSection, PdCurveSection, SensingCoverageSection } from "./IsacSections";
import { filterPaths, pathColor, pathDepth, powerRange } from "../pathFilter";
import type { PathType, RayPath } from "../types/api";
import { radioMapMetricLabel } from "../utils/radioMapMetric";
import { SIMULATE_PATHS_LABEL, SIMULATE_RADIO_MAP_LABEL } from "../utils/solveActionLabels";
import { StaleChip } from "./results/shared";
import {
  type SortKey,
  DelayPowerScatter,
  PathDetail,
  ViewerControls,
  exportFilteredPathsCsv,
  MaterialFilterChips,
} from "./results/PathsView";
import { BeamformingCard, SensingCard } from "./results/resultCards";
import {
  TrajectoryRaysToggle,
  ScenarioOverlayToggle,
  scenarioOverlayAvailable,
  trajectoryRaysAvailable,
} from "./results/OverlayToggles";
import {
  MeshRadioMapSection,
  RadioMapCompareSection,
  AltitudeSweepSection,
} from "./results/coverageSections";
import { AbCompareSection } from "./results/AbCompareSection";
import { PruneResultsButton, RunHistorySection } from "./results/RunHistorySection";
import { ExportsSection } from "./results/ExportsSection";
import { ADVANCED_GROUPS, RESEARCH_TAB } from "../advancedGroups";
import { Advanced, AdvancedLine, TabGate } from "./Advanced";

export { StaleChip } from "./results/shared";
export { TrajectorySection } from "./results/TrajectorySection";
export { ScenarioSection } from "./results/ScenarioSection";
export { MlDatasetSection } from "./results/MlDatasetSection";

export default function ResultExplorer() {
  const pathResults = useCommunicationRayResult();
  const selectedPathId = useAppStore((s) => s.selectedPathId);
  const selectPath = useAppStore((s) => s.selectPath);
  const simulatePaths = useAppStore((s) => s.simulatePaths);
  const simulateRadioMap = useAppStore((s) => s.simulateRadioMap);
  const runBeamforming = useAppStore((s) => s.runBeamforming);
  const radioMap = useAppStore((s) => s.radioMap);
  const beamforming = useAppStore((s) => s.beamforming);
  const materials = useAppStore((s) => s.materials);
  const showPaths = useAppStore((s) => s.showPaths);
  const showRadioMap = useAppStore((s) => s.showRadioMap);
  const showBeamforming = useAppStore((s) => s.showBeamforming);
  const playback = useAppStore((s) => s.playback);
  const showPlayback = useAppStore((s) => s.showPlayback);
  const showBeamLobe = useAppStore((s) => s.showBeamLobe);
  const sensing = useAppStore((s) => s.sensing);
  const showSensing = useAppStore((s) => s.showSensing);
  const toggleOverlay = useAppStore((s) => s.toggleOverlay);
  const projectId = useAppStore((s) => s.projectId);
  const busy = useAppStore((s) => s.busy);
  const uiLevel = useAppStore((s) => s.uiLevel);
  const trajectory = useAppStore((s) => s.trajectory);
  const scenario = useAppStore((s) => s.scenario);
  const sensors = useAppStore((s) => s.sensors);
  const resultsTab = useAppStore((s) => s.resultsTab);

  // Filter state lives in the store so the viewer and table stay in sync.
  const filter = useAppStore((s) => s.pathTypeFilter);
  const setFilter = useAppStore((s) => s.setPathTypeFilter);
  const strongestN = useAppStore((s) => s.strongestN);
  const setStrongestN = useAppStore((s) => s.setStrongestN);
  const minPowerDbm = useAppStore((s) => s.minPowerDbm);
  const setMinPowerDbm = useAppStore((s) => s.setMinPowerDbm);
  const colorBy = useAppStore((s) => s.colorBy);
  const hiddenLinkDevices = useAppStore((s) => s.hiddenLinkDevices);
  const toggleLinkDevice = useAppStore((s) => s.toggleLinkDevice);
  const setHiddenLinkDevices = useAppStore((s) => s.setHiddenLinkDevices);
  const materialFilter = useAppStore((s) => s.materialFilter);
  const toggleMaterialFilter = useAppStore((s) => s.toggleMaterialFilter);
  const setMaterialFilter = useAppStore((s) => s.setMaterialFilter);

  // Reset every path filter to its default so a hidden set becomes visible again.
  const resetFilters = () => {
    setFilter("all");
    setStrongestN(50);
    setMinPowerDbm(null);
    setHiddenLinkDevices([]);
    setMaterialFilter([]);
  };

  // After a prune, re-pull the latest of each result kind. A kind whose file
  // was removed now 404s, so we null it out (clearing its overlay) rather than
  // leaving a stale result — and its "selected path" if the paths set vanished.
  const refreshAfterPrune = async (removed: number) => {
    if (!projectId) return;
    const [paths, rmap, mesh, traj, scen, sens, isac, cov] = await Promise.all([
      api.getPathResults(projectId).catch(() => null),
      api.getRadioMap(projectId).catch(() => null),
      // Fetch mesh directly (not the store's best-effort fetch, which never
      // nulls) so a pruned-away mesh map clears its overlay too.
      api.getMeshRadioMapResult(projectId).catch(() => null),
      api.getTrajectory(projectId).catch(() => null),
      api.getScenario(projectId).catch(() => null),
      api.getSensingResult(projectId).catch(() => null),
      api.getIsacResult(projectId).catch(() => null),
      api.getSensingCoverageResult(projectId).catch(() => null),
    ]);
    // Guard against a project switch racing the prune refresh.
    if (useAppStore.getState().projectId !== projectId) return;
    useAppStore.setState((st) => ({
      pathResults: paths,
      selectedPathId: paths ? st.selectedPathId : null,
      radioMap: rmap,
      meshRadioMap: mesh,
      trajectory: traj,
      trajFrame: 0,
      scenario: scen,
      scenarioFrame: 0,
      showScenario: scen ? st.showScenario : false,
      sensing: sens,
      showSensing: sens ? st.showSensing : false,
      isac,
      showIsac: isac ? st.showIsac : false,
      sensingCoverage: cov,
      showSensingCoverage: cov ? st.showSensingCoverage : false,
      notice: removed > 0 ? `Pruned ${removed} result file(s)` : "No results to prune",
    }));
  };

  const [sortKey, setSortKey] = useState<SortKey>("power_dbm");
  const [sortDir, setSortDir] = useState<1 | -1>(-1);

  const presentTypes = useMemo(() => {
    const types = new Set<PathType>();
    for (const p of pathResults?.paths ?? []) types.add(p.path_type);
    return [...types];
  }, [pathResults]);

  // Device ids participating in any path, for the AODT-style filter chips.
  const linkDevices = useMemo(() => {
    const txs = new Set<string>();
    const rxs = new Set<string>();
    for (const p of pathResults?.paths ?? []) {
      txs.add(p.tx_id);
      rxs.add(p.rx_id);
    }
    return { txs: [...txs].sort(), rxs: [...rxs].sort() };
  }, [pathResults]);

  // Distinct RF materials hit by any interaction in the current result, for the
  // material-hit filter chips (mirrors the per-link chips).
  const presentMaterials = useMemo(() => {
    const ids = new Set<string>();
    for (const p of pathResults?.paths ?? []) {
      for (const it of p.interactions) {
        if (it.rf_material_id) ids.add(it.rf_material_id);
      }
    }
    return [...ids].sort();
  }, [pathResults]);

  // The set the viewer draws (type + material + min power + strongest N).
  const visible = useMemo(
    () =>
      filterPaths(pathResults?.paths ?? [], {
        pathTypeFilter: filter,
        strongestN,
        minPowerDbm,
        hiddenLinkDevices,
        materialFilter,
      }),
    [pathResults, filter, strongestN, minPowerDbm, hiddenLinkDevices, materialFilter],
  );
  const range = useMemo(() => powerRange(visible), [visible]);

  const sorted = useMemo(() => {
    const value = (p: RayPath): string | number => {
      switch (sortKey) {
        case "path_id":
          return p.path_id;
        case "path_type":
          return p.path_type;
        case "power_dbm":
          return p.power_dbm;
        case "delay_ns":
          return p.delay_ns;
        case "interactions":
          return p.interactions.length;
      }
    };
    return [...visible].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      if (va < vb) return -sortDir;
      if (va > vb) return sortDir;
      return 0;
    });
  }, [visible, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 1 ? -1 : 1));
    } else {
      setSortKey(key);
      setSortDir(key === "path_id" || key === "path_type" ? 1 : -1);
    }
  };

  const sortMark = (key: SortKey) => (sortKey === key ? (sortDir === 1 ? " ↑" : " ↓") : "");

  const selectedPath = pathResults?.paths.find((p) => p.path_id === selectedPathId) ?? null;

  // Beam lobe sources: the STATIC beamforming lobe needs a codebook sweep (a
  // scalar MRT/SVD gain has no curve to draw), while a playback pack carries a
  // per-frame sweep of its own. Either one keeps the toggle live.
  const hasStaticLobe =
    beamforming !== null &&
    beamforming.mode === "codebook_sweep" &&
    beamforming.sweep_gain_db !== null;
  const hasPlaybackPack = playback !== null && playback.frames.length > 0;

  // Rule S (Basic): a Show toggle renders only while it has data, i.e. while
  // it would not be disabled; the row goes when no toggle renders. Each flag
  // is the toggle's own `disabled` expression, negated. Advanced: all eight.
  const basic = uiLevel === "basic";
  const toggleShown = {
    rays: !basic || !!pathResults,
    radioMap: !basic || !!radioMap,
    beamforming: !basic || !!beamforming,
    trajectory: !basic || trajectoryRaysAvailable({ trajectory }),
    scenario: !basic || scenarioOverlayAvailable({ scenario }),
    playback: !basic || hasPlaybackPack,
    beamLobe: !basic || hasStaticLobe || hasPlaybackPack,
    sensing: !basic || !!sensing,
  };
  const showRow = Object.values(toggleShown).some(Boolean);
  // GT vs DT playback is named only when PlaybackPanel would render, and a
  // tab other than All names only its own research sections (the line itself
  // has no tab gate; it renders nothing when no name is left).
  const researchNames = ADVANCED_GROUPS["results:research"].names.filter(
    (n) =>
      (n !== "GT vs DT playback" || sensors !== null) &&
      (resultsTab === "all" || RESEARCH_TAB[n] === resultsTab),
  );

  return (
    <>
      {/* Channel/Trajectory/Scenario/ML-dataset cards are dockable panels now
          (PanelHost registry): they render in the sidebar of the user's
          choice or float over the viewport, and survive mode switches. */}
      <div className="panel">
        <h3 className="panel-title">Results</h3>
      {/* Tab gates (blueprint stage 3, 2.3): each part shows on its tab and on
          All; the action row is hidden where none of its buttons shows. */}
      <TabGate tabs={["links", "coverage", "data"]}>
      <div className="panel-actions">
        <TabGate tabs={["links"]}>
        <button
          className="primary"
          disabled={!projectId || busy !== null}
          onClick={() => void simulatePaths()}
        >
          {SIMULATE_PATHS_LABEL}
        </button>
        </TabGate>
        <TabGate tabs={["coverage"]}>
        <button
          disabled={!projectId || busy !== null}
          onClick={() => void simulateRadioMap()}
          title="Compute a planar radio map (shown as a heatmap in the viewer)"
        >
          {SIMULATE_RADIO_MAP_LABEL}
        </button>
        </TabGate>
        <TabGate tabs={["links"]}>
        <button
          disabled={!projectId || busy !== null}
          onClick={() => void runBeamforming()}
          title="MIMO beamforming gain (TX-MRT and both-ends SVD)"
        >
          Beamforming
        </button>
        </TabGate>
        <TabGate tabs={["data"]}>
        <PruneResultsButton
          projectId={projectId}
          disabled={!projectId || busy !== null}
          onPruned={refreshAfterPrune}
        />
        </TabGate>
      </div>
      </TabGate>

      <TabGate tabs={["links"]}>
      {(linkDevices.txs.length > 1 || linkDevices.rxs.length > 1) && (
        // AODT-style per-link filter chips: toggle a TX/RX to hide its links.
        <div className="link-chips">
          <span className="overlay-toggles-label">Links:</span>
          {[...linkDevices.txs, ...linkDevices.rxs].map((id) => {
            const isTx = linkDevices.txs.includes(id);
            const off = hiddenLinkDevices.includes(id);
            return (
              <button
                key={id}
                className={"link-chip" + (off ? " off" : "") + (isTx ? " tx" : " rx")}
                title={(off ? "Show" : "Hide") + " links of " + id}
                onClick={() => toggleLinkDevice(id)}
              >
                {id}
              </button>
            );
          })}
          <button className="link-chip" onClick={() => setHiddenLinkDevices([])}>
            All
          </button>
        </div>
      )}
      </TabGate>
      {showRow && (
        <div className="overlay-toggles">
          <span className="overlay-toggles-label">Show:</span>
          {toggleShown.rays && (
            <label className={pathResults ? "" : "disabled"} title="Show radio paths for the current result or motion frame">
              <input
                type="checkbox"
                checked={showPaths}
                disabled={!pathResults}
                onChange={() => toggleOverlay("paths")}
              />{" "}
              Rays
            </label>
          )}
          {toggleShown.radioMap && (
            <label className={radioMap ? "" : "disabled"}>
              <input
                type="checkbox"
                checked={showRadioMap}
                disabled={!radioMap}
                onChange={() => toggleOverlay("radioMap")}
              />{" "}
              Radio map
            </label>
          )}
          {toggleShown.beamforming && (
            <label className={beamforming ? "" : "disabled"}>
              <input
                type="checkbox"
                checked={showBeamforming}
                disabled={!beamforming}
                onChange={() => toggleOverlay("beamforming")}
              />{" "}
              Beamforming
            </label>
          )}
          {toggleShown.trajectory && <TrajectoryRaysToggle />}
          {toggleShown.scenario && <ScenarioOverlayToggle />}
          {toggleShown.playback && (
            <label
              className={hasPlaybackPack ? "" : "disabled"}
              title="Per-frame RX marker, rays and TX beam lobe from the playback pack"
            >
              <input
                type="checkbox"
                checked={showPlayback}
                disabled={!hasPlaybackPack}
                onChange={() => toggleOverlay("playback")}
              />{" "}
              Playback
            </label>
          )}
          {toggleShown.beamLobe && (
            <label
              className={hasStaticLobe || hasPlaybackPack ? "" : "disabled"}
              title="Beam lobe drawn from the codebook sweep (needs a codebook_sweep beamforming run or a playback pack)"
            >
              <input
                type="checkbox"
                checked={showBeamLobe}
                disabled={!hasStaticLobe && !hasPlaybackPack}
                onChange={() => toggleOverlay("beamLobe")}
              />{" "}
              Beam lobe
            </label>
          )}
          {toggleShown.sensing && (
            <label
              className={sensing ? "" : "disabled"}
              title="Radar echo paths colored by Doppler + scattering points"
            >
              <input
                type="checkbox"
                checked={showSensing}
                disabled={!sensing}
                onChange={() => toggleOverlay("sensing")}
              />{" "}
              Sensing
            </label>
          )}
        </div>
      )}

      <TabGate tabs={["links"]}>
      {beamforming && showBeamforming && <BeamformingCard beamforming={beamforming} />}
      </TabGate>
      <TabGate tabs={["sensing"]}>
      {sensing && showSensing && <SensingCard sensing={sensing} />}
      </TabGate>

      <TabGate tabs={["links"]}>
      {!pathResults ? (
        <div className="empty-state">
          No path results yet. Run a simulation — the mock backend works without Sionna or a GPU.
        </div>
      ) : (
        <>
          <div className="results-meta">
            <span className="mono">{pathResults.result_id}</span>
            {pathResults.frameLabel && ` · ${pathResults.frameLabel}`}{" "}
            {pathResults.kind !== "playback" && <StaleChip kind={pathResults.kind} />} · backend{" "}
            <span className="mono">{pathResults.backend}</span> · config{" "}
            <span className="mono">{pathResults.simulation_config_id}</span>
            {pathResults.created_at && <> · {new Date(pathResults.created_at).toLocaleString()}</>}
            {" · "}
            {pathResults.paths.length} path(s)
            {visible.length !== pathResults.paths.length && (
              <> · showing {visible.length}</>
            )}
            {radioMap && (
              <>
                {" "}
                · radio map <span className="mono">{radioMap.result_id}</span>
                {" · "}
                {radioMapMetricLabel(radioMap.metric).title}
              </>
            )}
          </div>
          {radioMap && radioMap.serving_tx && (
            <div className="results-meta">
              serving-TX association available ({radioMap.tx_ids.length} TX)
            </div>
          )}
          {pathResults.warnings.length > 0 && (
            <div className="ai-note">
              {pathResults.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}

          <ViewerControls range={range} />

          <div className="chips">
            <span
              className={"chip clickable" + (filter === "all" ? " active" : "")}
              onClick={() => setFilter("all")}
            >
              all ({pathResults.paths.length})
            </span>
            {presentTypes.map((t) => (
              <span
                key={t}
                className={"chip clickable" + (filter === t ? " active" : "")}
                style={filter === t ? { borderColor: PATH_COLORS[t], color: PATH_COLORS[t] } : {}}
                onClick={() => setFilter(t)}
              >
                {t} ({pathResults.paths.filter((p) => p.path_type === t).length})
              </span>
            ))}
          </div>

          <MaterialFilterChips
            present={presentMaterials}
            materialFilter={materialFilter}
            toggle={toggleMaterialFilter}
            clearAll={() => setMaterialFilter([])}
            library={materials}
          />

          {visible.length === 0 && pathResults.paths.length > 0 ? (
            // All paths hidden by the active filters: the table/scatter would
            // silently vanish, so surface a recoverable empty state (F10).
            <div className="empty-state filters-empty">
              <div>All {pathResults.paths.length} paths hidden by current filters</div>
              <button className="primary" style={{ marginTop: 8 }} onClick={resetFilters}>
                Reset filters
              </button>
            </div>
          ) : (
            <>
              <div className="panel-actions">
                <button
                  disabled={visible.length === 0}
                  title="Download the currently filtered paths as CSV"
                  onClick={() => exportFilteredPathsCsv(visible)}
                >
                  Export filtered CSV ({visible.length})
                </button>
              </div>
              <div className="table-scroll">
                <table className="results-table">
                  <thead>
                    <tr>
                      <th onClick={() => toggleSort("path_id")}>path{sortMark("path_id")}</th>
                      <th onClick={() => toggleSort("path_type")}>type{sortMark("path_type")}</th>
                      <th onClick={() => toggleSort("power_dbm")}>dBm{sortMark("power_dbm")}</th>
                      <th onClick={() => toggleSort("delay_ns")}>ns{sortMark("delay_ns")}</th>
                      <th onClick={() => toggleSort("interactions")}>#int{sortMark("interactions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.map((p) => (
                      <tr
                        key={p.path_id}
                        className={p.path_id === selectedPathId ? "selected" : ""}
                        onClick={() => selectPath(p.path_id === selectedPathId ? null : p.path_id)}
                      >
                        <td className="mono">{p.path_id}</td>
                        <td>
                          <span className="path-type">
                            <span
                              className="dot"
                              style={{ background: pathColor(p, colorBy, range) }}
                              title={colorBy === "depth" ? `depth ${pathDepth(p)}` : undefined}
                            />
                            {p.path_type}
                          </span>
                        </td>
                        <td className="mono">{p.power_dbm.toFixed(1)}</td>
                        <td className="mono">{p.delay_ns.toFixed(1)}</td>
                        <td className="mono">{p.interactions.length}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {selectedPath && <PathDetail path={selectedPath} />}

              {visible.length > 0 && (
                <DelayPowerScatter
                  paths={visible}
                  selectedPathId={selectedPathId}
                  onSelect={(id) => selectPath(id)}
                />
              )}

              <Collapsible title="AoA / AoD">
                <AngularPlot paths={visible} />
              </Collapsible>
            </>
          )}
        </>
      )}
      </TabGate>

      <TabGate tabs={["coverage"]}>
        <MeshRadioMapSection />
      </TabGate>
      <AdvancedLine group="results:research" names={researchNames} />
      {/* A section with a level gate and a tab gate: the tab gate is outer. */}
      <TabGate tabs={["coverage"]}>
        <Advanced group="results:research" part={1}>
          <AltitudeSweepSection />
        </Advanced>
      </TabGate>
      <TabGate tabs={["sensing"]}>
        <Advanced group="results:research" part={2}>
          <IsacTradeoffSection />
        </Advanced>
      </TabGate>
      <TabGate tabs={["sensing"]}>
        <Advanced group="results:research" part={3}>
          <SensingCoverageSection />
        </Advanced>
      </TabGate>
      <TabGate tabs={["sensing"]}>
        <Advanced group="results:research" part={4}>
          <PdCurveSection />
        </Advanced>
      </TabGate>
      {/* PlaybackPanel renders nothing unless the project carries sensor_data/
          (it reads the manifest from the store and self-hides); in Basic it
          is a research section like its neighbours. */}
      <TabGate tabs={["motion"]}>
        <Advanced group="results:research" part={5}>
          <PlaybackPanel />
        </Advanced>
      </TabGate>
      <TabGate tabs={["data"]}>
        <AbCompareSection />
      </TabGate>
      <TabGate tabs={["coverage"]}>
        <Advanced group="results:research" part={6}>
          <RadioMapCompareSection />
        </Advanced>
      </TabGate>
      <TabGate tabs={["data"]}>
        <RunHistorySection />
      </TabGate>
      <TabGate tabs={["data"]}>
        <ExportsSection />
      </TabGate>
      </div>
    </>
  );
}
