/**
 * The viewport's owner banner: a slim bar that names what positions the
 * devices right now (Scene, Route preview, RX route playback, Scenario frame
 * N / M, GT vs DT playback) with one "Back to scene" action, a Visual chip
 * when a clock plays only in Results, and a second line when the selected
 * device is driven by the clock (why it has no gizmo). Also the pick banner,
 * which wins while a pick runs. Owns no state: it reads the store through
 * communicationRays.viewportOwner (utils/viewportOwner).
 */
import { useShallow } from "zustand/react/shallow";
import { viewportOwner } from "../communicationRays";
import { useAppStore } from "../store/appStore";
import type { AppState, PickRequest } from "../store/appStore";
import type { Scene } from "../types/api";
import { drivenLine, ownerFromState, ownerLabel, ownerPanel } from "../utils/viewportOwner";
import type { OwnerState, ViewportOwner } from "../utils/viewportOwner";
import { pickBannerPlacement, pickBannerStyle } from "../utils/pickBannerLayout";
import { tabForOwner } from "../resultsTabs";
import type { UiLevel } from "../uiPrefs";
import type { PickBannerPlacement } from "../utils/pickBannerLayout";

const VISUAL_TIP = "Moving or editing a device ends this view (Auto update).";

/** The banner's first line for an owner. */
export function ownerBannerText(o: ViewportOwner, scene: Scene | null): string {
  const parts: string[] = [];
  switch (o.kind) {
    case "scene":
      return "Scene";
    case "preview":
      return `Route preview · ${o.deviceId} · t = ${o.timeS.toFixed(1)} / ${o.durationS.toFixed(1)} s`;
    case "scenario":
      parts.push(`Scenario · frame ${o.frame + 1} / ${o.frames} · t = ${o.timeS.toFixed(2)} s`);
      break;
    case "playback":
      parts.push(`GT vs DT playback · ${o.rxId ?? "no receiver"} · frame ${o.frame + 1} / ${o.frames}`);
      break;
    case "trajectory": {
      parts.push(`${ownerLabel(o)} · ${o.ueIds.join(", ")} · step ${o.step + 1} / ${o.steps}`);
      if (o.perReceiver) parts.push("per-receiver scrub");
      for (const id of o.missingIds) parts.push(`${id} is no longer in the scene`);
      if (o.run === "straight") {
        const routed = new Set((scene?.devices ?? []).filter((d) => d.kind === "rx" && d.route).map((d) => d.id));
        for (const id of o.ueIds) if (routed.has(id)) parts.push(`${id} (not its saved route)`);
      }
      break;
    }
  }
  if (o.stale) parts.push("stale");
  return parts.join(" · ");
}

/** The clock that plays in Results while Visual draws the scene (Auto update
 *  off), or null. Visual only. */
export function visualChipOwner(s: OwnerState): ViewportOwner | null {
  if (s.mode !== "visual") return null;
  const here = ownerFromState(s);
  if (here.kind !== "scene" && here.kind !== "preview") return null;
  const inResults = ownerFromState({ ...s, mode: "results" });
  return inResults.kind === "scene" || inResults.kind === "preview" ? null : inResults;
}

/** "Open Results" of the Visual chip: switch to Results and select the tab
 *  of the clock shown there (Motion), unless the user is on All. */
export function openResultsFor(chip: ViewportOwner | null): void {
  const s = useAppStore.getState();
  if (chip && chip.kind !== "scene") {
    const tab = tabForOwner(chip.kind, s.resultsTab, s.uiLevel);
    if (tab !== s.resultsTab) s.setResultsTab(tab);
  }
  s.setMode("results");
}

export interface OwnerBannerViewProps {
  owner: ViewportOwner;
  scene: Scene | null;
  /** utils/viewportOwner.drivenLine for the selected device, or null. */
  drivenLine: string | null;
  /** Visual draws a clock view: an edit ends it (Auto update). */
  visualTip: boolean;
  chipOwner: ViewportOwner | null;
  onBackToScene: () => void;
  onOpenResults: () => void;
  /** The viewport settings panel or the shortcut legend is open at the same
   *  top-left anchor: sit to the right of it. */
  besidePanel?: boolean;
  /** The level the panel reference names a place for (rename 9); default Advanced. */
  level?: UiLevel;
}

export function OwnerBannerView(p: OwnerBannerViewProps) {
  const isScene = p.owner.kind === "scene";
  const panel = ownerPanel(p.owner, p.level);
  return (
    <div
      className={"owner-banner" + (isScene ? " muted" : "") + (p.besidePanel ? " beside-panel" : "")}
      title={p.visualTip && !isScene ? VISUAL_TIP : undefined}
    >
      {/* The live region announces only a change of owner; the clock text
          below ticks every 100 ms and must not flood a screen reader. */}
      <span className="sr-only" role="status">{`Viewport: ${ownerLabel(p.owner)}`}</span>
      <div className="owner-banner-row">
        <span>{ownerBannerText(p.owner, p.scene)}</span>
        {panel && <span className="owner-banner-panel">({panel})</span>}
        {!isScene && (
          <button type="button" onClick={p.onBackToScene}>Back to scene</button>
        )}
      </div>
      {p.chipOwner && (
        <div className="owner-banner-row owner-banner-chip">
          <span>{ownerLabel(p.chipOwner)} is shown in Results</span>
          <button type="button" onClick={p.onOpenResults}>Open Results</button>
          {isScene && <button type="button" onClick={p.onBackToScene}>Back to scene</button>}
        </div>
      )}
      {p.drivenLine && <div className="owner-banner-line">{p.drivenLine}</div>}
    </div>
  );
}

