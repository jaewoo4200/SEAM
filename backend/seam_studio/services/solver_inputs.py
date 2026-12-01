"""Per-result solver input manifest: ``metadata["solver_inputs"]`` (#34).

Every paths, sensing, scenario, ISAC, sensing-coverage and background
ensemble result carries one block that pins what the solver was actually
given, so an independent script can rebuild the solve from the block and the
RF projection XML alone:

- ``projection``: the RF projection XML / compile manifest the solve loaded,
  with their sha256 (``xml_path`` is relative to the project folder);
- ``radio_materials``: every loaded radio material AS APPLIED at the solve
  frequency (Sionna: read back from the loaded scene after the manifest
  overlay and any perturbation; mock: the bound library entries). eps_r /
  sigma of an ITU material are its ITU-R P.2040 values at that frequency;
- ``solvers``: one entry per solver call kind (PathSolver / RCSSolver /
  mock models) with the final kwargs, deterministic flag, seed and role
  (paths, comm_with_targets, echo, background_h0, background_h1, ...);
- ``arrays``: the scene-level TX / RX PlanarArray (first selected device);
- ``devices``, ``targets``, ``actors``: positions, velocities, orientations
  (degrees, [yaw, pitch, roll]), sizes and RCS models;
- ``frames`` (scenarios): frame 0 in full, later frames only the device /
  target states that changed (at most MAX_FRAME_ENTRIES entries).

Geometry and kinematics are rounded to 1e-6, material values to 9
significant digits.
"""

import copy
import hashlib
import json
import math
from pathlib import Path
from typing import TYPE_CHECKING, Any, Iterable, Optional, Sequence

from seam_studio.schemas.devices import Antenna, Device

if TYPE_CHECKING:
    from seam_studio.schemas.materials import RFMaterialLibrary
    from seam_studio.schemas.scene import Scene
    from seam_studio.services.sensing import ResolvedSensingTarget

SOLVER_INPUTS_VERSION = 1
MAX_FRAME_ENTRIES = 1000
UNITS = {
    "position": "m, world frame, Z-up",
    "center": "m, world frame (target cuboid center = actor base + h/2)",
    "velocity": "m/s, world frame",
    "orientation": "deg [yaw, pitch, roll] (Sionna: radians [z, y, x])",
    "size": "m [length, width, height]",
    "eps_r": "relative permittivity (real part)",
    "sigma": "S/m",
    "thickness_m": "m",
    "power_dbm": "dBm",
}

# (resolved path, mtime_ns, size) -> sha256: a scenario re-reads the same
# projection every frame.
_HASH_CACHE: dict[str, tuple[int, int, str]] = {}


def r6(value: Optional[float]) -> Optional[float]:
    if value is None:
        return None
    v = float(value)
    if not math.isfinite(v):
        return v
    out = round(v, 6)
    return 0.0 if out == 0.0 else out  # no "-0.0"


def vec6(values: Optional[Iterable[float]]) -> Optional[list[float]]:
    if values is None:
        return None
    return [r6(c) for c in values]  # type: ignore[misc]


def sig9(value: Optional[float]) -> Optional[float]:
    if value is None:
        return None
    v = float(value)
    if not math.isfinite(v):
        return v
    return float(f"{v:.9g}")


def file_sha256(path: Path) -> Optional[str]:
    """sha256 of a file ("sha256:<hex>"), None when it does not exist."""
    try:
        st = path.stat()
    except OSError:
        return None
    key = str(path.resolve())
    cached = _HASH_CACHE.get(key)
    if cached is not None and cached[0] == st.st_mtime_ns and cached[1] == st.st_size:
        return cached[2]
    try:
        digest = "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None
    _HASH_CACHE[key] = (st.st_mtime_ns, st.st_size, digest)
    return digest


def projection_block(project_dir: Path) -> dict:
    """The compiled RF projection a Sionna solve loads (relative paths)."""
    from seam_studio.services.rf_compiler import MANIFEST_REL, SCENE_XML_REL

    return {
        "xml_path": SCENE_XML_REL,
        "xml_sha256": file_sha256(project_dir / SCENE_XML_REL),
        "manifest_path": MANIFEST_REL,
        "manifest_sha256": file_sha256(project_dir / MANIFEST_REL),
    }


def antenna_entry(antenna: Antenna, pattern: Optional[str] = None,
                  polarization: Optional[str] = None) -> dict:
    """A PlanarArray as built from ``antenna`` (``pattern`` / ``polarization``:
    the values after the backend's fallback, when it applied one)."""
    return {
        "pattern": pattern if pattern is not None else antenna.pattern,
        "polarization": polarization if polarization is not None else antenna.polarization,
        "num_rows": int(antenna.num_rows),
        "num_cols": int(antenna.num_cols),
        "vertical_spacing": r6(antenna.vertical_spacing),
        "horizontal_spacing": r6(antenna.horizontal_spacing),
    }


