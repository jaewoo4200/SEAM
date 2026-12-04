/**
 * The Results tab strip: a `tablist` above the Results
 * column, sticky at the top of the right sidebar. Automatic activation: a
 * click or an arrow / Home / End key selects the tab. A tab change is view
 * state only (never disabled, no request). The panel it controls is
 * `#results-tabpanel` in App.tsx; the right-docked cards hide by their home
 * tab in PanelHost.
 *
 * Focus (P7): arrow keys move focus with the selection. When a solve selects
 * another tab while keyboard focus sits in a part of the sidebar that the new
 * tab hides, focus moves to the newly selected tab button instead of falling
 * to <body>.
 */

import { useEffect, useMemo, useRef } from "react";
import type { KeyboardEvent, MouseEvent } from "react";
import { useAppStore } from "../store/appStore";
import { TAB_LABEL, TAB_TITLE, tabForKey, tabsForLevel } from "../resultsTabs";
import type { ResultsTab } from "../resultsTabs";
import { heldFocus } from "../utils/busyFocus";

function tabButton(tab: ResultsTab): HTMLElement | null {
  return document.getElementById(`results-tab-${tab}`);
}

/** A user tab change starts the new tab at its top: the sidebar would
 *  otherwise keep a stale offset clamped to the new, shorter column. */
function scrollSidebarToTop(from: HTMLElement): void {
  const sidebar = from.closest(".sidebar");
  if (sidebar instanceof HTMLElement) sidebar.scrollTop = 0;
}

/** The element-like parts the focus rescue reads (fakes in the tests). */
export interface RescueEl {
  closest(selector: string): unknown;
  getClientRects(): { length: number };
  matches(selector: string): boolean;
}

/** When the tab changes: the focused control if it sits in the right
 *  sidebar; else, with focus on <body>, the control the busy-focus keeper
 *  holds if it sits in the right sidebar or the toolbar; else null. */
export function focusBeforeTabChange<E extends RescueEl>(active: E | null, body: unknown, held: E | null): E | null {
  if (active && active !== body) return active.closest(".sidebar.right") ? active : null;
  return held && held.closest(".sidebar.right, header.toolbar") ? held : null;
}

/** After the tab changed: when focus was lost (on <body>, or still on the
 *  control) and that control is now hidden or disabled, focus the selected
 *  tab button. Returns whether it moved focus. */
export function rescueTabFocus(
  was: RescueEl | null,
  active: unknown,
  body: unknown,
  tabButtonEl: { focus(opts?: FocusOptions): void } | null,
): boolean {
  if (!was || !tabButtonEl) return false;
  const lost = active === null || active === body || active === was;
  const gone = was.getClientRects().length === 0 || was.matches(":disabled");
  if (!lost || !gone) return false;
  tabButtonEl.focus({ preventScroll: true });
  return true;
}

/** The document parts the rescue reads (a fake in the tests). */
export interface TabFocusDoc {
  readonly activeElement: unknown;
  readonly body: unknown;
  getElementById(id: string): { focus(opts?: FocusOptions): void } | null;
}

const isRescueEl = (v: unknown): v is RescueEl =>
  typeof v === "object" && v !== null && typeof (v as { closest?: unknown }).closest === "function";

/** The strip's focus rescue. `onStoreChange` is a store listener: when the
 *  tab changes it notes the control that held focus (before React hides
 *  anything); `afterTabChange` runs once the new tab rendered and moves focus
 *  to the selected tab button when that control was hidden or disabled.
 *  `getDoc` is read only inside them (a static render has no document);
 *  `held` is the busy-focus keeper's control. */
export function tabFocusRescue(getDoc: () => TabFocusDoc, held: () => RescueEl | null) {
  let before: RescueEl | null = null;
  return {
    onStoreChange(s: { resultsTab: ResultsTab }, prev: { resultsTab: ResultsTab }): void {
      if (s.resultsTab === prev.resultsTab) return;
      const doc = getDoc();
      const active = doc.activeElement;
      before = focusBeforeTabChange(isRescueEl(active) ? active : null, doc.body, held());
    },
    afterTabChange(tab: ResultsTab): void {
      const was = before;
      before = null;
      const doc = getDoc();
      rescueTabFocus(was, doc.activeElement, doc.body, doc.getElementById(`results-tab-${tab}`));
    },
  };
}

export default function ResultsTabs() {
  const level = useAppStore((s) => s.uiLevel);
  const tab = useAppStore((s) => s.resultsTab);
  const setResultsTab = useAppStore((s) => s.setResultsTab);
  const tabs = tabsForLevel(level);

  // The element that held focus in the right sidebar when the tab changed is
  // read in a store subscription (before React hides anything). A solve
  // disables the focused control when busy starts, so focus is often already
  // on <body> when the tab changes; the busy-focus keeper still holds that
  // control (a field in the sidebar or the toolbar's solve button).
  const rescue = useMemo(() => tabFocusRescue(() => document, heldFocus), []);
  useEffect(() => useAppStore.subscribe(rescue.onStoreChange), [rescue]);
  useEffect(() => rescue.afterTabChange(tab), [rescue, tab]);

  // Show me scrolls a target under the sticky strip; its scroll-margin-top
  // follows the strip's height (one row, or two when the tabs wrap).
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = stripRef.current;
    const sidebar = strip?.closest(".sidebar");
    if (!strip || !(sidebar instanceof HTMLElement) || typeof ResizeObserver === "undefined") return;
    const update = () => sidebar.style.setProperty("--results-tabs-h", `${Math.ceil(strip.offsetHeight)}px`);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(strip);
    return () => {
      ro.disconnect();
      sidebar.style.removeProperty("--results-tabs-h");
    };
  }, []);

  const select = (next: ResultsTab, from: HTMLElement) => {
    if (next === tab) return;
    setResultsTab(next);
    scrollSidebarToTop(from);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const next = tabForKey(tabs, tab, e.key);
    if (next === null) return;
    e.preventDefault();
    select(next, e.currentTarget);
    tabButton(next)?.focus();
  };

  return (
    <div className="results-tabs" role="tablist" aria-label="Results sections" ref={stripRef}>
      {tabs.map((t) => (
        <button
          key={t}
          type="button"
          role="tab"
          id={`results-tab-${t}`}
          aria-selected={t === tab}
          aria-controls="results-tabpanel"
          tabIndex={t === tab ? 0 : -1}
          className={t === tab ? "active" : undefined}
          title={TAB_TITLE[t]}
          onClick={(e: MouseEvent<HTMLButtonElement>) => select(t, e.currentTarget)}
          onKeyDown={onKeyDown}
        >
          {TAB_LABEL[t]}
        </button>
      ))}
    </div>
  );
}
