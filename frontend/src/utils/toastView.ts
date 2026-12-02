/**
 * What the single toast shows (App.tsx), kept DOM-free so node tests can pin
 * it. The deletion's Undo offer has its own slot in the store: notices set by
 * any later action (an Auto recompute 500 ms after the deletion) used to
 * replace the deletion notice and take its Undo button with them.
 */

/** "Removed rx_002" with an Undo button; see the store's `undoOffer`. */
export interface UndoOffer {
  text: string;
  label: string;
  run: () => void;
}

export interface ToastView {
  /** error: stays until dismissed; offer: the Undo offer; notice: plain. */
  kind: "error" | "offer" | "notice";
  text: string;
  action: { label: string; run: () => void } | null;
}

/** Priority: an error, then the Undo offer, then a plain notice. */
export function visibleToast(state: {
  error: string | null;
  notice: string | null;
  undoOffer: UndoOffer | null;
}): ToastView | null {
  if (state.error) return { kind: "error", text: state.error, action: null };
  if (state.undoOffer) {
    const { text, label, run } = state.undoOffer;
    return { kind: "offer", text, action: { label, run } };
  }
  if (state.notice) return { kind: "notice", text: state.notice, action: null };
  return null;
}
