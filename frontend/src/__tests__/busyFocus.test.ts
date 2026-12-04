/**
 * Focus rule P7 across a busy phase (verification U-3.4, U-4.2, U-5F): a
 * control disabled by `busy` drops keyboard focus to <body>. The keeper
 * remembers the focused control when busy starts and gives focus back when
 * busy ends.
 * Fakes stand in for the DOM (node:test has none).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { installBusyFocusKeeper, heldFocus } from "../utils/busyFocus";
import type { FocusDoc, BusyStore } from "../utils/busyFocus";

interface FakeEl {
  name: string;
  disabled: boolean;
  visible: boolean;
  isConnected: boolean;
  focusable: boolean;
  children: FakeEl[];
  matches(sel: string): boolean;
  getClientRects(): { length: number };
  focus(): void;
  querySelectorAll(sel: string): FakeEl[];
}

function el(name: string, opts: Partial<Pick<FakeEl, "disabled" | "visible" | "focusable">> = {}, children: FakeEl[] = []): FakeEl {
  const e: FakeEl = {
    name,
    disabled: opts.disabled ?? false,
    visible: opts.visible ?? true,
    isConnected: true,
    focusable: opts.focusable ?? true,
    children,
    matches(sel: string) {
      if (sel === ":disabled") return e.disabled;
      return e.focusable;
    },
    getClientRects: () => ({ length: e.visible ? 1 : 0 }),
    focus: () => {
      doc.activeElement = e as unknown as Element;
    },
    querySelectorAll: () => {
      const out: FakeEl[] = [];
      const walk = (n: FakeEl) => n.children.forEach((c) => (c.focusable && out.push(c), walk(c)));
      walk(e);
      return out;
    },
  };
  return e;
}

type Listener = (e: { target: unknown }) => void;
const listeners = new Map<string, Listener[]>();
const body = el("body", { focusable: false });
const doc: FocusDoc & { activeElement: Element | null; fire(type: string, target?: unknown): void } = {
  activeElement: body as unknown as Element,
  body: body as unknown as HTMLElement,
  addEventListener(type: string, fn: Listener) {
    listeners.set(type, [...(listeners.get(type) ?? []), fn]);
  },
  removeEventListener(type: string, fn: Listener) {
    listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== fn));
  },
  fire(type: string, target?: unknown) {
    for (const fn of listeners.get(type) ?? []) fn({ target });
  },
};

function fakeStore() {
  let state = { busy: null as string | null };
  const subs: ((s: typeof state, p: typeof state) => void)[] = [];
  const store: BusyStore & { setBusy(b: string | null): void } = {
    getState: () => state,
    subscribe(fn) {
      subs.push(fn);
      return () => {};
    },
    setBusy(b) {
      const prev = state;
      state = { busy: b };
      subs.forEach((fn) => fn(state, prev));
    },
  };
  return store;
}

/** Runs scheduled callbacks on demand (stands in for requestAnimationFrame). */
function queue() {
  const q: (() => void)[] = [];
  return { schedule: (fn: () => void) => void q.push(fn), flush: () => q.splice(0).forEach((fn) => fn()) };
}

test("a control disabled while busy gets focus back when busy ends", () => {
  const store = fakeStore();
  const { schedule, flush } = queue();
  const stop = installBusyFocusKeeper(store, doc, schedule);
  const rx = el("+RX");
  rx.focus();
  store.setBusy("Adding device");
  assert.equal(heldFocus(), rx as unknown as HTMLElement);
  rx.disabled = true;
  doc.activeElement = body as unknown as Element; // the browser drops focus
  store.setBusy(null);
  rx.disabled = false;
  flush();
  assert.equal(doc.activeElement, rx as unknown as Element);
  assert.equal(heldFocus(), null);
  stop();
});

test("focus is not taken back when the user moved it, clicked, or the control is gone", () => {
  for (const variant of ["focusin", "pointerdown", "hidden"] as const) {
    const store = fakeStore();
    const { schedule, flush } = queue();
    const stop = installBusyFocusKeeper(store, doc, schedule);
    const btn = el("Simulate paths");
    btn.focus();
    store.setBusy("Simulating paths");
    doc.activeElement = body as unknown as Element;
    if (variant === "focusin") doc.fire("focusin", el("tab"));
    if (variant === "pointerdown") doc.fire("pointerdown");
    if (variant === "hidden") btn.visible = false;
    store.setBusy(null);
    flush();
    assert.equal(doc.activeElement, body as unknown as Element, variant);
    stop();
  }
});

test("a second busy phase before the restore keeps the held control", () => {
  const store = fakeStore();
  const { schedule, flush } = queue();
  const stop = installBusyFocusKeeper(store, doc, schedule);
  const tree = el("tree +TX");
  tree.focus();
  store.setBusy("Simulating paths");
  doc.activeElement = body as unknown as Element;
  store.setBusy(null);
  store.setBusy("Loading scene"); // chained action, focus still on body
  flush(); // the first restore sees busy again and waits
  assert.equal(doc.activeElement, body as unknown as Element);
  store.setBusy(null);
  flush();
  assert.equal(doc.activeElement, tree as unknown as Element);
  stop();
});

/** A control that carries a stable `data-focus-key` (a fake element plus the
 *  attribute and the document lookup the keeper uses). */
function keyed(name: string, key: string): FakeEl & { getAttribute(a: string): string | null } {
  return Object.assign(el(name), { getAttribute: (a: string) => (a === "data-focus-key" ? key : null) });
}

test("a control remounted while busy hands focus to its replacement with the same focus key", () => {
  // The Motion card's route row moves below the list when the first route
  // lands: Import JSON… is unmounted and a new one is mounted mid-busy.
  const store = fakeStore();
  const { schedule, flush } = queue();
  const lookups: string[] = [];
  let replacement: FakeEl | null = null;
  const keyDoc = Object.assign(doc, {
    querySelector: (sel: string) => {
      lookups.push(sel);
      return replacement as unknown as Element | null;
    },
  });
  const stop = installBusyFocusKeeper(store, keyDoc, schedule);
  const oldImport = keyed("Import JSON… (lead row)", "motion-route:import");
  oldImport.focus();
  store.setBusy("Saving the route of rx_001…");
  oldImport.isConnected = false; // the row remounted
  doc.activeElement = body as unknown as Element;
  replacement = keyed("Import JSON… (row below the list)", "motion-route:import");
  store.setBusy(null);
  flush();
  assert.deepEqual(lookups, ['[data-focus-key="motion-route:import"]']);
  assert.equal(doc.activeElement, replacement as unknown as Element);
  stop();
  delete (keyDoc as { querySelector?: unknown }).querySelector;
});

test("a removed control without a focus key leaves focus alone", () => {
  const store = fakeStore();
  const { schedule, flush } = queue();
  const stop = installBusyFocusKeeper(store, doc, schedule);
  const gone = el("Clear");
  gone.focus();
  store.setBusy("Removing");
  gone.isConnected = false;
  doc.activeElement = body as unknown as Element;
  store.setBusy(null);
  flush();
  assert.equal(doc.activeElement, body as unknown as Element);
  stop();
});
