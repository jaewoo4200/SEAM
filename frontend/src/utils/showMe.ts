/**
 * Show me (first-run checklist, UI overhaul stage 4): apply a step's plan
 * (firstRunSteps.showMePlan), then scroll to and focus its target, the first
 * visible `[data-seam-target="<target>"]`. DOM + store; not unit-tested (the
 * plan is).
 *
 * The tab is changed through the store, which does not scroll the sidebar
 * (only a click in the tab strip does), so this scroll is not undone. Targets
 * in the right sidebar clear the sticky tab strip through their
 * `scroll-margin-top` (index.css, 1.6).
 */

import { useAppStore } from "../store/appStore";
import type { ShowMePlan } from "../firstRunSteps";
import { requestOpen } from "./sectionOpenMemory";
import { firstVisible, focusableWithin } from "./focusAfter";

function targetSelector(target: string): string {
  return `[data-seam-target="${target.replace(/["\\]/g, "\\$&")}"]`;
}

/** Run `fn` after two animation frames: the mode / tab / section change has
 *  rendered and laid out by then. */
function afterLayout(fn: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(fn));
}

export function runShowMe(plan: ShowMePlan): void {
  const store = useAppStore.getState();
  if (plan.mode && store.mode !== plan.mode) store.setMode(plan.mode);
  if (plan.tab && useAppStore.getState().resultsTab !== plan.tab) store.setResultsTab(plan.tab);
  if (plan.expandPanel) store.setPanelCollapsed(plan.expandPanel, false);
  if (plan.openSection) requestOpen(plan.openSection);
  if (plan.importOpen) store.setImportOpen(true);

  afterLayout(() => {
    let el = firstVisible(targetSelector(plan.target));
    if (!el && plan.fallback) {
      if (plan.fallback.expandPanel) useAppStore.getState().setPanelCollapsed(plan.fallback.expandPanel, false);
      el = firstVisible(targetSelector(plan.fallback.target));
    }
    if (!el) return;
    el.scrollIntoView({ block: "start" });
    // A card root (the Motion card, its route row) cannot take focus: focus
    // its heading or first control instead, so focus moves with the view.
    focusableWithin(el)?.focus({ preventScroll: true });
  });
}
