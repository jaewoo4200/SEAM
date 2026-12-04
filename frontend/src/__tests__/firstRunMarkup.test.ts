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
import { HelpButton } from "../components/LevelSwitch";
import ChannelPanel from "../components/ChannelPanel";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { markup } from "./renderMarkup";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

const source = (...parts: string[]) => readFileSync(join(SRC, ...parts), "utf8");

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

// ------------------------------------------------- Show me and the ? button

test("each step has a Show me button named after it", () => {
  const html = card(["select"]);
  assert.equal(html.match(/>Show me<\/button>/g)?.length, 7);
  for (const s of FIRST_RUN_STEPS) {
    assert.ok(html.includes(`<button type="button" aria-label="Show me: ${s.title}">Show me</button>`), s.title);
  }
});

test("the ? button reopens the checklist and is its focus target", () => {
  const html = markup(HelpButton, {});
  assert.equal(
    html,
    '<button type="button" class="toolbar-help" data-seam-target="toolbar:help" aria-label="Getting started" title="Show the Getting started checklist">?</button>',
  );
});

test("the toolbar mounts the ? button first in its actions group and marks Import", () => {
  const toolbar = source("components", "Toolbar.tsx");
  assert.match(toolbar, /<span className="toolbar-actions">\s*<HelpButton \/>\s*<ActionsMenu /);
  assert.match(toolbar, /className="import-trigger"\s*data-seam-target="toolbar:import"/);
});

test("Show me targets exist in the files the plan names", () => {
  assert.match(source("components", "Viewer3D.tsx"), /data-seam-target="viewer"/);
  assert.match(
    source("components", "RFMaterialPanel.tsx"),
    /<h3 className="panel-title" data-seam-target="rf:library" tabIndex=\{-1\}>RF material library<\/h3>/,
    "the material step's Show me unmounts its own button (compact RF view), so its target must take focus",
  );
  const host = source("components", "PanelHost.tsx");
  assert.equal(host.match(/data-seam-target=\{`dock:\$\{def\.id\}`\}/g)?.length, 2, "docked header and float title");
});

test("Channel analysis carries its target; only that section listens to Show me", () => {
  serveState({ mode: "results", uiLevel: "advanced", resultsTab: "all" });
  const html = markup(ChannelPanel, {});
  assert.match(html, /<button class="solver-caret" aria-expanded="false" data-seam-target="channel:Channel analysis">/);
  const channel = source("components", "ChannelPanel.tsx");
  assert.equal(channel.match(/onOpenRequest\(/g)?.length, 1);
  assert.match(
    channel,
    /useEffect\(\(\) => onOpenRequest\("channel:Channel analysis", \(\) => setOpen\(true\)\), \[\]\);/,
  );
  assert.equal(channel.match(/const \[open, setOpen\] = useState\(false\);/g)?.length, 4, "every section keeps its local state");
});

test("the close button moves focus to the ? button before it dismisses", () => {
  const src = source("components", "FirstRunChecklist.tsx");
  assert.match(src, /focusTarget\(HELP_SELECTOR\);\s*setDismissed\(true\);/);
  assert.match(src, /const HELP_SELECTOR = '\[data-seam-target="toolbar:help"\]';/);
});
