"""Standalone paths-solve worker for alternate sionna-rt engine venvs.

Runs INSIDE the engine's own virtual environment (any standalone sionna-rt
1.x / 2.x), so it must not import anything from the SionnaTwin backend app.
Protocol:

    python sionna_rt_worker.py <job.json> <out.json>

Job (written by app.services.engines.run_paths_job):
    {
      "kind": "paths",
      "xml_path": "...generated_scene.xml",
      "manifest_path": "...compile_manifest.json" | null,
      "frequency_hz": float, "max_depth": int, "seed": int,
      "num_samples": int, "max_num_paths_per_src": int,
      "synthetic_array": bool,
      "flags": {"los": bool, "reflection": bool, "scattering": bool,
                 "refraction": bool, "diffraction": bool,
                 "edge_diffraction": bool, "diffraction_lit_region": bool},
      "txs": [{"id", "position", "orientation_deg", "power_dbm",
                "antenna": {"pattern", "polarization", "num_rows", "num_cols"}}],
      "rxs": [...same shape...],
      "material_to_prims": {"<rf_material_id>": ["<prim_id>", ...]}
    }

Output: {"ok": bool, "engine_version": str, "paths": [<RayPath-shaped dict>],
         "warnings": [str], "error": str|null}

Version robustness: PathSolver kwargs differ across sionna-rt releases, so the
call is built by filtering the job's flags against the solver's actual
signature; unsupported mechanisms are dropped with a warning instead of
crashing.
"""

from __future__ import annotations

import inspect
import json
import math
import sys
import traceback

_NO_OBJECT = 0xFFFFFFFF
# InteractionType is a bit-flag enum (sionna-rt >= 1.x, verified 2.0.1):
# SPECULAR=1, DIFFUSE=2, REFRACTION=4, DIFFRACTION=8.
_INTERACTION_TYPES = {1: "reflection", 2: "scattering", 4: "transmission", 8: "diffraction"}
_VALID_PATTERNS = ("iso", "dipole", "hw_dipole", "tr38901")
_VALID_POLARIZATIONS = ("V", "H", "VH", "cross")

# Dr.Jit/Mitsuba compute variant, mirrored from the builtin backend so the
# subprocess engine picks CUDA->LLVM the same way and surfaces one CPU-fallback
# warning. Kept self-contained (no app import) per this worker's contract. Dr.Jit
# has no Metal/MPS backend, so macOS is always LLVM (CPU).
_SIONNA_CUDA_VARIANT = "cuda_ad_mono_polarized"
_SIONNA_LLVM_VARIANT = "llvm_ad_mono_polarized"
_LLVM_FALLBACK_WARNING = (
    "CUDA unavailable — using LLVM (CPU) ray tracing; expect slower solves "
    "(macOS: Metal/MPS is not supported by Dr.Jit)"
)


def _ensure_variant(warnings: list) -> None:
    """Pin a Sionna-compatible Mitsuba variant (CUDA->LLVM) before importing
    sionna.rt, warning once on the CPU path. Fully best-effort: any failure or
    an already-active variant is respected and we defer to sionna.rt's own
    import-time selection, so CUDA venvs are unaffected."""
    try:
        import mitsuba as mi  # type: ignore[import-not-found]
    except Exception:  # noqa: BLE001 - sionna.rt import will handle it
        return
    try:
        active = mi.variant()
        if active is not None:
            if not str(active).startswith("cuda"):
                warnings.append(_LLVM_FALLBACK_WARNING)
            return
        available = list(mi.variants())
        if _SIONNA_CUDA_VARIANT in available:
            mi.set_variant(_SIONNA_CUDA_VARIANT)
            return
        if _SIONNA_LLVM_VARIANT in available:
            mi.set_variant(_SIONNA_LLVM_VARIANT)
            warnings.append(_LLVM_FALLBACK_WARNING)
    except Exception:  # noqa: BLE001 - defer to sionna.rt's own fallback
        return


def _array_key(antenna: dict) -> tuple:
    """What the scene array honors (as in sionna_backend._array_key): the
    spacing along a one-element axis places nothing."""
    rows = int(antenna.get("num_rows") or 1)
    cols = int(antenna.get("num_cols") or 1)
    return (
        antenna.get("pattern") or "iso",
        antenna.get("polarization") or "V",
        rows,
        cols,
        round(float(antenna.get("vertical_spacing") or 0.5), 9) if rows > 1 else None,
        round(float(antenna.get("horizontal_spacing") or 0.5), 9) if cols > 1 else None,
    )


