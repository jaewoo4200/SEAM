/**
 * Review fixes of feat/device-route (route-review-ux findings UX-1..UX-9).
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { pickFinishesOnEnter } from "../utils/sceneShortcuts";
import type { KeyTargetLike } from "../utils/sceneShortcuts";

function el(tagName: string, matches: string[] = [], editable = false): KeyTargetLike {
  return {
    tagName,
    isContentEditable: editable,
    closest: (selector: string) =>
      selector
        .split(",")
        .map((s) => s.trim())
        .some((s) => matches.includes(s))
        ? {}
        : null,
  };
}

// ------------------------------------------------ UX-1: Enter during a pick

test("Enter finishes a multi pick only when no field or control has the focus", () => {
  // A free Enter (page body, the 3D canvas) means the banner's Finish.
  assert.equal(pickFinishesOnEnter(null), true);
  assert.equal(pickFinishesOnEnter(el("BODY")), true);
  assert.equal(pickFinishesOnEnter(el("CANVAS", ['[data-delete-scope="viewport"]'])), true);
  // A focused button (the banner's x "Discard the points") activates itself.
  assert.equal(pickFinishesOnEnter(el("BUTTON", ["button"])), false);
  assert.equal(pickFinishesOnEnter(el("SPAN", ['[role="button"]'])), false);
  // Fields keep their own Enter.
  assert.equal(pickFinishesOnEnter(el("INPUT")), false);
  assert.equal(pickFinishesOnEnter(el("select")), false);
  assert.equal(pickFinishesOnEnter(el("DIV", [], true)), false);
});
