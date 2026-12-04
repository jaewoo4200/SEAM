/**
 * UI overhaul stage 5: which receivers count as co-located sensing receivers
 * (an rx within 1.0 m of any tx, the backend's rule in services/sensing.py).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { COLOCATED_SENSING_RX_M, colocatedSensingRxIds } from "../utils/sensingSites";
import { SAMPLE_DEMO_DEVICES, device } from "./fixtures/sampleDemoDevices";

test("the sample demo's three _rx receivers are co-located", () => {
  assert.equal(COLOCATED_SENSING_RX_M, 1.0);
  assert.deepEqual([...colocatedSensingRxIds(SAMPLE_DEMO_DEVICES)].sort(), ["tx_001_rx", "tx_002_rx", "tx_003_rx"]);
});

test("rx_001 is not", () => {
  assert.equal(colocatedSensingRxIds(SAMPLE_DEMO_DEVICES).has("rx_001"), false);
  assert.equal(colocatedSensingRxIds(SAMPLE_DEMO_DEVICES).has("tx_001"), false, "a TX is never grouped");
});

test("a 1.01 m rx is not, a 1.0 m rx is", () => {
  const tx = device("tx_a", "tx", [0, 0, 10]);
  const far = device("rx_far", "rx", [1.01, 0, 10]);
  const edge = device("rx_edge", "rx", [0, 1, 10]);
  const ids = colocatedSensingRxIds([tx, far, edge]);
  assert.equal(ids.has("rx_far"), false);
  assert.equal(ids.has("rx_edge"), true);
});

test("no tx means no co-located receivers", () => {
  assert.equal(colocatedSensingRxIds([device("rx_a", "rx", [0, 0, 0])]).size, 0);
  assert.equal(colocatedSensingRxIds([]).size, 0);
});