def _planar_array(rt, antenna: dict, warnings: list) -> object:
    pattern = antenna.get("pattern") or "iso"
    pol = antenna.get("polarization") or "V"
    if pattern not in _VALID_PATTERNS:
        warnings.append(f"unknown antenna pattern '{pattern}' in engine venv; using iso")
        pattern = "iso"
    if pol not in _VALID_POLARIZATIONS:
        warnings.append(f"unknown polarization '{pol}'; using V")
        pol = "V"
    return rt.PlanarArray(
        num_rows=int(antenna.get("num_rows") or 1),
        num_cols=int(antenna.get("num_cols") or 1),
        vertical_spacing=float(antenna.get("vertical_spacing") or 0.5),
        horizontal_spacing=float(antenna.get("horizontal_spacing") or 0.5),
        pattern=pattern,
        polarization=pol,
    )


def _apply_custom_materials(scene, manifest_path, warnings: list) -> None:
    """Override constant-model material parameters like the builtin backend
    does (rf/compile_manifest.json 'custom_material' entries)."""
    if not manifest_path:
        return
    try:
        with open(manifest_path, encoding="utf-8") as f:
            manifest = json.load(f)
    except OSError as exc:
        warnings.append(f"engine worker: could not read compile manifest: {exc}")
        return
    mats = getattr(scene, "radio_materials", None)
    if mats is None:
        warnings.append("engine worker: scene has no radio_materials dict; custom overrides skipped")
        return
    for group in manifest.get("groups", []):
        custom = group.get("custom_material")
        name = group.get("rf_material_id")
        if not custom or not name:
            continue
        target = None
        for mat_name, mat in dict(mats).items():
            if name in str(mat_name):
                target = mat
                break
        if target is None:
            warnings.append(f"engine worker: material '{name}' not found in loaded scene")
            continue
        for src_key, attr in (
            ("relative_permittivity", "relative_permittivity"),
            ("conductivity_s_per_m", "conductivity"),
            ("scattering_coefficient", "scattering_coefficient"),
            ("xpd_coefficient", "xpd_coefficient"),
        ):
            if src_key in custom and custom[src_key] is not None:
                try:
                    setattr(target, attr, float(custom[src_key]))
                except Exception as exc:  # noqa: BLE001 - per-property tolerance
                    warnings.append(f"engine worker: {name}.{attr} not settable: {exc}")


def _solver_kwargs(solver, job, warnings: list) -> dict:
    """Map job flags onto whatever kwargs this sionna-rt release supports."""
    accepted = set(inspect.signature(solver.__call__).parameters)
    flags = job.get("flags", {})
    wanted = {
        "max_depth": job.get("max_depth", 3),
        "los": flags.get("los", True),
        "specular_reflection": flags.get("reflection", True),
        "diffuse_reflection": flags.get("scattering", False),
        "refraction": flags.get("refraction", False),
        "diffraction": flags.get("diffraction", False),
        "edge_diffraction": flags.get("edge_diffraction", False),
        "diffraction_lit_region": flags.get("diffraction_lit_region", False),
        "synthetic_array": job.get("synthetic_array", True),
        "seed": job.get("seed", 42),
        "samples_per_src": job.get("num_samples") or 1_000_000,
        "max_num_paths_per_src": job.get("max_num_paths_per_src") or 1_000_000,
    }
    kwargs = {}
    for key, value in wanted.items():
        if key in accepted:
            kwargs[key] = value
        # Only warn when the user actually enabled a mechanism this engine
        # version cannot express; silently dropping defaults is fine.
        elif value not in (False, None):
            warnings.append(
                f"engine worker: this sionna-rt version has no '{key}' "
                f"(requested {value}); dropped"
            )
    return kwargs


def _path_solver(rt, job: dict, warnings: list) -> tuple:
    """(PathSolver, deterministic flag it was built with). A job asking for
    SimulationConfig.deterministic (v0.1.17) on a release whose PathSolver
    has no such constructor flag keeps the default solver and says so."""
    if not job.get("deterministic"):
        return rt.PathSolver(), False
    try:
        return rt.PathSolver(deterministic=True), True
    except TypeError:
        warnings.append(
            "engine worker: this sionna-rt PathSolver has no deterministic flag; "
            "solved with its default"
        )
        return rt.PathSolver(), False


