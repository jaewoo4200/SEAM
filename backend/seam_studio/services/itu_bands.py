"""ITU-R P.2040 validity bands of the ITU materials Sionna RT knows.

The one table SEAM checks ITU materials against: the import, the RF
assignment, the validator, the Sionna backend's solve warnings and the
fail-fast of the multi-frame routes all read it. It mirrors
``ITU_MATERIALS_PROPERTIES`` of sionna-rt 2.2.0
(``sionna/rt/radio_materials/itu.py``); ``tests/test_itu_band_failfast_sionna.py``
compares the two whenever sionna-rt is installed, so a Sionna upgrade that
changes a band fails a test instead of drifting silently. It is a mirror
rather than an import because the mock backend, the import and the validator
must work without sionna-rt (and importing sionna.rt pins a Dr.Jit variant).

Two ways an ITU material breaks a Sionna solve:

- ``carrier``: the solve's frequency lies outside every band of the
  material. Sionna raises "Properties of ITU material '<name>' are not
  defined for this frequency" when the solve sets the carrier.
- ``load``: the material is undefined at 3.5 GHz, Sionna's default carrier.
  ``sionna.rt.Scene`` evaluates every radio material at that default while it
  loads the XML, before SEAM can set the solve's carrier, so the scene never
  loads, whatever the carrier (floorboard, defined from 50 GHz, is the one
  material of the default library this hits).

Constant-model materials carry their own permittivity and conductivity and
are valid at every frequency.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Iterable, Literal, Optional

import numpy as np

if TYPE_CHECKING:  # pragma: no cover - typing only
    from seam_studio.schemas.materials import RFMaterial, RFMaterialLibrary
    from seam_studio.schemas.scene import Scene

# Bands in GHz, inclusive, in Sionna's order (sionna-rt 2.2.0 itu.py).
ITU_BANDS_GHZ: dict[str, tuple[tuple[float, float], ...]] = {
    "vacuum": ((0.001, 100.0),),
    "concrete": ((1.0, 100.0), (110.0, 330.0)),
    "brick": ((1.0, 40.0), (110.0, 330.0)),
    "plasterboard": ((1.0, 100.0), (110.0, 330.0), (100.0, 400.0)),
    "wood": ((0.001, 100.0), (110.0, 330.0), (100.0, 400.0)),
    "glass": ((0.1, 100.0), (220.0, 450.0), (100.0, 400.0)),
    "clear_acrylic": ((110.0, 330.0),),
    "ceiling_board": ((1.0, 100.0), (220.0, 450.0), (100.0, 400.0)),
    "chipboard": ((1.0, 100.0), (100.0, 200.0)),
    "plywood": ((1.0, 40.0), (110.0, 330.0), (100.0, 400.0)),
    "marble": ((1.0, 60.0), (110.0, 330.0), (100.0, 400.0)),
    "floorboard": (
        (50.0, 100.0), (220.0, 300.0), (300.0, 400.0), (400.0, 450.0), (100.0, 400.0),
    ),
    "vinyl_tile": ((1.0, 40.0),),
    "carpet_tile": ((1.0, 40.0),),
    "asphalt_concrete": ((1.0, 40.0),),
    "metal": ((1.0, 100.0),),
    "very_dry_ground": ((1.0, 10.0),),
    "medium_dry_ground": ((1.0, 10.0),),
    "wet_ground": ((1.0, 10.0),),
}

# sionna.rt.constants.DEFAULT_FREQUENCY: the carrier every scene is loaded at.
SIONNA_LOAD_FREQUENCY_HZ = 3.5e9

# Substring of Sionna's error for an ITU material outside its bands.
SIONNA_OUT_OF_BAND_MARKER = "not defined for this frequency"

# Band-safe constant replacements by material category (offered in the fix).
SAFE_ALTERNATIVE: dict[str, str] = {"ground": "ground_28ghz"}

BandReason = Literal["carrier", "load"]


def bands_for(itu_name: Optional[str]) -> Optional[tuple[tuple[float, float], ...]]:
    """Validity bands (GHz) of a Sionna ITU material name ('itu_brick' or
    'brick'), or None for a name Sionna does not know."""
    if not itu_name:
        return None
    return ITU_BANDS_GHZ.get(itu_name.removeprefix("itu_"))


def merged_bands(bands: Iterable[tuple[float, float]]) -> list[tuple[float, float]]:
    """Overlapping or touching bands joined, ascending (what a user reads)."""
    out: list[list[float]] = []
    for lo, hi in sorted(bands):
        if out and lo <= out[-1][1]:
            out[-1][1] = max(out[-1][1], hi)
        else:
            out.append([lo, hi])
    return [(lo, hi) for lo, hi in out]


def fmt_bands(bands: Iterable[tuple[float, float]]) -> str:
    """'1-100 GHz and 110-330 GHz' (merged)."""
    return " and ".join(f"{lo:g}-{hi:g} GHz" for lo, hi in merged_bands(bands))


def defined_at(itu_name: Optional[str], frequency_hz: float) -> Optional[bool]:
    """True/False when the ITU material is (not) defined at the frequency,
    None when the name is not in the table (nothing to say).

    Compared in float32, as Sionna does (scene.frequency is an mi.Float and
    itu_material tests ``lo <= f / 1e9 <= hi``), so a carrier within float32
    rounding of an edge gets Sionna's answer."""
    bands = bands_for(itu_name)
    if bands is None:
        return None
    f_ghz = np.float32(frequency_hz) / np.float32(1e9)
    return any(bool(np.float32(lo) <= f_ghz <= np.float32(hi)) for lo, hi in bands)


