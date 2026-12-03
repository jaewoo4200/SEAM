/**
 * Pure decisions of the global scene shortcuts (App.tsx key handler), kept
 * DOM-free so node tests can pin them.
 *
 * Deleting by key is deliberate: only the Delete key (never Backspace, which
 * is also macOS's "delete" and a common "go back" reflex), only in the
 * authoring tabs, and only when the focus is the 3D viewport or the scene
 * tree. A focused button, link, field or dialog never deletes: clicking
 * "Simulate paths" and then pressing a key used to remove the selected RX.
 */

import type { Mode } from "../store/appStore";

/** Where a key event came from, as far as the shortcuts care. */
export type KeyTargetKind = "viewport" | "scene-tree" | "editable" | "control" | "other";

/** The attribute that marks the two containers in which Delete may act. */
export const DELETE_SCOPE_ATTR = "data-delete-scope";

/** Pointer-down (capture) handler for a delete scope container: move the
 *  focus into it unless the press already lands in it or on a control, so a
 *  button clicked earlier (e.g. "Simulate paths") no longer owns the keys.
 *  The container needs tabIndex={-1}. */
export function focusDeleteScope(e: { currentTarget: HTMLElement; target: EventTarget | null }): void {
  const container = e.currentTarget;
  const t = e.target as KeyTargetLike | null;
  if (t && t !== container && typeof t.tagName === "string") {
    // A field or control inside the container takes the focus itself.
    const kind = classifyKeyTarget(t);
    if (kind === "editable" || kind === "control") return;
  }
  if (document.activeElement !== container) container.focus({ preventScroll: true });
}

/** Tabs whose right panel shows the device / actor inspector. */
const INSPECTOR_MODES: readonly Mode[] = ["visual", "rf"];

const CONTROL_SELECTOR =
  'button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="checkbox"], [role="switch"]';
const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog';
/** Present in the document while any modal or popover dialog is open; the
 *  key handler then leaves the scene alone. */
export const DIALOG_OPEN_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]';
const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/** The part of a DOM Element the classifier reads. */
export interface KeyTargetLike {
  tagName: string;
  isContentEditable?: boolean;
  closest(selector: string): unknown;
}

/** True when the tab shows an inspector for a selected device or actor. */
export function modeShowsInspector(mode: Mode): boolean {
  return INSPECTOR_MODES.includes(mode);
}

/** Classify the element that has the focus (the key event's target). */
export function classifyKeyTarget(el: KeyTargetLike | null): KeyTargetKind {
  if (!el || typeof el.tagName !== "string") return "other";
  if (EDITABLE_TAGS.has(el.tagName.toUpperCase()) || el.isContentEditable === true) {
    return "editable";
  }
  if (el.closest(CONTROL_SELECTOR)) return "control";
  if (el.closest(DIALOG_SELECTOR)) return "other";
  if (el.closest(`[${DELETE_SCOPE_ATTR}="viewport"]`)) return "viewport";
  if (el.closest(`[${DELETE_SCOPE_ATTR}="scene-tree"]`)) return "scene-tree";
  return "other";
}

/** Enter during a "multi" pick means the banner's Finish only when nothing
 *  else owns it: a focused field keeps its own Enter, and a focused button
 *  (the banner's x "Discard the points") activates itself. */
export function pickFinishesOnEnter(el: KeyTargetLike | null): boolean {
  const kind = classifyKeyTarget(el);
  return kind !== "editable" && kind !== "control";
}

export interface DeleteKeyInput {
  key: string;
  mode: Mode;
  target: KeyTargetKind;
  dialogOpen: boolean;
  /** Ctrl, Cmd or Alt held. */
  hasModifier: boolean;
  /** Auto-repeat of a held key. */
  repeat?: boolean;
  selectedDeviceId: string | null;
  selectedActorId: string | null;
  /** The viewport does not draw the selected device (PR #4: a trajectory or
   *  playback view shows a routed receiver as its route marker instead). */
  selectionHiddenInViewport?: boolean;
}

export type DeleteTarget = { kind: "device" | "actor"; id: string } | null;

/** What a key press may delete, or null when it must not delete anything. */
export function deleteKeyTarget(input: DeleteKeyInput): DeleteTarget {
  if (input.key !== "Delete") return null;
  if (input.hasModifier || input.repeat === true || input.dialogOpen) return null;
  if (!modeShowsInspector(input.mode)) return null;
  if (input.target !== "viewport" && input.target !== "scene-tree") return null;
  // A key press never acts on a selection you cannot see: in the viewport a
  // hidden device is not shown; the scene tree still shows its row.
  if (input.target === "viewport" && input.selectionHiddenInViewport === true) return null;
  if (input.selectedDeviceId) return { kind: "device", id: input.selectedDeviceId };
  if (input.selectedActorId) return { kind: "actor", id: input.selectedActorId };
  return null;
}

export interface HistoryKeyInput {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  target: KeyTargetKind;
  dialogOpen: boolean;
  /** Auto-repeat of a held key. */
  repeat?: boolean;
}

/** Ctrl/Cmd+Z = undo, Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y = redo. Text fields
 *  keep the browser's own undo; an open dialog keeps the scene untouched.
 *  A held key steps once: its auto-repeats would each walk one more step. */
export function historyShortcut(input: HistoryKeyInput): "undo" | "redo" | null {
  if (!(input.ctrlKey || input.metaKey) || input.altKey) return null;
  if (input.repeat === true) return null;
  if (input.target === "editable" || input.dialogOpen) return null;
  const k = input.key.toLowerCase();
  if (k === "z") return input.shiftKey ? "redo" : "undo";
  if (k === "y" && !input.shiftKey) return "redo";
  return null;
}
