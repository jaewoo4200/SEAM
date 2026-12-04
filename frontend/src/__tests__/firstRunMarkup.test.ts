/**
 * UI overhaul stage 4: static markup of the "Getting started" card (blueprint
 * stage 4, exact copy). Rendered with react-dom/server against the store's
 * initial state.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { useAppStore } from "../store/appStore";
import type { AppState } from "../store/appStore";
import FirstRunChecklist from "../components/FirstRunChecklist";
import { FIRST_RUN_STEPS } from "../firstRunSteps";
import type { FirstRunStepId } from "../uiPrefs";
import { markup } from "./renderMarkup";

function serveState(partial: Partial<AppState>): void {
  Object.assign(useAppStore.getInitialState(), partial);
}

function card(done: FirstRunStepId[], extra: Partial<AppState> = {}): string {
  serveState({
    mode: "visual",
    firstRun: { v: 1, dismissed: false, collapsed: false, done },
    ...extra,
  });
  return markup(FirstRunChecklist, {});
}

test("card renders header buttons with aria-expanded and aria-label", () => {
  const html = card([]);
  assert.match(html, /^<section class="getting-started"/);
  assert.match(
    html,
    /<button type="button"[^>]*aria-expanded="true"[^>]*aria-label="Collapse Getting started"[^>]*><span aria-hidden="true">▾<\/span><\/button>/,
  );
  assert.match(html, />Getting started</);
  assert.match(html, />0 \/ 7</);
  assert.match(
    html,
    /<button type="button"[^>]*aria-label="Close Getting started" title="Close \(reopen it with \? in the toolbar\)"[^>]*>×<\/button>/,
  );
  assert.equal(html.match(/<li/g)?.length, 7);

  const collapsed = card([], { firstRun: { v: 1, dismissed: false, collapsed: true, done: [] } });
  assert.match(collapsed, /aria-expanded="false"[^>]*aria-label="Expand Getting started"[^>]*><span aria-hidden="true">▸</);
  assert.doesNotMatch(collapsed, /<li/, "a collapsed card shows its header only");
});

test("done steps carry a check and a hidden (done); the count follows", () => {
  const html = card(["select", "paths"]);
  assert.match(html, />2 \/ 7</);
  assert.equal(html.match(/<li class="done"/g)?.length, 2);
  assert.equal(html.match(/<span aria-hidden="true">✓<\/span>/g)?.length, 2);
  assert.equal(html.match(/<span aria-hidden="true">○<\/span>/g)?.length, 5);
  assert.equal(html.match(/<span class="sr-only"> \(done\)<\/span>/g)?.length, 2);
  for (const s of FIRST_RUN_STEPS) assert.ok(html.includes(`<span class="gs-title">${s.title}</span>`), s.title);
});

test("only the first undone step shows its hint", () => {
  const html = card(["select", "paths"]);
  assert.equal(html.match(/class="gs-hint"/g)?.length, 1);
  assert.match(html, /<p class="gs-hint">Click a surface, pick a material row, press Assign to selection\.<\/p>/);
  const none = card(["select", "material", "paths", "radio", "channel", "motion", "import"]);
  assert.doesNotMatch(none, /gs-hint/);
  assert.match(none, />7 \/ 7</);
  assert.match(
    none,
    /All steps done\. <a href="https:\/\/jaewoo4200\.github\.io\/SEAM\/en\/guides\/index\.html" target="_blank" rel="noreferrer">More in the guides<\/a>/,
  );
});

test("RF mode renders the compact view", () => {
  const html = card(["select"], { mode: "rf" });
  assert.match(html, /aria-label="Collapse Getting started"/);
  assert.match(html, />1 \/ 7</);
  assert.match(html, /aria-label="Close Getting started"/);
  assert.doesNotMatch(html, /<li/, "no step list");
  assert.doesNotMatch(html, /Show me/);
  assert.match(html, />Assign an RF material</);
  assert.match(html, /<p class="gs-hint">Click a surface, pick a material row, press Assign to selection\.<\/p>/);
  assert.doesNotMatch(html, /Simulate paths/, "only the first undone step");
});

test("dismissed renders nothing", () => {
  serveState({ mode: "visual", firstRun: { v: 1, dismissed: true, collapsed: false, done: [] } });
  assert.equal(markup(FirstRunChecklist, {}), "");
});
