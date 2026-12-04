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

/** What can take keyboard focus (Show me's focus move). */
export const FOCUSABLE = "button, a[href], input, select, textarea, [tabindex]";

const canFocus = (el: HTMLElement) =>
  el.matches(FOCUSABLE) && el.getClientRects().length > 0 && !el.matches(":disabled");

/** `el` when it can take focus (focusable, on screen and enabled), else its
 *  first descendant that can (a card root -> its heading or first control),
 *  else null. */
export function focusableWithin(el: HTMLElement): HTMLElement | null {
  if (canFocus(el)) return el;
  for (const c of Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE))) {
    if (canFocus(c)) return c;
  }
  return null;
}
