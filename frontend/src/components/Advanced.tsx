/**
 * Gates and the "N advanced options" line of the Basic / Advanced levels.
 *
 * A gate renders exactly one `div.ui-gate` in both states, so a level, tab
 * or reveal change never changes the element type or parent of its children
 * and never remounts them (P3): shown = `display: contents` (no layout box,
 * the v0.1.19 layout holds), hidden = `display: none`. The gate also narrows
 * `PanelVisibleContext`, so content that draws outside the panel knows it is
 * not seen. Gates wrap whole sections, field rows or buttons only, never an
 * element inside a `<label>`, `<table>`, `<select>` or a `>`-styled group.
 */

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { useAppStore } from "../store/appStore";
import { ADVANCED_GROUPS, advancedLineText, namesPreview } from "../advancedGroups";
import type { AdvancedGroupId } from "../advancedGroups";
import type { ResultsTab } from "../uiPrefs";
import { PanelVisibleContext, usePanelVisible } from "./panelVisibility";
import { revealFocusTarget, showRevealed } from "../utils/revealTarget";

/** The one-div gate every level and tab gate renders (exported for MotionGate). */
export function Gate({ id, shown, children }: { id?: string; shown: boolean; children: ReactNode }) {
  const parentVisible = usePanelVisible();
  return (
    <div className="ui-gate" id={id} style={shown ? { display: "contents" } : { display: "none" }}>
      <PanelVisibleContext.Provider value={parentVisible && shown}>{children}</PanelVisibleContext.Provider>
    </div>
  );
}

/** Gate id of one part of a group: `adv-<group with ":" as "-">-<part>`. */
export function advancedGateId(group: AdvancedGroupId, part: number): string {
  return `adv-${group.replace(":", "-")}-${part}`;
}

/** Shown when uiLevel==="advanced" or revealed[group]. `part` is the 1-based
 *  part number written at the call site (ADVANCED_GROUPS[group].parts). */
export function Advanced(props: { group: AdvancedGroupId; part: number; children: ReactNode }): JSX.Element {
  const uiLevel = useAppStore((s) => s.uiLevel);
  const revealed = useAppStore((s) => s.revealed[props.group] === true);
  return (
    <Gate id={advancedGateId(props.group, props.part)} shown={uiLevel === "advanced" || revealed}>
      {props.children}
    </Gate>
  );
}

/** Shown when the current Results tab is "all" or in `tabs`. Outside Results
 *  mode it renders children shown (the Results column is not mounted then
 *  anyway). */
export function TabGate(props: { tabs: ResultsTab[]; children: ReactNode }): JSX.Element {
  const mode = useAppStore((s) => s.mode);
  const tab = useAppStore((s) => s.resultsTab);
  const shown = mode !== "results" || tab === "all" || props.tabs.includes(tab);
  return <Gate shown={shown}>{props.children}</Gate>;
}

/** Basic only (renders null in Advanced, and null when names is empty).
 *  `names` defaults to every name of the group; a call site passes a
 *  filtered list when a name's control would not render. Click reveals the
 *  group in place for this session (it does not change the level). */
export function AdvancedLine(props: {
  group: AdvancedGroupId;
  names?: string[];
  /** "menuitem" inside the Actions menu. */
  role?: "menuitem";
  disabled?: boolean;
}): JSX.Element | null {
  const uiLevel = useAppStore((s) => s.uiLevel);
  const revealed = useAppStore((s) => s.revealed[props.group] === true);
  const toggleReveal = useAppStore((s) => s.toggleReveal);
  const def = ADVANCED_GROUPS[props.group];
  const names = props.names ?? def.names;
  // A line whose cards sit far below it (utils/revealTarget) brings the first
  // revealed card into view and focuses its header once it has rendered.
  const pendingReveal = useRef<string | null>(null);
  useEffect(() => {
    const target = pendingReveal.current;
    pendingReveal.current = null;
    if (target && revealed) showRevealed(target);
  }, [revealed]);
  if (uiLevel === "advanced" || names.length === 0) return null;
  return (
    <button
      type="button"
      role={props.role}
      className="adv-line"
      aria-expanded={revealed}
      title={
        `${names.join(", ")}. Shown for this session; ` +
        "the Basic / Advanced switch in the toolbar shows every option."
      }
      disabled={props.disabled}
      onClick={() => {
        const layout = useAppStore.getState().panelLayout;
        const docks = Object.fromEntries(Object.entries(layout).map(([id, p]) => [id, p?.dock]));
        pendingReveal.current = revealFocusTarget(props.group, revealed, docks);
        toggleReveal(props.group);
      }}
    >
      {revealed ? "▾" : "▸"} {advancedLineText(names.length, def.noun)}
      <span className="adv-line-names">: {namesPreview(names)}</span>
    </button>
  );
}

/** How many names the chip spells out before "+k more". */
const CHIP_NAMES_SHOWN = 3;

/** Basic only (renders null in Advanced or when names is empty). Pure
 *  presentational: the caller decides which names are in use. */
export function AdvancedChip(props: { names: string[] }): JSX.Element | null {
  const uiLevel = useAppStore((s) => s.uiLevel);
  const { names } = props;
  if (uiLevel === "advanced" || names.length === 0) return null;
  const more = names.length - CHIP_NAMES_SHOWN;
  const text = names.slice(0, CHIP_NAMES_SHOWN).join(", ") + (more > 0 ? `, +${more} more` : "");
  return (
    <span
      className="adv-chip"
      title={`${names.join(", ")}. Hidden in Basic, still sent with every run. Switch to Advanced to change them.`}
    >
      Advanced settings in use: {text}
    </span>
  );
}
