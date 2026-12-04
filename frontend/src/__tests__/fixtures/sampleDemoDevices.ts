// Device fixtures for the stage-5 scene-tree and Next steps tests: the Sample
// Demo's seven devices in scene order (backend demo_project.py build_scene).
import type { Device, Vec3 } from "../../types/api";

export function device(id: string, kind: "tx" | "rx", position: Vec3): Device {
  return {
    id,
    name: id,
    kind,
    position,
    orientation_deg: [0, 0, 0],
    power_dbm: 30,
    antenna: { pattern: "iso", polarization: "cross", num_rows: 1, num_cols: 1 },
    color: "#2e9bff",
  } as Device;
}

export const SAMPLE_DEMO_DEVICES: Device[] = [
  device("tx_001", "tx", [-9, 7, 10.5]),
  device("rx_001", "rx", [10, 0, 1.5]),
  device("tx_001_rx", "rx", [-9, 7, 10.5]),
  device("tx_002", "tx", [30, -30, 10]),
  device("tx_002_rx", "rx", [30, -30, 10]),
  device("tx_003", "tx", [35, 35, 10]),
  device("tx_003_rx", "rx", [35, 35, 10]),
];