def material_band_reason(
    mat: Optional["RFMaterial"], frequency_hz: float
) -> Optional[BandReason]:
    """Why a Sionna solve at ``frequency_hz`` cannot use ``mat``, or None.

    ``load`` wins over ``carrier``: no carrier helps a material Sionna
    cannot load."""
    if mat is None or mat.model != "itu_frequency_dependent" or not mat.itu_name:
        return None
    if defined_at(mat.itu_name, SIONNA_LOAD_FREQUENCY_HZ) is False:
        return "load"
    if defined_at(mat.itu_name, frequency_hz) is False:
        return "carrier"
    return None


def _ghz(frequency_hz: float) -> str:
    return f"{frequency_hz / 1e9:g} GHz"


@dataclass(frozen=True)
class BandIssue:
    """One ITU material a Sionna solve at ``frequency_hz`` cannot use."""

    material_id: str
    itu_name: str
    category: str
    reason: BandReason
    frequency_hz: float
    prim_ids: tuple[str, ...] = field(default_factory=tuple)
    actor_ids: tuple[str, ...] = field(default_factory=tuple)
    # True when the scene stores no solve config and ``frequency_hz`` is the
    # SimulationConfig() default every solve route falls back to.
    default_carrier: bool = False

    @property
    def bands_text(self) -> str:
        return fmt_bands(bands_for(self.itu_name) or ())

    def where(self) -> str:
        """'prims /a, /b; actors car_1' (the first four of each)."""
        parts = []
        for label, ids in (("prim", self.prim_ids), ("actor", self.actor_ids)):
            if ids:
                more = f" (+{len(ids) - 4} more)" if len(ids) > 4 else ""
                parts.append(f"{label}s {', '.join(ids[:4])}{more}")
        return "; ".join(parts)

    def fix(self) -> str:
        if self.reason == "load":
            return (
                "pick another material (a constant-model material is valid at "
                "every frequency)"
            )
        safe = SAFE_ALTERNATIVE.get(self.category)
        alt = (
            f"pick another material (a constant-model material such as {safe!r}, "
            "or an ITU material defined there)"
            if safe
            else "pick another material (an ITU material defined there, or a "
            "constant-model material)"
        )
        merged = merged_bands(bands_for(self.itu_name) or ())
        lo, hi = merged[0][0], merged[-1][1]
        f_ghz = self.frequency_hz / 1e9
        carrier = (
            f"lower the frequency to {hi:g} GHz or below"
            if f_ghz > hi
            else f"raise the frequency to {lo:g} GHz or above"
            if f_ghz < lo
            else f"move the frequency into {self.bands_text}"
        )
        return f"{alt}, or {carrier}"

    def message(self) -> str:
        """The user-facing sentence: material, valid band, carrier, fix."""
        carrier = (
            f"the scene stores no solve config, so solves use the default "
            f"{_ghz(self.frequency_hz)}"
            if self.default_carrier
            else f"the config uses {_ghz(self.frequency_hz)}"
        )
        head = (
            f"material {self.material_id!r} (ITU {self.itu_name.removeprefix('itu_')}) "
            f"is defined for {self.bands_text} (ITU-R P.2040), {carrier}"
        )
        if self.reason == "load":
            head += (
                f"; Sionna RT evaluates every ITU material at "
                f"{_ghz(SIONNA_LOAD_FREQUENCY_HZ)} while it loads a scene, so the "
                "Sionna backend cannot use this material at any carrier"
            )
        where = self.where()
        return f"{head}{f' ({where})' if where else ''}; {self.fix()}"


