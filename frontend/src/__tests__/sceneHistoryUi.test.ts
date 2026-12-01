/**
 * Hotfix fix/scene-data-loss: the key decisions behind "deleting by key is
 * deliberate" and the undo / redo notice text (brief items 8, 10, 11).
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  classifyKeyTarget,
  deleteKeyTarget,
  historyShortcut,
  modeShowsInspector,
} from "../utils/sceneShortcuts";
import type { DeleteKeyInput, KeyTargetLike } from "../utils/sceneShortcuts";
import { historyStepNotice, nothingLeftNotice } from "../utils/historyNotice";
import { visibleToast } from "../utils/toastView";
import type { EntityChange, SceneChangeSummary } from "../types/api";

// ------------------------------------------------------------ fixtures

function input(over: Partial<DeleteKeyInput> = {}): DeleteKeyInput {
  return {
    key: "Delete",
    mode: "visual",
    target: "viewport",
    dialogOpen: false,
    hasModifier: false,
    repeat: false,
    selectedDeviceId: "rx_001",
    selectedActorId: null,
    ...over,
  };
}

/** A DOM-like element whose `closest` answers from a fixed set of
 *  selectors it "matches" (itself or an ancestor). */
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

function entity(over: Partial<EntityChange> = {}): EntityChange {
  return {
    added: [],
    removed: [],
    changed: [],
    added_count: over.added?.length ?? 0,
    removed_count: over.removed?.length ?? 0,
    changed_count: over.changed?.length ?? 0,
    ...over,
  };
}

function change(over: Partial<SceneChangeSummary> = {}): SceneChangeSummary {
  return {
    devices: entity(),
    actors: entity(),
    prims: entity(),
    fields_changed: [],
    ...over,
  };
}

// --------------------------------------------- the delete-key decision

test("Delete in the viewport of the Visual tab deletes the selected device", () => {
  // Arrange
  const ctx = input();
  // Act
  const out = deleteKeyTarget(ctx);
  // Assert
  assert.deepEqual(out, { kind: "device", id: "rx_001" });
});

test("Delete in the scene tree of the RF tab deletes the selected actor", () => {
  const ctx = input({
    mode: "rf",
    target: "scene-tree",
    selectedDeviceId: null,
    selectedActorId: "car_001",
  });
  assert.deepEqual(deleteKeyTarget(ctx), { kind: "actor", id: "car_001" });
});

test("Backspace never deletes, wherever the focus is", () => {
  for (const target of ["viewport", "scene-tree", "control", "other"] as const) {
    assert.equal(deleteKeyTarget(input({ key: "Backspace", target })), null, target);
  }
});

test("a focused button, link or field never deletes", () => {
  for (const target of ["control", "editable"] as const) {
    assert.equal(deleteKeyTarget(input({ target })), null, target);
  }
});

test("Delete with the focus on the page body or a side panel does not delete", () => {
  assert.equal(deleteKeyTarget(input({ target: "other" })), null);
});

test("Delete outside the authoring tabs does not delete", () => {
  for (const mode of ["results", "validation", "ai"] as const) {
    assert.equal(deleteKeyTarget(input({ mode })), null, mode);
  }
});

test("Delete while a dialog is open does not delete", () => {
  assert.equal(deleteKeyTarget(input({ dialogOpen: true })), null);
});

test("Delete with a modifier or from a held-down key does not delete", () => {
  assert.equal(deleteKeyTarget(input({ hasModifier: true })), null);
  assert.equal(deleteKeyTarget(input({ repeat: true })), null);
});

test("Delete with nothing selected does nothing", () => {
  assert.equal(deleteKeyTarget(input({ selectedDeviceId: null, selectedActorId: null })), null);
});

test("only the Visual and RF Materials tabs show the inspector", () => {
  assert.deepEqual(
    (["visual", "rf", "validation", "ai", "results"] as const).filter(modeShowsInspector),
    ["visual", "rf"],
  );
});

// ------------------------------------------------- the target classifier

test("classifyKeyTarget tells fields, controls, viewport and tree apart", () => {
  assert.equal(classifyKeyTarget(null), "other");
  assert.equal(classifyKeyTarget(el("INPUT")), "editable");
  assert.equal(classifyKeyTarget(el("textarea")), "editable");
  assert.equal(classifyKeyTarget(el("DIV", [], true)), "editable");
  assert.equal(classifyKeyTarget(el("BUTTON", ["button"])), "control");
  assert.equal(classifyKeyTarget(el("A", ["a[href]"])), "control");
  // A span inside a button counts as the button.
  assert.equal(classifyKeyTarget(el("SPAN", ["button", '[data-delete-scope="viewport"]'])), "control");
  assert.equal(classifyKeyTarget(el("DIV", ['[data-delete-scope="viewport"]'])), "viewport");
  assert.equal(classifyKeyTarget(el("DIV", ['[data-delete-scope="scene-tree"]'])), "scene-tree");
  assert.equal(classifyKeyTarget(el("BODY")), "other");
});

test("a focused element inside a dialog is never the viewport or the tree", () => {
  const inDialog = el("DIV", ['[role="dialog"]', '[data-delete-scope="viewport"]']);
  assert.equal(classifyKeyTarget(inDialog), "other");
});

