/**
 * Review REACT-1: SolverControls and ResultExplorer unmount on every switch
 * to another mode tab, so a section the user expanded (Radio map,
 * Beamforming, Live & AI, Exports) must stay expanded after the remount.
 * Rendered with react-dom/server (no DOM needed). Run with `npm test`.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { markup } from "./renderMarkup";

import { Collapsible } from "../components/common";
import { Section } from "../components/SolverControls";
import { onOpenRequest, rememberOpen, rememberedOpen, requestOpen } from "../utils/sectionOpenMemory";

test("a remembered open state wins over the section default; unknown keys use the default", () => {
  assert.equal(rememberedOpen("test:unknown", false), false);
  assert.equal(rememberedOpen("test:unknown", true), true);
  rememberOpen("test:a", true);
  assert.equal(rememberedOpen("test:a", false), true);
  rememberOpen("test:a", false);
  assert.equal(rememberedOpen("test:a", true), false);
});

test("a solver section the user expanded is still expanded after an unmount and remount", () => {
  const render = () =>
    markup(Section, { title: "Radio map", defaultOpen: false, children: "body" });
  assert.match(render(), /aria-expanded="false"/);
  assert.match(render(), /display:none/);
  // What the caret's click records before the mode switch unmounts the section.
  rememberOpen("solver:Radio map", true);
  const remounted = render();
  assert.match(remounted, /aria-expanded="true"/);
  assert.doesNotMatch(remounted, /display:none/);
  rememberOpen("solver:Radio map", false);
});

test("a section the user collapsed stays collapsed after a remount", () => {
  rememberOpen("solver:Paths", false);
  const html = markup(Section, { title: "Paths", children: "body" });
  assert.match(html, /aria-expanded="false"/);
  rememberOpen("solver:Paths", true);
});

test("the Exports Collapsible is still open after an unmount and remount", () => {
  const render = () =>
    markup(Collapsible, { title: "Exports", rememberAs: "results:Exports", children: "rows" });
  assert.doesNotMatch(render(), /rows/);
  rememberOpen("results:Exports", true);
  assert.match(render(), /rows/);
  rememberOpen("results:Exports", false);
});

test("a Collapsible without a memory key keeps its local default", () => {
  rememberOpen("Exports", true);
  const html = markup(Collapsible, { title: "Exports", children: "rows" });
  assert.doesNotMatch(html, /rows/);
});

// ------------------------------------------- stage 4: open a mounted section

test("requestOpen notifies a subscribed listener", () => {
  let calls = 0;
  const off = onOpenRequest("test:listened", () => {
    calls += 1;
  });
  requestOpen("test:other");
  assert.equal(calls, 0, "another key does not notify");
  requestOpen("test:listened");
  assert.equal(calls, 1);
  assert.equal(rememberedOpen("test:listened", false), true, "the next mount opens too");
  off();
});

test("the unsubscribe stops notifications", () => {
  let calls = 0;
  const off = onOpenRequest("test:unsub", () => {
    calls += 1;
  });
  off();
  requestOpen("test:unsub");
  assert.equal(calls, 0);
});

test("a requested solver section renders open on its next mount", () => {
  rememberOpen("solver:Radio map", false);
  requestOpen("solver:Radio map");
  const html = markup(Section, { title: "Radio map", defaultOpen: false, children: "body" });
  assert.match(html, /aria-expanded="true"/);
  rememberOpen("solver:Radio map", false);
});

test("section headers carry their Show me target", () => {
  assert.match(
    markup(Section, { title: "Paths", children: "body" }),
    /<button class="solver-caret" aria-expanded="(true|false)" data-seam-target="solver:Paths">/,
  );
  assert.match(
    markup(Collapsible, { title: "Exports", rememberAs: "results:Exports", children: "rows" }),
    /<button[^>]*data-seam-target="results:Exports"[^>]*>/,
  );
  assert.match(
    markup(Collapsible, { title: "Run history", children: "rows" }),
    /<button[^>]*data-seam-target="results:Run history"[^>]*>/,
  );
});
