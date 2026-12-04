import { useAppStore } from "../../store/appStore";
import { api } from "../../api/client";
import { Collapsible } from "../common";
import { formatBytes } from "./shared";
import { Advanced, AdvancedLine } from "../Advanced";

/** True when a path is absolute (outside the project dir), so we can't link it
 *  through the project asset endpoint: leading POSIX slash, Windows drive
 *  (C:\), or UNC (\\host). Project-relative export dirs (e.g. "export/rfdata")
 *  return false and their files are linkable via api.assetUrl. */
function isAbsolutePath(p: string): boolean {
  return /^(\/|\\\\|[A-Za-z]:[\\/])/.test(p);
}

/** Durable, dismissible row surfacing the destination of the last RFData
 *  export (the transient notice disappears; this persists until dismissed or
 *  a project switch). Links each file through the project asset endpoint when
 *  the export lives under the project dir. */
function RfdataExportRow() {
  const lastRfdataExport = useAppStore((s) => s.lastRfdataExport);
  const dismissRfdataExport = useAppStore((s) => s.dismissRfdataExport);
  const projectId = useAppStore((s) => s.projectId);
  if (!lastRfdataExport) return null;
  const { export_dir, files } = lastRfdataExport;
  // Files are servable only when the export dir is project-relative (the
  // backend returns "export/rfdata"); an absolute dir lives outside the
  // project's asset root, so we show the names as plain text.
  const linkable = projectId !== null && !isAbsolutePath(export_dir);
  return (
    <div className="ai-note rfdata-export-row">
      <div className="rfdata-export-head">
        <span>
          Exported RFData to <span className="mono">{export_dir}</span>
        </span>
        <button
          className="row-del"
          title="Dismiss"
          onClick={dismissRfdataExport}
        >
          ×
        </button>
      </div>
      {files.length > 0 && (
        <div className="rfdata-export-files">
          {files.map((f) => {
            // Show the basename; link the project-relative path when possible.
            const name = f.split(/[\\/]/).pop() ?? f;
            return linkable ? (
              <a
                key={f}
                className="mono"
                href={api.assetUrl(projectId!, f)}
                download
                style={{ marginRight: 8 }}
              >
                {name}
              </a>
            ) : (
              <span key={f} className="mono" style={{ marginRight: 8 }}>
                {name}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Same durable row for the channel-dataset (.npz) export, plus the link count
 *  the dataset actually covers (U UEs x T TRPs). */
function ChannelNpzExportRow() {
  const last = useAppStore((s) => s.lastChannelNpzExport);
  const dismiss = useAppStore((s) => s.dismissChannelNpzExport);
  const projectId = useAppStore((s) => s.projectId);
  if (!last) return null;
  const { export_dir, files, num_ue, num_tx, link_count } = last;
  const linkable = projectId !== null && !isAbsolutePath(export_dir);
  return (
    <div className="ai-note rfdata-export-row">
      <div className="rfdata-export-head">
        <span>
          Exported {link_count} links ({num_ue} UE × {num_tx} TX) to{" "}
          <span className="mono">{export_dir}</span>
        </span>
        <button className="row-del" title="Dismiss" onClick={dismiss}>
          ×
        </button>
      </div>
      {files.length > 0 && (
        <div className="rfdata-export-files">
          {files.map((f) => {
            const name = f.split(/[\\/]/).pop() ?? f;
            return linkable ? (
              <a
                key={f}
                className="mono"
                href={api.assetUrl(projectId!, f)}
                download
                style={{ marginRight: 8 }}
              >
                {name}
              </a>
            ) : (
              <span key={f} className="mono" style={{ marginRight: 8 }}>
                {name}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The three durable export rows, gathered at the bottom of the Results card
 *  in one section that starts collapsed (UX audit 4.3): they answer exports
 *  started from Actions ▾ and are not part of reading paths. The header
 *  counts the rows that are ready, so a finished export is visible while the
 *  section is closed. The rows hold no local state (all store-backed). */
export function ExportsSection() {
  const sensingReady = useAppStore((s) => s.lastSensingDatasetExport !== null && s.projectId !== null);
  // Basic hides the sensing row (results:exports) until it is revealed, and
  // then counts and names only the rows it shows.
  const sensingShown = useAppStore((s) => s.uiLevel === "advanced" || s.revealed["results:exports"] === true);
  // The hint names the actions Actions ▾ shows: Basic hides Sensing dataset
  // there until its toolbar:actions line is revealed.
  const sensingActionShown = useAppStore(
    (s) => s.uiLevel === "advanced" || s.revealed["toolbar:actions"] === true,
  );
  const ready = useAppStore(
    (s) => Number(s.lastRfdataExport !== null) + Number(s.lastChannelNpzExport !== null),
  ) + Number(sensingReady && sensingShown);
  return (
    <Collapsible
      title="Exports"
      meta={ready > 0 ? `· ${ready} ready` : undefined}
      // Survives the Results unmount on a mode-tab switch (review REACT-1).
      rememberAs="results:Exports"
    >
      {ready === 0 && (
        <p className="hint" style={{ margin: "0 0 4px" }}>
          {!sensingActionShown ? (
            // Basic hides the Sensing dataset action (rename 11).
            <>
              Run Export RFData or Channel dataset (.npz) from Actions ▾; the
              exported files are listed here.
            </>
          ) : (
            <>
              Run Export RFData, Channel dataset (.npz) or Sensing dataset (.npz) from Actions ▾; the
              exported files are listed here.
            </>
          )}
        </p>
      )}
      <RfdataExportRow />
      <ChannelNpzExportRow />
      <Advanced group="results:exports" part={1}>
        <SensingDatasetExportRow />
      </Advanced>
      {sensingReady && <AdvancedLine group="results:exports" />}
    </Collapsible>
  );
}

/** Durable row for the last sensing-dataset export: the zip link plus what
 *  it holds (rows per split, detected fraction). */
function SensingDatasetExportRow() {
  const last = useAppStore((s) => s.lastSensingDatasetExport);
  const dismiss = useAppStore((s) => s.dismissSensingDatasetExport);
  const projectId = useAppStore((s) => s.projectId);
  if (!last || !projectId) return null;
  const splits = Object.entries(last.rows_per_split)
    .map(([k, v]) => `${k} ${v}`)
    .join(" · ");
  return (
    <div className="ai-note rfdata-export-row">
      <div className="rfdata-export-head">
        <span>
          Sensing dataset: {last.num_rows} link row(s)
          {last.num_echo_rows > 0 && <> + {last.num_echo_rows} echo row(s)</>} from{" "}
          {last.result_ids.length} run(s) · {formatBytes(last.size_bytes)}
          {last.detected_fraction != null && (
            <> · detected {(last.detected_fraction * 100).toFixed(1)} %</>
          )}
        </span>
        <button className="row-del" title="Dismiss" onClick={dismiss}>
          ×
        </button>
      </div>
      <div className="rfdata-export-files" title={last.files.join("\n")}>
        <a
          className="mono"
          href={api.assetUrl(projectId, `${last.export_dir}/${last.zip_name}`)}
          download={last.zip_name}
          style={{ marginRight: 8 }}
        >
          {last.zip_name}
        </a>
        {splits && <span className="hint">{splits}</span>}
      </div>
      {last.warnings.length > 0 && (
        <div className="hint" title={last.warnings.join("\n")}>
          {last.warnings[0]}
          {last.warnings.length > 1 && ` (+${last.warnings.length - 1} more)`}
        </div>
      )}
    </div>
  );
}
