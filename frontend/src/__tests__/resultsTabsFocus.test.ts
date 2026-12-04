/**
 * Focus rule P7 for a solve-driven tab change (blueprint 1.5): when the new
 * tab hides the control that held keyboard focus, focus moves to the newly
 * selected tab button instead of falling to <body>. Fakes stand in for the
 * DOM (node:test has none); ResultsTabs calls these two functions from its
 * store subscription and its tab effect.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { focusBeforeTabChange, rescueTabFocus } from "../components/ResultsTabs";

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
