"""Direct path / self-interference residual of a sensing link (#25,
``sensing.direct_path``).

The TX -> sensing-RX direct path reaches the delay-Doppler map only through
the background (H1 when solved, else H0): its ``path_type "los"`` path. The
stored background lists stay as the solver returned them; every consumer
that synthesizes a link's channel (the in-run CFAR map, the H0 threshold
calibration, the ensemble ``h0_frame`` and the dataset channel export) runs
the link's paths through ``transform_link`` with the run's options:

- a link is co-located when the RX lies within COLOCATED_SENSING_RX_M (1 m)
  of the TX, else bistatic; each class has its own mode and residual;
- keep: the paths unchanged (v0.1.16): the solved LoS, none without a
  background;
- ideal_cancel (co-located): the LoS path removed;
- residual (co-located) / reference_cancel (bistatic): the LoS amplitude
  scaled by 10^(residual_db / 20), i.e. its power + residual_db; delay,
  phase and Doppler unchanged.

Without a solved LoS a non-keep mode synthesizes the direct path from the
link's nodes (``synthesized_direct_path``): a co-located RX always (a fixed
COUPLING_DB coupling: the leakage exists whatever the geometry), a
bistatic RX only when no background list exists at all (background off or
its solve failed: free space, no blockage test). Delay |s - t| / c, phase
-2 pi f_c tau, Doppler (v_tx . k - v_rx . k) / lambda with k = unit(s - t)
(0 for coincident nodes), path gain -20 log10(4 pi d f_c / c) or
COUPLING_DB. A bistatic synthesized path given the link's devices adds both
element gains toward each other and the LoS polarization factor
(``antenna_gain_db``, the terms the mock echoes and a Sionna-solved LoS
carry); without devices it stays isotropic.
"""

import math
from dataclasses import dataclass
from typing import Mapping, Optional, Sequence

import numpy as np

from seam_studio.schemas.devices import Device
from seam_studio.schemas.results import RayPath
from seam_studio.schemas.sensing import DirectPathOptions
from seam_studio.services.sensing import COLOCATED_SENSING_RX_M

SPEED_OF_LIGHT = 299_792_458.0
# Co-located TX -> RX coupling (path gain) of a synthesized direct path [dB].
COUPLING_DB = -30.0
DIRECT_PATH_ID = "direct_path"
DIRECT_PATH_NOTE = (
    "direct path = the link's background path_type 'los' (H1 when solved, else H0); "
    "co-located (RX within 1 m of the TX) and bistatic links follow their own mode. "
    "keep: as solved (v0.1.16; none without a background); ideal_cancel: removed; "
    "residual / reference_cancel: amplitude x 10^(residual_db/20). Without a solved LoS a "
    "non-keep mode synthesizes it: co-located always (fixed -30 dB coupling), bistatic only "
    "when no background was solved (free-space Friis with both element gains and the LoS "
    "polarization factor of the devices, no blockage test). Powers "
    "are 10log10 sum |a|^2 [dB re the TX power] of the first frame with the link."
)

# (position, velocity) of a node in one frame.
Node = tuple[Sequence[float], Sequence[float]]


def is_colocated(tx_pos: Sequence[float], rx_pos: Sequence[float]) -> bool:
    return math.dist(tx_pos, rx_pos) <= COLOCATED_SENSING_RX_M


def link_mode(options: DirectPathOptions, colocated: bool) -> tuple[str, float]:
    sub = options.colocated if colocated else options.bistatic
    return sub.mode, float(sub.residual_db)


def _gain_db(p: RayPath, tx_power_dbm: float) -> float:
    return p.path_gain_db if p.path_gain_db is not None else p.power_dbm - tx_power_dbm


def power_db(paths: Sequence[RayPath], tx_power_dbm: float) -> Optional[float]:
    """10 log10 sum |a|^2 of ``paths`` [dB re the TX power]; None for none."""
    if not paths:
        return None
    total = sum(10.0 ** (_gain_db(p, tx_power_dbm) / 10.0) for p in paths)
    return 10.0 * math.log10(total) if total > 0.0 else None


def scaled(p: RayPath, residual_db: float) -> RayPath:
    """``p`` with its power + residual_db (amplitude x 10^(residual_db / 20))."""
    return p.model_copy(update={
        "power_dbm": p.power_dbm + residual_db,
        "path_gain_db": None if p.path_gain_db is None else p.path_gain_db + residual_db,
    })


