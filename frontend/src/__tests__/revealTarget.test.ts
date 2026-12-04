/**
 * A reveal line that shows cards far below it (`motion:classic`: the
 * right-docked UE trajectory and Scenario playback cards) scrolls the first
 * revealed card into view and focuses its header control. Every other line's
 * content appears right below the line, so it moves neither scroll nor focus.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { REVEAL_CARD_ORDER, revealFocusTarget } from "../utils/revealTarget";
import { PANEL_REGISTRY } from "../components/PanelHost";
import { ADVANCED_GROUPS } from "../advancedGroups";
import type { AdvancedGroupId } from "../advancedGroups";
import type { DockTarget } from "../panelLayout";

const docks = (trajectory: DockTarget, scenario: DockTarget) => ({ trajectory, scenario });

test("revealing the classic motion cards targets the first right-docked card's header", () => {
  assert.equal(revealFocusTarget("motion:classic", false, docks("right", "right")), '[data-seam-target="dock:trajectory"]');
  assert.equal(revealFocusTarget("motion:classic", false, docks("float", "right")), '[data-seam-target="dock:scenario"]');
  assert.equal(revealFocusTarget("motion:classic", false, docks("left", "float")), null, "nothing right-docked: nothing revealed");
  assert.equal(revealFocusTarget("motion:classic", false, {}), '[data-seam-target="dock:trajectory"]', "default dock is right");
});

test("collapsing the line again targets nothing (focus stays on the line)", () => {
  assert.equal(revealFocusTarget("motion:classic", true, docks("right", "right")), null);
});

test("every other line keeps its behaviour: no scroll, no focus move", () => {
  for (const group of Object.keys(ADVANCED_GROUPS) as AdvancedGroupId[]) {
    if (group === "motion:classic") continue;
    assert.equal(revealFocusTarget(group, false, docks("right", "right")), null, group);
  }
});

test("the cards are tried in the order the right sidebar shows them", () => {
  const order = PANEL_REGISTRY.map((d) => d.id).filter((id) => (REVEAL_CARD_ORDER as readonly string[]).includes(id));
  assert.deepEqual(order, [...REVEAL_CARD_ORDER]);
  assert.deepEqual([...REVEAL_CARD_ORDER], ["trajectory", "scenario"]);
});
