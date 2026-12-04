/**
 * Focus across a busy phase (P7, blueprint 1.5). While `busy` is set, the
 * store's actions disable most buttons and fields; a focused control that
 * becomes disabled drops keyboard focus to <body>. The keeper remembers the
 * control that had focus when busy started and, when busy ends, gives focus
 * back to it if it is still on screen and enabled and focus is still on
 * <body>. A control that was remounted during the busy phase (its old node
 * is gone) hands focus to the new node with the same `data-focus-key`. A user
 * who moved focus (focusin) or clicked (pointerdown) during the busy phase
 * keeps their choice. ResultsTabs reads `heldFocus()` for the
 * tab rescue after a solve-driven tab change. Installed once by App.
 */

export interface BusyStore {
  getState(): { busy: string | null };
  subscribe(fn: (s: { busy: string | null }, prev: { busy: string | null }) => void): () => void;
}

/** The part of `document` the keeper uses (a fake in the tests). */
export interface FocusDoc {
  readonly activeElement: Element | null;
  readonly body: HTMLElement;
  addEventListener(type: string, fn: (e: { target: unknown }) => void, capture?: boolean): void;
  removeEventListener(type: string, fn: (e: { target: unknown }) => void, capture?: boolean): void;
  querySelector?(selector: string): Element | null;
}

/** Attribute that names a control across a remount (`data-focus-key="…"`). */
export const FOCUS_KEY_ATTR = "data-focus-key";
const FOCUS_KEY = /^[\w:.-]+$/;

let held: HTMLElement | null = null;

/** The control that had focus when the current busy phase started, while
 *  focus has not moved elsewhere since; null otherwise. */
export function heldFocus(): HTMLElement | null {
  return held;
}

function focusOnBody(doc: FocusDoc): boolean {
  return doc.activeElement === null || doc.activeElement === doc.body;
}

function canTakeFocus(el: HTMLElement): boolean {
  return el.isConnected && el.getClientRects().length > 0 && !el.matches(":disabled");
}

export function installBusyFocusKeeper(
  store: BusyStore,
  doc: FocusDoc = document,
  schedule: (fn: () => void) => void = (fn) => requestAnimationFrame(() => requestAnimationFrame(fn)),
): () => void {
  held = null;
  const busyNow = () => store.getState().busy !== null;
  const onFocusIn = (e: { target: unknown }) => {
    if (busyNow() && e.target !== held) held = null;
  };
  const onPointerDown = () => {
    if (busyNow()) held = null;
  };
  doc.addEventListener("focusin", onFocusIn, true);
  doc.addEventListener("pointerdown", onPointerDown, true);

  /** The held control, or the node that replaced it under the same focus key. */
  const current = (el: HTMLElement): HTMLElement | null => {
    if (el.isConnected) return el;
    const key = typeof el.getAttribute === "function" ? el.getAttribute(FOCUS_KEY_ATTR) : null;
    if (!key || !FOCUS_KEY.test(key) || !doc.querySelector) return null;
    return doc.querySelector(`[${FOCUS_KEY_ATTR}="${key}"]`) as HTMLElement | null;
  };
  const restore = () => {
    if (busyNow()) return; // a chained phase started; wait for its end
    const el = held ? current(held) : null;
    held = null;
    if (el && focusOnBody(doc) && canTakeFocus(el)) el.focus({ preventScroll: true });
  };
  const unsubscribe = store.subscribe((s, prev) => {
    if (prev.busy === null && s.busy !== null) {
      const active = doc.activeElement;
      // Keep an earlier held control when focus already fell to <body>
      // between two chained phases.
      if (active && active !== doc.body) held = active as HTMLElement;
    } else if (prev.busy !== null && s.busy === null && held) {
      schedule(restore);
    }
  });

  return () => {
    unsubscribe();
    doc.removeEventListener("focusin", onFocusIn, true);
    doc.removeEventListener("pointerdown", onPointerDown, true);
    held = null;
  };
}
