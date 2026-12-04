/**
 * UI overhaul stage 2: the single table of Basic-hidden groups (blueprint 1.2)
 * and the call sites of its gates in the components.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ADVANCED_GROUPS, advancedLineText, namesPreview } from "../advancedGroups";
import type { AdvancedGroupId } from "../advancedGroups";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

/** Groups whose gates are not wired into the components yet. Stage 2 part B
 *  (U-2B) wired all nine gated groups; a later group starts here until its
 *  gates exist. The test below fails while a listed group already has a call
 *  site, so the set cannot go stale. */
const NOT_YET_WIRED = new Set<AdvancedGroupId>([]);

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...tsxFiles(full));
    else if (name.endsWith(".tsx")) out.push(full);
  }
  return out;
}

/** Every `group="…" part={n}` written in a component. */
function gateCallSites(): { group: string; part: number; file: string }[] {
  const sites: { group: string; part: number; file: string }[] = [];
  for (const file of tsxFiles(join(SRC, "components"))) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/group="([^"]+)"\s+part=\{(\d+)\}/g)) {
      sites.push({ group: m[1], part: Number(m[2]), file });
    }
  }
  return sites;
}

/** Every `group="…"` written in a component (lines and gates). */
function groupMentions(): string[] {
  const ids: string[] = [];
  for (const file of tsxFiles(join(SRC, "components"))) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/\bgroup="([a-z]+:[a-z]+)"/g)) ids.push(m[1]);
  }
  return ids;
}

test("line text uses singular and plural nouns", () => {
  assert.equal(advancedLineText(1, "option"), "1 advanced option");
  assert.equal(advancedLineText(2, "option"), "2 advanced options");
  assert.equal(advancedLineText(1, "section"), "1 advanced section");
  assert.equal(advancedLineText(3, "section"), "3 advanced sections");
  assert.equal(advancedLineText(2, "card"), "2 advanced cards");
  assert.equal(advancedLineText(4, "action"), "4 advanced actions");
  assert.equal(advancedLineText(1, "action"), "1 advanced action");
});

test("names preview shows three names and an ellipsis", () => {
  assert.equal(namesPreview(["Engine", "Seed"]), "Engine, Seed");
  assert.equal(namesPreview(["A", "B", "C"]), "A, B, C");
  assert.equal(namesPreview(["A", "B", "C", "D"]), "A, B, C, …");
  assert.equal(namesPreview([]), "");
});

test("the groups, nouns and names are the blueprint's table", () => {
  assert.deepEqual(Object.keys(ADVANCED_GROUPS), [
    "solver:global",
    "solver:paths",
    "solver:radiomap",
    "solver:live",
    "results:research",
    "results:exports",
    "channel:live",
    "channel:advanced",
    "scenario:sensing",
    "toolbar:actions",
    "motion:classic",
    "metrics:exports",
  ]);
  // Q13: the Metrics dashboard's per-figure buttons (a context, no gate part).
  assert.deepEqual(ADVANCED_GROUPS["metrics:exports"], {
    noun: "option",
    names: ["Figure export (PNG / SVG / CSV)"],
    parts: [],
  });
  assert.deepEqual(ADVANCED_GROUPS["solver:global"], { noun: "option", names: ["Engine", "Seed"], parts: [1, 2] });
  assert.equal(ADVANCED_GROUPS["solver:paths"].names.length, 14);
  assert.equal(
    `${advancedLineText(14, ADVANCED_GROUPS["solver:paths"].noun)}: ${namesPreview(ADVANCED_GROUPS["solver:paths"].names)}`,
    "14 advanced options: Max depth, Samples / it (log 10), Candidate paths / source, …",
  );
  assert.deepEqual(ADVANCED_GROUPS["solver:radiomap"].names.slice(0, 1), ["Radio map every"]);
  assert.equal(ADVANCED_GROUPS["solver:radiomap"].names.length, 11);
  assert.deepEqual(ADVANCED_GROUPS["solver:live"], { noun: "section", names: ["Live & AI"], parts: [1] });
  assert.deepEqual(ADVANCED_GROUPS["results:research"].parts, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(ADVANCED_GROUPS["results:exports"], { noun: "option", names: ["Sensing dataset"], parts: [1] });
  assert.equal(ADVANCED_GROUPS["channel:live"].names.length, 6);
  assert.deepEqual(ADVANCED_GROUPS["channel:advanced"].names, [
    "Channel sweep",
    "Doppler-time spectrogram",
    "Flight-log validation",
  ]);
  // Part 1: the checkbox and its form; part 2: the Retrack button, which sits
  // in the Simulate scenario row (one gate cannot hold both).
  assert.deepEqual(ADVANCED_GROUPS["scenario:sensing"], { noun: "option", names: ["Sensing (ISAC)"], parts: [1, 2] });
  assert.deepEqual(ADVANCED_GROUPS["toolbar:actions"], {
    noun: "action",
    names: ["Sensing solve", "Sensing dataset (.npz)", "AODT export (parquet)", "AODT import (parquet)"],
    parts: [],
  });
  assert.deepEqual(ADVANCED_GROUPS["motion:classic"], {
    noun: "card",
    names: ["UE trajectory", "Scenario playback"],
    parts: [],
  });
});

test("every group id used in a component exists in ADVANCED_GROUPS", () => {
  for (const id of groupMentions()) {
    assert.ok(id in ADVANCED_GROUPS, `unknown advanced group ${id}`);
  }
});

test("every (group, part) pair in the components matches ADVANCED_GROUPS[group].parts exactly once", () => {
  const sites = gateCallSites();
  for (const site of sites) {
    assert.ok(site.group in ADVANCED_GROUPS, `unknown advanced group ${site.group} in ${site.file}`);
  }
  for (const [id, def] of Object.entries(ADVANCED_GROUPS) as [AdvancedGroupId, (typeof ADVANCED_GROUPS)[AdvancedGroupId]][]) {
    const parts = sites.filter((s) => s.group === id).map((s) => s.part).sort((a, b) => a - b);
    if (NOT_YET_WIRED.has(id)) {
      assert.deepEqual(parts, [], `${id} has call sites: remove it from NOT_YET_WIRED`);
      continue;
    }
    assert.deepEqual(parts, def.parts, `gate parts of ${id}`);
  }
});
