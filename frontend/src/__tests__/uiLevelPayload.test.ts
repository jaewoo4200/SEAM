/**
 * UI overhaul stage 2 (P2): the level, the Results tab and the reveals are
 * view state. From the fixed store state of payloadIdentity.test.ts, every
 * combination sends the v0.1.19 request bodies of fixtures/payloadBodies.ts.
 */

import "./storeNodeGlobals";
import { test } from "node:test";
import assert from "node:assert/strict";

import { captureRequests } from "./storeNodeGlobals";
import type { CapturedRequest } from "./storeNodeGlobals";
import { useAppStore } from "../store/appStore";
import type { ResultsTab, UiLevel } from "../uiPrefs";
import { BASE_BODIES } from "./fixtures/payloadBodies";

type Captured = Record<string, CapturedRequest>;

/** Copied from payloadIdentity.test.ts (the fixture's store state). */
function arrangeFixedState(): void {
  const s = useAppStore.getState();
  s.setPathsConfig({ frequency_hz: 28e9, bandwidth_hz: 400e6, max_depth: 4, seed: 7 });
  s.setRadioMapConfig({ frequency_hz: 28e9, bandwidth_hz: 400e6, max_depth: 2 });
  s.setRadioMapConfig({
    radio_map: { ...useAppStore.getState().radioMapConfig.radio_map, metric: "sinr_db", cell_size_m: 2 },
  });
  s.setBeamArray({ bfTxRows: 4, bfTxCols: 8, bfRxRows: 1, bfRxCols: 2 });
  s.setBeamforming({ bfMode: "codebook_sweep", bfSweepStartDeg: -50, bfSweepStopDeg: 50, bfSweepStepDeg: 5 });
  useAppStore.setState({ projectId: "p_fixed", busy: null });
}

async function captureAll(): Promise<Captured> {
  const out: Captured = {};
  const pick = (seen: CapturedRequest[], fragment: string): CapturedRequest => {
    const hit = seen.find((r) => r.method === "POST" && r.url.includes(fragment));
    assert.ok(hit, `no POST ${fragment} was sent (saw ${seen.map((r) => r.url).join(", ")})`);
    return hit;
  };
  let seen = captureRequests();
  await useAppStore.getState().simulatePaths();
  out.paths = pick(seen, "/simulate/paths");
  seen = captureRequests();
  await useAppStore.getState().simulateRadioMap();
  out.radioMap = pick(seen, "/simulate/radio-map");
  seen = captureRequests();
  await useAppStore.getState().simulateScenario({
    num_frames: 12,
    dt_s: 0.5,
    include_paths: true,
    trajectory_result_id: "trajectory_fixed",
  });
  out.scenario = pick(seen, "/simulate/scenario");
  seen = captureRequests();
  await useAppStore.getState().runBeamforming();
  out.beamforming = pick(seen, "/simulate/beamforming");
  return out;
}

const CASES: { level: UiLevel; tab: ResultsTab }[] = [
  { level: "basic", tab: "links" },
  { level: "basic", tab: "all" },
  { level: "advanced", tab: "all" },
];

for (const { level, tab } of CASES) {
  test(`${level} + ${tab}: request bodies equal the v0.1.19 fixture`, async () => {
    arrangeFixedState();
    useAppStore.getState().setUiLevel(level);
    useAppStore.getState().setResultsTab(tab);
    useAppStore.getState().toggleReveal("solver:paths");
    assert.equal(useAppStore.getState().uiLevel, level);
    assert.equal(useAppStore.getState().resultsTab, tab);
    const captured = await captureAll();
    const base = BASE_BODIES as Captured;
    for (const key of ["paths", "radioMap", "scenario", "beamforming"]) {
      assert.equal(JSON.stringify(captured[key].body), JSON.stringify(base[key].body), `${key} body changed`);
      assert.equal(captured[key].url, base[key].url);
    }
    useAppStore.getState().toggleReveal("solver:paths");
  });
}

test("setUiLevel keeps the pathsConfig and radioMapConfig objects identical (===)", () => {
  arrangeFixedState();
  const { pathsConfig, radioMapConfig } = useAppStore.getState();
  useAppStore.getState().setUiLevel("advanced");
  useAppStore.getState().setUiLevel("basic");
  useAppStore.getState().setResultsTab("coverage");
  assert.equal(useAppStore.getState().pathsConfig, pathsConfig);
  assert.equal(useAppStore.getState().radioMapConfig, radioMapConfig);
});
