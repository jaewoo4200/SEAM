/**
 * Where a reveal line sends the view. Most "N advanced …" lines show their
 * content right below themselves, so they move neither scroll nor focus. The
 * Motion card's `motion:classic` line shows the right-docked UE trajectory and
 * Scenario playback cards, which sit far below it: activating that line
 * scrolls the first revealed card into view and focuses its header control.
 * Revealing the group by docking a card right (the store) goes nowhere.
 */

import type { AdvancedGroupId } from "../advancedGroups";
import type { DockTarget } from "../panelLayout";
import { firstVisible } from "./focusAfter";

/** The cards `motion:classic` reveals, in the order the right sidebar shows
 *  them (PANEL_REGISTRY order). */
export const REVEAL_CARD_ORDER = ["trajectory", "scenario"] as const;

/** The selector of the header control to scroll to and focus after the user
 *  activates `group`'s line, or null. `wasRevealed` is the group's state
 *  before the click (a click that hides it goes nowhere); `docks` gives each
 *  card's dock (right when absent). Pure. */
export function revealFocusTarget(
  group: AdvancedGroupId,
  wasRevealed: boolean,
  docks: Readonly<Partial<Record<string, DockTarget>>>,
): string | null {
  if (group !== "motion:classic" || wasRevealed) return null;
  const card = REVEAL_CARD_ORDER.find((id) => (docks[id] ?? "right") === "right");
  return card ? `[data-seam-target="dock:${card}"]` : null;
}

/** Scroll the first visible match of `selector` into view (its
 *  scroll-margin-top keeps it below the sticky tab strip, as for Show me) and
 *  focus it. DOM only. */
export function showRevealed(selector: string): void {
  const el = firstVisible(selector);
  if (!el) return;
  el.scrollIntoView({ block: "start" });
  el.focus({ preventScroll: true });
}