def antenna_gain_db(
    devices: Optional[tuple[Device, Device]], tx_pos: Sequence[float], rx_pos: Sequence[float]
) -> float:
    """G_tx + G_rx + L_pol [dB] of the LoS tx_pos -> rx_pos for the link's
    (TX, RX) devices (their antenna and orientation at these positions);
    0 without devices. -inf for a cross-polarized pair (no direct path)."""
    if devices is None:
        return 0.0
    # sensing_coverage imports the backend registry: import it lazily.
    from seam_studio.services.sensing_coverage import element_gain_db, polarization_loss_db

    t = np.asarray(tx_pos, dtype=float)
    s = np.asarray(rx_pos, dtype=float)
    k = (s - t)[None, :]
    tx_dev, rx_dev = devices
    gains = float(element_gain_db(tx_dev, k)[0]) + float(element_gain_db(rx_dev, -k)[0])
    # Both legs of a scattering point on the segment share its direction:
    # the echo factor there is the LoS projection p_tx . p_rx.
    pol = float(polarization_loss_db(
        tx_dev.model_copy(update={"position": t.tolist()}),
        rx_dev.model_copy(update={"position": s.tolist()}),
        ((t + s) / 2.0)[None, :],
    )[0])
    return gains + pol


def synthesized_direct_path(
    tx_id: str,
    rx_id: str,
    tx: Node,
    rx: Node,
    frequency_hz: float,
    tx_power_dbm: float,
    antenna_db: float = 0.0,
) -> RayPath:
    """The direct path of a link from its nodes (module docstring).
    ``antenna_db`` (antenna_gain_db) is added to a bistatic path's gain."""
    t = [float(c) for c in tx[0]]
    s = [float(c) for c in rx[0]]
    d = math.dist(t, s)
    if d <= COLOCATED_SENSING_RX_M:
        gain_db = COUPLING_DB
    else:
        gain_db = (
            -20.0 * math.log10(4.0 * math.pi * d * frequency_hz / SPEED_OF_LIGHT) + antenna_db
        )
    k = [(b - a) / d for a, b in zip(t, s)] if d > 1e-9 else [0.0, 0.0, 0.0]
    lam = SPEED_OF_LIGHT / frequency_hz
    v_tx = [float(c) for c in tx[1]]
    v_rx = [float(c) for c in rx[1]]
    doppler = (sum(a * b for a, b in zip(v_tx, k)) - sum(a * b for a, b in zip(v_rx, k))) / lam
    return RayPath(
        path_id=DIRECT_PATH_ID,
        tx_id=tx_id,
        rx_id=rx_id,
        path_type="los",
        vertices=[t, s],
        power_dbm=tx_power_dbm + gain_db,
        path_gain_db=gain_db,
        delay_ns=d / SPEED_OF_LIGHT * 1e9,
        phase_rad=math.remainder(-2.0 * math.pi * d * frequency_hz / SPEED_OF_LIGHT, 2.0 * math.pi),
        interactions=[],
        doppler_hz=doppler,
    )


@dataclass(frozen=True)
class DirectRecord:
    """What transform_link did to one link in one frame."""

    colocated: bool
    mode: str
    residual_db: float
    # background: the solved LoS; synthesized: synthesized_direct_path; none.
    source: str
    before_db: Optional[float]
    after_db: Optional[float]


def needs_synthesis(
    link_paths: Optional[list[RayPath]],
    tx_pos: Sequence[float],
    rx_pos: Sequence[float],
    options: DirectPathOptions,
) -> bool:
    """Whether transform_link synthesizes the link's direct path (and so
    needs the carrier frequency): no solved LoS, a non-keep mode, and a
    co-located RX or no background list at all."""
    colocated = is_colocated(tx_pos, rx_pos)
    mode, _ = link_mode(options, colocated)
    if mode == "keep" or (link_paths is not None and not colocated):
        return False
    return not any(p.path_type == "los" for p in link_paths or [])


