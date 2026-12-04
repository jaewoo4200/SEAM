/**
 * The Results tab strip (blueprint 1.4): a `tablist` above the Results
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

import { useEffect, useRef } from "react";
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

export default function ResultsTabs() {
  const level = useAppStore((s) => s.uiLevel);
  const tab = useAppStore((s) => s.resultsTab);
  const setResultsTab = useAppStore((s) => s.setResultsTab);
  const tabs = tabsForLevel(level);

  // The element that held focus in the right sidebar when the tab changed,
  // read in a store subscription (before React hides anything).
  // A solve disables the focused control when busy starts, so focus is often
  // already on <body> when the tab changes; the busy-focus keeper still holds
  // that control (a field in the sidebar or the toolbar's solve button).
  const focusBefore = useRef<HTMLElement | null>(null);
  useEffect(
    () =>
      useAppStore.subscribe((s, prev) => {
        if (s.resultsTab === prev.resultsTab) return;
        const active = document.activeElement;
        if (active instanceof HTMLElement && active !== document.body) {
          focusBefore.current = active.closest(".sidebar.right") ? active : null;
          return;
        }
        const held = heldFocus();
        focusBefore.current = held && held.closest(".sidebar.right, header.toolbar") ? held : null;
      }),
    [],
  );
  useEffect(() => {
    const was = focusBefore.current;
    focusBefore.current = null;
    if (!was) return;
    const active = document.activeElement;
    const lost = active === null || active === document.body || active === was;
    const gone = was.getClientRects().length === 0 || was.matches(":disabled");
    if (lost && gone) tabButton(tab)?.focus({ preventScroll: true });
  }, [tab]);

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