def arrays_block(txs: Sequence[Device], rxs: Sequence[Device], resolve=None) -> dict:
    """Scene-level arrays: the first selected TX / RX device's antenna (an
    isotropic 1x1 V element when a side has none). ``resolve(antenna)`` ->
    (pattern, polarization) applies a backend's fallback."""
    default = Antenna()
    out = {}
    for side, devs in (("tx", txs), ("rx", rxs)):
        ant = devs[0].antenna if devs else default
        if resolve is not None:
            pattern, polarization = resolve(ant)
            out[side] = antenna_entry(ant, pattern, polarization)
        else:
            out[side] = antenna_entry(ant)
    return out


def device_entry(dev: Device) -> dict:
    entry = {
        "id": dev.id,
        "kind": dev.kind,
        "position": vec6(dev.position),
        "velocity": vec6(dev.velocity_m_s) if dev.velocity_m_s is not None else [0.0, 0.0, 0.0],
        "orientation": vec6(dev.orientation_deg),
    }
    if dev.kind == "tx":
        entry["power_dbm"] = r6(dev.power_dbm)
    return entry


def target_entry(t: "ResolvedSensingTarget") -> dict:
    return {
        "id": t.actor_id,
        "center": vec6(t.center),
        "orientation": vec6(t.orientation_deg),
        "velocity": vec6(t.velocity_m_s),
        "size": vec6(t.size_m),
        "random_components": bool(t.random_components),
        "rcs_model": {
            "model": t.model,
            "object_type": t.object_type,
            "model_type": t.model_type,
            "rcs_dbsm": r6(t.rcs_dbsm),
            "xpr_db": r6(t.xpr_db),
        },
    }


def actor_entries(
    scene: "Scene",
    actor_states: Optional[Sequence] = None,
    actor_velocities: Optional[dict] = None,
) -> list[dict]:
    """Every scene actor at the pose the solve used (``actor_states`` when
    given, else the authored pose). Which actor meshes a solve took out
    (sensing targets) is its solver entry's ``hidden_actors``."""
    states = {s.id: s for s in actor_states or []}
    out = []
    for actor in scene.actors:
        st = states.get(actor.id)
        pos = st.position if st is not None else actor.position
        orient = st.orientation_deg if st is not None else actor.orientation_deg
        vel = (actor_velocities or {}).get(actor.id) or [0.0, 0.0, 0.0]
        out.append({
            "id": actor.id,
            "position": vec6(pos),
            "orientation": vec6(orient),
            "velocity": vec6(vel),
        })
    return out


def library_materials(scene: "Scene", library: "RFMaterialLibrary") -> dict:
    """The library entries bound to prims and actors (backends without a
    loaded scene): constant eps_r / sigma, None for ITU (frequency-derived)."""
    used = {p.rf.material_id for p in scene.prims if p.rf.material_id}
    used |= {a.rf_material_id for a in scene.actors if a.rf_material_id}
    out: dict[str, dict] = {}
    for mat_id in sorted(used):
        mat = library.get(mat_id)
        if mat is None:
            continue
        out[mat_id] = {
            "eps_r": sig9(mat.relative_permittivity),
            "sigma": sig9(mat.conductivity_s_per_m),
            "scattering_coefficient": sig9(mat.scattering_coefficient),
            "xpd_coefficient": sig9(mat.xpd_coefficient),
            "thickness_m": sig9(mat.thickness_m),
            "model": mat.model,
            **({"itu_name": mat.itu_name} if mat.itu_name else {}),
        }
    return out


def solver_entry(
    name: str,
    role: str,
    kwargs: dict,
    *,
    deterministic: bool,
    seed: Optional[int],
    tx_ids: Sequence[str],
    rx_ids: Sequence[str],
    hidden_actors: Sequence[str] = (),
    **extra: Any,
) -> dict:
    """One solver call: ``hidden_actors`` = actor meshes taken out of the
    scene for it (the sensing targets of an echo / target-aware solve)."""
    entry = {
        "name": name,
        "role": role,
        "kwargs": dict(kwargs),
        "deterministic": bool(deterministic),
        "seed": None if seed is None else int(seed),
        "tx_ids": list(tx_ids),
        "rx_ids": list(rx_ids),
        "hidden_actors": list(hidden_actors),
    }
    entry.update({k: v for k, v in extra.items() if v is not None})
    return entry