type PickView = Pick<PickRequest, "label" | "count" | "minPoints">;

/** First line of a multi pick (fixed-count picks keep their own text). */
export function pickBannerText(pick: PickView, points: number): string {
  return `${pick.label} · ${points} points · Enter or Esc saves · × discards`;
}

export function PickBannerView({ pick, points, onFinish, onDiscard, placement }: {
  pick: PickView;
  points: number;
  onFinish: () => void;
  onDiscard: () => void;
  /** Where it sits (utils/pickBannerLayout); default: no POV, no panel. */
  placement?: PickBannerPlacement;
}) {
  const multi = pick.count === "multi";
  const minPoints = pick.minPoints ?? 2;
  const style = pickBannerStyle(placement ?? pickBannerPlacement(0, false, false));
  return (
    <div className="viewer-banner pick-banner" style={style}>
      {multi ? (
        <>
          <span className="pick-banner-text">{pickBannerText(pick, points)}</span>
          <button
            type="button"
            className="pick-finish"
            disabled={points < minPoints}
            title={points < minPoints ? `Place at least ${minPoints} point${minPoints === 1 ? "" : "s"}` : "Save (Enter)"}
            onClick={onFinish}
          >
            Finish ({points})
          </button>
        </>
      ) : (
        <span className="pick-banner-text">
          Click to place: <strong>{pick.label}</strong> ({points}/{pick.count})
          — orbit freely, Esc cancels
        </span>
      )}
      <button type="button" onClick={onDiscard} title={multi ? "Discard the points" : "Cancel pick (Esc)"}>
        ×
      </button>
    </div>
  );
}

/** The store fields the owner reads, picked for a shallow-compared selector. */
function ownerStateOf(s: AppState): OwnerState & { selectedDeviceId: string | null } {
  return {
    mode: s.mode, projectId: s.projectId, showPaths: s.showPaths, autoPaths: s.autoPaths,
    dragPathPreview: s.dragPathPreview, showScenario: s.showScenario, scenario: s.scenario,
    scenarioFrame: s.scenarioFrame, showPlayback: s.showPlayback, playback: s.playback,
    playbackFrame: s.playbackFrame, showTrajectoryRays: s.showTrajectoryRays,
    trajPlaying: s.trajPlaying, trajFrame: s.trajFrame, trajUeFrames: s.trajUeFrames,
    trajectory: s.trajectory, scene: s.scene, routePreview: s.routePreview,
    sceneEpoch: s.sceneEpoch, resultEpochs: s.resultEpochs, selectedDeviceId: s.selectedDeviceId,
  };
}

/** Pick banner while a pick runs, else the owner banner. */
export default function ViewportOwnerBanner({
  besidePanel = false,
  povVisible = false,
  viewportWidth = 0,
}: {
  besidePanel?: boolean;
  /** The POV inset is drawn (top right): the pick banner keeps clear of it. */
  povVisible?: boolean;
  /** Viewport width in px, 0 = not measured yet. */
  viewportWidth?: number;
}) {
  const pick = useAppStore((s) => s.pick);
  const pickPoints = useAppStore((s) => s.pickPoints.length);
  const finishPick = useAppStore((s) => s.finishPick);
  const cancelPick = useAppStore((s) => s.cancelPick);
  const backToScene = useAppStore((s) => s.backToScene);
  const uiLevel = useAppStore((s) => s.uiLevel);
  const st = useAppStore(useShallow(ownerStateOf));
  if (pick) {
    return (
      <PickBannerView
        pick={pick}
        points={pickPoints}
        onFinish={finishPick}
        onDiscard={() => cancelPick()}
        placement={pickBannerPlacement(viewportWidth, besidePanel, povVisible)}
      />
    );
  }
  if (!st.scene) return null;
  const owner = viewportOwner(st);
  const line = st.selectedDeviceId ? drivenLine(owner, st.selectedDeviceId, st.scene) : null;
  const chipOwner = visualChipOwner(st);
  return (
    <OwnerBannerView
      owner={owner}
      scene={st.scene}
      drivenLine={line}
      visualTip={st.mode === "visual" && owner.kind !== "preview"}
      chipOwner={chipOwner}
      onBackToScene={backToScene}
      onOpenResults={() => openResultsFor(chipOwner)}
      besidePanel={besidePanel}
      level={uiLevel}
    />
  );
}
