import { useEffect, useMemo } from "react";
import { useAppStore } from "../../store/appStore";
import type { LinkMetrics, ScenarioResultSet } from "../../types/api";
import { scenarioSensingSummary } from "../../utils/scenarioSensing";
import { ScenarioSensingBlock } from "./scenarioSensingReadout";

// -------------------------------------------------------- scenario section

function LinkMetricsTable({ links }: { links: LinkMetrics[] }) {
  const fmt = (v: number | null, digits = 1) => (v === null ? "—" : v.toFixed(digits));
  if (links.length === 0) return <p className="hint">No links this frame.</p>;
  // Show "SINR" once any link carries co-channel interference from another TX,
  // otherwise the metric collapses to plain SNR. (Scenario LinkMetrics don't
  // carry interference today; read it defensively so this stays correct if the
  // backend adds it.)
  const hasInterference = links.some(
    (l) => (l as { interference_dbm?: number | null }).interference_dbm != null,
  );
  return (
    <div className="table-scroll">
      <table className="results-table">
        <thead>
          <tr>
            <th>tx</th>
            <th>rx</th>
            <th>RSS</th>
            {hasInterference ? (
              <th title="S/(I+N) incl. co-channel interference from other TXs">SINR</th>
            ) : (
              <th title="SNR (no interference model — SINR equals SNR here)">SNR</th>
            )}
            <th>#p</th>
          </tr>
        </thead>
        <tbody>
          {links.map((l, i) => (
            <tr key={`${l.tx_id}_${l.rx_id}_${i}`}>
              <td className="mono">{l.tx_id}</td>
              <td className="mono">{l.rx_id}</td>
              <td className="mono">{fmt(l.rss_dbm)}</td>
              <td className="mono">{fmt(l.sinr_db)}</td>
              <td className="mono">{l.path_count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ScenarioPlayback({ scenario }: { scenario: ScenarioResultSet }) {
  const scenarioFrame = useAppStore((s) => s.scenarioFrame);
  const scenarioPlaying = useAppStore((s) => s.scenarioPlaying);
  const scenarioSpeed = useAppStore((s) => s.scenarioSpeed);
  const scenarioLoop = useAppStore((s) => s.scenarioLoop);
  const setScenarioFrame = useAppStore((s) => s.setScenarioFrame);
  const setScenarioPlaying = useAppStore((s) => s.setScenarioPlaying);
  const setScenarioSpeed = useAppStore((s) => s.setScenarioSpeed);
  const setScenarioLoop = useAppStore((s) => s.setScenarioLoop);
  const sensingSummary = useMemo(() => scenarioSensingSummary(scenario), [scenario]);

  const last = scenario.frames.length - 1;
  const frameIdx = Math.min(scenarioFrame, last);
  const frame = scenario.frames[frameIdx];
  const atEnd = frameIdx >= last;

  // Frame dt for the playback period (from the frame times, fallback 0.1 s).
  const dt =
    scenario.frames.length > 1
      ? Math.max(0.001, scenario.frames[1].time_s - scenario.frames[0].time_s)
      : 0.1;

  useEffect(() => {
    if (!scenarioPlaying) return;
    const period = Math.max(30, (dt * 1000) / scenarioSpeed);
    const timer = setInterval(() => {
      const st = useAppStore.getState();
      const lastFrame = (st.scenario?.frames.length ?? 1) - 1;
      if (st.scenarioFrame >= lastFrame) {
        if (st.scenarioLoop) {
          st.setScenarioFrame(0);
        } else {
          st.setScenarioPlaying(false);
        }
        return;
      }
      st.setScenarioFrame(st.scenarioFrame + 1);
    }, period);
    return () => clearInterval(timer);
  }, [scenarioPlaying, scenarioSpeed, dt]);

  return (
    <div className="traj-playback">
      <div className="results-meta">
        {scenario.frames.length} frame(s) · backend <span className="mono">{scenario.backend}</span>
      </div>
      <div className="traj-transport">
        <button
          onClick={() => {
            if (atEnd && !scenarioPlaying) setScenarioFrame(0);
            setScenarioPlaying(!scenarioPlaying);
          }}
          title={scenarioPlaying ? "Pause" : "Play"}
        >
          {scenarioPlaying ? "⏸" : "▶"}
        </button>
        <input
          type="range"
          min={0}
          max={last}
          step={1}
          value={frameIdx}
          onChange={(e) => setScenarioFrame(Number(e.target.value))}
        />
        <span className="mono traj-frame-num">
          {frameIdx + 1}/{last + 1}
        </span>
        <button
          className={"traj-loop" + (scenarioLoop ? " active" : "")}
          onClick={() => setScenarioLoop(!scenarioLoop)}
          title={scenarioLoop ? "Repeat on" : "Repeat off"}
        >
          ⟳
        </button>
        <select
          value={scenarioSpeed}
          onChange={(e) => setScenarioSpeed(Number(e.target.value))}
          title="Playback speed"
        >
          {[0.5, 1, 2, 4].map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
      </div>
      <div className="results-meta">
        t = <span className="mono">{frame.time_s.toFixed(2)} s</span> ·{" "}
        {frame.actor_states.length} actor(s) · {frame.device_states.length} device(s)
        {frame.paths && <> · {frame.paths.length} path(s)</>}
      </div>
      {sensingSummary && (
        <ScenarioSensingBlock
          scenario={scenario}
          summary={sensingSummary}
          sensing={frame.sensing ?? null}
        />
      )}
      <h4 style={{ marginTop: 8 }}>Link metrics</h4>
      <LinkMetricsTable links={frame.links} />
    </div>
  );
}