def block(
    *,
    backend: str,
    frequency_hz: float,
    projection: Optional[dict],
    radio_materials: Optional[dict],
    solvers: list[dict],
    arrays: dict,
    devices: list[dict],
    targets: Optional[list[dict]] = None,
    actors: Optional[list[dict]] = None,
) -> dict:
    return {
        "version": SOLVER_INPUTS_VERSION,
        "backend": backend,
        "frequency_hz": float(frequency_hz),
        "projection": projection,
        "radio_materials": radio_materials,
        "solvers": solvers,
        "arrays": arrays,
        "devices": devices,
        "targets": list(targets or []),
        "actors": list(actors or []),
        "units": UNITS,
    }


def set_role(metadata: dict, role: str, **extra: Any) -> None:
    """Relabel every solver entry of ``metadata["solver_inputs"]`` (a wrapper
    such as simulate_background knows what the plain solve was for)."""
    blk = metadata.get("solver_inputs")
    if not isinstance(blk, dict):
        return
    for s in blk.get("solvers") or []:
        s["role"] = role
        s.update({k: v for k, v in extra.items() if v is not None})


def _union_by_id(base: list[dict], more: list[dict]) -> list[dict]:
    seen = {e.get("id") for e in base}
    out = list(base)
    for e in more:
        if e.get("id") not in seen:
            seen.add(e.get("id"))
            out.append(e)
    return out


def merge(blocks: Iterable[Optional[dict]]) -> Optional[dict]:
    """One block from several solves of one result: solvers concatenated
    (exact duplicates dropped; a solve whose arrays differ from the first
    one's carries its own ``arrays``), devices / targets / actors / radio
    materials united (first occurrence wins)."""
    out: Optional[dict] = None
    for blk in blocks:
        if not isinstance(blk, dict):
            continue
        if out is None:
            out = copy.deepcopy(blk)
            continue
        seen = {json.dumps(s, sort_keys=True) for s in out["solvers"]}
        for s in blk.get("solvers") or []:
            s = copy.deepcopy(s)
            if blk.get("arrays") != out.get("arrays") and "arrays" not in s:
                s["arrays"] = copy.deepcopy(blk.get("arrays"))
            key = json.dumps(s, sort_keys=True)
            if key not in seen:
                seen.add(key)
                out["solvers"].append(s)
        if out.get("radio_materials") is None:
            out["radio_materials"] = copy.deepcopy(blk.get("radio_materials"))
        elif blk.get("radio_materials"):
            for name, vals in blk["radio_materials"].items():
                out["radio_materials"].setdefault(name, copy.deepcopy(vals))
            out["radio_materials"] = dict(sorted(out["radio_materials"].items()))
        if out.get("projection") is None:
            out["projection"] = copy.deepcopy(blk.get("projection"))
        for key in ("devices", "targets", "actors"):
            out[key] = _union_by_id(out.get(key) or [], copy.deepcopy(blk.get(key) or []))
    return out


class FrameDiffer:
    """Builds the ``frames`` list one frame at a time: the first frame in
    full, later frames only the device / target entries that differ from the
    last state seen for that id (frames without a change are left out).
    A later frame may pass only the entries that can move (riders): the
    others keep their last state. At most MAX_FRAME_ENTRIES entries; ``cut``
    counts the frames beyond."""

    def __init__(self) -> None:
        self.frames: list[dict] = []
        self.cut = 0
        self._dev: dict[str, dict] = {}
        self._tgt: dict[str, dict] = {}

    def add(self, index: int, time_s: float, devices: list[dict], targets: list[dict]) -> None:
        first = not self.frames and not self.cut
        changed_dev = [d for d in devices if first or self._dev.get(d["id"]) != d]
        changed_tgt = [t for t in targets if first or self._tgt.get(t["id"]) != t]
        self._dev.update((d["id"], d) for d in devices)
        self._tgt.update((t["id"], t) for t in targets)
        if not first and not changed_dev and not changed_tgt:
            return
        if len(self.frames) >= MAX_FRAME_ENTRIES:
            self.cut += 1
            return
        entry: dict = {"frame_index": int(index), "time_s": r6(time_s)}
        if changed_dev or first:
            entry["devices"] = changed_dev
        if changed_tgt or first:
            entry["targets"] = changed_tgt
        self.frames.append(entry)


def frame_diffs(
    states: Sequence[tuple[int, float, list[dict], list[dict]]],
) -> tuple[list[dict], int]:
    """(frame_index, time_s, devices, targets) per frame -> (the ``frames``
    list of FrameDiffer, frames cut beyond MAX_FRAME_ENTRIES)."""
    differ = FrameDiffer()
    for index, time_s, devices, targets in states:
        differ.add(index, time_s, devices, targets)
    return differ.frames, differ.cut
