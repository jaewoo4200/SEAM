"""Optional Sionna RT backend (targets sionna-rt 2.x, Dr.Jit/Mitsuba 3).

Contract (HANDOFF.md sections 7.2, 14): Sionna is imported lazily inside
methods, availability is probed without heavy imports, and ANY failure -
missing install, version API drift, solver errors, incompatible scene -
degrades to an empty result set with a warning instead of a 500. The app must
never break because Sionna is absent or its API moved.

Verified against sionna-rt 2.0.1 on this machine's Quadro RTX 8000 (Dr.Jit
CUDA backend). Our compiled rf/generated_scene.xml loads directly: ITU
materials resolve from the "mat-itu_*" bsdf ids and constant materials load
from the "radio-material" bsdf plugin the compiler emits.
"""

import json
import math
import re
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Literal, Optional, Sequence

from seam_studio.schemas.devices import Antenna, Device
from seam_studio.schemas.materials import RFMaterialLibrary
from seam_studio.schemas.results import (
    BeamformingResult,
    PathInteraction,
    PathResultSet,
    RadioMapGrid,
    RadioMapResultSet,
    RayPath,
    SensingResultSet,
)
from seam_studio.schemas.scene import Scene
from seam_studio.schemas.sensing import SensingSimulateRequest
from seam_studio.schemas.simulation import BeamformingRequest, SimulationConfig
from seam_studio.services import atmosphere
from seam_studio.services import solver_inputs as si
from seam_studio.services.sensing import (
    SENSING_PATH_PREFIX,
    SENSING_TARGET_PREFIX,
    ResolvedSensingTarget,
    actor_velocities_t0,
    dbsm_to_m2,
    echo_model,
    target_summary,
    with_rider_velocities,
    with_route_velocities,
)

from .base import (
    UNSAVED_RESULT_ID,
    BackendUnavailableError,
    RayTracingBackend,
    geometric_departure_arrival_deg,
    null_thickness_note,
)

# paths.objects sentinel for "no interaction at this depth" (uint32 max).
_NO_OBJECT = 0xFFFFFFFF

# Substring Sionna RT raises when an ITU material is evaluated outside its
# ITU-R P.2040 validity band (e.g. the ground family above ~10 GHz at 28 GHz).
_ITU_OUT_OF_BAND_MARKER = "not defined for this frequency"

# ITU-R P.2040 validity bands in GHz per Sionna ITU material (inclusive), as
# hard-coded by sionna-rt 2.0.1 (sionna/rt/radio_materials/itu.py). Mirrored
# here so the preflight check also runs on the mock/no-sionna path. Outside
# these bands Sionna raises at solve time and the solve degrades to 0 paths —
# the 40.0->40.1 GHz "paths stop working" report was brick/plywood's 40 GHz
# upper bound.
_ITU_VALIDITY_GHZ: dict[str, tuple[tuple[float, float], ...]] = {
    "concrete": ((1, 100),),
    "brick": ((1, 40),),
    "plasterboard": ((1, 100),),
    "wood": ((0.001, 100),),
    "glass": ((0.1, 100), (220, 450)),
    "ceiling_board": ((1, 100), (220, 450)),
    "chipboard": ((1, 100),),
    "plywood": ((1, 40),),
    "marble": ((1, 60),),
    "floorboard": ((50, 100),),
    "metal": ((1, 100),),
    "very_dry_ground": ((1, 10),),
    "medium_dry_ground": ((1, 10),),
    "wet_ground": ((1, 10),),
}


def _itu_bands_for(itu_name: str) -> tuple[tuple[float, float], ...] | None:
    """Validity bands for a Sionna ITU material name like 'itu_brick'."""
    return _ITU_VALIDITY_GHZ.get(itu_name.removeprefix("itu_"))


def _fmt_bands(bands: tuple[tuple[float, float], ...]) -> str:
    return " and ".join(f"{lo:g}-{hi:g} GHz" for lo, hi in bands)


# ------------------------------------------------- Dr.Jit/Mitsuba compute variant
#
# Sionna RT runs on Mitsuba 3's Dr.Jit backend and needs a ``*_ad_mono_polarized``
# variant. On import, sionna.rt itself picks ``cuda_ad_mono_polarized`` and falls
# back to ``llvm_ad_mono_polarized`` when CUDA is unavailable (verified in
# sionna-rt 2.0.1 __init__). We pin the variant *ourselves* just before that
# import so we can (a) surface ONE clear warning on the CPU/LLVM fallback path
# and (b) stay in control if Sionna's selection logic ever changes - without
# changing which variant a CUDA machine actually gets.
#
# Dr.Jit has NO Metal/MPS backend, so Apple Silicon macOS is ALWAYS LLVM (CPU):
# the mitsuba wheel there ships only scalar_*/llvm_* variants, never cuda_*.
_SIONNA_CUDA_VARIANT = "cuda_ad_mono_polarized"
_SIONNA_LLVM_VARIANT = "llvm_ad_mono_polarized"
_LLVM_FALLBACK_WARNING = (
    "CUDA unavailable — using LLVM (CPU) ray tracing; expect slower solves "
    "(macOS: Metal/MPS is not supported by Dr.Jit)"
)


def _pick_variant(available: list[str]) -> tuple[str, list[str]]:
    """Choose the Sionna-compatible Dr.Jit/Mitsuba variant to pin.

    Pure over ``available`` (the list ``mitsuba.variants()`` reports for this
    build), so it is unit-testable WITHOUT sionna-rt, mitsuba, or a GPU
    installed. Prefers CUDA, then LLVM (CPU):

      - CUDA present -> (cuda_ad_mono_polarized, [])          # GPU, silent
      - LLVM only    -> (llvm_ad_mono_polarized, [warning])   # CPU fallback
      - neither      -> RuntimeError with an actionable message

    The one warning names the macOS/Metal gap explicitly, since Dr.Jit offers
    no Metal/MPS backend and Apple Silicon therefore only ever sees the LLVM
    variant here.
    """
    if _SIONNA_CUDA_VARIANT in available:
        return _SIONNA_CUDA_VARIANT, []
    if _SIONNA_LLVM_VARIANT in available:
        return _SIONNA_LLVM_VARIANT, [_LLVM_FALLBACK_WARNING]
    raise RuntimeError(
        "no usable Sionna Dr.Jit/Mitsuba variant is available "
        f"(this build offers {sorted(available)}); Sionna RT needs "
        f"{_SIONNA_CUDA_VARIANT!r} (NVIDIA CUDA GPU) or {_SIONNA_LLVM_VARIANT!r} "
        "(LLVM CPU). On macOS only the CPU/LLVM path exists — Dr.Jit has no "
        "Metal/MPS backend — so reinstall mitsuba if its LLVM variant is missing."
    )


def _ensure_sionna_variant(warnings: list[str]) -> Optional[str]:
    """Pin a Sionna-compatible Mitsuba variant before importing sionna.rt.

    Mitsuba's variant is process-global and whoever sets it first wins, so we
    select it deterministically (CUDA->LLVM via ``_pick_variant``) and surface a
    single CPU-fallback warning. If a variant is already active - a prior solve,
    a render, or sionna.rt already imported - we respect it and never override,
    so CUDA machines stay byte-identical to before (no warning on the GPU path).
    Best-effort: any Mitsuba import/set failure is swallowed and we defer to
    sionna.rt's own selection, keeping the graceful-degradation contract.
    """
    try:
        import mitsuba as mi  # type: ignore[import-not-found]
    except Exception:  # noqa: BLE001 - let sionna.rt's own import handle it
        return None
    active = mi.variant()
    if active is not None:
        # Respect an already-pinned variant; still note when it is the CPU path
        # (e.g. a render pinned LLVM before the first solve).
        if not active.startswith("cuda"):
            warnings.append(_LLVM_FALLBACK_WARNING)
        return active
    try:
        available = list(mi.variants())
        variant, sel_warnings = _pick_variant(available)
        try:
            mi.set_variant(variant)
        except Exception:  # noqa: BLE001 - cuda listed but not loadable (no driver)
            # Degrade to LLVM exactly like Sionna's multi-arg set_variant would.
            variant, sel_warnings = _pick_variant(
                [v for v in available if not v.startswith("cuda")]
            )
            mi.set_variant(variant)
        warnings.extend(sel_warnings)
        return variant
    except Exception as exc:  # noqa: BLE001 - defer to sionna.rt's own fallback
        warnings.append(f"could not pre-select a Mitsuba variant: {exc}")
        return None


def _enrich_solve_failure(message: str) -> str:
    """Append an actionable ITU-out-of-band fix to a stringified solve failure.

    Pure string helper (no Sionna needed): when a graceful-degradation warning
    carries Sionna's "not defined for this frequency" error — an ITU material
    used outside its ITU-R P.2040 band — name THAT material's valid band
    instead of the old one-size-fits-all ground_28ghz hint (which was wrong
    for e.g. brick/plywood failing above 40 GHz). Returns the message
    unchanged otherwise, and never double-appends."""
    if _ITU_OUT_OF_BAND_MARKER not in message or "only valid at" in message or (
        "valid band" in message
    ):
        return message
    # Sionna names the material either as the bsdf id ("itu_brick") or as the
    # bare ITU name ("ITU material 'medium_dry_ground'"); accept both by
    # checking every quoted/prefixed candidate against the validity table.
    candidates = re.findall(r"itu[_-]([a-z_]+)", message) + re.findall(
        r"'([a-z_]+)'", message
    )
    name = next((c for c in candidates if _itu_bands_for(c)), None)
    bands = _itu_bands_for(name) if name else None
    if bands:
        hint = (
            f"'itu_{name}' is only valid at {_fmt_bands(bands)} — move the "
            "frequency into that band, or assign an in-band ITU/constant material"
        )
    else:
        hint = (
            "an ITU material is outside its ITU-R P.2040 valid band at this "
            "frequency — check the solve warnings for the material and band"
        )
    return f"{message}; {hint}"


def _steering_from_positions(y_norm, angle_deg: float, np):
    """Azimuth steering vector built from the array's ACTUAL element
    positions (y = horizontal offset in wavelengths, from
    PlanarArray.normalized_positions) - immune to element-ordering
    assumptions. Vertical stays broadside: this is the azimuth-only DFT
    codebook real mmWave beam training sweeps (ICC'26 paper setup).
    Phase sign verified against a 1x4 ULA probe: element phase grows as
    +2*pi*y*sin(azimuth)."""
    import math

    phase = 2.0 * math.pi * np.asarray(y_norm) * math.sin(math.radians(angle_deg))
    w = np.exp(1j * phase)
    return w / np.linalg.norm(w)


def _codebook_sweep(base, H, h00: float, request, np, tx_y_norm, rx_y_norm) -> None:
    """Hardware-style beam training: scan an azimuth DFT codebook on both
    ends, record the full [rx_beam][tx_beam] gain map, select the best pair."""
    import math

    angles = []
    a = request.sweep_start_deg
    while a <= request.sweep_stop_deg + 1e-9:
        angles.append(round(a, 6))
        a += request.sweep_step_deg
    tx_beams = [_steering_from_positions(tx_y_norm, ang, np) for ang in angles]
    rx_beams = [_steering_from_positions(rx_y_norm, ang, np) for ang in angles]

    sweep: list[list[float]] = []
    best = (-1.0, 0, 0)
    for i, w_r in enumerate(rx_beams):
        row: list[float] = []
        for j, w_t in enumerate(tx_beams):
            # Matched filtering on BOTH ends: y = w_r^H H w_t*, i.e. the TX
            # weight is the CONJUGATE of the channel's element-phase profile
            # (np.vdot already conjugates w_r). Without conj(w_t) the sweep
            # peaked at the MIRROR angle: an off-axis LoS link at +30 deg
            # azimuth reported best_tx = -30 (regression-tested; DeepVerse
            # DEV_HANDOFF beamforming defect 3 — the sign was never pinned).
            power = abs(np.vdot(w_r, H @ np.conj(w_t))) ** 2
            gain_db = 10.0 * math.log10(max(power / h00, 1e-30))
            row.append(round(gain_db, 3))
            if power > best[0]:
                best = (power, i, j)
        sweep.append(row)

    base.sweep_angles_deg = angles
    base.sweep_gain_db = sweep
    if best[0] > 0:
        base.codebook_gain_db = 10.0 * math.log10(best[0] / h00)
        base.best_rx_angle_deg = angles[best[1]]
        base.best_tx_angle_deg = angles[best[2]]
    base.metadata["beam_pairs_scanned"] = len(angles) ** 2

# Sionna RT interaction-type codes -> our schema interaction type. Code 0 is
# "none"; the rest are mapped defensively (unknown codes fall back to
# reflection) so a version bump cannot crash conversion.
# sionna.rt.constants.InteractionType is a BIT-FLAG enum (verified 2.0.1):
# SPECULAR=1, DIFFUSE=2, REFRACTION=4, DIFFRACTION=8. The old {3: transmission,
# 4: diffraction} table mislabeled every glass-penetration interaction as
# "diffraction" (QA a1i15 — transmission looked like it never happened).
# sionna-rt 2.2 adds SENSING=16 (constants.py:33): the scattering event on an
# RCS sensing target, whose objects/primitives slots hold the TARGET index (in
# scene.sensing_targets order) and the scattering-point index, not a mesh id.
_SENSING_CODE = 16
_INTERACTION_TYPES = {
    1: "reflection",
    2: "scattering",
    4: "transmission",
    8: "diffraction",
    _SENSING_CODE: "sensing",
}

# sionna.rt.PlanarArray patterns/polarizations we validate against (verified via
# the antenna_pattern / polarization registries in sionna-rt 2.0.1). Unknown
# pattern -> iso fallback with a warning so a bad device config never raises.
_VALID_PATTERNS = ("iso", "dipole", "hw_dipole", "tr38901")
_VALID_POLARIZATIONS = ("V", "H", "VH", "cross")


# --------------------------------------------------------------- scene cache
#
# Loading generated_scene.xml is the dominant cost of a trajectory solve (one
# Mitsuba scene compile per waypoint). We cache the loaded rt_scene keyed by
# (xml path, mtime_ns) so N waypoints reuse a single load. Before each use the
# caller strips the previously added transmitters/receivers and reapplies
# frequency + arrays, so a cached scene is functionally identical to a fresh
# load. A mtime change (the compiler rewriting the file, e.g. per calibration
# trial) invalidates the entry automatically.
_SCENE_CACHE: dict[str, tuple[int, object]] = {}
# Test-visible counters: hits/misses/loads. Reset via clear_scene_cache().
_CACHE_STATS = {"hits": 0, "misses": 0, "loads": 0}


def clear_scene_cache() -> None:
    """Drop all cached rt_scenes. Called defensively on any solver exception so
    a scene left in a bad state is never reused. Hit/miss/load counters are
    left intact (they are cumulative diagnostics, not cache state); a fresh
    load after this will simply register as another miss."""
    _SCENE_CACHE.clear()


# Long solve sessions grow the process until the OS kills it: Dr.Jit caches
# malloc arenas and compiled kernels across solves, and an automated sweep of
# ~103 consecutive paths solves died with a connection reset (observed on the
# HYRAY HYU comparison). The malloc cache releases after EVERY solve (cheap —
# arenas are re-warmed in ms); every _FULL_FLUSH_EVERY solves the compiled
# scene + kernel caches are dropped too, so the next solve pays one recompile
# instead of the process dying at solve ~100.
_FULL_FLUSH_EVERY = 32
_solves_since_full_flush = 0


