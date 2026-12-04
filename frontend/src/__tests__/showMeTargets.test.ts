/**
 * Show me (verification U-3.1, U-4.2): the target clears the sticky tab strip
 * also when the strip wraps to two rows, and a target that cannot take focus
 * (the Motion card, its route row) passes focus to its heading or first
 * control. Fakes stand in for the DOM (node:test has none).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { focusableWithin } from "../utils/focusAfter";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

interface FakeEl {
  focusable: boolean;
  disabled: boolean;
  visible: boolean;
  children: FakeEl[];
}

function el(opts: Partial<FakeEl> = {}, children: FakeEl[] = []): HTMLElement {
  const e: FakeEl = { focusable: true, disabled: false, visible: true, ...opts, children };
  const all = (n: FakeEl): FakeEl[] => n.children.flatMap((c) => [c, ...all(c)]);
  return Object.assign(e, {
    matches: (sel: string) => (sel === ":disabled" ? e.disabled : e.focusable),
    getClientRects: () => ({ length: e.visible ? 1 : 0 }),
    querySelectorAll: () => all(e).filter((c) => c.focusable),
  }) as unknown as HTMLElement;
}

test("focusableWithin returns the target itself, else its first enabled visible focusable descendant", () => {
  const heading = el();
  const card = el({ focusable: false }, [
    el({ focusable: false }) as never,
    el({ visible: false }) as never,
    el({ disabled: true }) as never,
    heading as never,
  ]);
  assert.equal(focusableWithin(card), heading);
  const header = el();
  assert.equal(focusableWithin(header), header);
  assert.equal(focusableWithin(el({ focusable: false })), null);
});

test("focusableWithin skips a target that is disabled or hidden itself", () => {
  const inner = el();
  assert.equal(focusableWithin(el({ disabled: true }, [inner as never])), inner);
  assert.equal(focusableWithin(el({ disabled: true })), null);
  assert.equal(focusableWithin(el({ visible: false })), null);
});

test("Show me targets clear the measured tab strip, not a fixed one-row height", () => {
  const css = readFileSync(join(SRC, "index.css"), "utf8");
  assert.match(css, /\.sidebar\.right \[data-seam-target\] \{ scroll-margin-top: calc\(var\(--results-tabs-h, 36px\) \+ 8px\); \}/);
  assert.doesNotMatch(css, /scroll-margin-top: 44px/);
  const tabs = readFileSync(join(SRC, "components/ResultsTabs.tsx"), "utf8");
  assert.match(tabs, /setProperty\("--results-tabs-h"/);
  const showMe = readFileSync(join(SRC, "utils/showMe.ts"), "utf8");
  assert.match(showMe, /focusableWithin\(el\)\?\.focus\(\{ preventScroll: true \}\)/);
});
