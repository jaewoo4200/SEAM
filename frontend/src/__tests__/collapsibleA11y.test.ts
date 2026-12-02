/**
 * Review REACT-2: the Collapsible header (Exports and 11 other sections) is a
 * real button, so keyboard and screen-reader users can reach and open it.
 * Rendered with react-dom/server (no DOM needed). Run with `npm test`.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server.browser";

import { Collapsible } from "../components/common";

test("the Collapsible header is a real button that announces its state", () => {
  const closed = renderToStaticMarkup(createElement(Collapsible, { title: "Exports" }, "rows"));
  assert.match(closed, /<button[^>]*type="button"[^>]*aria-expanded="false"[^>]*>/);
  assert.match(closed, /<button[^>]*>.*Exports.*<\/button>/);
  assert.doesNotMatch(closed, /rows/);
  const open = renderToStaticMarkup(createElement(Collapsible, { title: "Run history", defaultOpen: true }, "rows"));
  assert.match(open, /aria-expanded="true"/);
  assert.match(open, /rows/);
});
