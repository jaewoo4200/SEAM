/**
 * Where the viewport draws each device. One rule for every view: one device =
 * one marker, positioned by the active clock (scenario, UE trajectory, GT vs
 * DT playback) or by a solve-free route preview, else by the drag preview,
 * else at its authored position. Pure (no store, no three.js) so node tests
 * pin it; Viewer3D's Devices reads it.
 */
import type {
  Device,
  DeviceRoute,
  PlaybackResultSet,
  ScenarioResultSet,
  TrajectoryResultSet,
  Vec3,
} from "../types/api";
import { samplesForUe, trajectoryUeIds } from "../trajectoryUtils";
import { routePositionAt } from "./deviceRoute";

export interface ClockPoseInput {
  /** The motion view the viewport draws (communicationRays.motionViewActive). */
  active: { scenario: boolean; trajectory: boolean; playback: boolean };
  scenario: ScenarioResultSet | null;
  scenarioFrame: number;
  trajectory: TrajectoryResultSet | null;
  trajFrame: number;
  trajUeFrames: Record<string, number>;
  playback: PlaybackResultSet | null;
  playbackFrame: number;
  preview: { deviceId: string; timeS: number; route: DeviceRoute } | null;
  deviceIds: string[];
}

function clampIndex(i: number, n: number): number {
  return Math.max(0, Math.min(n - 1, i));
}

/** Poses the active clock gives scene devices. A device absent from the map
 *  is drawn at its drag-preview or authored position. */
export function clockDevicePoses(s: ClockPoseInput): Map<string, Vec3> {
  const ids = new Set(s.deviceIds);
  const poses = new Map<string, Vec3>();
  if (s.active.scenario && s.scenario && s.scenario.frames.length > 0) {
    const frame = s.scenario.frames[clampIndex(s.scenarioFrame, s.scenario.frames.length)];
    for (const st of frame.device_states) if (ids.has(st.id)) poses.set(st.id, st.position);
    return poses;
  }
  if (s.active.trajectory && s.trajectory) {
    for (const id of trajectoryUeIds(s.trajectory)) {
      if (!ids.has(id)) continue;
      const samples = samplesForUe(s.trajectory, id);
      if (samples.length === 0) continue;
      poses.set(id, samples[clampIndex(s.trajUeFrames[id] ?? s.trajFrame, samples.length)].position);
    }
    return poses;
  }
  if (s.active.playback && s.playback && s.playback.frames.length > 0) {
    if (ids.has(s.playback.rx_id)) {
      const frame = s.playback.frames[clampIndex(s.playbackFrame, s.playback.frames.length)];
      poses.set(s.playback.rx_id, frame.rx_position);
    }
    return poses;
  }
  if (s.preview && ids.has(s.preview.deviceId)) {
    poses.set(s.preview.deviceId, routePositionAt(s.preview.route, s.preview.timeS));
  }
  return poses;
}

/** The marker pose: clock, then drag preview, then authored position. */
export function devicePoseOf(d: Device, clock: ReadonlyMap<string, Vec3>, dragPreviewPose: Vec3 | null): Vec3 {
  return clock.get(d.id) ?? dragPreviewPose ?? d.position;
}

/** Where a drag puts device `d` right now, or null when it is not dragged:
 *  the ray preview's move (Auto update with Paths shown) of the device or of
 *  the actor it rides (by the actor's delta), else the gizmo's live position
 *  (`live`, tracked whatever Auto update says), so the dashed route moves
 *  with the marker in every state. */
export function deviceDragPose(
  d: Device,
  move: { kind: "device" | "actor"; id: string; position: Vec3 } | null | undefined,
  draggingActor: { position: Vec3; attached_device_ids: string[] } | undefined,
  live: { id: string; position: Vec3 } | null,
): Vec3 | null {
  if (move && draggingActor?.attached_device_ids.includes(d.id)) {
    return d.position.map((v, i) => v + move.position[i] - draggingActor.position[i]) as Vec3;
  }
  if (move?.kind === "device" && move.id === d.id) return move.position;
  return live?.id === d.id ? live.position : null;
}

/** Offset of a routed receiver's dashed path while its marker is dragged
 *  (the whole route moves with the receiver); zero otherwise. */
export function routeDrawOffset(d: Device, dragPreviewPose: Vec3 | null): Vec3 {
  if (!d.route || !dragPreviewPose) return [0, 0, 0];
  return [0, 1, 2].map((k) => dragPreviewPose[k] - d.position[k]) as Vec3;
}
