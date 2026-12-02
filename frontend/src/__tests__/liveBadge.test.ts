/**
 * Review REACT-5: the Live & AI header shows LIVE only while the section is
 * collapsed; once open, the badge next to the Live sync checkbox is the one.
 * Rendered with react-dom/server (no DOM needed). Run with `npm test`.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";

import { Section } from "../components/SolverControls";
import { rememberOpen } from "../utils/sectionOpenMemory";
import { markup } from "./renderMarkup";

const badge = createElement("span", { className: "live-badge" }, "LIVE");

test("header-only actions show while a section is collapsed", () => {
  rememberOpen("solver:Live & AI", false);
  const html = markup(Section, { title: "Live & AI", defaultOpen: false, collapsedActions: badge, children: "body" });
  assert.equal(html.match(/live-badge/g)?.length, 1);
});

test("header-only actions hide once the section is open", () => {
  rememberOpen("solver:Live & AI", true);
  const html = markup(Section, { title: "Live & AI", defaultOpen: false, collapsedActions: badge, children: "body" });
  assert.doesNotMatch(html, /live-badge/);
  rememberOpen("solver:Live & AI", false);
});