def run(job: dict) -> dict:
    import numpy as np

    warnings: list = []
    # Pin the compute variant before the sionna.rt import triggers its own pick.
    _ensure_variant(warnings)
    import sionna.rt as rt

    version = getattr(rt, "__version__", "unknown")

    scene = rt.load_scene(job["xml_path"])
    scene.frequency = job["frequency_hz"]
    txs, rxs = job["txs"], job["rxs"]
    scene.tx_array = _planar_array(rt, txs[0].get("antenna") or {}, warnings)
    scene.rx_array = _planar_array(rt, rxs[0].get("antenna") or {}, warnings)
    for side, plural, devs in (("tx", "TXs", txs), ("rx", "RXs", rxs)):
        first = _array_key(devs[0].get("antenna") or {})
        differing = [d["id"] for d in devs[1:] if _array_key(d.get("antenna") or {}) != first]
        if differing:
            warnings.append(
                f"sionna applies {side} antenna of '{devs[0]['id']}' to all selected "
                f"{plural} (scene-level array); differing antennas on "
                f"{', '.join(differing)} are not individually honored"
            )
    for dev in txs:
        scene.add(rt.Transmitter(
            name=dev["id"],
            position=list(dev["position"]),
            orientation=[math.radians(a) for a in dev.get("orientation_deg") or [0, 0, 0]],
            power_dbm=dev.get("power_dbm", 30.0),
        ))
    for dev in rxs:
        scene.add(rt.Receiver(
            name=dev["id"],
            position=list(dev["position"]),
            orientation=[math.radians(a) for a in dev.get("orientation_deg") or [0, 0, 0]],
        ))
    _apply_custom_materials(scene, job.get("manifest_path"), warnings)

    # shape-<rf_material_id> naming convention from the SionnaTwin compiler.
    objid_to_material: dict = {}
    for name, obj in scene.objects.items():
        mat_id = name[len("shape-"):] if str(name).startswith("shape-") else str(name)
        objid_to_material[int(obj.object_id)] = mat_id
    material_to_prims = job.get("material_to_prims", {})

    solver, deterministic = _path_solver(rt, job, warnings)
    solver_kwargs = _solver_kwargs(solver, job, warnings)
    solved = solver(scene, **solver_kwargs)
    # What this release was actually given (#34 solver_inputs records these,
    # not the job's request).
    applied = {"deterministic": deterministic, "solver_kwargs": solver_kwargs}

    def to_np(x):
        return np.asarray(x.numpy() if hasattr(x, "numpy") else x)

    tau = to_np(solved.tau)
    if tau.ndim == 5:
        # synthetic_array=False keeps per-antenna delays
        # [num_rx, rx_ant, num_tx, tx_ant, paths]; take the reference element
        # (port 0/0) like the coefficient reduction below. Without this,
        # float(tau[r, t, p]) below raises on the 2-D slice.
        tau = tau[:, 0, :, 0, :]
    a_raw = solved.a
    if isinstance(a_raw, (tuple, list)) and len(a_raw) == 2:
        a = to_np(a_raw[0]) + 1j * to_np(a_raw[1])
    else:
        a = to_np(a_raw)
    if a.ndim == 5:
        # Reference-element (port 0/0) reduction - same convention as the
        # builtin backend. Summing raw power over all rx_ant x tx_ant port
        # pairs inflated multi-array links by 10*log10(N_rx*N_tx) dB and
        # erased the per-path phase (audit B2).
        a = a[:, 0, :, 0, :]
    else:
        while a.ndim > 3:
            squeeze = tuple(i for i, s in enumerate(a.shape) if s == 1)
            if not squeeze:
                warnings.append(f"engine worker: unexpected coefficient shape {a.shape}")
                return {"ok": True, "engine_version": version, "paths": [],
                        "warnings": warnings, "error": None, **applied}
            a = a.squeeze(axis=squeeze[0])

    vertices = to_np(solved.vertices) if hasattr(solved, "vertices") else None
    valid = to_np(solved.valid) if hasattr(solved, "valid") else None
    if valid is not None and valid.ndim == 5:
        valid = valid[:, 0, :, 0, :]
    objects = to_np(solved.objects) if hasattr(solved, "objects") else None
    itypes = to_np(solved.interactions) if hasattr(solved, "interactions") else None
    # Non-synthetic geometry includes RX and TX antenna axes after their
    # respective device axes. Match the reference ports used for tau and a.
    if vertices is not None and vertices.ndim == 7:
        vertices = vertices[:, :, 0, :, 0, :, :]
    if objects is not None and objects.ndim == 6:
        objects = objects[:, :, 0, :, 0, :]
    if itypes is not None and itypes.ndim == 6:
        itypes = itypes[:, :, 0, :, 0, :]

    num_rx = min(tau.shape[0], len(rxs))
    num_tx = min(tau.shape[1], len(txs))
    paths, counter = [], 0
    for r in range(num_rx):
        for t in range(num_tx):
            for p in range(tau.shape[-1]):
                if valid is not None and valid.ndim == 3 and not bool(valid[r, t, p]):
                    continue
                tau_s = float(tau[r, t, p])
                if tau_s < 0:
                    continue
                amp = complex(a[r, t, p]) if a.ndim == 3 else 0j
                if abs(amp) <= 0:
                    continue
                # Atmospheric gas attenuation over the path length delay*c —
                # resolved by the main process (this worker stays dependency-
                # light); 0.0 when the option is off.
                absorption_db = (
                    float(job.get("absorption_db_per_km") or 0.0)
                    * (tau_s * 299_792_458.0 / 1000.0)
                )
                power_dbm = (
                    20.0 * math.log10(max(abs(amp), 1e-30))
                    + txs[t].get("power_dbm", 30.0)
                    - absorption_db
                )

                bounce, interactions = [], []
                if vertices is not None and vertices.ndim == 5:
                    for d in range(vertices.shape[0]):
                        obj_id = int(objects[d, r, t, p]) if objects is not None else _NO_OBJECT
                        if obj_id == _NO_OBJECT:
                            continue
                        v = vertices[d, r, t, p]
                        if not np.all(np.isfinite(v)):
                            continue
                        point = [float(x) for x in v]
                        bounce.append(point)
                        code = int(itypes[d, r, t, p]) if itypes is not None else 1
                        mat_id = objid_to_material.get(obj_id)
                        prims = material_to_prims.get(mat_id, []) if mat_id else []
                        interactions.append({
                            "type": _INTERACTION_TYPES.get(code, "reflection"),
                            "prim_id": prims[0] if len(prims) == 1 else None,
                            "rf_material_id": mat_id,
                            "point": point,
                        })

                if not interactions:
                    path_type = "los"
                elif any(i["type"] == "diffraction" for i in interactions):
                    path_type = "diffraction"
                elif any(i["type"] == "scattering" for i in interactions):
                    path_type = "scattering"
                elif any(i["type"] == "transmission" for i in interactions):
                    path_type = "transmission"
                else:
                    path_type = "reflection"

                counter += 1
                paths.append({
                    "path_id": f"path_{counter:04d}",
                    "tx_id": txs[t]["id"],
                    "rx_id": rxs[r]["id"],
                    "path_type": path_type,
                    "vertices": [list(txs[t]["position"])] + bounce + [list(rxs[r]["position"])],
                    "power_dbm": power_dbm,
                    "delay_ns": tau_s * 1e9,
                    # RayPath convention (see sionna_backend._convert_paths):
                    # total passband phase = angle(a) - 2*pi*f_c*tau. Paths.a
                    # excludes the propagation phase, so it must be restored
                    # here or coherent consumers mis-cancel multipath.
                    "phase_rad": math.remainder(
                        math.atan2(amp.imag, amp.real)
                        - 2.0 * math.pi * float(job["frequency_hz"]) * tau_s,
                        2.0 * math.pi,
                    ),
                    "interactions": interactions,
                })
    return {"ok": True, "engine_version": version, "paths": paths,
            "warnings": warnings, "error": None, **applied}


def main() -> int:
    job_path, out_path = sys.argv[1], sys.argv[2]
    with open(job_path, encoding="utf-8") as f:
        job = json.load(f)
    try:
        result = run(job)
    except Exception:  # noqa: BLE001 - worker reports, caller decides
        result = {"ok": False, "engine_version": None, "paths": [],
                  "warnings": [], "error": traceback.format_exc(limit=8)}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(result, f)
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
