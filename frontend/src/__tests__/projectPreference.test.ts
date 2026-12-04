/**
 * UI overhaul stage 5: which project the first load opens (blueprint stage 5,
 * utils/projectPreference.ts). A fresh profile prefers the Starter; an existing
 * profile (also an automated or storage-blocked browser) keeps the v0.1.19
 * order: last project, Sample Demo, first project.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { stubResponses } from "./storeNodeGlobals";
import { preferredProjectId } from "../utils/projectPreference";
import { useAppStore } from "../store/appStore";

const list = (...ids: string[]) => ids.map((project_id) => ({ project_id }));

// ------------------------------------------------------------- fresh profile

test("fresh: the remembered project wins when it is listed", () => {
  assert.equal(preferredProjectId(list("lab_room", "sample_demo", "starter"), "lab_room", true), "lab_room");
});

test("fresh: without a remembered project the Starter opens first", () => {
  assert.equal(preferredProjectId(list("lab_room", "sample_demo", "starter"), null, true), "starter");
});

test("fresh: a stale remembered id falls back to the Starter", () => {
  assert.equal(preferredProjectId(list("sample_demo", "starter"), "gone", true), "starter");
});

test("fresh: without a Starter the Sample Demo opens", () => {
  assert.equal(preferredProjectId(list("lab_room", "sample_demo"), null, true), "sample_demo");
});

test("fresh: without Starter and Sample Demo the first project opens; an empty list gives null", () => {
  assert.equal(preferredProjectId(list("lab_room", "osm_a"), null, true), "lab_room");
  assert.equal(preferredProjectId([], null, true), null);
  assert.equal(preferredProjectId([], "lab_room", false), null);
});

// ---------------------------------------------------------- existing profile

test("an existing profile with a stale last id opens sample_demo, not starter", () => {
  assert.equal(preferredProjectId(list("lab_room", "sample_demo", "starter"), "gone", false), "sample_demo");
  assert.equal(preferredProjectId(list("lab_room", "sample_demo", "starter"), null, false), "sample_demo");
});

test("an existing profile without sample_demo opens the first project", () => {
  assert.equal(preferredProjectId(list("lab_room", "starter"), null, false), "lab_room");
});

test("an existing profile reopens its remembered project", () => {
  assert.equal(preferredProjectId(list("sample_demo", "starter"), "starter", false), "starter");
});

// ------------------------------------------------------------- init() wiring

async function initOpens(fresh: boolean, last: string | null): Promise<string[]> {
  const opened: string[] = [];
  if (last === null) localStorage.removeItem("stw.lastProject.v1");
  else localStorage.setItem("stw.lastProject.v1", last);
  useAppStore.setState({
    uiFresh: fresh,
    openProject: async (pid: string) => void opened.push(pid),
  });
  stubResponses([
    { method: "GET", match: /\/api\/projects$/, body: list("lab_room", "sample_demo", "starter") },
    { method: "GET", match: "/health", body: {} },
    { method: "GET", match: "/engines", body: { engines: [] } },
  ]);
  await useAppStore.getState().init();
  return opened;
}

test("init on a fresh profile opens the Starter", async () => {
  assert.deepEqual(await initOpens(true, null), ["starter"]);
});

test("init on an existing profile opens the Sample Demo", async () => {
  assert.deepEqual(await initOpens(false, null), ["sample_demo"]);
  assert.deepEqual(await initOpens(false, "lab_room"), ["lab_room"]);
  localStorage.removeItem("stw.lastProject.v1");
});
