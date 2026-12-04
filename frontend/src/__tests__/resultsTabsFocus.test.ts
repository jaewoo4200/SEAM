/**
 * Focus rule P7 for a solve-driven tab change (blueprint 1.5): when the new
 * tab hides the control that held keyboard focus, focus moves to the newly
 * selected tab button instead of falling to <body>. Fakes stand in for the
 * DOM (node:test has none); ResultsTabs calls these two functions from its
 * store subscription and its tab effect.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { focusBeforeTabChange, rescueTabFocus, tabFocusRescue } from "../components/ResultsTabs";
import { useAppStore } from "../store/appStore";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

interface FakeEl {
  name: string;
  where: "sidebar" | "toolbar" | "viewport";
  visible: boolean;
  disabled: boolean;
  closest(sel: string): unknown;
  getClientRects(): { length: number };
  matches(sel: string): boolean;
}

function el(name: string, where: FakeEl["where"], opts: Partial<Pick<FakeEl, "visible" | "disabled">> = {}): FakeEl {
  const e: FakeEl = {
    name,
    where,
    visible: opts.visible ?? true,
    disabled: opts.disabled ?? false,
    closest: (sel) =>
      (e.where === "sidebar" && sel.includes(".sidebar.right")) || (e.where === "toolbar" && sel.includes("header.toolbar"))
        ? {}
        : null,
    getClientRects: () => ({ length: e.visible ? 1 : 0 }),
    matches: (sel) => sel === ":disabled" && e.disabled,
  };
  return e;
}

const body = { name: "body" };

function tabButton() {
  const log: string[] = [];
  return { log, focus: () => void log.push("tab") };
}

test("a focused sidebar control is remembered; one outside the sidebar is not", () => {
  const field = el("Links field", "sidebar");
  assert.equal(focusBeforeTabChange(field, body, null), field);
  assert.equal(focusBeforeTabChange(el("canvas", "viewport"), body, null), null);
});

test("with focus on <body>, the control the busy keeper holds is used (sidebar or toolbar)", () => {
  const solve = el("Simulate paths", "toolbar");
  assert.equal(focusBeforeTabChange(null, body, solve), solve);
  assert.equal(focusBeforeTabChange(body as unknown as FakeEl, body, solve), solve);
  assert.equal(focusBeforeTabChange(null, body, el("viewport tool", "viewport")), null);
  assert.equal(focusBeforeTabChange(null, body, null), null);
});

test("focus moves to the selected tab when the control is hidden and focus was lost", () => {
  const field = el("Links field", "sidebar", { visible: false });
  const hiddenLost = tabButton();
  assert.equal(rescueTabFocus(field, body, body, hiddenLost), true);
  assert.deepEqual(hiddenLost.log, ["tab"]);
  const stillOnIt = tabButton();
  assert.equal(rescueTabFocus(field, field, body, stillOnIt), true, "focus still on the hidden control");
  assert.deepEqual(stillOnIt.log, ["tab"]);
  const disabled = tabButton();
  assert.equal(rescueTabFocus(el("Simulate paths", "toolbar", { disabled: true }), null, body, disabled), true);
  assert.deepEqual(disabled.log, ["tab"]);
});

test("focus is left alone when the control is still usable or the user moved focus", () => {
  const visible = tabButton();
  assert.equal(rescueTabFocus(el("Global field", "sidebar"), body, body, visible), false, "visible on the new tab");
  const moved = tabButton();
  const other = el("another field", "sidebar");
  assert.equal(rescueTabFocus(el("Links field", "sidebar", { visible: false }), other, body, moved), false);
  const none = tabButton();
  assert.equal(rescueTabFocus(null, body, body, none), false);
  assert.deepEqual([...visible.log, ...moved.log, ...none.log], []);
});

// ------------------------------------------------ the strip's own wiring

/** A document stand-in: the focused element, <body> and the tab buttons. */
function fakeDoc() {
  const focused: string[] = [];
  const doc = {
    activeElement: body as unknown,
    body: body as unknown,
    getElementById: (id: string) => ({ focus: () => void focused.push(id) }),
  };
  return { doc, focused };
}

test("the strip's store wiring: a store tab change that hides the focused control focuses the new tab", () => {
  // Drives the object ResultsTabs builds (tabFocusRescue) with the real store:
  // the subscription reads focus when the tab changes, the tab effect rescues it.
  useAppStore.setState({ uiLevel: "advanced", resultsTab: "links" });
  const { doc, focused } = fakeDoc();
  const rescue = tabFocusRescue(() => doc, () => null);
  const unsubscribe = useAppStore.subscribe(rescue.onStoreChange);
  try {
    const field = el("Links field", "sidebar");
    doc.activeElement = field;
    useAppStore.setState({ resultsTab: "coverage" });
    field.visible = false; // React hid the Links section
    doc.activeElement = body; // and the browser dropped focus to <body>
    rescue.afterTabChange("coverage");
    assert.deepEqual(focused, ["results-tab-coverage"]);

    // Focus outside the right sidebar (the 3D view): left alone.
    doc.activeElement = el("canvas", "viewport");
    useAppStore.setState({ resultsTab: "links" });
    rescue.afterTabChange("links");
    assert.deepEqual(focused, ["results-tab-coverage"]);

    // A store change that is not a tab change records nothing.
    const other = el("Coverage field", "sidebar", { visible: false });
    doc.activeElement = other;
    useAppStore.setState({ notice: "x" });
    doc.activeElement = body;
    rescue.afterTabChange("links");
    assert.deepEqual(focused, ["results-tab-coverage"]);
  } finally {
    unsubscribe();
  }
});

test("the strip's store wiring uses the control the busy keeper holds when focus is already on <body>", () => {
  useAppStore.setState({ uiLevel: "advanced", resultsTab: "links" });
  const { doc, focused } = fakeDoc();
  const solve = el("Simulate paths", "toolbar", { disabled: true });
  const rescue = tabFocusRescue(() => doc, () => solve);
  const unsubscribe = useAppStore.subscribe(rescue.onStoreChange);
  try {
    useAppStore.setState({ resultsTab: "coverage" });
    rescue.afterTabChange("coverage");
    assert.deepEqual(focused, ["results-tab-coverage"]);
  } finally {
    unsubscribe();
  }
});

test("ResultsTabs subscribes the rescue to the store and runs it after every tab change", () => {
  // The two hook lines that connect tabFocusRescue to the component (the
  // suite renders without effects, so they are pinned here).
  const src = readFileSync(join(SRC, "components", "ResultsTabs.tsx"), "utf8");
  assert.match(src, /useEffect\(\(\) => useAppStore\.subscribe\(rescue\.onStoreChange\), \[rescue\]\);/);
  assert.match(src, /useEffect\(\(\) => rescue\.afterTabChange\(tab\), \[rescue, tab\]\);/);
});