def scene_band_issues(
    scene: "Scene",
    library: "RFMaterialLibrary",
    frequency_hz: float,
    *,
    reasons: tuple[BandReason, ...] = ("carrier", "load"),
) -> list[BandIssue]:
    """ITU materials of the compiled scene a Sionna solve at ``frequency_hz``
    cannot use, sorted by material id.

    Only what the RF compiler writes into the Sionna scene counts (mesh prims
    with a mesh_ref and a library material, and every actor with a library
    material), so a material on an uncompiled prim never blocks a solve."""
    prims: dict[str, list[str]] = {}
    actors: dict[str, list[str]] = {}
    found: dict[str, BandReason] = {}

    def note(mat_id: Optional[str], owner: str, bucket: dict[str, list[str]]) -> None:
        mat = library.get(mat_id) if mat_id else None
        reason = material_band_reason(mat, frequency_hz)
        if mat is None or reason is None or reason not in reasons:
            return
        found[mat.id] = reason
        bucket.setdefault(mat.id, []).append(owner)

    for prim in scene.prims:
        if prim.type == "mesh_primitive" and prim.mesh_ref is not None:
            note(prim.rf.material_id, prim.id, prims)
    for actor in scene.actors:
        note(actor.rf_material_id, actor.id, actors)
    issues = []
    for mat_id in sorted(found):
        mat = library.get(mat_id)
        assert mat is not None and mat.itu_name  # noted above
        issues.append(
            BandIssue(
                material_id=mat_id,
                itu_name=mat.itu_name,
                category=mat.category,
                reason=found[mat_id],
                frequency_hz=frequency_hz,
                prim_ids=tuple(prims.get(mat_id, ())),
                actor_ids=tuple(actors.get(mat_id, ())),
            )
        )
    return issues


def config_frequencies(scene: "Scene") -> list[float]:
    """Distinct carriers of the scene's solve configs, in config order."""
    seen: list[float] = []
    for cfg in scene.simulation_configs:
        if cfg.frequency_hz not in seen:
            seen.append(cfg.frequency_hz)
    return seen


def default_frequency_hz() -> float:
    """The carrier of SimulationConfig(): what every solve route uses when the
    scene stores no solve config (a blank project from POST /projects)."""
    from seam_studio.schemas.simulation import SimulationConfig

    return SimulationConfig().frequency_hz


def config_band_issues(
    scene: "Scene", library: "RFMaterialLibrary"
) -> list[BandIssue]:
    """scene_band_issues at the carrier of every solve config (at the default
    carrier when there is none); a material Sionna cannot load at all is
    reported once, at the first carrier."""
    out: list[BandIssue] = []
    unloadable: set[str] = set()
    freqs = config_frequencies(scene)
    assumed = not freqs
    for freq in freqs or [default_frequency_hz()]:
        for issue in scene_band_issues(scene, library, freq):
            if assumed:
                issue = replace(issue, default_carrier=True)
            if issue.reason == "load":
                if issue.material_id in unloadable:
                    continue
                unloadable.add(issue.material_id)
            out.append(issue)
    return out


def assignment_band_warnings(
    scene: "Scene",
    library: "RFMaterialLibrary",
    material_ids: Iterable[str],
    prim_ids: Iterable[str],
) -> list[str]:
    """Band warnings for just-assigned materials on the updated prims (the
    RF assignment's answer), at every solve config's carrier."""
    wanted, updated = set(material_ids), set(prim_ids)
    return [
        issue.message()
        for issue in config_band_issues(scene, library)
        if issue.material_id in wanted and updated.intersection(issue.prim_ids)
    ]


class UnsolvableMaterialError(ValueError):
    """A Sionna solve that fails on every frame for an ITU band reason."""

    def __init__(self, issues: list[BandIssue]):
        self.issues = issues
        super().__init__(
            "the Sionna backend cannot solve this scene: "
            + " | ".join(issue.message() for issue in issues)
        )


def uses_sionna_band_table(backend_name: str, engine: Optional[str]) -> bool:
    """The table describes the in-process sionna-rt: an alternate engine venv
    (config.engine) may ship another Sionna version, and the mock backend
    does not evaluate ITU models at all."""
    return backend_name == "sionna" and engine in (None, "builtin")


def check_sionna_solvable(
    backend_name: str,
    scene: "Scene",
    library: "RFMaterialLibrary",
    frequency_hz: float,
    *,
    engine: Optional[str] = None,
    reasons: tuple[BandReason, ...] = ("carrier", "load"),
) -> None:
    """Raise UnsolvableMaterialError when a Sionna solve of ``scene`` at
    ``frequency_hz`` would fail on every frame for an ITU band reason; a
    no-op for the mock backend and alternate engines."""
    if not uses_sionna_band_table(backend_name, engine):
        return
    issues = scene_band_issues(scene, library, frequency_hz, reasons=reasons)
    if issues:
        raise UnsolvableMaterialError(issues)
