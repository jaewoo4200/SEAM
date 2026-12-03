import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store/appStore";
import SegmentationPanel from "./SegmentationPanel";
import SeamAgentPanel from "./SeamAgentPanel";
import DeviceRouteSection from "./DeviceRouteSection";
import { AttachReceiverSelect } from "./AttachReceiverSelect";
import { VELOCITY_FROM_ROUTE, attachInPlaceState } from "../utils/routeInspector";
import {
  MaterialSelect,
  Row,
  SEVERITY_COLORS,
  StatusBadge,
  Swatch,
  materialById,
  rgbaToCss,
} from "./common";
import {
  DEFAULT_OBJECT_TYPE_BY_KIND,
  OBJECT_TYPE_LABELS,
  TR38901_MODEL_TYPES,
  TR38901_NOMINAL_RCS_DBSM,
  TR38901_OBJECT_TYPES,
  defaultSensingSpec,
  resolveModelType,
  resolveObjectType,
} from "../sensingDefaults";
import { DEFAULT_SPEED_M_S_BY_KIND } from "../actorDefaults";
import type {
  Actor,
  ActorTrajectory,
  Antenna,
  Device,
  Prim,
  SensingTargetSpec,
  TR38901ObjectType,
  Vec3,
} from "../types/api";

const ANTENNA_PATTERNS = ["iso", "dipole", "hw_dipole", "tr38901"];
const POLARIZATIONS: Antenna["polarization"][] = ["V", "H", "VH", "cross"];

/** Two-step inline delete: first click arms ("Confirm delete?"), the second
 *  runs the action. Auto-reverts after ~4s or on blur (matches the inline-form
 *  confirm style used elsewhere instead of a blocking window.confirm). */
function DeleteConfirmButton({
  label,
  disabled,
  onConfirm,
}: {
  label: string;
  disabled: boolean;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disarm = () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    setArmed(false);
  };
  useEffect(() => disarm, []);
  return (
    <button
      className={armed ? "danger" : "on-reject"}
      disabled={disabled}
      title={armed ? `Click again to ${label}` : label}
      onClick={() => {
        if (armed) {
          disarm();
          onConfirm();
        } else {
          setArmed(true);
          timer.current = setTimeout(() => setArmed(false), 4000);
        }
      }}
      onBlur={disarm}
    >
      {armed ? "Confirm?" : "Delete"}
    </button>
  );
}

interface DeviceDraft {
  name: string;
  x: string;
  y: string;
  z: string;
  power_dbm: string;
  pattern: string;
  polarization: Antenna["polarization"];
  num_rows: string;
  num_cols: string;
  vx: string;
  vy: string;
  vz: string;
  v_spacing: string;
  h_spacing: string;
}

function draftFromDevice(d: Device): DeviceDraft {
  return {
    name: d.name,
    x: String(d.position[0]),
    y: String(d.position[1]),
    z: String(d.position[2]),
    power_dbm: String(d.power_dbm),
    pattern: d.antenna.pattern,
    polarization: d.antenna.polarization,
    vx: String(d.velocity_m_s?.[0] ?? 0),
    vy: String(d.velocity_m_s?.[1] ?? 0),
    vz: String(d.velocity_m_s?.[2] ?? 0),
    num_rows: String(d.antenna.num_rows),
    num_cols: String(d.antenna.num_cols),
    v_spacing: String(d.antenna.vertical_spacing ?? 0.5),
    h_spacing: String(d.antenna.horizontal_spacing ?? 0.5),
  };
}

