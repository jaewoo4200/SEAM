/**
 * The Motion card's fitted dt on the Starter with the guides' route
 * (getting_started §6, TUTORIAL §8, the 20_motion_card shot): rx_001 walks
 * 15 m at 1.5 m/s (10 s) and the Starter's car drives its 60 m loop at 5 m/s
 * (3 s per 15 m leg, 12 s per pass). A looping actor enters the fit with one
 * pass, so the car sets dt: 20 frames span 12 s and the car moves about 3 m
 * per frame (the Sample Demo's car, 0.5 s per leg, moved about 16 m).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { fitDtToMotion, scenarioDurationHint } from "../utils/motionPanels";
import { dtDisplay } from "../utils/motionCard";
import type { Actor, Device, Scene } from "../types/api";

const RX: Device = {
  id: "rx_001",
  name: "Street RX",
  kind: "rx",
  position: [10, 0, 1.5],
  orientation_deg: [0, 0, 0],
  velocity_m_s: null,
  power_dbm: 0,
  antenna: { pattern: "iso", polarization: "V", num_rows: 1, num_cols: 1 },
  color: "#2e9bff",
  route: { waypoints: [[10, 0, 1.5], [25, 0, 1.5]], dt_s: 1, speed_m_s: 1.5, mode: "once" },
} as unknown as Device;

function car(dtS: number): Actor {
  return {
    id: "car_001",
    name: "Sedan",
    kind: "car",
    position: [-30, 0, 0],
    orientation_deg: [0, 0, 0],
    trajectory: {
      waypoints: [[-30, 0, 0], [-15, 0, 0], [0, 0, 0], [15, 0, 0], [30, 0, 0]],
      dt_s: dtS,
      loop: true,
    },
    attached_device_ids: [],
  } as unknown as Actor;
}

const scene = (carDtS: number) =>
  ({ scene_id: "starter", prims: [], devices: [RX], actors: [car(carDtS)], simulation_configs: [], result_sets: [] }) as unknown as Scene;

test("on the Starter, the car's 12 s pass sets the fitted dt of the guides' route", () => {
  const dt = fitDtToMotion(scene(3), 20);
  assert.equal(dt, 12 / 19);
  assert.equal(dtDisplay(dt ?? 0), "0.632");
  // The car's step per frame: 5 m/s x dt.
  assert.ok(Math.abs(5 * (dt ?? 0) - 3.158) < 1e-3);
  // A dt fitted to the route alone (10 / 19 s) leaves the car's pass longer:
  // the card says so and Fit to routes sets 12 / 19 s.
  const hint = scenarioDurationHint(scene(3), 20, 10 / 19);
  assert.equal(hint?.text, "Scenario covers 10.0 s; car_001's path takes 12.0 s (one pass).");
  assert.equal(hint?.fitDtS, 12 / 19);
});

test("with the Sample Demo's car pace the route set dt, and the car wrapped five times", () => {
  const dt = fitDtToMotion(scene(0.5), 20);
  assert.equal(dt, 10 / 19);
  assert.ok(Math.abs(30 * (dt ?? 0) - 15.789) < 1e-3, "about 16 m per frame at 30 m/s");
});