def _release_solver_memory() -> None:
    global _solves_since_full_flush
    import gc

    gc.collect()
    try:
        import drjit as dr  # type: ignore[import-not-found]

        dr.flush_malloc_cache()
        _solves_since_full_flush += 1
        if _solves_since_full_flush >= _FULL_FLUSH_EVERY:
            _solves_since_full_flush = 0
            clear_scene_cache()
            flush_kernels = getattr(dr, "flush_kernel_cache", None)
            if flush_kernels is not None:
                flush_kernels()
    except Exception:
        # Memory hygiene must never fail a solve that already succeeded.
        pass


def cache_stats() -> dict:
    """Hit/miss/load counters, exposed for tests to assert cache behaviour."""
    return dict(_CACHE_STATS)


def _load_scene_cached(xml_path: Path, warnings: list[str]):
    """Return a loaded rt_scene for ``xml_path``, reusing the cached instance
    when the file's mtime is unchanged. On a hit the returned scene still has
    whatever tx/rx the previous caller added; ``_reset_scene_devices`` clears
    them. On a miss (or mtime change) the file is (re)loaded."""
    from sionna.rt import load_scene  # type: ignore[import-not-found]

    key = str(xml_path)
    try:
        mtime = xml_path.stat().st_mtime_ns
    except OSError:
        mtime = -1
    cached = _SCENE_CACHE.get(key)
    if cached is not None and cached[0] == mtime:
        _CACHE_STATS["hits"] += 1
        return cached[1]
    _CACHE_STATS["misses"] += 1
    _CACHE_STATS["loads"] += 1
    rt_scene = load_scene(str(xml_path))
    _SCENE_CACHE[key] = (mtime, rt_scene)
    return rt_scene


def _reset_scene_devices(rt_scene) -> None:
    """Remove every transmitter/receiver from a (possibly cached) scene so it
    starts empty for the next solve. scene.transmitters/.receivers are dict
    copies, so removing by key while iterating is safe."""
    for name in list(rt_scene.transmitters.keys()):
        rt_scene.remove(name)
    for name in list(rt_scene.receivers.keys()):
        rt_scene.remove(name)


def _reset_sensing_targets(rt_scene) -> None:
    """Strip every sensing target (and the absorber material Sionna creates for
    it) from a possibly cached scene and re-add the actor meshes a sensing
    solve hid, so the cache is identical to a plain load afterwards."""
    targets = list(getattr(rt_scene, "sensing_targets", {}).values())
    hidden = list(getattr(rt_scene, "_seam_hidden_actor_objects", None) or [])
    if targets or hidden:
        rt_scene.edit(add=hidden or None, remove=targets or None)
    # Each target auto-creates "<name>-material" that outlives the target; a
    # later target with the same name would otherwise fail "name already used".
    for st in targets:
        name = f"{st.name}-material"
        if name in rt_scene.radio_materials:
            rt_scene.remove(name)
    rt_scene._seam_hidden_actor_objects = []


def _make_planar_array(antenna: Antenna, warnings: list[str], *, num_rows=None, num_cols=None):
    """Build a sionna.rt.PlanarArray from a Device.antenna, validating the
    pattern/polarization against the installed registries. Unknown pattern ->
    iso with a warning; unknown polarization -> V with a warning. num_rows /
    num_cols override the device geometry (used by beamforming's explicit
    array request while keeping the device's pattern/polarization)."""
    from sionna.rt import PlanarArray  # type: ignore[import-not-found]

    pattern = antenna.pattern
    if pattern not in _VALID_PATTERNS:
        warnings.append(
            f"unknown antenna pattern {pattern!r}; falling back to 'iso' "
            f"(valid: {', '.join(_VALID_PATTERNS)})"
        )
        pattern = "iso"
    polarization = antenna.polarization
    if polarization not in _VALID_POLARIZATIONS:
        warnings.append(
            f"unknown antenna polarization {polarization!r}; falling back to 'V'"
        )
        polarization = "V"
    rows = int(num_rows if num_rows is not None else antenna.num_rows)
    cols = int(num_cols if num_cols is not None else antenna.num_cols)
    return PlanarArray(
        num_rows=max(1, rows),
        num_cols=max(1, cols),
        vertical_spacing=antenna.vertical_spacing,
        horizontal_spacing=antenna.horizontal_spacing,
        pattern=pattern,
        polarization=polarization,
    )


def _array_key(antenna: Antenna) -> tuple:
    """The parts of an antenna the scene array honors; the spacing along a
    one-element axis places nothing, so it never makes two arrays differ."""
    return (
        antenna.pattern,
        antenna.polarization,
        antenna.num_rows,
        antenna.num_cols,
        round(antenna.vertical_spacing, 9) if antenna.num_rows > 1 else None,
        round(antenna.horizontal_spacing, 9) if antenna.num_cols > 1 else None,
    )


def _resolved_pattern(antenna: Antenna) -> tuple[str, str]:
    """(pattern, polarization) _make_planar_array builds for ``antenna``,
    its unknown-value fallbacks applied (solver_inputs arrays)."""
    pattern = antenna.pattern if antenna.pattern in _VALID_PATTERNS else "iso"
    polarization = (
        antenna.polarization if antenna.polarization in _VALID_POLARIZATIONS else "V"
    )
    return pattern, polarization


# _ensure_projection: a projection that is current in every binding but was
# written by an older compiler revision (rf_compiler.COMPILER_VERSION)
# recompiles once after an upgrade; nothing in the scene changed.
RECOMPILE_COMPILER_NOTE = (
    "rf projection was written by an older SEAM compiler (v0.1.17 adds the ITU "
    "slab thickness); recompiled once, scene unchanged"
)


def _canonical_echo_order(paths: list[RayPath]) -> list[RayPath]:
    """Deterministic echo solves (#32(a)): RCSSolver(deterministic=True)
    returns bit-identical echoes but not always in the same order (measured
    on isac_drone_fr1: one frame in ten runs listed the same 40 echoes in
    another order, which moved path_id and the last bits of the CFAR map).
    Sort each (rx, tx) block by the path's values and renumber the
    sensing_NNNN ids, so two deterministic runs serialize identically. The
    block order (rx, then tx) is the conversion's."""
    blocks: dict[tuple[str, str], list[RayPath]] = {}
    for p in paths:
        blocks.setdefault((p.rx_id, p.tx_id), []).append(p)

    def key(p: RayPath) -> tuple:
        return (
            p.delay_ns, p.path_gain_db, p.phase_rad,
            p.doppler_hz if p.doppler_hz is not None else 0.0,
            tuple(i.type for i in p.interactions),
            tuple(c for v in p.vertices for c in v),
            p.target_id or "",
        )

    out: list[RayPath] = []
    for block in blocks.values():
        out.extend(sorted(block, key=key))
    for n, p in enumerate(out, start=1):
        p.path_id = f"{SENSING_PATH_PREFIX}{n:04d}"
    return out


def _path_sort_key(p: RayPath, doppler: float) -> tuple:
    """Value key of one path inside its (rx, tx) block: everything a path
    serializes, so two value-identical solves sort identically."""
    return (
        p.delay_ns, p.path_gain_db, p.phase_rad, doppler,
        tuple(i.type for i in p.interactions),
        tuple(c for v in p.vertices for c in v),
        tuple(i.prim_id or "" for i in p.interactions),
        tuple(i.rf_material_id or "" for i in p.interactions),
    )


def _canonical_path_order(
    paths: list[RayPath], doppler_hz: Optional[list[float]]
) -> tuple[list[RayPath], Optional[list[float]]]:
    """Deterministic paths solves (#32(a)): PathSolver(deterministic=True)
    returns the same path set, but Sionna numbers each link's paths with GPU
    atomics (Paths.__init__ dr.scatter_inc), so with more than about a warp
    of paths per link the order and path_id change run to run. Sort each
    (rx, tx) block by the path values, renumber path_NNNN and permute the
    aligned per-path Doppler list with the paths. Block order (rx, then tx)
    is the conversion's. The inputs are not mutated."""
    dops = doppler_hz if doppler_hz is not None and len(doppler_hz) == len(paths) else None
    blocks: dict[tuple[str, str], list[int]] = {}
    for i, p in enumerate(paths):
        blocks.setdefault((p.rx_id, p.tx_id), []).append(i)
    order: list[int] = []
    for idx in blocks.values():
        order.extend(sorted(
            idx, key=lambda i: _path_sort_key(paths[i], dops[i] if dops else 0.0)
        ))
    out = [
        paths[i].model_copy(update={"path_id": f"path_{n:04d}"})
        for n, i in enumerate(order, start=1)
    ]
    return out, ([dops[i] for i in order] if dops is not None else None)


def _ordered_paths(
    paths: list[RayPath], doppler_hz: Optional[list[float]], *, deterministic: bool
) -> tuple[list[RayPath], Optional[list[float]]]:
    """The canonical order for a deterministic paths solve; any other solve
    keeps the conversion order untouched (v0.1.16 output byte for byte)."""
    if not deterministic:
        return paths, doppler_hz
    return _canonical_path_order(paths, doppler_hz)


def _applied_radio_materials(rt_scene, np) -> dict:
    """Every loaded radio material as the solver sees it now (after the
    frequency update, the manifest overlay and any perturbation), sensing
    target absorbers excluded (solver_inputs, #34)."""
    out: dict[str, dict] = {}
    for name, mat in rt_scene.radio_materials.items():
        if str(name).startswith(SENSING_TARGET_PREFIX):
            continue

        def value(attr: str, mat=mat):
            v = getattr(mat, attr, None)
            if v is None:
                return None
            try:
                return si.sig9(float(np.asarray(v).reshape(-1)[0]))
            except Exception:  # noqa: BLE001 - a manifest must never fail a solve
                return None

        entry = {
            "eps_r": value("relative_permittivity"),
            "sigma": value("conductivity"),
            "scattering_coefficient": value("scattering_coefficient"),
            "xpd_coefficient": value("xpd_coefficient"),
            "thickness_m": value("thickness"),
        }
        itu_type = getattr(mat, "_itu_type", None)
        if itu_type:
            entry["itu_type"] = str(itu_type)
        out[str(name)] = entry
    return dict(sorted(out.items()))


def _group_thickness(entry: dict) -> Optional[float]:
    """Library slab thickness [m] of a compile-manifest group (constant:
    custom_material.thickness_m; ITU: itu_solver_params.thickness_m, or the
    override variant's thickness_m), None when the library has none."""
    custom = entry.get("custom_material")
    if isinstance(custom, dict):
        return custom.get("thickness_m")
    overrides = entry.get("overrides") or {}
    if overrides.get("thickness_m") is not None:
        return overrides["thickness_m"]
    params = entry.get("itu_solver_params")
    return params.get("thickness_m") if isinstance(params, dict) else None


def _shared_itu_target(entry: dict) -> Optional[str]:
    """The ITU built-in a plain (no override) ITU group shares with every
    other library material on the same itu_name; None for any other group."""
    if isinstance(entry.get("custom_material"), dict) or entry.get("overrides"):
        return None
    itu_name = entry.get("itu_name")
    return str(itu_name) if itu_name else None


def _null_thickness_ids(
    manifest: dict, hidden_actor_ids: Sequence[str] = ()
) -> list[str]:
    """Material ids that solve on Sionna's 0.1 m default slab (#33): static
    groups whose effective thickness is null (plain groups sharing an ITU
    built-in take the first group's, as the shared XML bsdf does) and actors
    whose library material has a null thickness. Actors in
    ``hidden_actor_ids`` (sensing targets: their mesh is taken out of the
    solve, the RCS model stands in) are not reported."""
    hidden = set(hidden_actor_ids)
    out: set[str] = set()
    first_shared: dict[str, Optional[float]] = {}
    for entry in manifest.get("groups", []):
        if not isinstance(entry, dict):
            continue
        mat_id = entry.get("group_id") or entry.get("rf_material_id")
        if not mat_id:
            continue
        thickness = _group_thickness(entry)
        target = _shared_itu_target(entry)
        if target is not None:
            thickness = first_shared.setdefault(target, thickness)
        if thickness is None:
            out.add(str(mat_id))
    for actor in manifest.get("actors", []):
        # Manifests written before the actor thickness_m key say nothing.
        if not isinstance(actor, dict) or actor.get("actor_id") in hidden:
            continue
        if "thickness_m" in actor and actor["thickness_m"] is None:
            out.add(str(actor.get("rf_material_id") or actor.get("actor_id")))
    return sorted(out)


def _fmt_thickness(value) -> str:
    return "none (0.1 m default)" if value is None else f"{float(value):g} m"


def _shared_itu_clashes(
    target: str, first: tuple[str, dict], later: tuple[str, dict]
) -> list[str]:
    """Warnings for a later library material on an ITU built-in an earlier
    one already bound: scattering/XPD (the last one wins, v0.1.16 wording)
    and slab thickness (the first one's is kept, as in the XML), each named
    for what actually disagrees."""
    (first_id, first_params), (later_id, later_params) = first, later

    def sx(params: dict) -> dict:
        return {k: v for k, v in params.items() if k != "thickness_m"}

    out: list[str] = []
    if sx(first_params) != sx(later_params):
        out.append(
            f"materials sharing ITU built-in {target!r} disagree on scattering/XPD "
            f"({sx(first_params)} vs {sx(later_params)}); the last one wins"
        )
    a, b = first_params.get("thickness_m"), later_params.get("thickness_m")
    if a != b:
        out.append(
            f"materials sharing ITU built-in {target!r} disagree on slab thickness "
            f"({first_id}: {_fmt_thickness(a)} vs {later_id}: {_fmt_thickness(b)}); "
            f"the XML and the solver both use {first_id}'s"
        )
    return out


def _apply_arrays(
    rt_scene,
    txs: list[Device],
    rxs: list[Device],
    warnings: list[str],
    *,
    warn_rx: bool = True,
) -> None:
    """Set rt_scene.tx_array / rx_array from the first selected TX/RX device's
    antenna. Falls back to an isotropic 1x1 array when a side has no device.

    Sionna has ONE array per side for the whole scene, so a selected device
    whose antenna differs from the first one's is not honored: say so."""
    default = Antenna()
    tx_antenna = txs[0].antenna if txs else default
    rx_antenna = rxs[0].antenna if rxs else default
    rt_scene.tx_array = _make_planar_array(tx_antenna, warnings)
    rt_scene.rx_array = _make_planar_array(rx_antenna, warnings)
    sides = [("tx", "TXs", txs)] + ([("rx", "RXs", rxs)] if warn_rx else [])
    for side, plural, devs in sides:
        first = _array_key(devs[0].antenna) if devs else None
        differing = [d.id for d in devs[1:] if _array_key(d.antenna) != first]
        if differing:
            warnings.append(
                f"sionna applies {side} antenna of '{devs[0].id}' to all selected "
                f"{plural} (scene-level array); differing antennas on "
                f"{', '.join(differing)} are not individually honored"
            )