/** Editable device inspector (AODT / sionna-rt-gui parity). */
function DeviceCard({ device }: { device: Device }) {
  const updateDevice = useAppStore((s) => s.updateDevice);
  const deleteDevice = useAppStore((s) => s.deleteDevice);
  const duplicateDevice = useAppStore((s) => s.duplicateDevice);
  const surfaceZAt = useAppStore((s) => s.surfaceZAt);
  const busy = useAppStore((s) => s.busy);
  const [draft, setDraft] = useState<DeviceDraft>(() => draftFromDevice(device));
  const [err, setErr] = useState<string | null>(null);
  const [aglDraft, setAglDraft] = useState("");

  // Live height-above-surface for the DRAFT position: raycast straight down
  // from (x, y) onto the scene mesh below the device (RX -> terrain, TX ->
  // the rooftop it stands on). null = no surface there / viewer not mounted.
  const dx = Number(draft.x);
  const dy = Number(draft.y);
  const dz = Number(draft.z);
  const surfaceZ =
    Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dz)
      ? surfaceZAt(dx, dy, dz)
      : null;
  const agl = surfaceZ !== null && Number.isFinite(dz) ? dz - surfaceZ : null;

  // The probe raycasts the 3D viewer's meshes, which mount AFTER the card on
  // slow GLB loads — and nothing re-renders the card when they land, so the
  // AGL used to stay blank forever (reported as "m 값이 안 찍힘"). Poll until
  // the probe answers, then stop.
  const [, probeTick] = useState(0);
  useEffect(() => {
    if (surfaceZ !== null) return;
    const t = setInterval(() => probeTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [surfaceZ]);

  // Reset the form when a different device is selected or the device changes.
  useEffect(() => {
    setDraft(draftFromDevice(device));
    setErr(null);
  }, [device]);

  const disabled = busy !== null;

  const apply = () => {
    const num = (raw: string, name: string): number => {
      const n = Number(raw);
      if (Number.isNaN(n)) throw new Error(`${name} is not a number`);
      return n;
    };
    const int = (raw: string, name: string): number => {
      const n = num(raw, name);
      if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive integer`);
      return n;
    };
    try {
      const position: Vec3 = [num(draft.x, "X"), num(draft.y, "Y"), num(draft.z, "Z")];
      const antenna: Antenna = {
        pattern: draft.pattern,
        polarization: draft.polarization,
        num_rows: int(draft.num_rows, "rows"),
        num_cols: int(draft.num_cols, "cols"),
        vertical_spacing: num(draft.v_spacing, "v spacing"),
        horizontal_spacing: num(draft.h_spacing, "h spacing"),
      };
      setErr(null);
      const vel: Vec3 = [num(draft.vx, "vx"), num(draft.vy, "vy"), num(draft.vz, "vz")];
      void updateDevice(device.id, {
        name: draft.name,
        position,
        // A routed receiver's velocity comes from its route.
        velocity_m_s: !device.route && vel.some((v) => v !== 0) ? vel : null,
        power_dbm: num(draft.power_dbm, "power"),
        antenna,
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const numInput = (
    key: keyof DeviceDraft,
    label: string,
    step = 0.1,
    title?: string,
    locked = false,
  ) => (
    <label title={title}>
      {label}
      <input
        type="number"
        step={step}
        value={draft[key]}
        disabled={disabled || locked}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
      />
    </label>
  );
  // A routed receiver: its position is the route's start (moving it moves
  // the whole route) and its velocity comes from the route.
  const routed = !!device.route;

  // Shared unit/axis hint strings (F8): keep the terse field labels while
  // documenting the frame + units on hover.
  const POS_HINT = "Z-up ENU meters (X east · Y north · Z up)";
  const VEL_HINT = "Z-up ENU m/s — drives per-path Doppler in the solver";
  const SPACING_HINT =
    "in wavelengths (λ) at the carrier frequency (set in Simulation → Global)";

  return (
    <div className="panel">
      <h3 className="panel-title">
        Device · <span className="mono">{device.id}</span>
      </h3>
      <Row label="Kind">
        <span className="badge" style={{ borderColor: device.color, color: device.color }}>
          {device.kind === "tx" ? "transmitter" : "receiver"}
        </span>
      </Row>
      {device.name && <Row label="Name">{device.name}</Row>}
      <Row label="Above surface">
        {agl !== null ? (
          <span className="mono" title="height over the mesh directly below (terrain or rooftop)">
            {agl.toFixed(2)} m
          </span>
        ) : (
          <span className="hint" title="the 3D mesh has not finished loading (or there is no surface under this X/Y)">
            — waiting for the 3D mesh…
          </span>
        )}
      </Row>

      <div className="mat-editor" style={{ marginTop: 10 }}>
        <h4>Edit device</h4>
        <div className="field-grid">
          <label>
            Name
            <input
              value={draft.name}
              disabled={disabled}
              placeholder={device.id}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          {routed && (
            <span className="hint" style={{ gridColumn: "1 / -1" }}>
              Position (moves the whole route)
            </span>
          )}
          {numInput("x", "X (m)", 0.1, POS_HINT)}
          {numInput("y", "Y (m)", 0.1, POS_HINT)}
          {numInput("z", "Z (m)", 0.1, POS_HINT)}
          <label
            title={
              "Height above the scene surface directly below (X, Y): terrain " +
              "for a ground device, the rooftop for one placed on a building. " +
              "Type a height and press Enter (or blur) to set Z = surface + height."
            }
          >
            Above surface (m)
            <input
              type="number"
              step={0.1}
              placeholder={agl !== null ? agl.toFixed(2) : "no surface below"}
              value={aglDraft}
              disabled={disabled || surfaceZ === null}
              onChange={(e) => setAglDraft(e.target.value)}
              onBlur={() => {
                const h = Number(aglDraft);
                if (aglDraft.trim() !== "" && Number.isFinite(h) && surfaceZ !== null) {
                  setDraft({ ...draft, z: String(Number((surfaceZ + h).toFixed(3))) });
                }
                setAglDraft("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
          </label>
          {device.kind === "tx" && numInput("power_dbm", "Power (dBm)", 1)}
          <label>
            Antenna pattern
            <select
              value={draft.pattern}
              disabled={disabled}
              onChange={(e) => setDraft({ ...draft, pattern: e.target.value })}
            >
              {ANTENNA_PATTERNS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label>
            Polarization
            <select
              value={draft.polarization}
              disabled={disabled}
              onChange={(e) =>
                setDraft({ ...draft, polarization: e.target.value as Antenna["polarization"] })
              }
            >
              {POLARIZATIONS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          {numInput("num_rows", "Array rows", 1)}
          {numInput("num_cols", "Array cols", 1)}
          {numInput("v_spacing", "V spacing (λ)", 0.05, SPACING_HINT)}
          {numInput("h_spacing", "H spacing (λ)", 0.05, SPACING_HINT)}
          {numInput("vx", "Vel X (m/s)", 0.5, routed ? VELOCITY_FROM_ROUTE : VEL_HINT, routed)}
          {numInput("vy", "Vel Y (m/s)", 0.5, routed ? VELOCITY_FROM_ROUTE : VEL_HINT, routed)}
          {numInput("vz", "Vel Z (m/s)", 0.5, routed ? VELOCITY_FROM_ROUTE : VEL_HINT, routed)}
          {routed && (
            <span className="hint" style={{ gridColumn: "1 / -1" }}>
              Velocity: {VELOCITY_FROM_ROUTE}
            </span>
          )}
        </div>
        <p className="hint">
          Positions &amp; velocity are Z-up ENU (X east · Y north · Z up). Velocity drives
          per-path Doppler; V/H spacing is in wavelengths at the carrier frequency (Simulation →
          Global).
        </p>
        <div className="editor-actions">
          <button className="primary" onClick={apply} disabled={disabled}>
            Apply
          </button>
          <button
            onClick={() => void duplicateDevice(device.id)}
            disabled={disabled}
            title="Create a copy of this device (offset 5 m in X)"
          >
            Duplicate
          </button>
          <DeleteConfirmButton
            label="delete this radio device"
            disabled={disabled}
            onConfirm={() => void deleteDevice(device.id)}
          />
          {err && <span className="field-error">{err}</span>}
        </div>
      </div>

      <DeviceOrientationEditor device={device} />

      {device.kind === "rx" && <DeviceRouteSection device={device} />}

      <Row label="Color">
        <Swatch color={device.color} /> <span className="mono">{device.color}</span>
      </Row>
    </div>
  );
}

/** Antenna aim editor: yaw / pitch / roll (deg) written straight to
 *  orientation_deg (same direct-commit pattern as the waypoint rows), plus a
 *  "Look at" helper that points the boresight from this device toward another
 *  device. Kept out of the draft/Apply block above so an Aim never discards
 *  pending position edits. Shown for TX and RX — directional patterns matter
 *  for both. */
function DeviceOrientationEditor({ device }: { device: Device }) {
  const scene = useAppStore((s) => s.scene);
  const updateDevice = useAppStore((s) => s.updateDevice);
  const busy = useAppStore((s) => s.busy);
  const disabled = busy !== null;
  const [target, setTarget] = useState("");
  // Draft strings committed on Enter/blur. Committing on every keystroke
  // (the old pattern) saved "4" the moment the user typed it and the save's
  // busy state stole focus, making multi-digit angles impossible to type.
  const [drafts, setDrafts] = useState<[string, string, string]>([
    String(device.orientation_deg[0]),
    String(device.orientation_deg[1]),
    String(device.orientation_deg[2]),
  ]);
  const orientKey = device.orientation_deg.join(",");
  useEffect(() => {
    setDrafts([
      String(device.orientation_deg[0]),
      String(device.orientation_deg[1]),
      String(device.orientation_deg[2]),
    ]);
    // Re-seed when switching devices or when the orientation changes outside
    // this editor (Aim button, undo, live sync).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device.id, orientKey]);

  // Devices this one can aim at (guard against self-selection).
  const others = (scene?.devices ?? []).filter((d) => d.id !== device.id);

  const ORIENT_HINT =
    "Z-up ENU degrees — yaw about +Z from +X, pitch elevation up from XY, roll about boresight";
  const AXES: [number, string][] = [
    [0, "Yaw (°)"],
    [1, "Pitch (°)"],
    [2, "Roll (°)"],
  ];

  const commitAxis = (axis: number) => {
    const value = Number(drafts[axis]);
    if (!Number.isFinite(value) || drafts[axis].trim() === "") {
      // Invalid input reverts to the stored angle.
      const next = [...drafts] as [string, string, string];
      next[axis] = String(device.orientation_deg[axis]);
      setDrafts(next);
      return;
    }
    if (value === device.orientation_deg[axis]) return; // no-op
    const next: Vec3 = [...device.orientation_deg];
    next[axis] = value;
    void updateDevice(device.id, { orientation_deg: next });
  };

  // Point the boresight from this device toward the picked target: yaw about
  // +Z from +X, pitch elevation up from the XY plane, roll 0 (Z-up scene).
  const aim = () => {
    const tgt = others.find((d) => d.id === target);
    if (!tgt) return;
    const [sx, sy, sz] = device.position;
    const [tx, ty, tz] = tgt.position;
    const dx = tx - sx;
    const dy = ty - sy;
    const dz = tz - sz;
    if (dx === 0 && dy === 0 && dz === 0) return; // zero distance — nothing to aim at
    const yaw = (Math.atan2(dy, dx) * 180) / Math.PI;
    const pitch = (Math.atan2(dz, Math.hypot(dx, dy)) * 180) / Math.PI;
    void updateDevice(device.id, {
      orientation_deg: [Number(yaw.toFixed(2)), Number(pitch.toFixed(2)), 0],
    });
  };

  return (
    <div className="mat-editor" style={{ marginTop: 10 }}>
      <h4>Antenna orientation</h4>
      <div className="field-grid">
        {AXES.map(([axis, label]) => (
          <label key={axis} title={ORIENT_HINT}>
            {label}
            <input
              type="number"
              step={5}
              value={drafts[axis]}
              disabled={disabled}
              onChange={(e) => {
                const next = [...drafts] as [string, string, string];
                next[axis] = e.target.value;
                setDrafts(next);
              }}
              onBlur={() => commitAxis(axis)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
          </label>
        ))}
      </div>
      <div className="panel-actions" style={{ marginTop: 6 }}>
        <select
          value={target}
          disabled={disabled || others.length === 0}
          onChange={(e) => setTarget(e.target.value)}
        >
          <option value="">{others.length === 0 ? "— no other devices —" : "Look at…"}</option>
          {others.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name ? `${d.name} (${d.id})` : d.id}
            </option>
          ))}
        </select>
        <button
          disabled={disabled || !target}
          title="Aim the antenna boresight from this device toward the selected target"
          onClick={aim}
        >
          Aim
        </button>
      </div>
      <p className="hint">
        Yaw about +Z from +X, pitch elevation, roll about boresight (Z-up ENU degrees). Look at sets
        yaw + pitch to point the boresight at another device.
      </p>
    </div>
  );
}

// --------------------------------------------------------------- actors

interface ActorDraft {
  name: string;
  x: string;
  y: string;
  z: string;
  yaw: string;
  l: string;
  w: string;
  h: string;
}

function draftFromActor(a: Actor): ActorDraft {
  return {
    name: a.name,
    x: String(a.position[0]),
    y: String(a.position[1]),
    z: String(a.position[2]),
    // Orientation is [yaw, pitch, roll] (yaw about +Z); the UI edits index 0.
    yaw: String(a.orientation_deg[0]),
    l: String(a.shape.size_m[0]),
    w: String(a.shape.size_m[1]),
    h: String(a.shape.size_m[2]),
  };
}

/** Editable actor inspector: pose, size, RF material, attached devices, trajectory. */
function ActorCard({ actor }: { actor: Actor }) {
  const materials = useAppStore((s) => s.materials);
  const scene = useAppStore((s) => s.scene);
  const updateActor = useAppStore((s) => s.updateActor);
  const deleteActor = useAppStore((s) => s.deleteActor);
  const duplicateActor = useAppStore((s) => s.duplicateActor);
  const attachDeviceToActor = useAppStore((s) => s.attachDeviceToActor);
  const busy = useAppStore((s) => s.busy);
  const [draft, setDraft] = useState<ActorDraft>(() => draftFromActor(actor));
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setDraft(draftFromActor(actor));
    setErr(null);
  }, [actor]);

  const disabled = busy !== null;
  const devices = scene?.devices ?? [];

  const applyPose = () => {
    const num = (raw: string, name: string): number => {
      const n = Number(raw);
      if (Number.isNaN(n)) throw new Error(`${name} is not a number`);
      return n;
    };
    const pos = (raw: string, name: string): number => {
      const n = num(raw, name);
      if (!(n > 0)) throw new Error(`${name} must be > 0`);
      return n;
    };
    // Pose (name/position/yaw) commits independently of size. If the size
    // fields are invalid we still apply the pose and surface the size error
    // inline, so pose edits are never silently discarded.
    let position: Vec3;
    let orientation_deg: Vec3;
    try {
      position = [num(draft.x, "X"), num(draft.y, "Y"), num(draft.z, "Z")];
      orientation_deg = [
        num(draft.yaw, "Yaw"),
        actor.orientation_deg[1],
        actor.orientation_deg[2],
      ];
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      return;
    }

    let size_m: Vec3 | null = null;
    let sizeErr: string | null = null;
    try {
      size_m = [pos(draft.l, "Length"), pos(draft.w, "Width"), pos(draft.h, "Height")];
    } catch (e) {
      sizeErr = e instanceof Error ? e.message : String(e);
    }

    if (size_m) {
      setErr(null);
      void updateActor(actor.id, {
        name: draft.name,
        position,
        orientation_deg,
        shape: { ...actor.shape, size_m },
      });
    } else {
      // Sizes invalid: commit pose + name only, keep the existing shape.
      setErr(`sizes not applied: ${sizeErr}`);
      void updateActor(actor.id, {
        name: draft.name,
        position,
        orientation_deg,
      });
    }
  };

  const numInput = (key: keyof ActorDraft, label: string, step = 0.1, title?: string) => (
    <label title={title}>
      {label}
      <input
        type="number"
        step={step}
        value={draft[key]}
        disabled={disabled}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
      />
    </label>
  );

  const POS_HINT = "Z-up ENU meters (X east · Y north · Z up)";

  const toggleDevice = (deviceId: string) => {
    const cur = actor.attached_device_ids;
    const next = cur.includes(deviceId)
      ? cur.filter((id) => id !== deviceId)
      : [...cur, deviceId];
    void updateActor(actor.id, { attached_device_ids: next });
  };

  return (
    <div className="panel">
      <h3 className="panel-title">
        Actor · <span className="mono">{actor.id}</span>
      </h3>
      <Row label="Kind">
        <span
          className="badge"
          style={{ borderColor: actor.color ?? "#a78bfa", color: actor.color ?? "#a78bfa" }}
        >
          {actor.kind}
        </span>
      </Row>

      <div className="mat-editor" style={{ marginTop: 10 }}>
        <h4>Pose &amp; size</h4>
        <label style={{ display: "flex", flexDirection: "column", gap: 2, marginBottom: 6 }}>
          Name
          <input
            type="text"
            value={draft.name}
            disabled={disabled}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
        <div className="field-grid">
          {numInput("x", "X (m)", 0.1, POS_HINT)}
          {numInput("y", "Y (m)", 0.1, POS_HINT)}
          {numInput("z", "Z (m)", 0.1, POS_HINT)}
          {numInput("yaw", "Yaw (°)", 5, "Rotation about +Z (Z-up ENU)")}
          {numInput("l", "Length (m)")}
          {numInput("w", "Width (m)")}
          {numInput("h", "Height (m)")}
        </div>
        <p className="hint">Position is Z-up ENU meters (X east · Y north · Z up); yaw about +Z.</p>
        <div className="editor-actions">
          <button className="primary" onClick={applyPose} disabled={disabled}>
            Apply
          </button>
          <button
            onClick={() => void duplicateActor(actor.id)}
            disabled={disabled}
            title="Create a copy of this actor (shape, material, trajectory)"
          >
            Duplicate
          </button>
          <DeleteConfirmButton
            label="delete this actor"
            disabled={disabled}
            onConfirm={() => void deleteActor(actor.id)}
          />
          {err && <span className="field-error">{err}</span>}
        </div>
      </div>

      <div style={{ marginTop: 12 }}>
        <h4>RF material</h4>
        <MaterialSelect
          library={materials}
          value={actor.rf_material_id}
          placeholder="— assign material —"
          disabled={disabled}
          onSelect={(materialId) => void updateActor(actor.id, { rf_material_id: materialId })}
        />
      </div>

      <div style={{ marginTop: 12 }}>
        <h4>Attached devices</h4>
        <div className="editor-actions" style={{ marginBottom: 6 }}>
          {scene && (
            <AttachReceiverSelect
              actor={actor}
              scene={scene}
              disabled={disabled}
              onAttach={(existingId) => void attachDeviceToActor(actor.id, "rx", existingId)}
            />
          )}
          <button
            disabled={disabled}
            title="Create a TX antenna on top of this actor (e.g. a UAV relay/base station)"
            onClick={() => void attachDeviceToActor(actor.id, "tx")}
          >
            + Attach TX here
          </button>
        </div>
        {devices.length === 0 ? (
          <p className="hint">No devices in the scene.</p>
        ) : (
          <div className="actor-devices">
            <span className="hint">Attach in place (keeps its position)</span>
            {devices.map((d) => {
              const attached = actor.attached_device_ids.includes(d.id);
              const inPlace = attachInPlaceState(d, attached);
              return (
                <label key={d.id} className="solver-check" title={inPlace.title}>
                  <input
                    type="checkbox"
                    checked={attached}
                    disabled={disabled || inPlace.disabled}
                    onChange={() => toggleDevice(d.id)}
                  />
                  <span className="device-icon" style={{ color: d.color }}>
                    {d.kind === "tx" ? "▲" : "●"}
                  </span>
                  <span className="mono">{d.id}</span>
                </label>
              );
            })}
          </div>
        )}
        <p className="hint">
          Attached devices ride along when the actor moves, so paths always
          solve from the actor&apos;s current position.
        </p>
      </div>

      <ActorTrajectoryEditor actor={actor} />

      <ActorSensingEditor actor={actor} />

      <Row label="Color">
        <Swatch color={actor.color ?? "#a78bfa"} />{" "}
        <span className="mono">{actor.color ?? "—"}</span>
      </Row>
    </div>
  );
}

interface SensingDraft {
  rcs: string;
  xpr: string;
  vx: string;
  vy: string;
  vz: string;
}

const numStr = (v: number | null | undefined): string => (v == null ? "" : String(v));

function sensingDraftFrom(spec: SensingTargetSpec | null | undefined): SensingDraft {
  const v = spec?.velocity_m_s ?? null;
  return {
    rcs: numStr(spec?.rcs_dbsm),
    xpr: numStr(spec?.xpr_db),
    vx: numStr(v?.[0]),
    vy: numStr(v?.[1]),
    vz: numStr(v?.[2]),
  };
}

const MODEL_TYPE_LABELS: Record<1 | 2, string> = {
  1: "1 — aspect-independent",
  2: "2 — angular lobes",
};

/** Radar sensing-target binding (actor.sensing) for POST /simulate/sensing.
 *  Selects and checkboxes commit immediately; the numeric fields (RCS, XPR,
 *  velocity) commit on Apply like the pose editor. Switching the model resets
 *  the model-specific fields (the backend rejects fields of the other model)
 *  and keeps velocity, size and enabled. */
function ActorSensingEditor({ actor }: { actor: Actor }) {
  const updateActor = useAppStore((s) => s.updateActor);
  const busy = useAppStore((s) => s.busy);
  const disabled = busy !== null;
  const spec = actor.sensing ?? null;
  const [draft, setDraft] = useState<SensingDraft>(() => sensingDraftFrom(spec));
  const [err, setErr] = useState<string | null>(null);

  const specKey = JSON.stringify(spec);
  useEffect(() => {
    setDraft(sensingDraftFrom(actor.sensing));
    setErr(null);
    // Re-seed on actor switch or when the binding changes outside the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actor.id, specKey]);

  const commit = (patch: Partial<SensingTargetSpec>) => {
    if (!spec) return;
    void updateActor(actor.id, { sensing: { ...spec, ...patch } });
  };

  const setModel = (value: string) => {
    if (value === (spec?.model ?? "none")) return;
    void updateActor(actor.id, {
      sensing:
        value === "tr38901" || value === "constant"
          ? {
              ...defaultSensingSpec(value, actor.kind),
              // Model-agnostic fields survive a model switch.
              velocity_m_s: spec?.velocity_m_s ?? null,
              size_m: spec?.size_m ?? null,
              enabled: spec?.enabled ?? true,
            }
          : null,
    });
  };

  const apply = () => {
    if (!spec) return;
    const opt = (raw: string, name: string): number | null => {
      if (raw.trim() === "") return null;
      const n = Number(raw);
      if (!Number.isFinite(n)) throw new Error(`${name} is not a number`);
      return n;
    };
    try {
      const patch: Partial<SensingTargetSpec> = {};
      if (spec.model === "constant") {
        const rcs = opt(draft.rcs, "RCS");
        if (rcs !== null && (rcs < -80 || rcs > 80)) {
          throw new Error("RCS must be within -80…80 dBsm");
        }
        patch.rcs_dbsm = rcs;
        patch.xpr_db = opt(draft.xpr, "XPR");
      }
      const v = [opt(draft.vx, "vx"), opt(draft.vy, "vy"), opt(draft.vz, "vz")];
      const blanks = v.filter((x) => x === null).length;
      if (blanks !== 0 && blanks !== 3) {
        throw new Error("velocity needs vx, vy and vz (or all blank = from trajectory)");
      }
      patch.velocity_m_s = blanks === 3 ? null : (v as Vec3);
      setErr(null);
      commit(patch);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const draftInput = (key: keyof SensingDraft, label: string, placeholder: string, title: string) => (
    <label title={title}>
      {label}
      <input
        type="number"
        step={key === "rcs" || key === "xpr" ? 1 : 0.5}
        value={draft[key]}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Enter") apply();
        }}
      />
    </label>
  );

  const kindDefault = DEFAULT_OBJECT_TYPE_BY_KIND[actor.kind];
  const resolvedType: TR38901ObjectType | null = resolveObjectType(actor);

  return (
    <div className="mat-editor" style={{ marginTop: 12 }}>
      <h4>Sensing target</h4>
      <label style={{ display: "flex", flexDirection: "column", gap: 2, marginBottom: 6 }}>
        Model
        <select
          value={spec?.model ?? "none"}
          disabled={disabled}
          title="Bind this actor as a radar sensing target (Actions ▾ → Sensing solve)"
          onChange={(e) => setModel(e.target.value)}
        >
          <option value="none">none — not a target</option>
          <option value="tr38901">TR 38.901</option>
          <option value="constant">Constant RCS</option>
        </select>
      </label>

      {spec && spec.model === "tr38901" && (
        <>
          <div className="field-grid">
            <label title="TR 38.901 §7.9 object type: sets the scattering-point layout and RCS tables">
              Object type
              <select
                value={spec.object_type ?? ""}
                disabled={disabled}
                onChange={(e) =>
                  commit({
                    object_type: (e.target.value || null) as TR38901ObjectType | null,
                    model_type: null,
                  })
                }
              >
                {kindDefault !== null ? (
                  <option value="">auto ({kindDefault})</option>
                ) : (
                  spec.object_type === null && (
                    <option value="" disabled>
                      — pick object type —
                    </option>
                  )
                )}
                {TR38901_OBJECT_TYPES.map((ot) => (
                  <option key={ot} value={ot}>
                    {OBJECT_TYPE_LABELS[ot]}
                  </option>
                ))}
              </select>
            </label>
            {resolvedType && (
              <label title="TR 38.901 RCS model: 1 = aspect-independent σ_M, 2 = angle-dependent lobes">
                RCS model
                <select
                  value={spec.model_type === null ? "" : String(spec.model_type)}
                  disabled={disabled}
                  onChange={(e) =>
                    commit({
                      model_type: e.target.value === "" ? null : (Number(e.target.value) as 1 | 2),
                    })
                  }
                >
                  <option value="">
                    auto ({resolveModelType(resolvedType, { ...spec, model_type: null })})
                  </option>
                  {TR38901_MODEL_TYPES[resolvedType].map((m) => (
                    <option key={m} value={m}>
                      {MODEL_TYPE_LABELS[m]}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {resolvedType && (
            <p className="hint">
              Nominal σ<sub>M</sub>: {TR38901_NOMINAL_RCS_DBSM[resolvedType].toFixed(2)} dBsm
              (spec mean monostatic RCS of {resolvedType}).
            </p>
          )}
          <label className="solver-check" style={{ marginTop: 4 }}>
            <input
              type="checkbox"
              checked={spec.random_components}
              disabled={disabled}
              onChange={(e) => commit({ random_components: e.target.checked })}
            />
            Random components (σ<sub>S</sub>, XPR, phases)
          </label>
        </>
      )}

      {spec && spec.model === "constant" && (
        <div className="field-grid">
          {draftInput("rcs", "RCS (dBsm)", "0", "Constant radar cross-section; blank = 0 dBsm (1 m²)")}
          {draftInput(
            "xpr",
            "XPR (dB)",
            "none",
            "Cross-polarization ratio of the scattering point; blank = no depolarization",
          )}
        </div>
      )}

      {spec && (
        <>
          <label className="solver-check" style={{ marginTop: 4 }}>
            <input
              type="checkbox"
              checked={spec.enabled}
              disabled={disabled}
              onChange={(e) => commit({ enabled: e.target.checked })}
            />
            Enabled
          </label>
          <div className="field-grid" style={{ marginTop: 4 }}>
            {draftInput("vx", "vx (m/s)", "auto", "World-frame target velocity; blank = trajectory tangent at t=0")}
            {draftInput("vy", "vy (m/s)", "auto", "World-frame target velocity; blank = trajectory tangent at t=0")}
            {draftInput("vz", "vz (m/s)", "auto", "World-frame target velocity; blank = trajectory tangent at t=0")}
          </div>
          <div className="editor-actions">
            <button className="primary" onClick={apply} disabled={disabled}>
              Apply
            </button>
            {err && <span className="field-error">{err}</span>}
          </div>
          <p className="hint">
            Target cuboid = actor size; position = actor base + height/2. Velocity blank = from the
            trajectory (static: 0), and then the pose is the trajectory's t = 0 pose too. Place an RX
            at the TX for monostatic sensing.
          </p>
        </>
      )}
    </div>
  );
}

function segmentLengths(waypoints: Vec3[]): number[] {
  return waypoints
    .slice(1)
    .map((b, i) => Math.hypot(b[0] - waypoints[i][0], b[1] - waypoints[i][1], b[2] - waypoints[i][2]));
}

const fmtShort = (v: number): string => (v < 10 ? v.toFixed(1) : v.toFixed(0));

/** Waypoint list editor with per-row XYZ, add/remove, dt_s / speed and mode,
 *  plus a "Record current pos" that appends the actor's current position. */
function ActorTrajectoryEditor({ actor }: { actor: Actor }) {
  const updateActor = useAppStore((s) => s.updateActor);
  const requestPick = useAppStore((s) => s.requestPick);
  const busy = useAppStore((s) => s.busy);
  const highlightedWaypoint = useAppStore((s) => s.highlightedWaypoint);
  const setHighlightedWaypoint = useAppStore((s) => s.setHighlightedWaypoint);
  const simulateTrajectory = useAppStore((s) => s.simulateTrajectory);
  const scene = useAppStore((s) => s.scene);
  const disabled = busy !== null;
  // First attached RX = the UE this actor carries; enables "simulate paths
  // along this flight path" straight from the actor.
  const attachedRx = (scene?.devices ?? []).find(
    (d) => d.kind === "rx" && actor.attached_device_ids.includes(d.id),
  );

  const traj: ActorTrajectory = actor.trajectory ?? {
    waypoints: [],
    dt_s: 0.1,
    speed_m_s: null,
    loop: false,
    mode: "once",
  };
  const enabled = actor.trajectory !== null;
  // Effective playback mode: prefer the new `mode`, fall back to the legacy
  // `loop` bool for older scenes that predate the mode field.
  const mode: NonNullable<ActorTrajectory["mode"]> = traj.mode ?? (traj.loop ? "loop" : "once");

  const commit = (next: ActorTrajectory | null) => void updateActor(actor.id, { trajectory: next });

  const lengths = segmentLengths(traj.waypoints);
  const pathLength = lengths.reduce((a, b) => a + b, 0);
  const speed = traj.speed_m_s ?? null;
  // dt-paced: every segment takes dt_s however long it is, so widely spaced
  // waypoints silently mean a very fast actor (and a large Doppler).
  const impliedAvg =
    speed === null && pathLength > 0 ? pathLength / (traj.dt_s * lengths.length) : null;
  const impliedPeak = impliedAvg !== null ? Math.max(...lengths) / traj.dt_s : null;
  const kindSpeed = DEFAULT_SPEED_M_S_BY_KIND[actor.kind];

  // Commits on blur/Enter: per-keystroke commits would PUT "0" mid-typing,
  // which speed_m_s > 0 rejects.
  const [speedDraft, setSpeedDraft] = useState(numStr(speed));
  useEffect(() => {
    setSpeedDraft(numStr(speed));
  }, [actor.id, speed]);
  const commitSpeed = () => {
    const raw = speedDraft.trim();
    const next = raw === "" ? null : Number(raw);
    if (next !== null && !(Number.isFinite(next) && next > 0)) {
      setSpeedDraft(numStr(speed));
      return;
    }
    if (next !== speed) commit({ ...traj, speed_m_s: next });
  };

  // Set the playback mode, keeping the legacy `loop` bool in sync so backends
  // that only read `loop` still behave (loop stays true for loop/pingpong).
  const setMode = (m: NonNullable<ActorTrajectory["mode"]>) =>
    commit({ ...traj, mode: m, loop: m !== "once" });

  const setWaypoint = (i: number, axis: number, value: number) => {
    const waypoints = traj.waypoints.map((wp, j) => {
      if (j !== i) return wp;
      const nwp: Vec3 = [...wp];
      nwp[axis] = value;
      return nwp;
    });
    commit({ ...traj, waypoints });
  };

  const addWaypoint = () => commit({ ...traj, waypoints: [...traj.waypoints, [...actor.position]] });
  const removeWaypoint = (i: number) =>
    commit({ ...traj, waypoints: traj.waypoints.filter((_, j) => j !== i) });

  // Per-row authoring without drag/drop (idea #17): swap with a neighbour,
  // insert after this row (midpoint to the next; +2 m in X on the last row).
  // Each commits immediately on a deep-copied waypoints array.
  const swapWaypoints = (i: number, j: number) => {
    if (j < 0 || j >= traj.waypoints.length) return;
    const waypoints = traj.waypoints.map((wp): Vec3 => [...wp]);
    const tmp = waypoints[i];
    waypoints[i] = waypoints[j];
    waypoints[j] = tmp;
    commit({ ...traj, waypoints });
  };
  const insertWaypointAfter = (i: number) => {
    const waypoints = traj.waypoints.map((wp): Vec3 => [...wp]);
    const cur = waypoints[i];
    const nxt = waypoints[i + 1];
    const added: Vec3 = nxt
      ? [(cur[0] + nxt[0]) / 2, (cur[1] + nxt[1]) / 2, (cur[2] + nxt[2]) / 2]
      : [cur[0] + 2, cur[1], cur[2]];
    waypoints.splice(i + 1, 0, added);
    commit({ ...traj, waypoints });
  };
  // Deleting below 2 waypoints would break a valid trajectory (the solver
  // needs at least a segment); block it and say so on hover. A lone waypoint
  // stays deletable (that state predates the guard: "No waypoints yet.").
  const deleteBlocked = traj.waypoints.length === 2;
  const recordCurrent = () =>
    commit({ ...traj, waypoints: [...traj.waypoints, [...actor.position]] });

  // Click one point in the viewport and append it as a waypoint. A pick
  // resolves asynchronously, so read the live trajectory from the store on
  // completion rather than the (possibly stale) render-time `traj` closure.
  const pickWaypoint = () =>
    requestPick({
      label: "Actor waypoint",
      count: 1,
      target: "surface",
      heightOffset: 0,
      onComplete: ([p]) => {
        const cur = useAppStore.getState().scene?.actors.find((a) => a.id === actor.id);
        const base: ActorTrajectory = cur?.trajectory ?? {
          waypoints: [],
          dt_s: 0.1,
          speed_m_s: null,
          loop: false,
          mode: "once",
        };
        void updateActor(actor.id, { trajectory: { ...base, waypoints: [...base.waypoints, p] } });
      },
    });

  return (
    <div style={{ marginTop: 12 }}>
      <h4>Trajectory</h4>
      <label className="solver-check" style={{ marginBottom: 6 }}>
        <input
          type="checkbox"
          checked={enabled}
          disabled={disabled}
          onChange={(e) =>
            commit(
              e.target.checked
                ? { waypoints: [[...actor.position]], dt_s: 0.1, speed_m_s: null, loop: false, mode: "once" }
                : null,
            )
          }
        />
        Define waypoints
      </label>

      {enabled && (
        <>
          <div className="actor-waypoints">
            {traj.waypoints.length === 0 && <p className="hint">No waypoints yet.</p>}
            {traj.waypoints.map((wp, i) => {
              const hot =
                highlightedWaypoint?.actorId === actor.id &&
                highlightedWaypoint.index === i;
              return (
              <div
                key={i}
                className="actor-waypoint-row"
                style={hot ? { background: "rgba(34,211,238,0.14)", borderRadius: 4 } : undefined}
              >
                <button
                  className="mono actor-wp-idx"
                  style={{
                    background: "transparent",
                    border: "none",
                    padding: 0,
                    cursor: "pointer",
                    color: hot ? "#22d3ee" : "inherit",
                    fontWeight: hot ? 700 : undefined,
                  }}
                  title="Highlight this waypoint in the 3D view (click again to clear)"
                  onClick={() =>
                    setHighlightedWaypoint(hot ? null : { actorId: actor.id, index: i })
                  }
                >
                  {i + 1}
                </button>
                {[0, 1, 2].map((axis) => (
                  <input
                    key={axis}
                    type="number"
                    step={0.5}
                    value={wp[axis]}
                    disabled={disabled}
                    onChange={(e) => setWaypoint(i, axis, Number(e.target.value))}
                  />
                ))}
                <button
                  className="tree-del"
                  disabled={disabled || i === 0}
                  title="Move this waypoint up (swap with the previous one)"
                  onClick={() => swapWaypoints(i, i - 1)}
                >
                  ↑
                </button>
                <button
                  className="tree-del"
                  disabled={disabled || i === traj.waypoints.length - 1}
                  title="Move this waypoint down (swap with the next one)"
                  onClick={() => swapWaypoints(i, i + 1)}
                >
                  ↓
                </button>
                <button
                  className="tree-del"
                  disabled={disabled}
                  title="Insert a waypoint after this one (midpoint to the next; +2 m in X after the last)"
                  onClick={() => insertWaypointAfter(i)}
                >
                  +
                </button>
                <button
                  className="tree-del"
                  disabled={disabled || deleteBlocked}
                  title={
                    deleteBlocked
                      ? "A trajectory needs at least 2 waypoints — uncheck “Define waypoints” to remove it instead"
                      : "Remove waypoint"
                  }
                  onClick={() => removeWaypoint(i)}
                >
                  ×
                </button>
              </div>
              );
            })}
          </div>
          <div className="panel-actions">
            <button disabled={disabled} onClick={addWaypoint}>
              + Waypoint
            </button>
            <button
              disabled={disabled}
              onClick={pickWaypoint}
              title="Click a point in the viewport to append it as a waypoint"
            >
              ⌖ Pick waypoint
            </button>
            <button disabled={disabled} onClick={recordCurrent} title="Append the actor's current position">
              Record current pos
            </button>
          </div>
          <div className="panel-actions" style={{ marginTop: 6 }}>
            <button
              className="primary"
              disabled={disabled || traj.waypoints.length < 2 || !attachedRx}
              title={
                !attachedRx
                  ? "Attach an RX to this actor first (Attached devices → “+ Attach RX here”) — rays terminate at antennas, so the attached RX is what flies the path"
                  : `Solve TX→RX paths at each step along this flight path (UE: ${attachedRx.id})`
              }
              onClick={() => {
                if (!attachedRx) return;
                // The attached RX flies the actor's authored waypoints: one
                // solve per step with per-step rays (same engine as the UE
                // trajectory panel), so an actor path-simulates like a device.
                const numPoints = Math.min(48, Math.max(12, traj.waypoints.length * 3));
                void simulateTrajectory({
                  routes: [
                    {
                      ue_id: attachedRx.id,
                      waypoints: traj.waypoints.map((w) => [...w]),
                    },
                  ],
                  num_points: numPoints,
                  // Routes are resampled to equal arc-length steps, so a
                  // constant speed splits one pass's duration evenly.
                  dt_s:
                    speed !== null && pathLength > 0
                      ? pathLength / speed / (numPoints - 1)
                      : traj.dt_s,
                });
              }}
            >
              ⚡ Simulate paths along trajectory
            </button>
          </div>
          <p className="hint" style={{ marginTop: 6 }}>
            Animates in Results → Scenario playback.
          </p>
          <label
            className="solver-field"
            style={{ marginTop: 6, opacity: speed !== null ? 0.55 : undefined }}
            title={
              speed !== null
                ? "Unused while a speed is set (kept for when the speed is cleared)"
                : "Seconds per waypoint step, however far apart the waypoints are"
            }
          >
            <span className="solver-field-label">dt</span>
            <span className="solver-field-input">
              <input
                type="number"
                min={0.001}
                step={0.05}
                value={traj.dt_s}
                disabled={disabled}
                onChange={(e) => commit({ ...traj, dt_s: Math.max(0.001, Number(e.target.value)) })}
              />
              <span className="solver-unit">s</span>
            </span>
          </label>
          <label
            className="solver-field"
            style={{ marginTop: 6 }}
            title="Constant travel speed: each segment takes length / speed. Blank = paced by dt instead."
          >
            <span className="solver-field-label">Speed</span>
            <span className="solver-field-input">
              <input
                type="number"
                min={0}
                step={0.5}
                value={speedDraft}
                placeholder={`e.g. ${kindSpeed}`}
                disabled={disabled}
                onChange={(e) => setSpeedDraft(e.target.value)}
                onBlur={commitSpeed}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitSpeed();
                }}
              />
              <span className="solver-unit">m/s</span>
            </span>
          </label>
          {impliedAvg !== null && impliedPeak !== null && (
            <p
              className="hint"
              style={impliedPeak > 3 * kindSpeed ? { color: "var(--amber)" } : undefined}
              title="Paced by dt: each segment's speed is its length / dt. Enter a speed to move at a constant pace instead."
            >
              implied {fmtShort(impliedAvg)} m/s
              {impliedPeak > impliedAvg * 1.05 && ` (peak ${fmtShort(impliedPeak)})`} from dt
            </p>
          )}
          {speed !== null && pathLength > 0 && (
            <p className="hint">one pass ≈ {fmtShort(pathLength / speed)} s · dt unused</p>
          )}
          <label className="solver-field" style={{ marginTop: 6 }}>
            <span className="solver-field-label">Mode</span>
            <select
              value={mode}
              disabled={disabled}
              onChange={(e) => setMode(e.target.value as NonNullable<ActorTrajectory["mode"]>)}
            >
              <option value="once">once</option>
              <option value="loop">loop</option>
              <option value="pingpong">pingpong</option>
            </select>
          </label>
        </>
      )}
    </div>
  );
}

/** Inline prim name + semantic-tag editing (idea #21). Rendered with
 *  key={prim.id} at the call site so the drafts remount fresh whenever the
 *  selection changes — switching prims can never commit one prim's draft onto
 *  another. Commits on blur/Enter via updatePrim (PUT scene → revalidate →
 *  results marked stale). */
function PrimIdentityEditor({ prim }: { prim: Prim }) {
  const updatePrim = useAppStore((s) => s.updatePrim);
  const busy = useAppStore((s) => s.busy);
  const disabled = busy !== null;
  const [nameDraft, setNameDraft] = useState(prim.name);
  const [tagsDraft, setTagsDraft] = useState(prim.semantic_tags.join(", "));

  const commitName = () => {
    const name = nameDraft.trim();
    if (!name || name === prim.name) {
      setNameDraft(prim.name); // revert empty / unchanged drafts to the saved name
      return;
    }
    void updatePrim(prim.id, { name });
  };

  // Parse "a, b, , a" → ["a", "b"]: split on commas, trim, drop empties,
  // dedupe (first occurrence wins). An empty input commits [].
  const commitTags = () => {
    const tags: string[] = [];
    for (const part of tagsDraft.split(",")) {
      const tag = part.trim();
      if (tag && !tags.includes(tag)) tags.push(tag);
    }
    if (
      tags.length === prim.semantic_tags.length &&
      tags.every((t, i) => t === prim.semantic_tags[i])
    ) {
      setTagsDraft(prim.semantic_tags.join(", ")); // unchanged: just normalize the display
      return;
    }
    void updatePrim(prim.id, { semantic_tags: tags });
  };

  return (
    <div className="mat-editor" style={{ marginTop: 6, marginBottom: 8 }}>
      <h4>Name &amp; tags</h4>
      <div className="field-grid">
        <label title="Display name for this prim — commits on Enter or blur (cannot be empty)">
          Name
          <input
            type="text"
            value={nameDraft}
            disabled={disabled}
            placeholder={prim.name}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
        </label>
        <label title="Comma-separated semantic tags — commits on Enter or blur (empty clears all tags)">
          Semantic tags
          <input
            type="text"
            value={tagsDraft}
            disabled={disabled}
            placeholder="e.g. wall, concrete, exterior"
            onChange={(e) => setTagsDraft(e.target.value)}
            onBlur={commitTags}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
        </label>
      </div>
      <p className="hint">Tags drive rule-based and AI material suggestions for this prim.</p>
    </div>
  );
}

function PrimCard({ prim }: { prim: Prim }) {
  const materials = useAppStore((s) => s.materials);
  const scene = useAppStore((s) => s.scene);
  const selection = useAppStore((s) => s.selection);
  const validation = useAppStore((s) => s.validation);
  const assignMaterial = useAppStore((s) => s.assignMaterial);
  const selectPrim = useAppStore((s) => s.selectPrim);
  const selectManyPrims = useAppStore((s) => s.selectManyPrims);
  const busy = useAppStore((s) => s.busy);

  // Bulk-select groups computed from the whole scene (idea #11): jump from one
  // prim to every unassigned prim, every prim sharing this one's RF material,
  // or the whole scene — so batch material work doesn't need tree ctrl-clicks.
  // Only mesh prims carry RF materials — group nodes (b01, tree_01, …) would
  // otherwise be counted "unassigned" and pollute the bulk selection (they get
  // skipped by Assign anyway, but the count and highlight were misleading).
  const prims = (scene?.prims ?? []).filter((p) => p.type === "mesh_primitive");
  const unassignedIds = prims
    .filter((p) => p.rf.material_id == null || p.rf.assignment_status === "unassigned")
    .map((p) => p.id);
  const allIds = prims.map((p) => p.id);
  // "Same material" is only meaningful with exactly one prim selected that
  // actually carries a material.
  const soleSelected = selection.length === 1 ? prims.find((p) => p.id === selection[0]) : undefined;
  const soleMaterial = soleSelected?.rf.material_id ?? null;
  const sameMaterialIds = soleMaterial
    ? prims.filter((p) => p.rf.material_id === soleMaterial).map((p) => p.id)
    : [];

  const rfMat = materialById(materials, prim.rf.material_id);
  const baseColor = rgbaToCss(prim.visual?.base_color_rgba);
  const primIssues = validation?.issues.filter((i) => i.prim_id === prim.id) ?? [];

  // Effective RF parameters: per-prim override, else library default.
  const effective = (override: number | null, libDefault: number | null | undefined) => {
    if (override !== null) return <span>{override}</span>;
    if (libDefault !== null && libDefault !== undefined) {
      return (
        <span>
          {libDefault} <span className="default-tag">(library default)</span>
        </span>
      );
    }
    return <span>—</span>;
  };

  return (
    <div className="panel">
      <h3 className="panel-title">
        <span className="mono">{prim.id}</span>
      </h3>
      <div
        className="panel-actions"
        style={{ marginTop: 2, marginBottom: 8, flexWrap: "wrap", alignItems: "center" }}
      >
        <span className="hint" style={{ marginRight: 2 }}>
          Select:
        </span>
        <button
          disabled={unassignedIds.length === 0}
          title="Select every prim with no RF material assigned"
          onClick={() => selectManyPrims(unassignedIds)}
        >
          All unassigned ({unassignedIds.length})
        </button>
        <button
          disabled={!soleMaterial || sameMaterialIds.length === 0}
          title="Select every prim sharing this prim's RF material (select a single prim first)"
          onClick={() => selectManyPrims(sameMaterialIds)}
        >
          Same material{sameMaterialIds.length ? ` (${sameMaterialIds.length})` : ""}
        </button>
        <button
          disabled={allIds.length === 0}
          title="Select every prim in the scene"
          onClick={() => selectManyPrims(allIds)}
        >
          All prims ({allIds.length})
        </button>
      </div>
      {selection.length > 1 ? (
        // Multi-selection: name/tags stay read-only (edits here would only hit
        // the last-clicked prim, which reads as a bulk edit — misleading).
        <>
          <Row label="Name">{prim.name}</Row>
          {prim.semantic_tags.length > 0 && (
            <Row label="Tags">{prim.semantic_tags.join(", ")}</Row>
          )}
        </>
      ) : (
        <PrimIdentityEditor key={prim.id} prim={prim} />
      )}
      <Row label="Type">{prim.type}</Row>
      {prim.mesh_ref && (
        <Row label="Mesh">
          <span className="mono">
            {prim.mesh_ref.mesh_name}
            {prim.mesh_ref.face_group ? ` / ${prim.mesh_ref.face_group}` : ""}
          </span>
        </Row>
      )}

      <div className="insp-columns" style={{ marginTop: 10 }}>
        <div className="insp-col">
          <h4>Visual material</h4>
          <Row label="Material">{prim.visual?.material_name ?? prim.visual?.material_id ?? "—"}</Row>
          <Row label="Id">
            <span className="mono">{prim.visual?.material_id ?? "—"}</span>
          </Row>
          <Row label="Texture">
            <span className="mono">{prim.visual?.base_color_texture ?? "—"}</span>
          </Row>
          <Row label="Base color">
            {baseColor ? (
              <>
                <Swatch color={baseColor} /> <span className="mono">{baseColor}</span>
              </>
            ) : (
              "—"
            )}
          </Row>
        </div>

        <div className="insp-col">
          <h4>RF material</h4>
          <Row label="Material">
            {rfMat ? (
              <>
                <Swatch color={rfMat.preview_color} /> {rfMat.display_name}
              </>
            ) : (
              (prim.rf.material_id ?? "unassigned")
            )}
          </Row>
          <Row label="Status">
            <StatusBadge status={prim.rf.assignment_status} />
          </Row>
          <Row label="Sources">{prim.rf.assignment_sources.join(", ") || "—"}</Row>
          <Row label="Confidence">
            {prim.rf.confidence !== null ? prim.rf.confidence.toFixed(2) : "—"}
          </Row>
          <Row label="Thickness">{effective(prim.rf.thickness_m, rfMat?.thickness_m)} m</Row>
          <Row label="Scattering">
            {effective(prim.rf.scattering_coefficient, rfMat?.scattering_coefficient)}
          </Row>
          <Row label="XPD">{effective(prim.rf.xpd_coefficient, rfMat?.xpd_coefficient)}</Row>
        </div>
      </div>

      {/* One home for every way to author this prim's RF material: manual
          assign, AI suggestion (jumps to AI Assist), texture-mask split, and
          the SEAM-Agent — so RF Materials vs AI Assist stops feeling like two
          disconnected places to do the same job. */}
      <div className="authoring-section" style={{ marginTop: 12 }}>
        <h4>Material authoring</h4>
        <MaterialSelect
          library={materials}
          value={prim.rf.material_id}
          placeholder="— assign material —"
          disabled={busy !== null}
          onSelect={(materialId) =>
            void assignMaterial({
              prim_ids: selection.length > 1 ? selection : [prim.id],
              rf_material_id: materialId,
              assignment_status: "user_confirmed",
              sources: ["user"],
            })
          }
        />
        <p className="hint">
          {selection.length > 1
            ? `Applies to all ${selection.length} selected prims as user-confirmed.`
            : "Saved to the scene as user-confirmed."}
        </p>
        <div className="panel-actions" style={{ marginTop: 4 }}>
          <button
            disabled={busy !== null}
            title="Ask the AI provider to suggest an RF material for this prim (opens AI Assist for review)"
            onClick={() => {
              selectPrim(prim.id);
              useAppStore.getState().setMode("ai");
              void useAppStore.getState().suggestMaterials();
            }}
          >
            Suggest with AI
          </button>
        </div>

        {/* Multi-material split: only for prims backed by a texture atlas (the
            mask sources classify texels / render tiles from that texture). */}
        {prim.mesh_ref && <SegmentationPanel prim={prim} />}

        {/* SEAM-Agent: AI material authoring over multi-view captures of this
            prim's mesh (gated on mesh_ref like the split above). */}
        {prim.mesh_ref && <SeamAgentPanel prim={prim} />}
      </div>

      {primIssues.length > 0 && (
        <div className="insp-issues">
          <h4>Validation issues</h4>
          {primIssues.map((issue, i) => (
            <div
              key={i}
              className="issue-row"
              onClick={() => selectPrim(prim.id)}
              style={{ borderLeft: `2px solid ${SEVERITY_COLORS[issue.severity]}` }}
            >
              <span className="issue-code" style={{ color: SEVERITY_COLORS[issue.severity] }}>
                {issue.code}
              </span>
              <span className="issue-msg">{issue.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function InspectorPanel() {
  const scene = useAppStore((s) => s.scene);
  const selection = useAppStore((s) => s.selection);
  const selectedDeviceId = useAppStore((s) => s.selectedDeviceId);
  const selectedActorId = useAppStore((s) => s.selectedActorId);

  if (selectedDeviceId) {
    const device = scene?.devices.find((d) => d.id === selectedDeviceId);
    if (device) return <DeviceCard device={device} />;
  }

  if (selectedActorId) {
    const actor = scene?.actors.find((a) => a.id === selectedActorId);
    if (actor) return <ActorCard actor={actor} />;
  }

  const primId = selection.length > 0 ? selection[selection.length - 1] : null;
  const prim = primId ? (scene?.prims.find((p) => p.id === primId) ?? null) : null;

  if (!prim) {
    return (
      <div className="empty-state">
        Select an object in the viewer or scene tree to inspect its visual and RF bindings.
      </div>
    );
  }
  return <PrimCard prim={prim} />;
}
