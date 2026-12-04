import { useEffect, useMemo, useState } from "react";
import { useAppStore } from "../../store/appStore";
import { api, ApiError } from "../../api/client";
import { Collapsible, NumericInput } from "../common";
import type { ResultSetRef } from "../../types/api";
import {
  formatSensingChip,
  retrackMeta,
  scenarioSensingSummary,
} from "../../utils/scenarioSensing";
import { formatBytes, formatCreatedAt } from "./shared";
import { clampNum } from "../../utils/clampNum";

/** "Prune results" button + inline confirm. Keeps the newest result per kind
 *  (keep_latest: 1) and drops the rest on disk, then refreshes the loaded
 *  results so any overlay whose result vanished is cleared. */
export function PruneResultsButton({
  projectId,
  disabled,
  onPruned,
}: {
  projectId: string | null;
  disabled: boolean;
  onPruned: (removed: number) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    if (!projectId) return;
    setRunning(true);
    setError(null);
    try {
      const res = await api.pruneResults(projectId, { keep_latest: 1 });
      setConfirming(false);
      await onPruned(res.removed.length);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  if (!confirming) {
    return (
      <button
        disabled={disabled}
        title="Delete older stored result files, keeping the latest one of each kind"
        onClick={() => {
          setError(null);
          setConfirming(true);
        }}
      >
        Prune results
      </button>
    );
  }

  return (
    <span className="confirm-inline">
      <span className="confirm-inline-text">Keep latest 1 per kind, delete the rest?</span>
      <button className="danger" disabled={running} onClick={() => void run()}>
        {running ? "Pruning…" : "Prune"}
      </button>
      <button disabled={running} onClick={() => setConfirming(false)}>
        Cancel
      </button>
      {error && <span className="field-error">{error}</span>}
    </span>
  );
}

// -------------------------------------------------------- run history browser

/** Kinds in display order for the run-history grouping. */
const RUN_HISTORY_KINDS: ResultSetRef["kind"][] = [
  "paths",
  "radio_map",
  "trajectory",
  "mesh_radio_map",
  "scenario",
  "channel",
  "playback",
  "sensing",
  "isac",
  "sensing_coverage",
  "sensing_background_ensemble",
];

/** Group headings that read better than the raw kind string. Kinds missing
 *  here fall back to their own name (paths, channel, …). */
const RUN_HISTORY_LABELS: Partial<Record<ResultSetRef["kind"], string>> = {
  playback: "playback (GT vs DT)",
  sensing: "sensing (RCS)",
  isac: "ISAC trade-off",
  sensing_coverage: "sensing coverage",
  sensing_background_ensemble: "H0 background ensemble",
};

/** One run row with an inline-editable label. Committing (blur/Enter) PATCHes
 *  the label; labeled runs are spared by pruning. */
function RunHistoryRow({
  refItem,
  disabled,
  onLoad,
  onLabel,
  note,
}: {
  refItem: ResultSetRef;
  disabled: boolean;
  onLoad: (ref: ResultSetRef) => void;
  onLabel: (ref: ResultSetRef, label: string | null) => void;
  /** Short metrics chip after the result_id (e.g. the loaded scenario's sensing summary). */
  note?: string;
}) {
  const [label, setLabel] = useState(refItem.label ?? "");
  // Re-seed when the underlying ref changes (e.g. after a scene refresh).
  useEffect(() => setLabel(refItem.label ?? ""), [refItem.label, refItem.result_id]);

  const commit = () => {
    const next = label.trim();
    const current = refItem.label ?? "";
    if (next === current) return;
    onLabel(refItem, next === "" ? null : next);
  };

  return (
    <tr>
      <td>
        <input
          type="text"
          className="run-label-input"
          value={label}
          placeholder="(unlabeled)"
          disabled={disabled}
          style={{ width: 120 }}
          onChange={(e) => setLabel(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
      </td>
      <td className="mono" title={refItem.result_id}>
        {refItem.result_id}
        {note && (
          <span className="run-note" title={note}>
            {note}
          </span>
        )}
      </td>
      <td className="mono">{refItem.backend}</td>
      <td className="mono">{formatCreatedAt(refItem.created_at)}</td>
      <td className="mono">
        {refItem.size_bytes != null ? formatBytes(refItem.size_bytes) : "—"}
      </td>
      <td>
        <button
          disabled={disabled}
          title={
            refItem.kind === "sensing_background_ensemble"
              ? "No viewer layer: summarize it here; use it as the CFAR threshold source in Scenario ▸ Sensing"
              : "Load this stored run into its overlay and jump to Results"
          }
          onClick={() => onLoad(refItem)}
        >
          Load
        </button>
      </td>
    </tr>
  );
}

/** Collapsible run-history browser: every stored ResultSetRef grouped by kind
 *  (newest first), inline label editing, per-row Load, total on-disk size, and
 *  a keep-latest-N prune. */
export function RunHistorySection() {
  const scene = useAppStore((s) => s.scene);
  const projectId = useAppStore((s) => s.projectId);
  const activateResult = useAppStore((s) => s.activateResult);
  const refetchScene = useAppStore((s) => s.refetchScene);
  const notify = useAppStore((s) => s.notify);
  const notifyError = useAppStore((s) => s.notifyError);
  const busy = useAppStore((s) => s.busy);
  const disabled = !projectId || busy !== null;
  // A ResultSetRef carries no metrics: only the LOADED scenario gets a chip.
  const scenario = useAppStore((s) => s.scenario);
  const scenarioChip = useMemo(() => {
    const sum = scenarioSensingSummary(scenario);
    const rt = retrackMeta(scenario);
    return sum && scenario
      ? {
          id: scenario.result_id,
          text:
            (rt
              ? `retrack ← ${rt.source_result_id} (${rt.association}, tie-break ` +
                `${rt.fusion?.tie_break ?? "ground"}${rt.labels === "truth_gate" ? ", truth-gate labels" : ""}) · `
              : "") +
            formatSensingChip(sum),
        }
      : null;
  }, [scenario]);
  const sensingCoverage = useAppStore((s) => s.sensingCoverage);
  const coverageChip = useMemo(() => {
    if (!sensingCoverage) return null;
    const s = sensingCoverage.summary;
    return {
      id: sensingCoverage.result_id,
      text: `det ${s.pct_cells_detected.toFixed(1)}% · fusion ${s.pct_cells_fusion_feasible.toFixed(1)}%`,
    };
  }, [sensingCoverage]);
  const runNote = (r: ResultSetRef): string | undefined => {
    if (r.kind === "scenario" && scenarioChip?.id === r.result_id) return scenarioChip.text;
    if (r.kind === "scenario" && r.backend === "retrack") return "retrack (load for its source)";
    if (r.kind === "sensing_coverage" && coverageChip?.id === r.result_id) return coverageChip.text;
    return undefined;
  };

  const [keepN, setKeepN] = useState(3);
  const [pruning, setPruning] = useState(false);

  const refs = scene?.result_sets ?? [];
  const totalBytes = useMemo(
    () => refs.reduce((n, r) => n + (r.size_bytes ?? 0), 0),
    [refs],
  );

  // Group by kind, newest first within each group.
  const grouped = useMemo(() => {
    const byKind = new Map<ResultSetRef["kind"], ResultSetRef[]>();
    for (const r of refs) {
      const list = byKind.get(r.kind) ?? [];
      list.push(r);
      byKind.set(r.kind, list);
    }
    for (const list of byKind.values()) {
      list.sort(
        (a, b) => (Date.parse(b.created_at ?? "") || 0) - (Date.parse(a.created_at ?? "") || 0),
      );
    }
    return byKind;
  }, [refs]);

  const onLabel = (ref: ResultSetRef, label: string | null) => {
    if (!projectId) return;
    void api
      .labelResult(projectId, ref.result_id, { label })
      .then(async () => {
        notify(label ? `Labeled run "${label}"` : "Cleared run label");
        await refetchScene();
      })
      .catch((err: unknown) =>
        notifyError(err instanceof ApiError ? err.message : String(err)),
      );
  };

  const prune = async () => {
    if (!projectId) return;
    setPruning(true);
    try {
      const res = await api.pruneResults(projectId, { keep_latest: keepN });
      notify(`Pruned ${res.removed.length} result file(s)`);
      await refetchScene();
    } catch (err) {
      notifyError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setPruning(false);
    }
  };

  return (
    <Collapsible title="Run history">
      {refs.length === 0 ? (
        <p className="hint">No stored runs yet.</p>
      ) : (
        <>
          <div className="results-meta">
            {refs.length} stored run(s) · total on disk{" "}
            <span className="mono">{formatBytes(totalBytes)}</span>
          </div>
          {RUN_HISTORY_KINDS.filter((k) => (grouped.get(k)?.length ?? 0) > 0).map((kind) => (
            <div key={kind} style={{ marginTop: 8 }}>
              <h4>
                {RUN_HISTORY_LABELS[kind] ?? kind} ({grouped.get(kind)!.length})
              </h4>
              <div className="table-scroll">
                <table className="results-table">
                  <thead>
                    <tr>
                      <th>label</th>
                      <th>result_id</th>
                      <th>backend</th>
                      <th>created</th>
                      <th>size</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {grouped.get(kind)!.map((r) => (
                      <RunHistoryRow
                        key={r.result_id}
                        refItem={r}
                        disabled={disabled}
                        onLoad={(ref) => void activateResult(ref)}
                        onLabel={onLabel}
                        note={runNote(r)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </>
      )}
      <div className="panel-actions" style={{ marginTop: 10 }}>
        <label className="solver-field">
          <span className="solver-field-label">Keep latest</span>
          <span className="solver-field-input">
            <NumericInput
              min={0}
              max={100}
              step={1}
              value={keepN}
              disabled={disabled || pruning}
              onChange={setKeepN}
              clamp={(v) => Math.round(clampNum(v, 0, 100, 3))}
            />
            <span className="solver-unit">per kind</span>
          </span>
        </label>
        <button
          className="danger"
          disabled={disabled || pruning}
          title="Delete older stored result files, keeping the newest N of each kind"
          onClick={() => void prune()}
        >
          {pruning ? "Pruning…" : "Prune old results"}
        </button>
      </div>
      <p className="hint">Labeled runs are spared server-side even if they fall outside the keep window.</p>
    </Collapsible>
  );
}
