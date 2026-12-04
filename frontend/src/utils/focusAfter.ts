/**
 * Focus rule of the UI overhaul (blueprint 1.5, P7): a control that removes
 * itself or its container first moves keyboard focus to a named, stable
 * target, so focus never falls back to <body>. DOM only.
 */

/** The first element matching `selector` that is on screen (has a layout
 *  box: not inside a display:none subtree), or null. */
export function firstVisible(selector: string): HTMLElement | null {
  if (typeof document === "undefined") return null;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
    if (el.getClientRects().length > 0) return el;
  }
  return null;
}

/** Focus the first visible match of `selector` without scrolling; when none
 *  is visible, focus is left where it is. Returns whether it moved. */
export function focusTarget(selector: string): boolean {
  const el = firstVisible(selector);
  if (!el) return false;
  el.focus({ preventScroll: true });
  return true;
}
