/**
 * UI overhaul stage 5 (rename 7): backend error strings get a beginner form in
 * the error toast, with the raw text kept in brackets, at both levels. Rows are
 * tried in order; the first match wins; anything else passes through.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { friendlyMessage } from "../utils/friendlyErrors";

const SRC = process.env.npm_package_json
  ? resolve(dirname(process.env.npm_package_json), "src")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../../src");

const TX_TEXT = "This scene has no transmitter. Add one with +TX in the scene tree, then try again.";
const RX_TEXT = "This scene has no receiver. Add one with +RX in the scene tree, then try again.";

test("the trajectory receiver message (exact)", () => {
  const raw = "scene has no receiver to move along a trajectory";
  assert.equal(
    friendlyMessage(raw),
    `This scene has no receiver to move. Add one with +RX in the scene tree. (${raw})`,
  );
});

test("prefix 'scene has no transmitter' covers every backend variant", () => {
  for (const raw of [
    "scene has no transmitter",
    "scene has no transmitters",
    "scene has no transmitters; cannot compute a radio map",
    "scene has no transmitter to build a channel dataset from",
    "scene has no transmitter to replay the manifest against",
  ]) {
    assert.equal(friendlyMessage(raw), `${TX_TEXT} (${raw})`, raw);
  }
});

test("the stage-5 acceptance toast for Analyze with no TX", () => {
  assert.equal(
    friendlyMessage("scene has no transmitter"),
    "This scene has no transmitter. Add one with +TX in the scene tree, then try again. (scene has no transmitter)",
  );
});

test("prefix 'scene has no receiver'", () => {
  for (const raw of ["scene has no receiver", "scene has no receiver to move along the manifest frames"]) {
    assert.equal(friendlyMessage(raw), `${RX_TEXT} (${raw})`, raw);
  }
});

test("prefix 'sensing needs at least one tx and one rx device'", () => {
  const raw = "sensing needs at least one tx and one rx device (place an rx at the tx for monostatic sensing)";
  assert.equal(
    friendlyMessage(raw),
    `Sensing needs a TX and an RX. Add them with +TX and +RX in the scene tree. (${raw})`,
  );
});

test("'scene needs at least one tx and one rx' (exact)", () => {
  const raw = "scene needs at least one tx and one rx";
  assert.equal(friendlyMessage(raw), `This needs a TX and an RX. Add them with +TX and +RX in the scene tree. (${raw})`);
  assert.equal(friendlyMessage(`${raw} here`), `${raw} here`, "exact rows do not match a longer text");
});

test("anything else passes through unchanged", () => {
  for (const raw of [
    "device import failed: scene has no transmitter",
    "HTTP 500: boom",
    "ISAC needs at least one tx device",
    "",
  ]) {
    assert.equal(friendlyMessage(raw), raw);
  }
});

test("App renders the error toast through friendlyMessage (store error unchanged)", () => {
  const app = readFileSync(join(SRC, "App.tsx"), "utf8");
  assert.match(app, /toast\.kind === "error" \? friendlyMessage\(toast\.text\) : toast\.text/);
});

test("the material-impact section renders its inline error through friendlyMessage (row 5, review fix U-5F)", () => {
  // Row 5's text comes only from POST /material-impact, whose error the
  // section keeps in local state and shows inline, never in the store toast.
  const panel = readFileSync(join(SRC, "components/AISuggestionPanel.tsx"), "utf8");
  const section = panel.slice(panel.indexOf("function MaterialImpactSection()"));
  assert.match(section, /<div className="disambig-error">\{friendlyMessage\(error\)\}<\/div>/);
});
