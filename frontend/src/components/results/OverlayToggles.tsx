import { motionLayers, useAppStore } from "../../store/appStore";
import type { AppState } from "../../store/appStore";

/** The UE trajectory toggle has data to show (it is disabled otherwise). */
export function trajectoryRaysAvailable(state: Pick<AppState, "trajectory">): boolean {
  return !!state.trajectory?.samples.length;
}

/** The Scenario toggle has data to show (it is disabled otherwise). */
export function scenarioOverlayAvailable(state: Pick<AppState, "scenario">): boolean {
  return state.scenario !== null && state.scenario.frames.length > 0;
}

/** Select the receiver trajectory as the source of positions and rays. */
export function TrajectoryRaysToggle() {
  const trajectory = useAppStore((s) => s.trajectory);
  const showTrajectoryRays = useAppStore((s) => s.showTrajectoryRays);
  const toggleOverlay = useAppStore((s) => s.toggleOverlay);
  const has = trajectoryRaysAvailable({ trajectory });
  return (
    <label
      className={has ? "" : "disabled"}
      title="Show receivers at their trajectory waypoints. Rays shows the paths for this frame."
    >
      <input
        type="checkbox"
        checked={showTrajectoryRays}
        disabled={!has}
        onChange={() => toggleOverlay("trajectoryRays")}
      />{" "}
      UE trajectory
    </label>
  );
}

/** "Scenario" checkbox in the overlay-toggles row: mirrors Rays/Radio map.
 *  Checking it hands the device/actor layers to scenario playback. */
export function ScenarioOverlayToggle() {
  const scenario = useAppStore((s) => s.scenario);
  const showScenario = useAppStore((s) => s.showScenario);
  const has = scenarioOverlayAvailable({ scenario });
  return (
    <label className={has ? "" : "disabled"} title="Scenario playback replaces the static devices/actors while ON">
      <input
        type="checkbox"
        checked={showScenario}
        disabled={!has}
        onChange={() => useAppStore.setState(motionLayers(showScenario ? "static" : "scenario"))}
      />{" "}
      Scenario
    </label>
  );
}