// ------------------------------------------------- undo / redo shortcuts

test("Ctrl+Z undoes and Ctrl+Shift+Z redoes, Cmd as well", () => {
  const base = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: "other" as const, dialogOpen: false };
  assert.equal(historyShortcut({ ...base, key: "z", ctrlKey: true }), "undo");
  assert.equal(historyShortcut({ ...base, key: "z", metaKey: true }), "undo");
  assert.equal(historyShortcut({ ...base, key: "Z", ctrlKey: true, shiftKey: true }), "redo");
  assert.equal(historyShortcut({ ...base, key: "Z", metaKey: true, shiftKey: true }), "redo");
  assert.equal(historyShortcut({ ...base, key: "y", ctrlKey: true }), "redo");
  assert.equal(historyShortcut({ ...base, key: "z" }), null);
  assert.equal(historyShortcut({ ...base, key: "z", ctrlKey: true, altKey: true }), null);
});

test("the undo shortcut leaves text fields and dialogs to the browser", () => {
  const base = { key: "z", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };
  assert.equal(historyShortcut({ ...base, target: "editable", dialogOpen: false }), null);
  assert.equal(historyShortcut({ ...base, target: "viewport", dialogOpen: true }), null);
  assert.equal(historyShortcut({ ...base, target: "control", dialogOpen: false }), "undo");
});

// ----------------------------------------------------------- the notice

test("undoing a deletion names the restored device", () => {
  const c = change({ devices: entity({ added: ["rx_002"] }) });
  assert.equal(historyStepNotice("undo", c), "Undo: restored rx_002");
});

test("undoing a move names the changed actor", () => {
  const c = change({ actors: entity({ changed: ["car_001"] }) });
  assert.equal(historyStepNotice("undo", c), "Undo: changed car_001");
});

test("redo lists every kind and verb in one line", () => {
  const c = change({
    devices: entity({ removed: ["rx_002", "rx_003"] }),
    actors: entity({ added: ["car_002"] }),
    fields_changed: ["simulation_configs"],
  });
  assert.equal(
    historyStepNotice("redo", c),
    "Redo: removed rx_002, rx_003; restored car_002; changed simulation settings",
  );
});

test("long id lists are capped with the full count, singular and plural", () => {
  const four = entity({ removed: ["rx_1", "rx_2", "rx_3", "rx_4"] });
  assert.equal(
    historyStepNotice("undo", change({ devices: four })),
    "Undo: removed rx_1, rx_2, rx_3 and 1 more device",
  );
  // The server caps its id list at 20, the count holds the full total.
  const many = entity({ added: Array.from({ length: 20 }, (_, i) => `p${i}`), added_count: 250 });
  assert.equal(
    historyStepNotice("undo", change({ prims: many })),
    "Undo: restored p0, p1, p2 and 247 more prims",
  );
});

test("a count without ids still reads as a number of things", () => {
  const c = change({ actors: entity({ changed: [], changed_count: 2 }) });
  assert.equal(historyStepNotice("undo", c), "Undo: changed 2 actors");
  const one = change({ actors: entity({ changed: [], changed_count: 1 }) });
  assert.equal(historyStepNotice("undo", one), "Undo: changed 1 actor");
});

test("a step with an empty summary still says it ran", () => {
  assert.equal(historyStepNotice("undo", change()), "Undo: done (no device, actor or prim changed)");
});

test("nothing left is a plain notice for both directions", () => {
  assert.equal(nothingLeftNotice("undo"), "Nothing left to undo");
  assert.equal(nothingLeftNotice("redo"), "Nothing left to redo");
});

// ------------------------------------------- held keys and the toast view

test("a held Ctrl+Z (key auto-repeat) steps once, not once per repeat", () => {
  const base = {
    key: "z",
    ctrlKey: true,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    target: "viewport" as const,
    dialogOpen: false,
  };
  assert.equal(historyShortcut({ ...base, repeat: false }), "undo");
  assert.equal(historyShortcut({ ...base, repeat: true }), null);
  assert.equal(historyShortcut({ ...base, shiftKey: true, repeat: true }), null);
});

const offer = { text: "Removed rx_002", label: "Undo", run: () => undefined };

test("the deletion's Undo offer outlives a later notice such as an auto solve", () => {
  const view = visibleToast({ error: null, notice: "Simulated 12 path(s)", undoOffer: offer });
  assert.deepEqual(
    view && { kind: view.kind, text: view.text, label: view.action?.label },
    { kind: "offer", text: "Removed rx_002", label: "Undo" },
  );
});

test("a plain notice carries no action and an error hides the offer", () => {
  const plain = visibleToast({ error: null, notice: "Simulated 12 path(s)", undoOffer: null });
  const failed = visibleToast({ error: "solve failed", notice: null, undoOffer: offer });
  assert.equal(plain?.kind, "notice");
  assert.equal(plain?.action, null);
  assert.equal(failed?.kind, "error");
  assert.equal(failed?.action, null);
  assert.equal(visibleToast({ error: null, notice: null, undoOffer: null }), null);
});
