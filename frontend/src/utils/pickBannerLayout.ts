/**
 * Where the pick banner ("Route for rx_001 · 2 points · … [Finish] [×]")
 * sits in the 3D viewport so it never covers the other top overlays.
 *
 * The viewport's top-left corner holds, in this order (pixel numbers from
 * index.css and Viewer3D.tsx; pickBannerLayout.test.ts checks they agree):
 * - the button row (+TX, +RX, ?, then the settings cluster) at top 10 px,
 *   30 px high, so it ends at 40 px;
 * - below it at top 48 px, left 10 px: the viewport owner banner (not drawn
 *   while a pick runs: ViewportOwnerBanner shows one or the other), and the
 *   viewport panel or the shortcut legend (236 px wide) when open;
 * - at top 48 px, right 12 px: the POV inset (280 px wide, 26 px header,
 *   172 px view, 1 px border each side), when an entity is selected.
 *
 * Rule: the banner takes the owner banner's anchor (top 48, left 10), moves
 * right of the open panel (left 256, as .owner-banner.beside-panel) and
 * stops left of the POV inset. When that leaves less than MIN_WIDTH, it
 * drops below the POV inset instead and may use the full width right of the
 * panel. Its text wraps; Finish and × never shrink.
 */

export const BUTTON_ROW_BOTTOM = 40;
export const ROW2_TOP = 48;
export const EDGE = 10;
export const PANEL_LEFT = 10;
export const PANEL_W = 236;
export const POV_W = 280;
export const POV_MARGIN = 12;
export const POV_TOP = 48;
export const POV_HEAD_H = 26;
export const POV_H = 172;
/** Gap kept to a neighbouring overlay. */
export const GAP = 10;
/** Narrowest banner: Finish (n) and × plus about two words per line. */
export const MIN_WIDTH = 260;

export const POV_BOTTOM = POV_TOP + POV_HEAD_H + POV_H + 2;
/** Right offset that clears the POV inset. */
export const RIGHT_OF_POV = POV_MARGIN + POV_W + GAP;
/** Left offset that clears the open viewport panel / shortcut legend. */
export const LEFT_OF_PANEL = PANEL_LEFT + PANEL_W + GAP;

export interface PickBannerPlacement {
  top: number;
  left: number;
  /** The banner may extend up to this many px from the viewport's right edge. */
  right: number;
}

/**
 * ``width``: the viewport's width in px (0 or less = not measured yet, then
 * the POV inset is assumed to leave room). ``besidePanel``: the viewport panel
 * or the shortcut legend is open. ``povVisible``: the POV inset is drawn.
 */
export function pickBannerPlacement(
  width: number,
  besidePanel: boolean,
  povVisible: boolean,
): PickBannerPlacement {
  const left = besidePanel ? LEFT_OF_PANEL : EDGE;
  if (!povVisible) return { top: ROW2_TOP, left, right: EDGE };
  if (width <= 0 || width - left - RIGHT_OF_POV >= MIN_WIDTH) {
    return { top: ROW2_TOP, left, right: RIGHT_OF_POV };
  }
  return { top: POV_BOTTOM + GAP, left, right: EDGE };
}

/** Inline style of the banner for ``placement``. */
export function pickBannerStyle(p: PickBannerPlacement): {
  top: number;
  left: number;
  maxWidth: string;
} {
  return { top: p.top, left: p.left, maxWidth: `calc(100% - ${p.left + p.right}px)` };
}
