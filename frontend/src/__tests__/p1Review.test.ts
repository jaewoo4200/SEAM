/**
 * v0.1.17 review-fix tests of the frontend helpers (owner FE). The frontend
 * has no test runner: `npm test` bundles src/__tests__/*.test.ts with the
 * esbuild that vite already installs and runs node's own `node --test` (CI).
 * Not imported by the app, so vite never bundles it; tsc -b type-checks it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { defaultSimConfig, normalizeConfig, sameSolverConfig } from "../simConfig";
import {
  MAX_RETRACK_ROWS_PER_LINK,
  localPeakIndices,
  planRetrack,
  retrackFusion,
  truthBlindIndices,
} from "../utils/scenarioSensing";
import { MAX_RETRACK_DETECTIONS } from "../types/api";
import type {
  RetrackDetection,
  ScenarioResultSet,
  SensingDetection,
  SensingLinkReport,
} from "../types/api";

// ------------------------------------------------------------ fixtures

function det(
  tx: string,
  rx: string,
  tau: number,
  nu: number,
  statistic: number,
  snrEst: number | null = 10,
): SensingDetection {
  return {
    tx_id: tx,
    rx_id: rx,
    cell_tau: tau,
    cell_nu: nu,
    delay_ns: tau,
    range_sum_m: 100 + tau,
    doppler_hz: nu * 10,
    statistic,
    threshold: 1,
    power_db: 0,
    snr_est_db: snrEst,
  };
}

function link(tx: string, rx: string, target: string, range: number, snr: number): SensingLinkReport {
  return {
    tx_id: tx,
    rx_id: rx,
    target_id: target,
    path_id: "p",
    num_echoes: 1,
    multipath: false,
    bistatic_range_m: range,
    doppler_hz: 5,
    echo_power_dbm: -90,
    snr_db: snr,
    measured_range_m: range,
    measured_doppler_hz: 5,
    range_bin: 0,
    doppler_bin: 0,
    detected: true,
    reason: "detected",
  };
}

function scenario(
  frames: { links: SensingLinkReport[]; detections?: SensingDetection[] | null }[],
  sensingMeta: Record<string, unknown>,
  backend = "mock",
): ScenarioResultSet {
  return {
    result_id: "run_a",
    kind: "scenario",
    backend,
    simulation_config_id: "default",
    created_at: null,
    warnings: [],
    metadata: { sensing: sensingMeta },
    frames: frames.map((f, i) => ({
      index: i,
      time_s: i * 0.1,
      sensing: { echoes: [], links: f.links, estimates: [], detections: f.detections ?? null },
    })),
  } as unknown as ScenarioResultSet;
}

const CFAR_META = {
  target_ids: ["uav_01"],
  targets: {},
  options: { detection: { mode: "cfar", max_detections_per_link: 2 } },
  detection: {
    mode: "cfar",
    map: { zero_pad: 1, shape: [16, 64] },
    stored_selection: { max_detections_per_link: 2 },
  },
};

// ---------------------------------------------- cluster 1: deterministic

test("normalizeConfig keeps a stored deterministic flag", () => {
  // Arrange
  const stored = { ...defaultSimConfig(), deterministic: true };
  // Act
  const out = normalizeConfig(stored);
  // Assert
  assert.equal(out.deterministic, true);
});

test("normalizeConfig leaves the deterministic key out while it is false", () => {
  const out = normalizeConfig({ ...defaultSimConfig(), deterministic: false });
  assert.equal("deterministic" in out, false);
  assert.equal("deterministic" in normalizeConfig(defaultSimConfig()), false);
});

test("sameSolverConfig tells configs apart that differ only in deterministic", () => {
  const base = defaultSimConfig();
  assert.equal(sameSolverConfig({ ...base, deterministic: true }, base), false);
  assert.equal(sameSolverConfig({ ...base, deterministic: false }, base), true);
});

// ------------------------------------- cluster 2: truth-free retrack rows

test("truthBlindIndices keeps the first cap stored detections of each link", () => {
  const ds = [
    det("t", "a", 1, 0, 9),
    det("t", "a", 5, 0, 8),
    det("t", "a", 9, 0, 1), // gate-forced (past the cap of 2)
    det("t", "b", 1, 0, 7),
  ];
  assert.deepEqual(truthBlindIndices(ds, 2), [0, 1, 3]);
  assert.throws(() => truthBlindIndices(ds, 0));
});

test("localPeakIndices drops a weaker neighbour within the radius, also across the wrap", () => {
  const ds = [
    det("t", "a", 10, 0, 9), // peak
    det("t", "a", 11, 0, 5), // neighbour of 0: not a peak
    det("t", "a", 20, 0, 4), // isolated peak
    det("t", "a", 63, -8, 6), // peak (wraps next to the one below)
    det("t", "a", 0, 7, 3), // circular neighbour of 3 (tau 0 ~ 63, nu 7 ~ -8 mod 16)
    det("t", "b", 11, 0, 1), // other link: unaffected by link a
  ];
  assert.deepEqual(localPeakIndices(ds, 1, 64, 16), [0, 2, 3, 5]);
});

test("localPeakIndices breaks statistic ties toward the earlier detection", () => {
  const ds = [det("t", "a", 10, 0, 5), det("t", "a", 11, 0, 5)];
  assert.deepEqual(localPeakIndices(ds, 1, 64, 16), [0]);
});

test("a truth-free retrack of an oracle CFAR run sends the truth-blind peaks with their estimated SNR", () => {
  // Arrange: the oracle link report carries the TRUE SNR (30 dB); the
  // detector's estimates are 12 / 11 / 4 dB.
  const s = scenario(
    [
      {
        links: [link("t", "a", "uav_01", 110, 30)],
        detections: [
          det("t", "a", 10, 0, 9, 12),
          det("t", "a", 30, 2, 8, 11),
          det("t", "a", 11, 0, 50, 40), // gate-forced: past the cap, never sent
          det("t", "b", 40, 1, 3, 4),
        ],
      },
    ],
    CFAR_META,
  );
  // Act
  const plan = planRetrack(s, "gnn");
  // Assert
  assert.equal(plan.blocked, null);
  const rows = plan.rows as RetrackDetection[];
  assert.deepEqual(
    rows.map((r) => [r.tx_id, r.rx_id, r.range_sum_m, r.doppler_hz, r.snr_db]),
    [
      ["t", "a", 110, 0, 12],
      ["t", "a", 130, 20, 11],
      ["t", "b", 140, 10, 4],
    ],
  );
  assert.ok(rows.every((r) => r.target_id === undefined && r.multipath === undefined));
  assert.ok(rows.every((r) => r.snr_db !== 30 && r.snr_db !== 40));
});

test("the oracle retrack of a CFAR run still replays its labelled link reports", () => {
  const s = scenario(
    [{ links: [link("t", "a", "uav_01", 110, 30)], detections: [det("t", "a", 10, 0, 9)] }],
    CFAR_META,
  );
  const plan = planRetrack(s, "oracle");
  assert.equal(plan.blocked, null);
  assert.deepEqual(plan.rows?.map((r) => [r.range_sum_m, r.snr_db, r.target_id]), [
    [110, 30, "uav_01"],
  ]);
});

test("a threshold run keeps its detected link reports as truth-free input", () => {
  const s = scenario([{ links: [link("t", "a", "uav_01", 110, 30)] }], {
    target_ids: ["uav_01"],
    targets: {},
    options: {},
  });
  const plan = planRetrack(s, "nn");
  assert.equal(plan.blocked, null);
  assert.equal(plan.rows?.length, 1);
});

test("the cap falls back to the run options and then to 256 when stored_selection is absent", () => {
  const meta = {
    ...CFAR_META,
    detection: { mode: "cfar", map: { zero_pad: 1, shape: [16, 64] } },
    options: { detection: { mode: "cfar", max_detections_per_link: 1 } },
  };
  const frames = [
    { links: [], detections: [det("t", "a", 10, 0, 9), det("t", "a", 40, 0, 8)] },
  ];
  assert.equal(planRetrack(scenario(frames, meta), "gnn").rows?.length, 1);
  const noCap = { ...meta, options: { detection: { mode: "cfar" } } };
  assert.equal(planRetrack(scenario(frames, noCap), "gnn").rows?.length, 2);
});

test("a CFAR run without the map shape blocks the truth-free retrack and says why", () => {
  const meta = { ...CFAR_META, detection: { mode: "cfar", map: { zero_pad: 1 } } };
  const s = scenario([{ links: [], detections: [det("t", "a", 10, 0, 9)] }], meta);
  const plan = planRetrack(s, "jpda");
  assert.equal(plan.rows, null);
  assert.match(plan.blocked ?? "", /map shape/);
});

test("a retrack result without association records blocks the truth-free retrack", () => {
  const s = scenario([{ links: [link("t", "a", "uav_01", 110, 30)] }], CFAR_META, "retrack");
  const plan = planRetrack(s, "gnn");
  assert.equal(plan.rows, null);
  assert.match(plan.blocked ?? "", /source run/);
  assert.equal(planRetrack(s, "oracle").blocked, null);
});

test("more rows than the per-link cap of the retrack route block the request", () => {
  const many = Array.from({ length: MAX_RETRACK_ROWS_PER_LINK + 1 }, (_, k) =>
    link("t", "a", `uav_${k}`, 100 + k, 20),
  );
  const s = scenario([{ links: many }], { target_ids: [], targets: {}, options: {} });
  const plan = planRetrack(s, "oracle");
  assert.equal(plan.rows, null);
  assert.match(plan.blocked ?? "", /1024/);
});

test("more rows than the per-request limit of the retrack route block the request", () => {
  // Arrange: 100 links x 1001 rows, every link under the per-link cap.
  const perLink = Math.ceil((MAX_RETRACK_DETECTIONS + 1) / 100);
  const many = Array.from({ length: 100 * perLink }, (_, k) =>
    link("t", `r${k % 100}`, `uav_${k}`, 100 + k, 20),
  );
  const s = scenario([{ links: many }], { target_ids: [], targets: {}, options: {} });
  assert.ok(perLink <= MAX_RETRACK_ROWS_PER_LINK && many.length > MAX_RETRACK_DETECTIONS);

  // Act
  const plan = planRetrack(s, "oracle");

  // Assert (no deepEqual on 100k rows: its failure diff would take minutes)
  assert.ok(plan.rows === null, `expected blocked, got ${plan.rows?.length} rows`);
  assert.match(plan.blocked ?? "", /100000 per request/);
});

// ------------------------------------------------- cluster 3: tie-break

test("the retrack always sends the form's tie-break, Ground included", () => {
  assert.deepEqual(retrackFusion("ground"), { tie_break: "ground" });
  assert.deepEqual(retrackFusion("prior"), { tie_break: "prior" });
});
