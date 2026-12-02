/**
 * One verb for the two solve actions: every button that starts a paths or a
 * radio-map solve reads "Simulate paths" / "Simulate radio map", taken from
 * one shared constant. "Compute paths" and "Simulate paths" used to be two
 * labels for the same action, which read as two different buttons.
 * Run with `npm test` (esbuild bundle + node --test, see p1Review.test.ts).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { SIMULATE_PATHS_LABEL, SIMULATE_RADIO_MAP_LABEL } from "../utils/solveActionLabels";

// The bundle runs from frontend/node_modules/.tmp/node-tests. Prefer the
// package.json npm ran (node_modules may be a junction into another checkout,
// so the bundle's own real path can point at the wrong src/).
const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "__tests__" ? [] : sourceFiles(p);
    return /\.tsx?$/.test(e.name) && !e.name.endsWith(".gen.d.ts") ? [p] : [];
  });
}

test("the two solve actions share one verb", () => {
  assert.equal(SIMULATE_PATHS_LABEL, "Simulate paths");
  assert.equal(SIMULATE_RADIO_MAP_LABEL, "Simulate radio map");
});

test("no source file names a solve button 'Compute paths' or 'Compute radio map'", () => {
  const files = sourceFiles(SRC);
  assert.ok(files.length > 20, `found only ${files.length} source files under ${SRC}`);
  const hits = files.flatMap((f) =>
    readFileSync(f, "utf8")
      .split(/\r?\n/)
      .map((line, i) => ({ line, at: `${f}:${i + 1}` }))
      .filter(({ line }) => /Compute (paths|radio map)/i.test(line))
      .map(({ at }) => at),
  );
  assert.deepEqual(hits, []);
});

test("the solve buttons take their label from the shared constants", () => {
  const uses = (file: string, name: string) =>
    readFileSync(join(SRC, "components", file), "utf8").includes(`{${name}}`);
  assert.ok(uses("Toolbar.tsx", "SIMULATE_PATHS_LABEL"), "Toolbar paths button");
  assert.ok(uses("SolverControls.tsx", "SIMULATE_PATHS_LABEL"), "Simulation > Paths button");
  assert.ok(uses("SolverControls.tsx", "SIMULATE_RADIO_MAP_LABEL"), "Simulation > Radio map button");
  assert.ok(uses("ResultExplorer.tsx", "SIMULATE_PATHS_LABEL"), "Results paths button");
  assert.ok(uses("ResultExplorer.tsx", "SIMULATE_RADIO_MAP_LABEL"), "Results radio map button");
});
