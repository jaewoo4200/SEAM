/**
 * UI overhaul stage 3: static markup of the Results tab strip and of what each
 * tab shows (blueprint 1.4, stage 3). Rendered with react-dom/server against
 * the store's initial state (no DOM).
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { useAppStore } from "../store/appStore";
import type { AppState } from "../store/appStore";
import ResultsTabs from "../components/ResultsTabs";
import { markup } from "./renderMarkup";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

function serveState(partial: Partial<AppState>): void {
  Object.assign(useAppStore.getInitialState(), partial);
}

/** The opening tags of the strip's buttons, in order. */
function tabButtons(html: string): string[] {
  return html.match(/<button[^>]*>[^<]*<\/button>/g) ?? [];
}

test("tab strip has role tablist, tabs with aria-selected and aria-controls results-tabpanel", () => {
  serveState({ uiLevel: "advanced", resultsTab: "all", mode: "results" });
  const html = markup(ResultsTabs, {});
  assert.match(html, /^<div class="results-tabs" role="tablist" aria-label="Results sections">/);
  const buttons = tabButtons(html);
  assert.deepEqual(
    buttons.map((b) => b.replace(/<[^>]*>/g, "")),
    ["Links", "Coverage", "Motion", "Sensing", "Data", "All"],
  );
  for (const b of buttons) {
    assert.match(b, /^<button type="button" role="tab" id="results-tab-[a-z]+"/);
    assert.match(b, /aria-controls="results-tabpanel"/);
    assert.match(b, / title="[^"]+"/);
    assert.doesNotMatch(b, /disabled/);
  }
  assert.match(buttons[5], /id="results-tab-all" aria-selected="true"/);
  assert.match(buttons[5], /class="active"/);
  for (const b of buttons.slice(0, 5)) {
    assert.match(b, /aria-selected="false"/);
    assert.doesNotMatch(b, /class=/);
  }
  assert.match(buttons[0], /title="Paths, beamforming, channel analysis and metrics of TX → RX links"/);
});

test("the active tab has tabIndex 0 and the others -1", () => {
  serveState({ uiLevel: "basic", resultsTab: "coverage", mode: "results" });
  const buttons = tabButtons(markup(ResultsTabs, {}));
  assert.deepEqual(
    buttons.map((b) => b.replace(/<[^>]*>/g, "")),
    ["Links", "Coverage", "Motion", "Data", "All"],
  );
  assert.deepEqual(
    buttons.map((b) => b.match(/tabindex="(-?\d)"/)?.[1]),
    ["-1", "0", "-1", "-1", "-1"],
  );
});

test("App renders the strip and a tabpanel around the Results column, PanelHost stays outside", () => {
  const app = readFileSync(join(SRC, "App.tsx"), "utf8");
  assert.match(
    app,
    /<ResultsTabs \/>\s*<div\s+id="results-tabpanel"\s+role="tabpanel"\s+aria-labelledby=\{`results-tab-\$\{resultsTab\}`\}\s+className="results-tabpanel"\s*>\s*<SolverControls key=\{`sc-\$\{projectId\}`\} \/>\s*<ResultExplorer key=\{`re-\$\{projectId\}`\} \/>\s*<\/div>/,
  );
  // The right-docked cards keep their parent: the aside, after {rightPanel}.
  assert.match(app, /\{rightPanel\}[\s\S]*?<PanelHost side="right" \/>\s*<\/aside>/);
});