def _actor_object_key(rt_scene, actor_id: str) -> Optional[str]:
    """Resolve the SceneObject key for an actor's shape.

    Sionna's XML shape id is ``shape-actor-<id>``, but the loader may keep or
    strip the ``shape-`` prefix, and it MERGES every shape sharing one radio
    material into a single ``merged-shapes`` object (verified on sionna-rt
    2.0.1). When that happens the individual actor shape is no longer
    addressable, so we return None and the caller warns instead of crashing.
    The compiler gives each material its own bsdf and the demo actors use
    materials (metal, human_body) not shared with static geometry, so they
    stay individually movable there.
    """
    objs = rt_scene.objects
    for candidate in (f"shape-actor-{actor_id}", f"actor-{actor_id}"):
        if candidate in objs:
            return candidate
    return None


def _baked_actor_poses(project_dir: Path) -> dict:
    """Actor poses the RF meshes were baked at, from the compile manifest.

    Returns actor id -> (position, orientation_deg). Empty on a manifest that
    predates the baked-pose fields (older compiles) or cannot be read.
    """
    from seam_studio.services.rf_compiler import MANIFEST_REL

    try:
        manifest = json.loads(
            (project_dir / MANIFEST_REL).read_text(encoding="utf-8")
        )
    except (OSError, ValueError):
        return {}
    poses = {}
    for entry in manifest.get("actors", []):
        pos = entry.get("baked_position")
        if pos is None:
            continue
        poses[entry["actor_id"]] = (
            [float(v) for v in pos],
            [float(v) for v in entry.get("baked_orientation_deg") or (0.0, 0.0, 0.0)],
        )
    return poses


def _baked_actor_states(project_dir: Path, scene: Scene) -> list[SimpleNamespace]:
    """Every scene actor at the pose its RF mesh was baked at (the engine
    worker loads the XML as is), in actor_entries' state form."""
    baked = _baked_actor_poses(project_dir)
    return [
        SimpleNamespace(id=a.id, position=baked[a.id][0], orientation_deg=baked[a.id][1])
        for a in scene.actors if a.id in baked
    ]


def _manifest_null_thickness_ids(manifest_path: Path) -> list[str]:
    """_null_thickness_ids of a compile manifest file ([] when unreadable:
    the solve reports the read failure elsewhere)."""
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return _null_thickness_ids(manifest) if isinstance(manifest, dict) else []


def _engine_solver_kwargs(result: dict, job: dict, config: SimulationConfig) -> dict:
    """The PathSolver kwargs the engine worker passed (its result's
    ``solver_kwargs``, filtered to what that sionna-rt release accepts);
    the job's request when the worker did not report them."""
    reported = result.get("solver_kwargs")
    if isinstance(reported, dict):
        return dict(reported)
    flags = job["flags"]
    return {
        "max_depth": config.max_depth, "los": flags["los"],
        "specular_reflection": flags["reflection"],
        "diffuse_reflection": flags["scattering"],
        "refraction": flags["refraction"], "diffraction": flags["diffraction"],
        "edge_diffraction": flags["edge_diffraction"],
        "diffraction_lit_region": flags["diffraction_lit_region"],
        "synthetic_array": config.synthetic_array, "seed": config.seed,
        "samples_per_src": config.num_samples or 1_000_000,
        "max_num_paths_per_src": config.max_num_paths_per_src,
    }


def apply_actor_states(
    rt_scene, states, base_actors: dict, velocities: Optional[dict] = None
) -> list[str]:
    """Move each actor's SceneObject to the pose in ``states`` for one frame.

    ``states`` is a list of ActorState (id/position/orientation_deg);
    ``base_actors`` maps actor id -> the authored Actor (its scene pose). The
    actor mesh is baked at the authored pose, and Sionna reports/accepts
    ``SceneObject.position`` as the mesh's ABSOLUTE world centroid (verified by
    probing: reading gives the baked centroid, writing replaces it). So to move
    an actor whose authored base is ``p0`` to a new base ``p1`` we shift the
    baked centroid by the delta ``p1 - p0`` - this is correct for box and mesh
    actors alike without needing the centroid offset.

    ``velocities`` (optional) maps actor id -> [vx, vy, vz] m/s in the world
    frame; when present, each addressable actor's SceneObject.velocity is set so
    solved paths that interact with it carry a per-bounce Doppler shift (effect
    #2 in docs/dynamic_scattering.md). Velocity does not change the geometry or
    ray tracing, only the Doppler channel.

    Orientation: only yaw (Z, radians) is set. Returns per-actor warnings for
    unknown / unaddressable (merged) actors so the caller can surface them."""
    import mitsuba as mi  # type: ignore[import-not-found]
    import numpy as np

    def vec3(dr_point) -> list[float]:
        # SceneObject.position/orientation are Mitsuba Point3f; numpy yields a
        # (3,1) array of drjit scalars. Flatten to three plain floats.
        return [float(v) for v in np.array(dr_point).reshape(-1)[:3]]

    # Setting SceneObject.position is ABSOLUTE (it replaces the mesh centroid),
    # so a delta must always be measured from the AUTHORED baked pose, not the
    # scene's current (already-moved) pose. We capture each actor's authored
    # centroid/orientation the first time we see it and cache it on the scene,
    # so repeated per-frame calls on a cached rt_scene stay correct.
    authored = getattr(rt_scene, "_actor_authored_pose", None)
    if authored is None:
        authored = {}
        setattr(rt_scene, "_actor_authored_pose", authored)

    warnings: list[str] = []
    for state in states:
        base = base_actors.get(state.id)
        if base is None:
            warnings.append(f"actor state for unknown actor {state.id!r}; ignored")
            continue
        key = _actor_object_key(rt_scene, state.id)
        if key is None:
            warnings.append(
                f"actor {state.id!r} shape not individually addressable in the "
                "loaded scene (Sionna merged it with same-material geometry); "
                "its per-frame movement was not applied"
            )
            continue
        obj = rt_scene.objects[key]
        if state.id not in authored:
            authored[state.id] = (vec3(obj.position), vec3(obj.orientation))
        baked_centroid, baked_orient = authored[state.id]
        # Absolute target centroid = authored centroid + (target base - authored
        # base). Correct for box and mesh actors without knowing the offset.
        p0 = [float(v) for v in base.position]
        p1 = [float(v) for v in state.position]
        new_centroid = [baked_centroid[i] + (p1[i] - p0[i]) for i in range(3)]
        obj.position = mi.Point3f(new_centroid[0], new_centroid[1], new_centroid[2])
        # Yaw only. Sionna orientation is [alpha(Z-yaw), beta(Y), gamma(X)] rad;
        # index 0 is the yaw. Our orientation_deg is [yaw, pitch, roll], so
        # index 0 on both sides. Preserve beta/gamma, set the delta yaw.
        try:
            yaw = baked_orient[0] + math.radians(
                float(state.orientation_deg[0]) - float(base.orientation_deg[0])
            )
            obj.orientation = mi.Point3f(yaw, baked_orient[1], baked_orient[2])
        except Exception as exc:  # noqa: BLE001 - orientation is best-effort
            warnings.append(f"could not set actor {state.id!r} orientation: {exc}")
        # Per-frame actor velocity -> per-path Doppler. SceneObject.velocity is
        # a single world-frame m/s vector (scene_object.py:266); setting it does
        # not move geometry. Best-effort: a version without the attribute must
        # not break a solve.
        vel = velocities.get(state.id) if velocities else None
        if vel is not None:
            try:
                obj.velocity = mi.Vector3f(
                    float(vel[0]), float(vel[1]), float(vel[2])
                )
            except Exception as exc:  # noqa: BLE001 - velocity is best-effort
                warnings.append(f"could not set actor {state.id!r} velocity: {exc}")
    return warnings


def _sync_actor_velocities(rt_scene, actor_ids, velocities: Optional[dict]) -> None:
    """Write every addressable actor's SceneObject.velocity: its entry in
    ``velocities``, else zero. The attribute persists on the cached scene, so
    an actor a previous solve set moving (a scenario frame) would otherwise
    keep Doppler-shifting this solve's paths. A never-set velocity already
    reads zero and is left alone (setting one adds a mesh attribute)."""
    import mitsuba as mi  # type: ignore[import-not-found]
    import numpy as np

    for actor_id in actor_ids:
        key = _actor_object_key(rt_scene, actor_id)
        if key is None:
            continue
        obj = rt_scene.objects[key]
        try:
            want = (velocities or {}).get(actor_id)
            if want is None:
                if not np.any(np.array(obj.velocity).reshape(-1)[:3]):
                    continue
                want = (0.0, 0.0, 0.0)
            obj.velocity = mi.Vector3f(float(want[0]), float(want[1]), float(want[2]))
        except Exception:  # noqa: BLE001 - velocity is best-effort (as in apply_actor_states)
            pass


def _active_mitsuba_variant() -> Optional[str]:
    """The Mitsuba variant this process has set, without importing mitsuba (a
    variant can only be active once it is imported)."""
    mi = sys.modules.get("mitsuba")
    return mi.variant() if mi is not None else None


def noise_floor_dbm(config: SimulationConfig) -> float:
    """Thermal noise floor + receiver noise figure, in dBm.

    kTB at 290 K is -174 dBm/Hz; add 10log10(bandwidth) and the NF. This is an
    SNR reference (no interference term), so downstream SINR == SNR = signal -
    noise_floor.
    """
    return -174.0 + 10.0 * math.log10(config.bandwidth_hz) + config.noise_figure_db


