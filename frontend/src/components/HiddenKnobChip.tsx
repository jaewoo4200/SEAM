/**
 * "Advanced settings in use: …" under the Simulation title (Basic only,
 * blueprint 1.3). The only component that reads the chip's inputs: each one
 * with its own selector (stable references), so playback frame ticks do not
 * re-render the Simulation card that hosts it.
 */

import { useMemo } from "react";
import { useAppStore } from "../store/appStore";
import { presetForEnvironment } from "../envPresets";
import { hiddenKnobsInUse } from "../utils/hiddenKnobs";
import type { SimulationConfig } from "../types/api";
import { AdvancedChip } from "./Advanced";

const NO_STORED: SimulationConfig[] = [];
const NO_OVERLAY: Partial<SimulationConfig> = {};

export default function HiddenKnobChip() {
  const uiLevel = useAppStore((s) => s.uiLevel);
  const pathsConfig = useAppStore((s) => s.pathsConfig);
  const radioMapConfig = useAppStore((s) => s.radioMapConfig);
  const scene = useAppStore((s) => s.scene);
  const radioMapIntervalSec = useAppStore((s) => s.radioMapIntervalSec);
  const liveMode = useAppStore((s) => s.liveMode);
  const sendScreenshot = useAppStore((s) => s.sendScreenshot);
  const revealed = useAppStore((s) => s.revealed);

  const storedConfigs = scene?.simulation_configs ?? NO_STORED;
  // The same overlay openProject / applyEnvPreset put on the configs.
  const envOverlay = useMemo(
    () => (scene ? presetForEnvironment(scene.environment, scene).paths : NO_OVERLAY),
    [scene],
  );
  const names = useMemo(
    () =>
      uiLevel === "advanced"
        ? []
        : hiddenKnobsInUse({
            pathsConfig,
            radioMapConfig,
            storedConfigs,
            envOverlay,
            radioMapIntervalSec,
            liveMode,
            sendScreenshot,
            revealed,
          }),
    [pathsConfig, radioMapConfig, storedConfigs, envOverlay, radioMapIntervalSec, liveMode, sendScreenshot, revealed, uiLevel],
  );
  return <AdvancedChip names={names} />;
}
