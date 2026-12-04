import { motionLayers, useAppStore } from "../../store/appStore";

/** Select the receiver trajectory as the source of positions and rays. */
export function TrajectoryRaysToggle() {
  const trajectory = useAppStore((s) => s.trajectory);
  const showTrajectoryRays = useAppStore((s) => s.showTrajectoryRays);
  const toggleOverlay = useAppStore((s) => s.toggleOverlay);
  const has = !!trajectory?.samples.length;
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
  const has = scenario !== null && scenario.frames.length > 0;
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