class SionnaBackend(RayTracingBackend):
    name = "sionna"

    def is_available(self) -> bool:
        from seam_studio.services.availability import sionna_available

        return sionna_available()

    def _ensure_projection(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        warnings: list[str],
    ) -> Path:
        """Return rf/generated_scene.xml, (re)compiling when missing OR stale.

        Sionna reads materials from the on-disk projection, so a material
        edited in the UI never reaches the solver until a recompile - the
        manifest's rf_fingerprint detects that and recompiles here (the mtime
        change then invalidates the scene cache automatically).
        """
        from seam_studio.services.rf_compiler import (
            STALE_COMPILER,
            projection_stale_reason,
        )

        xml_path = project_dir / "rf" / "generated_scene.xml"
        missing = not xml_path.is_file()
        reason = None if missing else projection_stale_reason(project_dir, scene, library)
        stale = reason is not None
        if missing or stale:
            compile_result = self.compile(project_dir, scene, library)
            if not compile_result.ok or not xml_path.is_file():
                raise RuntimeError(
                    "rf/generated_scene.xml "
                    + ("missing" if missing else "stale")
                    + " and compile did not produce it: "
                    + "; ".join(compile_result.errors or ["unknown compile error"])
                )
            warnings.extend(compile_result.warnings)
            if missing:
                warnings.append("rf projection was missing; compiled on demand")
            elif reason == STALE_COMPILER:
                warnings.append(RECOMPILE_COMPILER_NOTE)
            else:
                warnings.append(
                    "rf projection was stale (material assignments changed); recompiled"
                )
        return xml_path

    def capabilities(self) -> dict:
        caps = {
            **super().capabilities(),
            "beamforming": True,
            "doppler": True,
            "diffraction": True,
            "edge_diffraction": True,
            "engines": True,  # alternate sionna-rt venvs via subprocess worker
        }
        from seam_studio.services.availability import sionna_rcs_available

        caps["sensing"] = sionna_rcs_available()
        caps["sensing_coverage"] = True
        caps["occlusion"] = True
        # Honest GPU probe: an ACTIVE Mitsuba variant names what this process
        # runs. Before the first solve, the compiled variant list is no answer
        # (every Windows/Linux wheel lists cuda_* and llvm_* variants), so the
        # runtime probe's Dr.Jit backends decide: CUDA device present -> cuda,
        # else a working LLVM-C -> llvm, else none.
        caps["gpu"] = False
        caps["compute"] = "unknown"
        try:  # best-effort; never let it break the listing
            from seam_studio.services import availability

            active = _active_mitsuba_variant()
            if active:
                caps["compute"] = "cuda" if active.startswith("cuda") else (
                    "llvm" if active.startswith("llvm") else active
                )
                caps["gpu"] = active.startswith("cuda")
            elif availability.sionna_installed():
                probe = availability.sionna_runtime()
                caps["gpu"] = probe.cuda
                caps["compute"] = "cuda" if probe.cuda else (
                    "llvm" if probe.llvm else "none"
                )
        except Exception:  # noqa: BLE001
            pass
        return caps

    # ------------------------------------------------------------- paths

    def simulate_paths(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        actor_states: Optional[list] = None,
        actor_velocities: Optional[dict] = None,
        *,
        sensing_targets: Optional[list[ResolvedSensingTarget]] = None,
        target_mode: Literal["absorber", "removed"] = "absorber",
        deterministic: Optional[bool] = None,
        material_scales: Optional[dict[str, tuple[float, float]]] = None,
        max_paths_per_link: Optional[int] = None,
    ) -> PathResultSet:
        """PathSolver solve. ``deterministic`` None = config.deterministic
        (#32(a)); the sensing background passes its own flag."""
        try:
            # Alternate engine venvs (config.engine) run through the subprocess
            # worker; the builtin engine solves in-process.
            if config.engine and config.engine != "builtin":
                return self._simulate_paths_engine(
                    project_dir, scene, library, config, actor_states
                )
            if actor_states is None and actor_velocities is None:
                # No per-frame actor state: the solve is the t = 0 snapshot, as
                # a sensing solve is, so legs off a moving actor carry its
                # trajectory Doppler and a device riding it moves with it. A
                # caller passing actor_states (scenario frame, live pose) owns
                # the velocities, absent meaning at rest.
                actor_velocities = actor_velocities_t0(scene)
                # A routed receiver at its start moves at its route's t = 0 velocity.
                scene = with_route_velocities(with_rider_velocities(scene, actor_velocities))
                actor_velocities = actor_velocities or None
            try:
                return self._simulate_paths_impl(
                    project_dir, scene, library, config, actor_states, actor_velocities,
                    sensing_targets=sensing_targets,
                    target_mode=target_mode,
                    deterministic=deterministic,
                    material_scales=material_scales,
                    max_paths_per_link=max_paths_per_link,
                )
            finally:
                _release_solver_memory()
        except Exception as exc:  # noqa: BLE001 - graceful degradation contract
            # A scene left half-mutated in the cache must not be reused.
            clear_scene_cache()
            # Keep the actionable frequency hints even on the failure path.
            return PathResultSet(
                result_id=UNSAVED_RESULT_ID,
                backend=self.name,
                simulation_config_id=config.id,
                paths=[],
                warnings=self._frequency_warnings(scene, library, config)
                + [_enrich_solve_failure(f"sionna backend failed: {exc}; see logs")],
                metadata={
                    "frequency_hz": config.frequency_hz,
                    "engine": config.engine or "builtin",
                },
            )

    def simulate_paths_with_targets(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        targets: list[ResolvedSensingTarget],
        *,
        actor_states: Optional[list] = None,
        actor_velocities: Optional[dict[str, list[float]]] = None,
    ) -> PathResultSet:
        """PathSolver with the sensing targets added as absorbers and their
        actor meshes hidden, as in the echo solve. Always the builtin engine
        (the subprocess worker cannot place targets); like every plain solve
        it applies the t = 0 actor velocities unless a scenario frame passes
        its own ``actor_states``, so both halves of a sensing result match."""
        result = self.simulate_paths(
            project_dir,
            scene,
            library,
            config.model_copy(update={"engine": None}),
            actor_states=actor_states,
            actor_velocities=actor_velocities,
            sensing_targets=targets,
        )
        si.set_role(result.metadata, "comm_with_targets")
        return result

    def simulate_background(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        targets: list[ResolvedSensingTarget],
        *,
        hypothesis: Literal["h0", "h1"],
        deterministic: bool = False,
        actor_states: Optional[list] = None,
        actor_velocities: Optional[dict[str, list[float]]] = None,
        material_scales: Optional[dict[str, tuple[float, float]]] = None,
        max_paths_per_link: Optional[int] = None,
    ) -> PathResultSet:
        """PathSolver over the cached scene with every target actor mesh
        hidden: H1 adds the targets as absorbers (as
        simulate_paths_with_targets), H0 adds nothing. Builtin engine;
        material_scales scales the loaded radio materials' eps_r / sigma for
        this solve only. ``max_paths_per_link`` drops the weaker paths of
        each link before they become RayPath rows (metadata
        "background_dropped_paths"); a failed solve sets metadata
        "solve_failed"."""
        result = self.simulate_paths(
            project_dir,
            scene,
            library,
            config.model_copy(update={"engine": None}),
            actor_states=actor_states,
            actor_velocities=actor_velocities,
            sensing_targets=targets,
            target_mode="absorber" if hypothesis == "h1" else "removed",
            deterministic=deterministic,
            material_scales=material_scales,
            max_paths_per_link=max_paths_per_link,
        )
        if not result.paths and any(
            w.startswith("sionna backend failed") for w in result.warnings
        ):
            result.metadata["solve_failed"] = True
        si.set_role(
            result.metadata, f"background_{hypothesis}",
            material_scales=(
                {k: [float(v[0]), float(v[1])] for k, v in sorted(material_scales.items())}
                if material_scales else None
            ),
        )
        return result

    def radio_material_names(
        self, project_dir: Path, scene: Scene, library: RFMaterialLibrary
    ) -> list[str]:
        """Names of the loaded scene's radio materials (the keys of
        material_scales), sensing-target absorbers excluded."""
        warnings: list[str] = []
        _ensure_sionna_variant(warnings)
        xml_path = self._ensure_projection(project_dir, scene, library, warnings)
        rt_scene = _load_scene_cached(xml_path, warnings)
        return sorted(
            name for name in rt_scene.radio_materials
            if not name.startswith(SENSING_TARGET_PREFIX)
        )

    def _simulate_paths_engine(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        actor_states: Optional[list] = None,
    ) -> PathResultSet:
        """Solve paths in an alternate sionna-rt venv (subprocess worker)."""
        from .. import engines as engine_registry

        warnings: list[str] = self._frequency_warnings(scene, library, config)
        engine = engine_registry.get_engine(config.engine)  # type: ignore[arg-type]
        if engine is None or not engine.available:
            detail = engine.detail if engine else "unknown engine id"
            raise RuntimeError(f"engine '{config.engine}' unavailable: {detail}")

        xml_path = self._ensure_projection(project_dir, scene, library, warnings)

        if actor_states:
            # Actor states mutate the in-process cached scene; the subprocess
            # worker loads the XML fresh, where actors sit at baked poses.
            warnings.append(
                f"engine '{engine.id}': per-frame actor states are not applied "
                "(actors solve at baked poses); use the builtin engine for "
                "scenario playback"
            )
        else:
            baked_poses = _baked_actor_poses(project_dir)
            drifted = [
                a.id
                for a in scene.actors
                if a.id in baked_poses
                and (
                    [float(v) for v in a.position] != baked_poses[a.id][0]
                    or [float(v) for v in a.orientation_deg] != baked_poses[a.id][1]
                )
            ]
            if drifted:
                warnings.append(
                    f"engine '{engine.id}': actor(s) {', '.join(drifted)} moved "
                    "since the last RF compile; the subprocess worker solves "
                    "them at the baked pose. Recompile the RF projection or "
                    "use the builtin engine for up-to-date actor placement"
                )

        txs = [d for d in scene.devices
               if d.kind == "tx" and (config.tx_ids is None or d.id in config.tx_ids)]
        rxs = [d for d in scene.devices
               if d.kind == "rx" and (config.rx_ids is None or d.id in config.rx_ids)]
        if not txs or not rxs:
            return PathResultSet(
                result_id=UNSAVED_RESULT_ID, backend=self.name,
                simulation_config_id=config.id, paths=[],
                warnings=warnings + ["scene has no matching tx/rx devices"],
                metadata={"frequency_hz": config.frequency_hz, "engine": engine.id},
            )

        material_to_prims: dict[str, list[str]] = {}
        for prim in scene.prims:
            if prim.rf.material_id:
                material_to_prims.setdefault(prim.rf.material_id, []).append(prim.id)

        def dev_json(d):
            return {
                "id": d.id, "position": list(d.position),
                "orientation_deg": list(d.orientation_deg),
                "power_dbm": d.power_dbm,
                "antenna": {
                    "pattern": d.antenna.pattern,
                    "polarization": d.antenna.polarization,
                    "num_rows": d.antenna.num_rows,
                    "num_cols": d.antenna.num_cols,
                    "vertical_spacing": d.antenna.vertical_spacing,
                    "horizontal_spacing": d.antenna.horizontal_spacing,
                },
            }

        manifest_path = project_dir / "rf" / "compile_manifest.json"
        job = {
            "kind": "paths",
            "xml_path": str(xml_path),
            "manifest_path": str(manifest_path) if manifest_path.is_file() else None,
            "frequency_hz": config.frequency_hz,
            "max_depth": config.max_depth,
            "seed": config.seed,
            "num_samples": config.num_samples,
            "max_num_paths_per_src": config.max_num_paths_per_src,
            "synthetic_array": config.synthetic_array,
            # Only sent when set: older workers ignore unknown job keys anyway.
            **({"deterministic": True} if config.deterministic else {}),
            "flags": {
                "los": config.los, "reflection": config.reflection,
                "scattering": config.scattering, "refraction": config.refraction,
                "diffraction": config.diffraction,
                "edge_diffraction": config.edge_diffraction,
                "diffraction_lit_region": config.diffraction_lit_region,
            },
            "txs": [dev_json(d) for d in txs],
            "rxs": [dev_json(d) for d in rxs],
            "material_to_prims": material_to_prims,
        }
        # Atmospheric absorption is resolved HERE (the worker stays
        # dependency-light and just applies the number it is handed).
        absorption_alpha, absorption_warning = atmosphere.absorption_db_per_km(config)
        if absorption_warning:
            warnings.append(absorption_warning)
        job["absorption_db_per_km"] = absorption_alpha
        result = engine_registry.run_paths_job(engine, job)
        warnings.extend(result.get("warnings", []))
        no_thickness = _manifest_null_thickness_ids(manifest_path)
        if no_thickness:
            warnings.append(null_thickness_note(no_thickness))
        # The worker reports the mode it built (an older sionna-rt without
        # the flag falls back to the default solver): order and provenance
        # follow what was applied, not what was asked.
        applied_deterministic = bool(result.get("deterministic", False))
        paths, _ = _ordered_paths(
            [RayPath(**p) for p in result.get("paths", [])], None,
            deterministic=applied_deterministic,
        )
        inputs = si.block(
            backend=self.name,
            frequency_hz=config.frequency_hz,
            projection=si.projection_block(project_dir),
            # Applied inside the engine worker's own venv; not read back.
            radio_materials=None,
            solvers=[si.solver_entry(
                "PathSolver", "paths",
                _engine_solver_kwargs(result, job, config),
                deterministic=applied_deterministic, seed=config.seed,
                tx_ids=[d.id for d in txs], rx_ids=[d.id for d in rxs],
                engine=engine.id, engine_version=result.get("engine_version"),
                actor_states_applied=False if actor_states else None,
            )],
            arrays=si.arrays_block(txs, rxs, _resolved_pattern),
            # The job carries no device velocity and the worker solves actors
            # at their baked poses: record exactly that.
            devices=[si.device_entry(d.model_copy(update={"velocity_m_s": None}))
                     for d in [*txs, *rxs]],
            actors=si.actor_entries(scene, _baked_actor_states(project_dir, scene)),
        )
        return PathResultSet(
            result_id=UNSAVED_RESULT_ID,
            backend=self.name,
            simulation_config_id=config.id,
            paths=paths,
            warnings=warnings,
            metadata={
                "frequency_hz": config.frequency_hz,
                "num_tx": len(txs), "num_rx": len(rxs),
                "engine": engine.id,
                "engine_version": result.get("engine_version"),
                "solver_inputs": inputs,
            },
        )

    def _simulate_paths_impl(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        actor_states: Optional[list] = None,
        actor_velocities: Optional[dict] = None,
        *,
        sensing_targets: Optional[list[ResolvedSensingTarget]] = None,
        target_mode: Literal["absorber", "removed"] = "absorber",
        deterministic: Optional[bool] = None,
        material_scales: Optional[dict[str, tuple[float, float]]] = None,
        max_paths_per_link: Optional[int] = None,
    ) -> PathResultSet:
        import numpy as np

        if deterministic is None:
            deterministic = bool(config.deterministic)
        warnings: list[str] = self._frequency_warnings(scene, library, config)

        # Pin the Dr.Jit/Mitsuba compute variant (CUDA->LLVM) before importing
        # sionna.rt so we control the choice and can warn on the CPU path.
        _ensure_sionna_variant(warnings)

        # Sionna 1.x exposes RT as the standalone sionna-rt package under
        # sionna.rt with these names; 0.x had solver methods on the scene
        # object instead of PathSolver. We target 1.x and let the outer
        # try/except absorb anything older/newer.
        from sionna.rt import PathSolver  # type: ignore[import-not-found]

        # Compiled RF projection: compile when missing or stale (material edit).
        xml_path = self._ensure_projection(project_dir, scene, library, warnings)

        # Cached scene load: reuse across waypoints/grid solves keyed by mtime.
        rt_scene = _load_scene_cached(xml_path, warnings)
        _reset_scene_devices(rt_scene)
        rt_scene.frequency = config.frequency_hz

        txs = [
            d for d in scene.devices
            if d.kind == "tx" and (config.tx_ids is None or d.id in config.tx_ids)
        ]
        rxs = [
            d for d in scene.devices
            if d.kind == "rx" and (config.rx_ids is None or d.id in config.rx_ids)
        ]
        if not txs or not rxs:
            return PathResultSet(
                result_id=UNSAVED_RESULT_ID,
                backend=self.name,
                simulation_config_id=config.id,
                paths=[],
                warnings=warnings
                + ["scene has no matching tx/rx devices; no paths computed"],
                metadata={"frequency_hz": config.frequency_hz, "engine": "sionna"},
            )

        # Per-device antenna arrays: first selected TX/RX device drives the
        # scene's tx_array/rx_array (pattern/polarization/geometry).
        _apply_arrays(rt_scene, txs, rxs, warnings)
        any_velocity = self._add_devices(rt_scene, txs, rxs)

        self._apply_custom_materials(
            project_dir, rt_scene, warnings,
            hidden_actor_ids=[t.actor_id for t in sensing_targets or []],
        )
        if self._place_actors(
            project_dir, scene, rt_scene, warnings, actor_states, actor_velocities
        ):
            any_velocity = True
        if sensing_targets:
            from seam_studio.services.availability import sionna_rcs_available

            add_targets = target_mode == "absorber" and sionna_rcs_available()
            if target_mode == "absorber" and not add_targets:
                warnings.append(
                    "sionna-rt < 2.2 has no sensing targets: the target actors' "
                    "meshes were removed, not replaced by absorbers"
                )
            _reset_sensing_targets(rt_scene)
            self._install_sensing_targets(
                rt_scene, sensing_targets, warnings, add_targets=add_targets
            )
        # (material, eps_r, sigma) as loaded: put back after the solve so the
        # cached scene never keeps a perturbation.
        saved_materials: list[tuple[object, float, float]] = []
        if material_scales:
            for name, (eps_scale, sigma_scale) in material_scales.items():
                rt_mat = rt_scene.radio_materials.get(name)
                if rt_mat is None:
                    warnings.append(
                        f"radio material {name!r} not in the loaded scene; not perturbed"
                    )
                    continue
                eps = float(np.asarray(rt_mat.relative_permittivity).reshape(-1)[0])
                sigma = float(np.asarray(rt_mat.conductivity).reshape(-1)[0])
                saved_materials.append((rt_mat, eps, sigma))
                rt_mat.relative_permittivity = max(1.0, eps * float(eps_scale))
                rt_mat.conductivity = max(0.0, sigma * float(sigma_scale))

        try:
            # Map Sionna's per-interaction object ids back to canonical prims.
            # Shape names are "shape-<rf_material_id>" (the compiler's
            # convention), so the object id -> rf material id, and (when a
            # material group holds exactly one prim) -> a single canonical prim.
            target_names = set(getattr(rt_scene, "sensing_targets", None) or {})
            objid_to_material: dict[int, str] = {}
            for name, obj in rt_scene.objects.items():
                if name in target_names:
                    continue
                mat_id = name[len("shape-"):] if name.startswith("shape-") else name
                objid_to_material[int(obj.object_id)] = mat_id
            material_to_prims: dict[str, list[str]] = {}
            for prim in scene.prims:
                if prim.rf.material_id:
                    material_to_prims.setdefault(prim.rf.material_id, []).append(prim.id)

            solver = PathSolver(deterministic=deterministic)
            # Full solver passthrough: every SimulationConfig interaction/
            # mechanics flag maps to the matching PathSolver kwarg (verified
            # against sionna-rt 2.0.1 PathSolver.__call__).
            solver_kwargs = dict(
                max_depth=config.max_depth,
                los=config.los,
                specular_reflection=config.reflection,
                diffuse_reflection=config.scattering,
                refraction=config.refraction,
                diffraction=config.diffraction,
                edge_diffraction=config.edge_diffraction,
                diffraction_lit_region=config.diffraction_lit_region,
                synthetic_array=config.synthetic_array,
                seed=config.seed,
                samples_per_src=config.num_samples or 1_000_000,
                max_num_paths_per_src=config.max_num_paths_per_src,
            )
            # What the solver is given, read back after every overlay (#34).
            hidden = [t.actor_id for t in sensing_targets or []]
            inputs = si.block(
                backend=self.name,
                frequency_hz=config.frequency_hz,
                projection=si.projection_block(project_dir),
                radio_materials=_applied_radio_materials(rt_scene, np),
                solvers=[si.solver_entry(
                    "PathSolver",
                    "paths" if not sensing_targets else f"paths_targets_{target_mode}",
                    solver_kwargs,
                    deterministic=deterministic,
                    seed=config.seed,
                    tx_ids=[d.id for d in txs],
                    rx_ids=[d.id for d in rxs],
                    hidden_actors=hidden,
                    target_mode=target_mode if sensing_targets else None,
                    max_paths_per_link=max_paths_per_link,
                )],
                arrays=si.arrays_block(txs, rxs, _resolved_pattern),
                devices=[si.device_entry(d) for d in [*txs, *rxs]],
                targets=[si.target_entry(t) for t in sensing_targets or []],
                actors=si.actor_entries(scene, actor_states, actor_velocities),
            )
            solved = solver(rt_scene, **solver_kwargs)

            absorption_alpha, absorption_warning = atmosphere.absorption_db_per_km(config)
            if absorption_warning:
                warnings.append(absorption_warning)
            convert_stats: dict[str, int] = {}
            paths, doppler_hz = self._convert_paths(
                solved, txs, rxs, objid_to_material, material_to_prims, warnings, np,
                config.frequency_hz, absorption_alpha,
                max_paths_per_link=max_paths_per_link, stats=convert_stats,
            )
            paths, doppler_hz = _ordered_paths(paths, doppler_hz, deterministic=deterministic)
        finally:
            if sensing_targets:
                _reset_sensing_targets(rt_scene)
            for rt_mat, eps, sigma in saved_materials:
                rt_mat.relative_permittivity = eps
                rt_mat.conductivity = sigma
        metadata = {
            "frequency_hz": config.frequency_hz,
            "num_tx": len(txs),
            "num_rx": len(rxs),
            "engine": "sionna",
        }
        # Per-path Doppler [Hz] aligned 1:1 with ``paths`` (RayPath has no
        # doppler field, so it rides in metadata). Only surfaced when something
        # in the link actually moves, so a static solve stays byte-identical.
        if any_velocity and doppler_hz is not None:
            metadata["doppler_hz"] = doppler_hz
        if max_paths_per_link is not None:
            metadata["background_dropped_paths"] = convert_stats.get("dropped", 0)
        metadata["solver_inputs"] = inputs
        return PathResultSet(
            result_id=UNSAVED_RESULT_ID,
            backend=self.name,
            simulation_config_id=config.id,
            paths=paths,
            warnings=warnings,
            metadata=metadata,
        )

    # ------------------------------------------------------------ sensing

    def simulate_sensing(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        request: SensingSimulateRequest,
        targets: list[ResolvedSensingTarget],
        *,
        actor_states: Optional[list] = None,
        actor_velocities: Optional[dict[str, list[float]]] = None,
    ) -> SensingResultSet:
        """Radar (RCS) solve with sionna-rt 2.2's RCSSolver; a solver failure
        degrades to an empty result with a warning, like simulate_paths."""
        from seam_studio.services.availability import sionna_rcs_available

        if not sionna_rcs_available():
            raise BackendUnavailableError(
                "sensing requires sionna-rt>=2.2 (sionna.rt.rcs not found)"
            )
        try:
            try:
                return self._simulate_sensing_impl(
                    project_dir, scene, library, config, request, targets,
                    actor_states=actor_states, actor_velocities=actor_velocities,
                )
            finally:
                _release_solver_memory()
        except Exception as exc:  # noqa: BLE001 - graceful degradation contract
            clear_scene_cache()
            return SensingResultSet(
                result_id=UNSAVED_RESULT_ID,
                backend=self.name,
                simulation_config_id=config.id,
                paths=[],
                targets=[target_summary(t, [], 0) for t in targets],
                warnings=self._frequency_warnings(scene, library, config)
                + [_enrich_solve_failure(f"sionna sensing solve failed: {exc}; see logs")],
                metadata={
                    "frequency_hz": config.frequency_hz,
                    "engine": "sionna",
                    "solver": "RCSSolver",
                    **self._sensing_solver_flags(config, request),
                },
            )

    @staticmethod
    def _sensing_solver_flags(config: SimulationConfig, request: SensingSimulateRequest) -> dict:
        """Sensing metadata of every sensing result: the echo-leg model
        (#32(c)) and the RCSSolver / PathSolver determinism (#32(a))."""
        return {
            "echo_model": echo_model("sionna"),
            "rcs_solver": {"deterministic": bool(request.rcs_solver.deterministic)},
            "path_solver": {"deterministic": bool(config.deterministic)},
        }

    def _simulate_sensing_impl(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        request: SensingSimulateRequest,
        targets: list[ResolvedSensingTarget],
        *,
        actor_states: Optional[list] = None,
        actor_velocities: Optional[dict[str, list[float]]] = None,
    ) -> SensingResultSet:
        warnings: list[str] = self._frequency_warnings(scene, library, config)
        _ensure_sionna_variant(warnings)

        import numpy as np

        try:
            from sionna.rt import __version__ as rt_version  # type: ignore[import-not-found]
        except ImportError:
            rt_version = "unknown"
        from sionna.rt.rcs import RCSSolver  # type: ignore[import-not-found]

        from seam_studio.services.channel_npz_export import local_frame_matrix

        if config.engine and config.engine != "builtin":
            warnings.append(
                "sensing (echoes and include_comm_paths alike) always runs on the "
                "builtin sionna-rt engine; config.engine ignored"
            )
        if config.scattering or config.diffraction or config.edge_diffraction:
            warnings.append(
                "RCSSolver traces LoS/specular/refraction legs only; diffuse "
                "scattering and diffraction were not applied to the sensing solve"
            )
        if request.max_depth is not None:
            depth = request.max_depth
        else:
            depth = max(1, config.max_depth)
            if config.max_depth < 1:
                warnings.append(
                    "max_depth 0 raised to 1 (the scattering event counts as one "
                    "interaction)"
                )

        xml_path = self._ensure_projection(project_dir, scene, library, warnings)
        rt_scene = _load_scene_cached(xml_path, warnings)
        _reset_scene_devices(rt_scene)
        _reset_sensing_targets(rt_scene)
        rt_scene.frequency = config.frequency_hz

        if actor_states is None:
            # The t = 0 snapshot, as in a plain paths solve: a radar riding a
            # moving actor moves with it.
            actor_velocities = actor_velocities_t0(scene)
            scene = with_route_velocities(with_rider_velocities(scene, actor_velocities))
        else:
            # Scenario frame: the caller moved the devices in ``scene`` and
            # owns every actor velocity (absent = at rest).
            actor_velocities = dict(actor_velocities or {})
        txs = [
            d for d in scene.devices
            if d.kind == "tx" and (config.tx_ids is None or d.id in config.tx_ids)
        ]
        rxs = [
            d for d in scene.devices
            if d.kind == "rx" and (config.rx_ids is None or d.id in config.rx_ids)
        ]
        if not txs or not rxs:
            return SensingResultSet(
                result_id=UNSAVED_RESULT_ID,
                backend=self.name,
                simulation_config_id=config.id,
                paths=[],
                targets=[target_summary(t, [], 0) for t in targets],
                warnings=warnings
                + ["scene has no matching tx/rx devices; no sensing paths computed"],
                metadata={
                    "frequency_hz": config.frequency_hz,
                    "engine": "sionna",
                    "solver": "RCSSolver",
                    **self._sensing_solver_flags(config, request),
                },
            )

        _apply_arrays(rt_scene, txs, rxs, warnings)
        self._add_devices(rt_scene, txs, rxs)
        self._apply_custom_materials(
            project_dir, rt_scene, warnings,
            hidden_actor_ids=[t.actor_id for t in targets],
        )
        # Non-target actor meshes stay in the scene and move as at t = 0 (or
        # as in the scenario frame); without this they would keep whatever
        # pose/velocity the cache last held.
        self._place_actors(
            project_dir, scene, rt_scene, warnings,
            actor_states=actor_states,
            actor_velocities=actor_velocities or None,
        )
        sionna_targets = self._install_sensing_targets(rt_scene, targets, warnings)
        try:
            target_names = set(rt_scene.sensing_targets.keys())
            objid_to_material: dict[int, str] = {}
            for name, obj in rt_scene.objects.items():
                if name in target_names:
                    continue
                mat_id = name[len("shape-"):] if name.startswith("shape-") else name
                objid_to_material[int(obj.object_id)] = mat_id
            material_to_prims: dict[str, list[str]] = {}
            for prim in scene.prims:
                if prim.rf.material_id:
                    material_to_prims.setdefault(prim.rf.material_id, []).append(prim.id)

            actor_by_name = {SENSING_TARGET_PREFIX + t.actor_id: t.actor_id for t in targets}
            # Index-aligned with the solver's list(scene.sensing_targets).
            sensing_actor_ids = [actor_by_name.get(n) for n in rt_scene.sensing_targets]

            scattering_points: dict[str, list[list[float]]] = {}
            for t, st in zip(targets, sionna_targets):
                lcs = np.array(st.scattering_model.spst.lcs_positions, dtype=float)
                lcs = lcs.reshape(3, -1)
                rot = np.asarray(local_frame_matrix(t.orientation_deg))
                center = np.asarray(t.center, dtype=float)
                scattering_points[t.actor_id] = [
                    [float(c) for c in center + rot @ lcs[:, i]]
                    for i in range(lcs.shape[1])
                ]

            # deterministic=False (float32, GPU; the default): identical
            # inputs can differ by ~1e-6 dB on strong paths and ~0.1 dB near
            # beam nulls, and path order / path_id can change between runs.
            # sensing.rcs_solver.deterministic (#32(a)) switches to Sionna's
            # deterministic candidate generator.
            rcs_deterministic = bool(request.rcs_solver.deterministic)
            rcs_kwargs = dict(
                max_depth=int(depth),
                buffer_size_per_sp=int(config.max_num_paths_per_src),
                samples_per_sp=int(request.samples_per_sp),
                synthetic_array=bool(config.synthetic_array),
                los=bool(config.los),
                specular_reflection=bool(config.reflection),
                refraction=bool(config.refraction),
                seed=int(config.seed),
            )
            inputs = si.block(
                backend=self.name,
                frequency_hz=config.frequency_hz,
                projection=si.projection_block(project_dir),
                radio_materials=_applied_radio_materials(rt_scene, np),
                solvers=[si.solver_entry(
                    "RCSSolver", "echo", rcs_kwargs,
                    deterministic=rcs_deterministic, seed=int(config.seed),
                    tx_ids=[d.id for d in txs], rx_ids=[d.id for d in rxs],
                    hidden_actors=[t.actor_id for t in targets],
                )],
                arrays=si.arrays_block(txs, rxs, _resolved_pattern),
                devices=[si.device_entry(d) for d in [*txs, *rxs]],
                targets=[si.target_entry(t) for t in targets],
                actors=si.actor_entries(scene, actor_states, actor_velocities),
            )
            solved = RCSSolver(deterministic=rcs_deterministic)(rt_scene, **rcs_kwargs)

            absorption_alpha, absorption_warning = atmosphere.absorption_db_per_km(config)
            if absorption_warning:
                warnings.append(absorption_warning)
            paths, _ = self._convert_paths(
                solved, txs, rxs, objid_to_material, material_to_prims, warnings, np,
                config.frequency_hz, absorption_alpha,
                sensing_actor_ids=sensing_actor_ids,
            )
            if rcs_deterministic:
                paths = _canonical_echo_order(paths)
        finally:
            _reset_sensing_targets(rt_scene)

        return SensingResultSet(
            result_id=UNSAVED_RESULT_ID,
            backend=self.name,
            simulation_config_id=config.id,
            paths=paths,
            targets=[
                target_summary(
                    t,
                    scattering_points[t.actor_id],
                    sum(1 for p in paths if p.target_id == t.actor_id),
                )
                for t in targets
            ],
            warnings=warnings,
            metadata={
                "frequency_hz": config.frequency_hz,
                "num_tx": len(txs),
                "num_rx": len(rxs),
                "num_targets": len(targets),
                "engine": "sionna",
                "solver": "RCSSolver",
                "sionna_rt_version": rt_version,
                "max_depth": int(depth),
                "samples_per_sp": request.samples_per_sp,
                **self._sensing_solver_flags(config, request),
                "solver_inputs": inputs,
            },
        )

    # ------------------------------------------------------ line of sight

    def segment_los(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        starts,
        ends,
    ):
        """Shadow-ray test of every segment against the cached Mitsuba scene
        with the actor meshes taken out (a coverage map is about the static
        site; a real drone box would sit right in the measured plane). Merged,
        unaddressable actors stay in with a warning."""
        import numpy as np

        warnings: list[str] = []
        _ensure_sionna_variant(warnings)
        try:
            import mitsuba as mi  # type: ignore[import-not-found]

            xml_path = self._ensure_projection(project_dir, scene, library, warnings)
            rt_scene = _load_scene_cached(xml_path, warnings)
            _reset_sensing_targets(rt_scene)
            hidden = []
            for actor in scene.actors:
                key = _actor_object_key(rt_scene, actor.id)
                if key is None:
                    warnings.append(
                        f"actor {actor.id!r} mesh not individually addressable; it "
                        "stays in the scene and may block coverage legs"
                    )
                    continue
                hidden.append(rt_scene.objects[key])
            # Recorded on the cached scene so _reset_sensing_targets re-adds them.
            rt_scene._seam_hidden_actor_objects = hidden
            if hidden:
                rt_scene.edit(remove=hidden)
            try:
                starts = np.asarray(starts, dtype=float).reshape(-1, 3)
                ends = np.asarray(ends, dtype=float).reshape(-1, 3)
                if len(starts) == 0:
                    return np.zeros(0, dtype=bool), warnings
                d = ends - starts
                length = np.linalg.norm(d, axis=1)
                u = d / np.maximum(length, 1e-12)[:, None]
                # Start and stop 1 cm off both end points: a rooftop TRP must
                # not hit its own roof, nor a cell center the surface it is on.
                eps = 1e-2
                o = starts + u * eps

                def f32(v):
                    return np.ascontiguousarray(v, dtype=np.float32)

                ray = mi.Ray3f(
                    mi.Point3f(f32(o[:, 0]), f32(o[:, 1]), f32(o[:, 2])),
                    mi.Vector3f(f32(u[:, 0]), f32(u[:, 1]), f32(u[:, 2])),
                )
                ray.maxt = mi.Float(f32(np.maximum(length - 2.0 * eps, 0.0)))
                blocked = np.array(rt_scene.mi_scene.ray_test(ray), dtype=bool).reshape(-1)
                return ~blocked, warnings
            finally:
                _reset_sensing_targets(rt_scene)
        except Exception:
            clear_scene_cache()
            raise

    # ------------------------------------------------------ beamforming

    def simulate_beamforming(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
        request: BeamformingRequest,
    ) -> BeamformingResult:
        txs = [d for d in scene.devices if d.kind == "tx"]
        rxs = [d for d in scene.devices if d.kind == "rx"]
        tx = next((d for d in txs if d.id == request.tx_id), txs[0] if txs else None)
        rx = next((d for d in rxs if d.id == request.rx_id), rxs[0] if rxs else None)
        base = BeamformingResult(
            backend=self.name,
            simulation_config_id=config.id,
            tx_id=tx.id if tx else "",
            rx_id=rx.id if rx else "",
            frequency_hz=config.frequency_hz,
            tx_array=[request.tx_rows, request.tx_cols],
            rx_array=[request.rx_rows, request.rx_cols],
            metadata={"engine": "sionna"},
        )
        if tx is None or rx is None:
            base.warnings.append("scene needs at least one tx and one rx")
            return base
        try:
            try:
                return self._beamforming_impl(
                    project_dir, scene, library, config, request, tx, rx, base
                )
            finally:
                _release_solver_memory()
        except Exception as exc:  # noqa: BLE001 - graceful degradation contract
            clear_scene_cache()
            base.warnings.append(
                _enrich_solve_failure(f"sionna beamforming failed: {exc}; see logs")
            )
            return base

    def _beamforming_impl(
        self, project_dir, scene, library, config, request, tx, rx, base
    ) -> BeamformingResult:
        import math

        import numpy as np

        base.warnings.extend(self._frequency_warnings(scene, library, config))
        # Pin the Dr.Jit/Mitsuba compute variant (CUDA->LLVM) before the import.
        _ensure_sionna_variant(base.warnings)
        from sionna.rt import (  # type: ignore[import-not-found]
            PathSolver,
            Receiver,
            Transmitter,
        )
        xml_path = self._ensure_projection(project_dir, scene, library, base.warnings)
        rt_scene = _load_scene_cached(xml_path, base.warnings)
        _reset_scene_devices(rt_scene)
        rt_scene.frequency = config.frequency_hz
        # Beamforming keeps the request's explicit array geometry but adopts the
        # device's pattern/polarization.
        rt_scene.tx_array = _make_planar_array(
            tx.antenna, base.warnings, num_rows=request.tx_rows, num_cols=request.tx_cols
        )
        rt_scene.rx_array = _make_planar_array(
            rx.antenna, base.warnings, num_rows=request.rx_rows, num_cols=request.rx_cols
        )
        self._apply_custom_materials(project_dir, rt_scene, base.warnings)
        self._place_actors(project_dir, scene, rt_scene, base.warnings, None, None)
        # Default: panels face each other (look_at), like the lab presets'
        # explicit boresights — without this, a steep link loses its vertical
        # array gain to broadside mismatch and the azimuth-only codebook can't
        # recover it (verified: -23 deg elevation costs ~5.7 dB per end at 4
        # rows). use_device_orientation=True instead honors the devices' own
        # orientation_deg (Sionna treats look_at and orientation as exclusive)
        # so codebook angles are broadside-relative — required to compare
        # against fixed-bearing BS datasets and for meaningful beam
        # trajectories with a moving UE.
        if request.use_device_orientation:
            rt_scene.add(
                Transmitter(
                    name=tx.id,
                    position=list(tx.position),
                    power_dbm=tx.power_dbm,
                    orientation=[math.radians(v) for v in tx.orientation_deg],
                )
            )
            rt_scene.add(
                Receiver(
                    name=rx.id,
                    position=list(rx.position),
                    orientation=[math.radians(v) for v in rx.orientation_deg],
                )
            )
        else:
            rt_scene.add(
                Transmitter(
                    name=tx.id,
                    position=list(tx.position),
                    power_dbm=tx.power_dbm,
                    look_at=list(rx.position),
                )
            )
            rt_scene.add(
                Receiver(
                    name=rx.id, position=list(rx.position), look_at=list(tx.position)
                )
            )
        # An azimuth codebook sweep steers across HORIZONTAL element offsets;
        # with a single column the steering vector is all-ones at every angle
        # and the sweep map is silently flat (rows/cols swapped is the classic
        # mistake — DeepVerse-style "[16,1] ULA" is tx_cols=16 here).
        if request.mode == "codebook_sweep":
            # 1x1 is a legitimate single element; the trap is a VERTICAL-only
            # array (rows>1, cols==1) where the user almost certainly meant
            # the transpose.
            if request.tx_cols == 1 and request.tx_rows > 1:
                base.warnings.append(
                    "tx horizontal array size is 1 (tx_cols=1) — the azimuth "
                    "codebook sweep is degenerate on the TX axis; did you mean "
                    f"tx_cols={request.tx_rows}, tx_rows=1?"
                )
            if request.rx_cols == 1 and request.rx_rows > 1:
                base.warnings.append(
                    "rx horizontal array size is 1 (rx_cols=1) — the azimuth "
                    "codebook sweep is degenerate on the RX axis; did you mean "
                    f"rx_cols={request.rx_rows}, rx_rows=1?"
                )

        # synthetic_array=True keeps the per-antenna channel tensor dense so the
        # MRT/SVD math below has a full [rx_ant, tx_ant] matrix per path.
        paths = PathSolver()(
            rt_scene, max_depth=config.max_depth, los=config.los,
            specular_reflection=config.reflection, diffuse_reflection=config.scattering,
            refraction=config.refraction, diffraction=config.diffraction,
            edge_diffraction=config.edge_diffraction,
            diffraction_lit_region=config.diffraction_lit_region, synthetic_array=True,
            seed=config.seed, samples_per_src=config.num_samples or 1_000_000,
            max_num_paths_per_src=config.max_num_paths_per_src,
        )
        a_raw = paths.a
        a = (np.asarray(a_raw[0]) + 1j * np.asarray(a_raw[1])) if isinstance(a_raw, (tuple, list)) else np.asarray(a_raw)
        # a: [num_rx, num_rx_ant, num_tx, num_tx_ant, num_paths]; sum over paths
        # to a per-antenna-pair channel H for the first tx/rx device.
        if a.ndim != 5 or a.shape[-1] == 0:
            base.warnings.append(f"unexpected/empty path coefficients {a.shape}; no beamforming")
            return base
        # Carrier propagation phase per path: Sionna's Paths.a excludes
        # e^{-j2*pi*f_c*tau} (verified: LoS angle(a)=0 at any distance), so a
        # plain sum over paths systematically mis-cancels multipath (DeepVerse
        # DT31: absolute beamforming level ~4.5 dB pessimistic). Rotate each
        # path by its own carrier term first — the RayPath.phase_rad convention.
        tau_raw = paths.tau
        tau = np.asarray(tau_raw.numpy() if hasattr(tau_raw, "numpy") else tau_raw)
        if tau.ndim == 5:  # non-synthetic layout: reduce to reference elements
            tau = tau[:, 0, :, 0, :]
        if tau.shape == (a.shape[0], a.shape[2], a.shape[4]):
            rot = np.exp(-2j * np.pi * config.frequency_hz * tau)
            # Same per-path post-processing as RayPath assembly: atmospheric
            # gas attenuation over the path length (amplitude scale = half
            # the dB because a is a voltage amplitude).
            absorption_alpha, absorption_warning = atmosphere.absorption_db_per_km(config)
            if absorption_warning:
                base.warnings.append(absorption_warning)
            if absorption_alpha > 0.0:
                att_db = absorption_alpha * (
                    np.maximum(tau, 0.0) * atmosphere.SPEED_OF_LIGHT / 1000.0
                )
                rot = rot * 10.0 ** (-att_db / 20.0)
            a = a * rot[:, None, :, None, :]
        else:
            base.warnings.append(
                f"unexpected tau shape {tau.shape} vs a {a.shape}; beamforming "
                "sums paths without the carrier phase term"
            )
        H = a[0, :, 0, :, :].sum(axis=-1)  # [num_rx_ant, num_tx_ant]
        base.num_paths = int(a.shape[-1])
        h00 = abs(H[0, 0]) ** 2
        if h00 <= 0:
            base.warnings.append("degenerate channel (zero reference element); no gain computed")
            return base
        base.single_element_dbm = 10.0 * math.log10(h00) + tx.power_dbm
        # TX-MRT toward the first RX antenna: power = ||H[0, :]||^2.
        h0 = H[0, :]
        tx_mrt = float(np.vdot(h0, h0).real)
        base.tx_mrt_gain_db = 10.0 * math.log10(max(tx_mrt / h00, 1e-30))
        # Both-ends SVD: largest singular value squared.
        sigma_max = float(np.linalg.svd(H, compute_uv=False)[0])
        base.svd_gain_db = 10.0 * math.log10(max(sigma_max ** 2 / h00, 1e-30))

        base.mode = request.mode
        if request.mode == "codebook_sweep":
            # Horizontal element offsets (in wavelengths) straight from the
            # arrays: makes the codebook independent of element ordering.
            # Dual-polarized arrays expose num_pol x elements ports in H,
            # ordered polarization-major (all elements pol A, then pol B -
            # verified via a 1x4 cross-pol phase probe), so tile the element
            # offsets per polarization to get per-port offsets.
            tx_y = np.asarray(rt_scene.tx_array.normalized_positions)[1]
            rx_y = np.asarray(rt_scene.rx_array.normalized_positions)[1]
            if H.shape[1] % len(tx_y) == 0 and H.shape[0] % len(rx_y) == 0:
                tx_y = np.tile(tx_y, H.shape[1] // len(tx_y))
                rx_y = np.tile(rx_y, H.shape[0] // len(rx_y))
                _codebook_sweep(base, H, h00, request, np, tx_y, rx_y)
            else:
                base.warnings.append(
                    f"channel ports {H.shape} not a polarization multiple of "
                    f"element counts ({len(rx_y)}x{len(tx_y)}); codebook sweep skipped"
                )
        return base

    @staticmethod
    def _frequency_warnings(
        scene: Scene, library: RFMaterialLibrary, config: SimulationConfig
    ) -> list[str]:
        """Preflight every assigned ITU material against its ITU-R P.2040
        validity band(s). Out of band, Sionna raises at solve time and the run
        degrades to zero paths — name the material, its band and the affected
        prims so the user knows exactly what to change. Constant materials are
        frequency-independent and never flagged."""
        f_ghz = config.frequency_hz / 1e9
        offenders: dict[str, list[str]] = {}
        for prim in scene.prims:
            mat = library.get(prim.rf.material_id) if prim.rf.material_id else None
            if not (mat and mat.model == "itu_frequency_dependent" and mat.itu_name):
                continue
            bands = _itu_bands_for(mat.itu_name)
            if bands is None:
                continue
            if not any(lo <= f_ghz <= hi for lo, hi in bands):
                offenders.setdefault(mat.id, []).append(prim.id)
        out: list[str] = []
        for mat_id, prim_ids in sorted(offenders.items()):
            mat = library.get(mat_id)
            bands = _itu_bands_for(mat.itu_name) if mat and mat.itu_name else None
            hint = (
                "assign the 28 GHz-safe 'ground_28ghz' constant material"
                if mat and mat.category == "ground" and f_ghz > 10
                else "switch to an in-band ITU material or a constant material"
            )
            out.append(
                f"'{mat_id}' (ITU model, valid {_fmt_bands(bands) if bands else '?'}) "
                f"is out of band at {f_ghz:g} GHz on {len(prim_ids)} prim(s) "
                f"({', '.join(prim_ids[:4])}{'…' if len(prim_ids) > 4 else ''}); "
                f"{hint}, or move the frequency into the valid band — "
                "out-of-band ITU materials make Sionna solves fail (0 paths)"
            )
        return out

    @staticmethod
    def _add_devices(rt_scene, txs: list[Device], rxs: list[Device]) -> bool:
        """Add the selected devices as Transmitters/Receivers; True when any
        of them carries a velocity.

        Device velocity -> per-path Doppler. RadioDevice.velocity is a
        world-frame m/s vector (radio_device.py:109-119); None on our schema
        means stationary, so we only pass it through when set. Velocity leaves
        the static geometry/ray tracing unchanged (verified sionna-rt 2.0.1).
        """
        from sionna.rt import Receiver, Transmitter  # type: ignore[import-not-found]

        any_velocity = False
        for dev in txs:
            vel = dev.velocity_m_s
            if vel is not None:
                any_velocity = True
            rt_scene.add(
                Transmitter(
                    name=dev.id,
                    position=list(dev.position),
                    orientation=[math.radians(a) for a in dev.orientation_deg],
                    power_dbm=dev.power_dbm,
                    velocity=[float(c) for c in vel] if vel is not None else None,
                )
            )
        for dev in rxs:
            vel = dev.velocity_m_s
            if vel is not None:
                any_velocity = True
            rt_scene.add(
                Receiver(
                    name=dev.id,
                    position=list(dev.position),
                    orientation=[math.radians(a) for a in dev.orientation_deg],
                    velocity=[float(c) for c in vel] if vel is not None else None,
                )
            )
        return any_velocity

    @staticmethod
    def _install_sensing_targets(
        rt_scene,
        targets: list[ResolvedSensingTarget],
        warnings: list[str],
        *,
        add_targets: bool = True,
    ) -> list:
        """Add one sionna sensing target per resolved target (``add_targets``)
        and take each target actor's compiled mesh out of the scene, in ONE
        scene edit; ``_reset_sensing_targets`` undoes both. Returns the sionna
        targets in ``targets`` order.

        The scattering model fully describes a target, so its own box leaves
        the scene: kept, it would add specular legs off the box (double
        counting) and could occlude its own scattering points."""
        sionna_targets = []
        if add_targets:
            from sionna.rt.rcs import (  # type: ignore[import-not-found]
                ConstantRCSSensingTarget,
                TR38901SensingTarget,
            )

            for t in targets:
                common = dict(
                    length=t.size_m[0],
                    width=t.size_m[1],
                    height=t.size_m[2],
                    position=list(t.center),
                    orientation=[math.radians(a) for a in t.orientation_deg],
                    velocity=list(t.velocity_m_s),
                )
                name = SENSING_TARGET_PREFIX + t.actor_id
                if t.model == "tr38901":
                    rand = (
                        {"random_sigma_s": True, "random_phases": True, "random_xpr": True}
                        if t.random_components
                        else {}
                    )
                    st = TR38901SensingTarget(
                        name=name,
                        object_type=t.object_type,
                        model_type=t.model_type,
                        **common,
                        **rand,
                    )
                else:
                    st = ConstantRCSSensingTarget(
                        name=name, sigma=dbsm_to_m2(t.rcs_dbsm), xpr_db=t.xpr_db, **common
                    )
                sionna_targets.append(st)

        hidden = []
        for t in targets:
            key = _actor_object_key(rt_scene, t.actor_id)
            if key is None:
                warnings.append(
                    f"actor {t.actor_id!r} mesh not individually addressable; it "
                    "stays in the scene next to its sensing target and may shadow "
                    "its own scattering points or reflect what its RCS model "
                    "already describes"
                )
                continue
            hidden.append(rt_scene.objects[key])
        # Recorded on the (cached) scene so _reset_sensing_targets - after the
        # solve, and again before the next one - re-adds exactly these.
        rt_scene._seam_hidden_actor_objects = hidden
        if sionna_targets or hidden:
            rt_scene.edit(add=sionna_targets or None, remove=hidden or None)
        return sionna_targets

    @staticmethod
    def _place_actors(
        project_dir: Path,
        scene: Scene,
        rt_scene,
        warnings: list[str],
        actor_states: Optional[list] = None,
        actor_velocities: Optional[dict] = None,
    ) -> bool:
        """Move every baked actor to its current pose and give every actor its
        velocity (``actor_velocities``, zero when absent); True when actor
        velocities were applied.

        The actor mesh is baked into the XML at the pose it had at COMPILE
        time, and the fingerprint deliberately excludes actor pose (so editor
        moves don't force recompiles). Deltas must therefore be measured from
        the manifest's baked pose, not the (possibly since moved) authored pose
        — and every solve repositions every baked actor to its current pose, so
        editor drags and live-overlay moves reach the ray tracer instead of
        silently solving against stale geometry.
        """
        baked_poses = _baked_actor_poses(project_dir)
        base_actors = {}
        for a in scene.actors:
            bp = baked_poses.get(a.id)
            base_actors[a.id] = (
                a.model_copy(
                    update={"position": list(bp[0]), "orientation_deg": list(bp[1])}
                )
                if bp
                else a
            )
        states = list(actor_states) if actor_states else []
        explicit = {s.id for s in states}
        # Actors an earlier solve moved on this (cached) rt_scene: a scenario
        # frame leaves them at its pose, so they go back even when the
        # authored pose equals the baked one.
        moved = getattr(rt_scene, "_actor_authored_pose", None) or {}
        for a in scene.actors:
            if a.id in explicit or a.id not in baked_poses:
                continue
            pos, orient = baked_poses[a.id]
            if a.id in moved or [float(v) for v in a.position] != pos or [
                float(v) for v in a.orientation_deg
            ] != orient:
                states.append(
                    SimpleNamespace(
                        id=a.id,
                        position=list(a.position),
                        orientation_deg=list(a.orientation_deg),
                    )
                )
        if states:
            warnings.extend(
                apply_actor_states(rt_scene, states, base_actors, actor_velocities)
            )
        _sync_actor_velocities(rt_scene, [a.id for a in scene.actors], actor_velocities)
        return bool(actor_velocities)

    @staticmethod
    def _apply_custom_materials(
        project_dir: Path,
        rt_scene,
        warnings: list[str],
        hidden_actor_ids: Sequence[str] = (),
    ) -> None:
        """Push library material parameters onto loaded RadioMaterials.

        The compiler writes rf/compile_manifest.json describing the material
        groups it exported. For custom constant materials we override the
        loaded scene's RadioMaterial parameters when a material of the same
        name exists. ITU-backed groups keep Sionna's built-in permittivity/
        conductivity tables but get the library's scattering/XPD pushed here:
        the XML cannot carry those values and Sionna defaults both to 0, so
        without this pass they silently never reached the solver (with
        SimulationConfig.scattering=True every ITU surface scattered nothing,
        erasing all material contrast in the diffuse component).

        The library slab thickness (``itu_solver_params.thickness_m``, #33)
        is set here too (the compiler also writes it into the XML since
        v0.1.17). Library materials sharing one ITU built-in keep the first
        group's thickness, the one the shared XML bsdf carries, and a
        warning names the clash. A static group or actor whose library
        thickness is null keeps Sionna's DEFAULT_THICKNESS (0.1 m); one
        note (base.null_thickness_note) names those materials, leaving out
        ``hidden_actor_ids`` (the solve's sensing targets, whose mesh is
        removed).
        """
        manifest_path = project_dir / "rf" / "compile_manifest.json"
        if not manifest_path.is_file():
            return
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            warnings.append(f"could not read compile manifest: {exc}")
            return

        # Manifest layout (written by rf_compiler._manifest): {"groups":
        # [{"rf_material_id", "itu_name", "custom_material": {...}|null, ...}]}
        # where custom_material carries the constant-model parameters. The XML
        # already embeds these via the radio-material plugin; this pass is a
        # defensive re-sync that also surfaces missing materials as warnings.
        # Two library ids can bind one shared ITU built-in (e.g. "ground" ->
        # itu_medium_dry_ground): remember what was applied so a disagreement
        # surfaces as a warning instead of silent load-order luck.
        # target -> (first group id, its itu params): the first group's slab
        # thickness is the one the shared XML bsdf carries (#33).
        applied_itu: dict[str, tuple[str, dict]] = {}
        for entry in manifest.get("groups", []):
            if not isinstance(entry, dict):
                continue
            custom = entry.get("custom_material")
            # Override variants publish their own group_id (= bsdf id without
            # the "mat-" prefix); plain groups fall back to the material id.
            mat_id = entry.get("group_id") or entry.get("rf_material_id")
            if not mat_id:
                continue
            if not isinstance(custom, dict):
                itu_params = entry.get("itu_solver_params")
                itu_name = entry.get("itu_name")
                if isinstance(itu_params, dict) and itu_name:
                    try:
                        materials = rt_scene.radio_materials
                        # Plain ITU groups share the built-in binding (bsdf id
                        # "mat-<itu_name>"); override variants own their bsdf
                        # ("mat-<group_id>").
                        target = (
                            str(mat_id) if entry.get("overrides") else str(itu_name)
                        )
                        rt_mat = materials.get(target) or materials.get(
                            f"mat-{target}"
                        )
                        if rt_mat is None:
                            warnings.append(
                                f"ITU material {target!r} from the compile "
                                "manifest was not found in the loaded Sionna "
                                "scene; its scattering/XPD were not applied"
                            )
                            continue
                        first = applied_itu.get(target)
                        if first is not None:
                            warnings.extend(_shared_itu_clashes(
                                target, first, (str(mat_id), itu_params)
                            ))
                        else:
                            applied_itu[target] = (str(mat_id), itu_params)
                        # Scattering/XPD: the last group wins (v0.1.16).
                        scattering = itu_params.get("scattering_coefficient")
                        if scattering is not None:
                            rt_mat.scattering_coefficient = float(scattering)
                        xpd = itu_params.get("xpd_coefficient")
                        if xpd is not None:
                            rt_mat.xpd_coefficient = float(xpd)
                        # Thickness: the first group's, as in the XML.
                        thickness = itu_params.get("thickness_m")
                        if first is None and thickness is not None:
                            rt_mat.thickness = float(thickness)
                    except Exception as exc:  # noqa: BLE001 - per-material best effort
                        warnings.append(
                            f"could not apply ITU scattering/XPD for "
                            f"{mat_id!r}: {exc}"
                        )
                continue
            try:
                # Sionna 1.x: scene.radio_materials is a dict name->RadioMaterial
                # with settable relative_permittivity / conductivity. The name
                # may or may not keep the XML's "mat-" prefix depending on
                # loader version, so try both.
                materials = rt_scene.radio_materials
                rt_mat = materials.get(mat_id) or materials.get(f"mat-{mat_id}")
                if rt_mat is None:
                    warnings.append(
                        f"custom material {mat_id!r} from the compile manifest "
                        "was not found in the loaded Sionna scene; its "
                        "parameters were not applied"
                    )
                    continue
                eps = custom.get("relative_permittivity")
                sigma = custom.get("conductivity_s_per_m")
                if eps is not None:
                    rt_mat.relative_permittivity = float(eps)
                if sigma is not None:
                    rt_mat.conductivity = float(sigma)
                scattering = custom.get("scattering_coefficient")
                if scattering is not None:
                    try:
                        rt_mat.scattering_coefficient = float(scattering)
                    except Exception:  # noqa: BLE001 - optional across versions
                        pass
            except Exception as exc:  # noqa: BLE001 - per-material best effort
                warnings.append(f"could not apply material {mat_id!r}: {exc}")
        no_thickness = _null_thickness_ids(manifest, hidden_actor_ids)
        if no_thickness:
            warnings.append(null_thickness_note(no_thickness))

    @staticmethod
    def _convert_paths(
        solved,
        txs,
        rxs,
        objid_to_material: dict[int, str],
        material_to_prims: dict[str, list[str]],
        warnings: list[str],
        np,
        frequency_hz: float,
        absorption_db_per_km: float = 0.0,
        *,
        sensing_actor_ids: Optional[list] = None,
        max_paths_per_link: Optional[int] = None,
        stats: Optional[dict] = None,
    ) -> tuple[list[RayPath], Optional[list[float]]]:
        """Normalize a sionna-rt 2.x Paths object into schema RayPath entries.

        ``sensing_actor_ids`` (RCSSolver output only) switches on the sensing
        fields: ids "sensing_NNNN", per-path ``doppler_hz`` and ``target_id``.
        Left None, the output is exactly the plain-paths conversion.

        ``max_paths_per_link`` (background solves): per (rx, tx) only the
        paths whose power is within 1e-9 dB of the k-th strongest or above
        become RayPath rows (a superset of the k strongest: ties stay for the
        caller's exact cut); ``stats["dropped"]`` counts the others.

        Verified tensor layout (synthetic 1x1 arrays, synthetic_array=True):
        - solved.a:            tuple(real, imag), each
                               [num_rx, num_rx_ant, num_tx, num_tx_ant, num_paths]
        - solved.tau:          [num_rx, num_tx, num_paths]
        - solved.vertices:     [max_depth, num_rx, num_tx, num_paths, 3]
        - solved.valid:        bool [num_rx, num_tx, num_paths]
        - solved.interactions: uint [max_depth, num_rx, num_tx, num_paths]
        - solved.objects:      uint [max_depth, num_rx, num_tx, num_paths],
                               _NO_OBJECT where a depth slot is unused
        - solved.doppler:      [num_rx, num_tx, num_paths] (synthetic), Hz
        Anything that does not fit is skipped with a warning, not raised.

        Returns (paths, doppler_hz) where doppler_hz is a per-path list aligned
        1:1 with paths, or None when the Paths object exposes no doppler (older
        API). RayPath has no doppler field, so the caller stashes it in
        metadata.
        """
        def to_np(x):
            return np.asarray(x.numpy() if hasattr(x, "numpy") else x)

        tau = to_np(solved.tau)
        if tau.ndim == 5:
            # synthetic_array=False keeps per-antenna delays; reduce to the
            # reference element (port 0/0) like the coefficient reduction
            # below, or float(tau[r, t, p]) raises on the 2-D slice.
            tau = tau[:, 0, :, 0, :]
        # doppler is [num_rx, num_tx, num_paths] for synthetic arrays; for
        # non-synthetic it carries antenna axes we reduce over below. Best-effort:
        # a Paths without .doppler yields None (no Doppler surfaced).
        doppler = None
        if hasattr(solved, "doppler"):
            try:
                doppler = to_np(solved.doppler)
                # Collapse any antenna axes so doppler is [num_rx, num_tx,
                # num_paths] (Doppler is antenna-independent for a given path).
                if doppler.ndim == 5:
                    doppler = doppler[:, 0, :, 0, :]
            except Exception:  # noqa: BLE001 - doppler is optional
                doppler = None
        a_raw = solved.a
        if isinstance(a_raw, (tuple, list)) and len(a_raw) == 2:
            a = to_np(a_raw[0]) + 1j * to_np(a_raw[1])
        else:
            a = to_np(a_raw)
        # a is [num_rx, num_rx_ant, num_tx, num_tx_ant, num_paths]; collapse the
        # antenna axes (1 and 3) to [num_rx, num_tx, num_paths] by taking the
        # REFERENCE ELEMENT pair (port 0/0) - the same convention beamforming
        # uses for h00. This keeps the per-path value a physical single-element
        # channel gain WITH its phase.
        #
        # (Audit fix: the previous reduction summed raw power over every
        # rx_ant x tx_ant port pair, inflating multi-array links by
        # 10*log10(N_rx_ant*N_tx_ant) dB - lab_room's 16x32 ports made the LOS
        # path 27 dB STRONGER than free space - and sqrt(power) erased the
        # phase, so every CIR tap came out at 0 rad. Array gain is a
        # beamforming/combining result, not a raw path property.)
        if a.ndim == 5:
            a = a[:, 0, :, 0, :]
        else:
            while a.ndim > 3:
                axes = tuple(i for i, s in enumerate(a.shape) if s == 1)
                if not axes:
                    warnings.append(f"unexpected path-coefficient shape {a.shape}")
                    return [], None
                a = a.squeeze(axis=axes[0])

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

        def angle_tensor(name):
            """Solver angle tensor as [num_rx, num_tx, num_paths] or None."""
            if not hasattr(solved, name):
                return None
            try:
                arr = to_np(getattr(solved, name))
                if arr.ndim == 5:  # antenna axes present: reference element
                    arr = arr[:, 0, :, 0, :]
                return arr if arr.ndim == 3 else None
            except Exception:  # noqa: BLE001 - angles are best-effort
                return None

        # Sionna zenith/azimuth (radians) for departure (t) and arrival (r).
        theta_t, phi_t = angle_tensor("theta_t"), angle_tensor("phi_t")
        theta_r, phi_r = angle_tensor("theta_r"), angle_tensor("phi_r")

        num_rx = min(tau.shape[0], len(rxs))
        num_tx = min(tau.shape[1], len(txs))
        max_paths = tau.shape[-1]

        candidates = None
        if max_paths_per_link is not None and a.ndim == 3 and tau.ndim == 3:
            candidates, dropped = SionnaBackend._strongest_candidates(
                a, tau, valid, max_paths_per_link, absorption_db_per_km, np
            )
            if stats is not None:
                stats["dropped"] = dropped

        paths: list[RayPath] = []
        doppler_hz: list[float] = []
        counter = 0
        for r in range(num_rx):
            for t in range(num_tx):
                path_indices = (
                    range(max_paths) if candidates is None else candidates[r][t]
                )
                for p in path_indices:
                    if valid is not None and valid.ndim == 3 and not bool(valid[r, t, p]):
                        continue
                    tau_s = float(tau[r, t, p])
                    if tau_s < 0:
                        continue
                    amp = complex(a[r, t, p]) if a.ndim == 3 else 0j
                    mag = abs(amp)
                    if mag <= 0:
                        continue
                    # |a| is the free-space/interaction channel gain; add the
                    # transmit power to get received power in dBm. Atmospheric
                    # gas attenuation (Sionna models none) is a per-path
                    # post-process over the path length delay*c.
                    power_dbm = (
                        20.0 * math.log10(max(mag, 1e-30))
                        + txs[t].power_dbm
                        - atmosphere.path_attenuation_db(absorption_db_per_km, tau_s)
                    )

                    bounce, interactions = SionnaBackend._path_interactions(
                        r, t, p, vertices, objects, itypes,
                        objid_to_material, material_to_prims, np,
                        sensing_actor_ids=sensing_actor_ids,
                    )
                    verts = [list(txs[t].position)] + bounce + [list(rxs[r].position)]
                    # AoD/AoA as [azimuth_deg, elevation_deg]: solver tensors
                    # when exposed (elevation = 90 - zenith), else derived from
                    # the polyline geometry (exact for specular paths).
                    if theta_t is not None and phi_t is not None:
                        aod = [
                            math.degrees(float(phi_t[r, t, p])),
                            90.0 - math.degrees(float(theta_t[r, t, p])),
                        ]
                    else:
                        aod = geometric_departure_arrival_deg(verts)[0]
                    if theta_r is not None and phi_r is not None:
                        aoa = [
                            math.degrees(float(phi_r[r, t, p])),
                            90.0 - math.degrees(float(theta_r[r, t, p])),
                        ]
                    else:
                        aoa = geometric_departure_arrival_deg(verts)[1]
                    counter += 1
                    path = RayPath(
                        path_id=f"path_{counter:04d}",
                        tx_id=txs[t].id,
                        rx_id=rxs[r].id,
                        path_type=SionnaBackend._path_type(interactions),
                        vertices=verts,
                        power_dbm=power_dbm,
                        path_gain_db=power_dbm - txs[t].power_dbm,
                        delay_ns=tau_s * 1e9,
                        # RayPath convention: TOTAL passband phase at the
                        # carrier = interaction phase (angle of a) plus the
                        # propagation term -2*pi*f_c*tau. Sionna's Paths.a
                        # deliberately EXCLUDES the propagation phase
                        # (verified: LoS angle(a) == 0.0 at any distance),
                        # so without this term every coherent consumer
                        # (CFR/CIR/spectrogram, coherent RSS) mis-cancels
                        # sparse multipath (DeepVerse DT31 GT: band-mean
                        # deficit -5.85 dB vs GT -0.96 dB).
                        phase_rad=math.remainder(
                            math.atan2(amp.imag, amp.real)
                            - 2.0 * math.pi * frequency_hz * tau_s,
                            2.0 * math.pi,
                        ),
                        aod_deg=aod,
                        aoa_deg=aoa,
                        interactions=interactions,
                    )
                    if sensing_actor_ids is not None:
                        path.path_id = f"{SENSING_PATH_PREFIX}{counter:04d}"
                        if doppler is not None and doppler.ndim == 3:
                            path.doppler_hz = float(doppler[r, t, p])
                        path.target_id = next(
                            (i.prim_id for i in interactions if i.type == "sensing"),
                            None,
                        )
                    paths.append(path)
                    if doppler is not None and doppler.ndim == 3:
                        doppler_hz.append(float(doppler[r, t, p]))
        # Only return a doppler list when it lines up with every kept path;
        # otherwise the alignment is unreliable and we drop it.
        aligned = doppler_hz if len(doppler_hz) == len(paths) else None
        return paths, aligned

    @staticmethod
    def _strongest_candidates(a, tau, valid, k: int, absorption_db_per_km: float, np):
        """Per (rx, tx): indices (ascending) of the convertible paths whose
        gain 20log10|a| - gas attenuation is >= the k-th largest minus 1e-9
        dB, and how many convertible paths fell below."""
        mag = np.abs(a)
        ok = (tau >= 0) & (mag > 0)
        if valid is not None and valid.ndim == 3:
            ok &= valid.astype(bool)
        with np.errstate(divide="ignore"):
            gain = 20.0 * np.log10(np.maximum(mag, 1e-30))
        if absorption_db_per_km > 0.0:
            gain = gain - absorption_db_per_km * (np.maximum(tau, 0.0) * 299_792_458.0 / 1000.0)
        gain = np.where(ok, gain, -np.inf)
        out: list[list] = []
        dropped = 0
        for r in range(a.shape[0]):
            row: list = []
            for t in range(a.shape[1]):
                g = gain[r, t]
                n_ok = int(np.count_nonzero(ok[r, t]))
                if n_ok > k:
                    kth = float(np.partition(g, g.size - k)[g.size - k])
                    keep = ok[r, t] & (g >= kth - 1e-9)
                    dropped += n_ok - int(np.count_nonzero(keep))
                else:
                    keep = ok[r, t]
                row.append(np.flatnonzero(keep).tolist())
            out.append(row)
        return out, dropped

    @staticmethod
    def _path_interactions(
        r, t, p, vertices, objects, itypes, objid_to_material, material_to_prims, np,
        sensing_actor_ids: Optional[list] = None,
    ) -> tuple[list[list[float]], list[PathInteraction]]:
        """Extract a path's bounce points and per-interaction prim/material.

        ``sensing_actor_ids`` maps a SENSING slot's target index (the solver's
        ``list(scene.sensing_targets)`` order) to the actor id it represents.
        """
        bounce: list[list[float]] = []
        interactions: list[PathInteraction] = []
        if vertices is None or vertices.ndim != 5:
            return bounce, interactions
        for d in range(vertices.shape[0]):
            obj_id = int(objects[d, r, t, p]) if objects is not None else _NO_OBJECT
            if obj_id == _NO_OBJECT:
                continue  # unused depth slot: no interaction here
            v = vertices[d, r, t, p]
            if not np.all(np.isfinite(v)):
                continue
            point = [float(x) for x in v]
            bounce.append(point)
            code = int(itypes[d, r, t, p]) if itypes is not None else 1
            if code == _SENSING_CODE:
                # A target index can equal a real mesh object id, so the code
                # decides — never consult objid_to_material here.
                actor_id = (
                    sensing_actor_ids[obj_id]
                    if sensing_actor_ids and 0 <= obj_id < len(sensing_actor_ids)
                    else None
                )
                interactions.append(
                    PathInteraction(
                        type="sensing", prim_id=actor_id, rf_material_id=None, point=point
                    )
                )
                continue
            mat_id = objid_to_material.get(obj_id)
            prims = material_to_prims.get(mat_id, []) if mat_id else []
            interactions.append(
                PathInteraction(
                    # Only name a prim when the material group is a single prim;
                    # otherwise the merged geometry is genuinely ambiguous.
                    prim_id=prims[0] if len(prims) == 1 else None,
                    rf_material_id=mat_id,
                    type=_INTERACTION_TYPES.get(code, "reflection"),
                    point=point,
                )
            )
        return bounce, interactions

    @staticmethod
    def _path_type(interactions: list[PathInteraction]) -> str:
        if not interactions:
            return "los"
        if any(i.type == "sensing" for i in interactions):
            return "sensing"
        kinds = {i.type for i in interactions}
        return next(iter(kinds)) if len(kinds) == 1 else "mixed"

    # --------------------------------------------------------- radio map

    def simulate_radio_map(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
    ) -> RadioMapResultSet:
        try:
            try:
                return self._simulate_radio_map_impl(project_dir, scene, library, config)
            finally:
                _release_solver_memory()
        except Exception as exc:  # noqa: BLE001 - graceful degradation contract
            clear_scene_cache()
            txs = [d for d in scene.devices if d.kind == "tx"]
            return RadioMapResultSet(
                result_id=UNSAVED_RESULT_ID,
                backend=self.name,
                simulation_config_id=config.id,
                tx_id=txs[0].id if txs else "",
                metric=config.radio_map.metric,
                grid=RadioMapGrid(
                    origin=[0.0, 0.0, config.radio_map.height_m],
                    cell_size_m=config.radio_map.cell_size_m,
                    nx=1,
                    ny=1,
                    height_m=config.radio_map.height_m,
                ),
                values=[[None]],
                warnings=self._frequency_warnings(scene, library, config)
                + [_enrich_solve_failure(f"sionna radio map failed: {exc}; see logs")],
                metadata={"frequency_hz": config.frequency_hz, "engine": "sionna"},
            )

    def _simulate_radio_map_impl(
        self,
        project_dir: Path,
        scene: Scene,
        library: RFMaterialLibrary,
        config: SimulationConfig,
    ) -> RadioMapResultSet:
        import numpy as np

        warnings: list[str] = self._frequency_warnings(scene, library, config)

        # The grid map is computed inside the solver, so the per-path
        # absorption post-process cannot reach it — without this warning the
        # coverage heatmap silently disagrees with paths/trajectory/channel
        # results by alpha x distance in the same session (4.5 dB at 300 m /
        # 60 GHz), and with the MESH radio map, which is built from per-path
        # solves and IS corrected.
        _alpha, _ = atmosphere.absorption_db_per_km(config)
        if _alpha > 0.0:
            warnings.append(
                "grid radio map is NOT corrected for atmospheric absorption "
                f"({_alpha:.2f} dB/km at {config.frequency_hz / 1e9:.1f} GHz): "
                "cells read up to alpha x distance dB higher than "
                "path/trajectory/channel results at the same points "
                f"(~{_alpha * 0.3:.1f} dB at 300 m); the mesh radio map is "
                "path-based and IS corrected"
            )

        # Pin the Dr.Jit/Mitsuba compute variant (CUDA->LLVM) before the import.
        _ensure_sionna_variant(warnings)

        from sionna.rt import (  # type: ignore[import-not-found]
            RadioMapSolver,
            Transmitter,
        )

        xml_path = self._ensure_projection(project_dir, scene, library, warnings)

        # Honor the config's TX filter like the mock backend and simulate_paths
        # do — serving/interference semantics must match the user's selection.
        txs = [
            d for d in scene.devices
            if d.kind == "tx" and (config.tx_ids is None or d.id in config.tx_ids)
        ]
        if not txs:
            raise RuntimeError("scene has no transmitters; cannot compute a radio map")

        rxs = [d for d in scene.devices if d.kind == "rx"]
        rt_scene = _load_scene_cached(xml_path, warnings)
        _reset_scene_devices(rt_scene)
        rt_scene.frequency = config.frequency_hz
        # First TX/RX device antenna drives the arrays (matches simulate_paths).
        # The grid ignores receivers, so only a TX mismatch is worth a warning.
        _apply_arrays(rt_scene, txs, rxs, warnings, warn_rx=False)
        self._apply_custom_materials(project_dir, rt_scene, warnings)
        # A scenario frame leaves actors at its last pose on the cached scene.
        self._place_actors(project_dir, scene, rt_scene, warnings, None, None)
        for dev in txs:
            rt_scene.add(
                Transmitter(name=dev.id, position=list(dev.position), power_dbm=dev.power_dbm)
            )

        # Horizontal measurement plane sized to the scene geometry (padded),
        # at the configured height. Falls back to the tx extent if the mitsuba
        # bbox is unavailable.
        cell = float(config.radio_map.cell_size_m)
        height = float(config.radio_map.height_m)
        if config.radio_map.center_xy is not None and config.radio_map.size_xy is not None:
            # Explicit region (refinement): solve only the requested extent.
            cx, cy = config.radio_map.center_xy
            ext_x, ext_y = config.radio_map.size_xy
        else:
            cx, cy, ext_x, ext_y = self._measurement_extent(rt_scene, txs, np)
        # Plain Python floats: mitsuba Point3f/Point2f reject numpy scalars.
        center = [float(cx), float(cy), float(height)]
        size = [float(max(ext_x, cell * 2)), float(max(ext_y, cell * 2))]

        # Same consumer guardrail as the mock backend: a fine cell size over a
        # campus extent would otherwise allocate a multi-billion-cell tensor
        # on the GPU/host and OOM. Coarsen the cell + warn instead of failing.
        import math as _math

        _MAX_CELLS = 40_000
        nx_est = max(1, _math.ceil(size[0] / cell))
        ny_est = max(1, _math.ceil(size[1] / cell))
        if nx_est * ny_est > _MAX_CELLS:
            requested = cell
            while nx_est * ny_est > _MAX_CELLS:
                cell *= _math.sqrt(nx_est * ny_est / _MAX_CELLS) * 1.001
                nx_est = max(1, _math.ceil(size[0] / cell))
                ny_est = max(1, _math.ceil(size[1] / cell))
            warnings.append(
                f"radio map capped at {_MAX_CELLS} cells: cell size coarsened "
                f"from {requested} m to {cell:.3f} m"
            )

        solver = RadioMapSolver()
        # Full passthrough (RadioMapSolver has no synthetic_array kwarg; the
        # rest match PathSolver). Verified against sionna-rt 2.0.1.
        rm = solver(
            rt_scene,
            center=center,
            # Horizontal plane (Z-up): zero orientation. Required to be
            # non-None whenever center/size are given.
            orientation=[0.0, 0.0, 0.0],
            size=size,
            cell_size=[cell, cell],
            max_depth=config.max_depth,
            los=config.los,
            specular_reflection=config.reflection,
            diffuse_reflection=config.scattering,
            refraction=config.refraction,
            diffraction=config.diffraction,
            edge_diffraction=config.edge_diffraction,
            diffraction_lit_region=config.diffraction_lit_region,
            seed=config.seed,
            samples_per_tx=config.num_samples or 1_000_000,
        )

        metric = config.radio_map.metric
        # Always take the per-TX RSS (Watts) so serving-TX association and
        # SINR share one tensor; path gain is recovered by dividing out the
        # transmit power per TX.
        rss_w = np.array(rm.rss)  # [num_tx, ny, nx], Watts
        ny, nx = rss_w.shape[1], rss_w.shape[2]
        serving_idx = rss_w.argmax(axis=0)  # [ny, nx]
        s_w = rss_w.max(axis=0)
        multi_tx = len(txs) > 1
        with np.errstate(divide="ignore", invalid="ignore"):
            if metric == "sinr_db":
                noise_w = 10.0 ** ((noise_floor_dbm(config) - 30.0) / 10.0)  # dBm->W
                i_w = rss_w.sum(axis=0) - s_w
                db = np.where(
                    s_w > 0, 10.0 * np.log10(s_w / (i_w + noise_w)), np.nan
                )
            elif metric == "path_gain_db":
                tx_pw_w = np.array(
                    [10.0 ** ((t.power_dbm - 30.0) / 10.0) for t in txs]
                )[serving_idx]
                db = np.where(s_w > 0, 10.0 * np.log10(s_w / tx_pw_w), np.nan)
            else:  # rss_dbm
                db = np.where(s_w > 0, 10.0 * np.log10(s_w) + 30.0, np.nan)
        values = [
            [None if not np.isfinite(db[j, i]) else float(db[j, i]) for i in range(nx)]
            for j in range(ny)
        ]
        serving = (
            [
                [
                    int(serving_idx[j, i]) if s_w[j, i] > 0 else None
                    for i in range(nx)
                ]
                for j in range(ny)
            ]
            if multi_tx
            else None
        )

        centers = np.array(rm.cell_centers)  # [ny, nx, 3]
        origin = [
            float(centers[0, 0, 0] - cell / 2.0),
            float(centers[0, 0, 1] - cell / 2.0),
            height,
        ]
        return RadioMapResultSet(
            result_id=UNSAVED_RESULT_ID,
            backend=self.name,
            simulation_config_id=config.id,
            tx_id=txs[0].id,
            metric=metric,
            grid=RadioMapGrid(
                origin=origin, cell_size_m=cell, nx=nx, ny=ny, height_m=height
            ),
            values=values,
            tx_ids=[t.id for t in txs],
            serving_tx=serving,
            warnings=warnings
            + (
                ["cells show the serving (strongest) transmitter; see serving_tx"]
                if multi_tx
                else []
            ),
            metadata={
                "frequency_hz": config.frequency_hz,
                "num_tx": len(txs),
                "engine": "sionna",
            },
        )

    @staticmethod
    def _measurement_extent(rt_scene, txs, np) -> tuple[float, float, float, float]:
        """(center_x, center_y, size_x, size_y) covering the scene.

        Padding adapts to scene size: a 7 m lab room gets ~3 m of margin
        instead of the 15 m appropriate for a campus, so indoor radio maps
        don't waste most of their cells outside the room."""
        try:
            bbox = rt_scene.mi_scene.bbox()
            lo, hi = np.array(bbox.min), np.array(bbox.max)
            ext = max(hi[0] - lo[0], hi[1] - lo[1])
            pad = min(15.0, max(3.0, 0.15 * float(ext)))
            cx, cy = (lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0
            return cx, cy, (hi[0] - lo[0]) + 2 * pad, (hi[1] - lo[1]) + 2 * pad
        except Exception:  # noqa: BLE001 - fall back to transmitter extent
            xs = [d.position[0] for d in txs]
            ys = [d.position[1] for d in txs]
            cx, cy = sum(xs) / len(xs), sum(ys) / len(ys)
            # Size-relative pad around the tx spread (the old flat 60x60 m
            # plane missed small indoor rooms entirely — audit F5).
            span_x = max(xs) - min(xs)
            span_y = max(ys) - min(ys)
            pad = min(15.0, max(3.0, 0.15 * max(span_x, span_y, 10.0)))
            return cx, cy, span_x + 2 * pad, span_y + 2 * pad