def transform_link(
    link_paths: Optional[list[RayPath]],
    tx_id: str,
    rx_id: str,
    tx: Node,
    rx: Node,
    options: DirectPathOptions,
    frequency_hz: Optional[float],
    tx_power_dbm: float,
    *,
    devices: Optional[tuple[Device, Device]] = None,
) -> tuple[list[RayPath], list[RayPath], DirectRecord]:
    """(the link's paths with its direct path treated, the treated direct
    path(s) alone, the record). ``link_paths``: the link's background paths,
    None when no background was solved. keep returns ``link_paths`` itself
    (the v0.1.16 synthesis, bit for bit). ``frequency_hz`` may be None when
    needs_synthesis is False (ValueError otherwise). ``devices``: the link's
    (TX, RX) devices; a synthesized bistatic path then carries their element
    gains and polarization factor (antenna_gain_db), else it is isotropic."""
    colocated = is_colocated(tx[0], rx[0])
    mode, residual = link_mode(options, colocated)
    paths = link_paths if link_paths is not None else []
    direct = [p for p in paths if p.path_type == "los"]
    source = "background" if direct else "none"
    synth: Optional[RayPath] = None
    if needs_synthesis(link_paths, tx[0], rx[0], options):
        if frequency_hz is None:
            raise ValueError(
                f"direct path {tx_id} -> {rx_id}: synthesizing it needs the carrier frequency_hz"
            )
        antenna_db = 0.0 if colocated else antenna_gain_db(devices, tx[0], rx[0])
        if math.isfinite(antenna_db):
            synth = synthesized_direct_path(
                tx_id, rx_id, tx, rx, frequency_hz, tx_power_dbm, antenna_db
            )
            direct = [synth]
            source = "synthesized"
    before = power_db(direct, tx_power_dbm)
    if mode == "keep":
        return paths, direct, DirectRecord(colocated, mode, residual, source, before, before)
    if mode == "ideal_cancel":
        treated: list[RayPath] = []
        out = [p for p in paths if p.path_type != "los"]
    else:
        treated = [scaled(p, residual) for p in direct]
        if synth is not None:
            out = [*treated, *paths]
        else:
            it = iter(treated)
            out = [next(it) if p.path_type == "los" else p for p in paths]
    record = DirectRecord(
        colocated, mode, residual, source, before, power_db(treated, tx_power_dbm)
    )
    return out, treated, record


class DirectPathModel:
    """One run's direct-path treatment (``options``) with its per-link record
    (first frame with the link, frame count) for metadata.sensing.direct_path."""

    def __init__(
        self,
        options: DirectPathOptions,
        frequency_hz: float,
        tx_power_dbm: dict[str, float],
        devices: Optional[Mapping[str, Device]] = None,
    ):
        self.options = options
        self.frequency_hz = float(frequency_hz)
        self.tx_power_dbm = dict(tx_power_dbm)
        # Device id -> Device: the element gains of a synthesized bistatic path.
        self.devices = dict(devices) if devices is not None else {}
        self._links: dict[str, dict] = {}

    def _pair(
        self, tx_id: str, rx_id: str, devices: Optional[Mapping[str, Device]]
    ) -> Optional[tuple[Device, Device]]:
        known = {**self.devices, **(devices or {})}
        if tx_id in known and rx_id in known:
            return known[tx_id], known[rx_id]
        return None

    @property
    def active(self) -> bool:
        return self.options.active()

    def link(
        self,
        link_paths: Optional[list[RayPath]],
        tx_id: str,
        rx_id: str,
        tx: Node,
        rx: Node,
        *,
        record: bool = True,
        devices: Optional[Mapping[str, Device]] = None,
    ) -> tuple[list[RayPath], list[RayPath], DirectRecord]:
        """transform_link with the run's options; ``devices`` (id -> Device)
        adds to the model's own devices for this call."""
        out = transform_link(
            link_paths, tx_id, rx_id, tx, rx, self.options, self.frequency_hz,
            self.tx_power_dbm[tx_id], devices=self._pair(tx_id, rx_id, devices),
        )
        if record:
            self.observe(tx_id, rx_id, out[2])
        return out

    def observe(self, tx_id: str, rx_id: str, rec: DirectRecord) -> None:
        key = f"{tx_id}>{rx_id}"
        entry = self._links.get(key)
        if entry is None:
            self._links[key] = {
                "colocated": rec.colocated,
                "mode": rec.mode,
                "residual_db": rec.residual_db,
                "source": rec.source,
                "direct_power_db_before": rec.before_db,
                "direct_power_db_after": rec.after_db,
                "frames": 1,
            }
            return
        entry["frames"] += 1
        if entry["direct_power_db_before"] is None and rec.before_db is not None:
            # The first frame that had a direct path.
            entry.update(
                source=rec.source,
                direct_power_db_before=rec.before_db,
                direct_power_db_after=rec.after_db,
            )

    def summary(self) -> dict:
        return {
            **self.options.model_dump(mode="json"),
            "coupling_db": COUPLING_DB,
            "note": DIRECT_PATH_NOTE,
            "links": dict(self._links),
        }
