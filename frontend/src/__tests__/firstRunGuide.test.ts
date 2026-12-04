/**
 * UI overhaul stage 4 / 7: the checklist's steps are the "First 10 minutes"
 * guide's steps, in the same order and words. The EN guide has one
 * `### N. <title>` heading per step; the KO guide keeps the English title and
 * adds a gloss: `### N. <English title> (<Korean gloss>)`.
 *
 * The guide is rewritten in stage 7; until then this test is skipped (stage 7
 * removes the skip).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { FIRST_RUN_STEPS } from "../firstRunSteps";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");
const GUIDES = join(SRC, "..", "..", "docs", "guides");

/** `### N. rest` headings outside fenced code, in file order. */
function numberedHeadings(md: string): { n: number; rest: string }[] {
  const out: { n: number; rest: string }[] = [];
  let fenced = false;
  for (const line of md.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const m = /^### (\d+)\. (.+?)\s*$/.exec(line);
    if (m) out.push({ n: Number(m[1]), rest: m[2] });
  }
  return out;
}

const titles = FIRST_RUN_STEPS.map((s) => s.title);

test(
  "the EN getting_started headings are the checklist titles in order",
  { skip: "guide lands in stage 7" },
  () => {
    const heads = numberedHeadings(readFileSync(join(GUIDES, "getting_started.md"), "utf8"));
    assert.deepEqual(heads.map((h) => h.n), titles.map((_, i) => i + 1));
    assert.deepEqual(heads.map((h) => h.rest), titles);
  },
);

test(
  "the KO getting_started headings start with the same English titles in order",
  { skip: "guide lands in stage 7" },
  () => {
    const heads = numberedHeadings(readFileSync(join(GUIDES, "getting_started.ko.md"), "utf8"));
    assert.deepEqual(heads.map((h) => h.n), titles.map((_, i) => i + 1));
    heads.forEach((h, i) => {
      assert.ok(h.rest.startsWith(`${titles[i]} (`) && h.rest.endsWith(")"), `KO heading ${i + 1}: ${h.rest}`);
    });
  },
);
