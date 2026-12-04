/**
 * The pick banner stays clear of the viewport's button row, the owner-banner
 * anchor, the open viewport panel / shortcut legend and the POV inset at
 * every viewport width from 600 px (utils/pickBannerLayout.ts). Rectangles
 * are checked geometrically; the pixel constants are checked against
 * Viewer3D.tsx and index.css. Run with `npm test`.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { markup } from "./renderMarkup";
import { PickBannerView } from "../components/ViewportOwnerBanner";
import {
  BUTTON_ROW_BOTTOM,
  LEFT_OF_PANEL,
  MIN_WIDTH,
  PANEL_LEFT,
  PANEL_W,
  POV_BOTTOM,
  POV_H,
  POV_HEAD_H,
  POV_MARGIN,
  POV_TOP,
  POV_W,
  ROW2_TOP,
  pickBannerPlacement,
} from "../utils/pickBannerLayout";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

interface Rect { x0: number; x1: number; y0: number; y1: number }
const overlaps = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

// A banner wrapped to 4 lines is about 100 px high; the check allows 120.
const BANNER_H = 120;
// Button row: +TX at 10 px ... settings cluster at 144 px with up to four
// 30 px buttons and 6 px gaps (282 px).
const buttonRow: Rect = { x0: 10, x1: 144 + 4 * 30 + 3 * 6, y0: 10, y1: BUTTON_ROW_BOTTOM };

function obstacles(width: number, height: number, panel: boolean, pov: boolean): Rect[] {
  const out = [buttonRow];
  if (panel) out.push({ x0: PANEL_LEFT, x1: PANEL_LEFT + PANEL_W, y0: ROW2_TOP, y1: height });
  if (pov) out.push({ x0: width - POV_MARGIN - POV_W, x1: width - POV_MARGIN, y0: POV_TOP, y1: POV_BOTTOM });
  return out;
}

test("no overlap with the button row, panel or POV inset from 600 px up", () => {
  for (let width = 600; width <= 2400; width += 10) {
    for (const panel of [false, true]) {
      for (const pov of [false, true]) {
        const p = pickBannerPlacement(width, panel, pov);
        const banner: Rect = { x0: p.left, x1: width - p.right, y0: p.top, y1: p.top + BANNER_H };
        const label = `w=${width} panel=${panel} pov=${pov}`;
        assert.ok(banner.x1 - banner.x0 >= MIN_WIDTH, `${label}: at least ${MIN_WIDTH} px wide`);
        for (const o of obstacles(width, 900, panel, pov)) {
          assert.ok(!overlaps(banner, o), `${label}: overlaps ${JSON.stringify(o)}`);
        }
      }
    }
  }
});

test("it takes the owner banner's anchor and moves beside panel and POV", () => {
  assert.deepEqual(pickBannerPlacement(870, false, false), { top: 48, left: 10, right: 10 });
  assert.deepEqual(pickBannerPlacement(870, true, false), { top: 48, left: LEFT_OF_PANEL, right: 10 });
  // 1500 px window, ~870 px viewport, the routed RX selected (POV on).
  assert.deepEqual(pickBannerPlacement(870, false, true), { top: 48, left: 10, right: 302 });
  // Panel open and POV on in a narrow viewport: below the POV inset.
  assert.deepEqual(pickBannerPlacement(700, true, true), { top: POV_BOTTOM + 10, left: 256, right: 10 });
  // Not measured yet: assume room beside the POV inset.
  assert.equal(pickBannerPlacement(0, false, true).top, 48);
});

test("the banner renders its placement inline and its text can wrap", () => {
  const pick = { label: "Route for rx_001", count: "multi" as const, minPoints: 1 };
  const html = markup(PickBannerView, {
    pick, points: 2, onFinish: () => {}, onDiscard: () => {},
    placement: pickBannerPlacement(870, false, true),
  });
  assert.match(html, /class="viewer-banner pick-banner" style="top:48px;left:10px;max-width:calc\(100% - 312px\)"/);
  assert.match(html, /class="pick-banner-text">Route for rx_001 · 2 points/);
  const css = readFileSync(join(SRC, "index.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = css.match(/\.viewer-banner\.pick-banner\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(rule, /transform:\s*none/);
  assert.match(rule, /white-space:\s*normal/);
  assert.match(rule, /flex-wrap:\s*wrap/);
  // Other viewer banners stay centred on one line.
  const base = css.match(/\.viewer-banner\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(base, /white-space:\s*nowrap/);
  assert.match(base, /translateX\(-50%\)/);
});

test("the constants match Viewer3D.tsx and index.css", () => {
  const viewer = readFileSync(join(SRC, "components", "Viewer3D.tsx"), "utf8");
  const num = (name: string) => Number(viewer.match(new RegExp(`const ${name} = (\\d+)`))?.[1]);
  assert.equal(num("POV_W"), POV_W);
  assert.equal(num("POV_H"), POV_H);
  assert.equal(num("POV_MARGIN"), POV_MARGIN);
  assert.equal(num("POV_TOP"), POV_TOP);
  assert.equal(num("POV_HEAD_H"), POV_HEAD_H);
  const css = readFileSync(join(SRC, "index.css"), "utf8");
  const block = (sel: string) => css.match(new RegExp(`\\n${sel.replace(/\./g, "\\.")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  assert.match(block(".viewport-panel"), new RegExp(`top: ${ROW2_TOP}px;[\\s\\S]*left: ${PANEL_LEFT}px;[\\s\\S]*width: ${PANEL_W}px`));
  assert.match(block(".hotkey-legend"), new RegExp(`width: ${PANEL_W}px`));
  assert.match(block(".owner-banner"), new RegExp(`top: ${ROW2_TOP}px`));
  assert.match(block(".owner-banner.beside-panel"), new RegExp(`left: ${LEFT_OF_PANEL}px`));
  assert.match(block(".viewport-cluster"), /left: 144px/);
  assert.match(block(".viewport-gear"), /top: 10px;[\s\S]*height: 30px/);
});
