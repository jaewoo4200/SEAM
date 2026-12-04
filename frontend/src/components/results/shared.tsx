import { useAppStore } from "../../store/appStore";

/** "Scene changed since this was computed" badge. Results never silently
 *  present outdated numbers: the chip appears as soon as any scene edit
 *  (device/actor/material move, live sync) postdates the computation. */
export function StaleChip({
  kind,
}: {
  kind: "paths" | "channel" | "trajectory" | "scenario" | "beamforming" | "mesh_radio_map" | "sensing";
}) {
  const sceneEpoch = useAppStore((st) => st.sceneEpoch);
  const at = useAppStore((st) => st.resultEpochs[kind]);
  if (at === undefined || at === sceneEpoch) return null;
  return (
    <span
      className="stale-chip"
      title="The scene was edited after this result was computed — re-run to refresh"
    >
      ⚠ stale
    </span>
  );
}

// --------------------------------------------------------- ML dataset section

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatCreatedAt(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}
