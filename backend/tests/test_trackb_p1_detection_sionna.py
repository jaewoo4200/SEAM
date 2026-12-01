"""Track B P1 #25 on the real sionna-rt PathSolver (sionna-rt >= 2.2): the
background LoS Sionna solves is the direct path sensing.direct_path treats.

Ground slab + one building (constant materials, test_trackb_background_
sionna geometry), a TX, a bistatic RX exactly 20 Grid S delay cells away
(299.792458 m: the direct cell is bin-centred) and a co-located RX 0.5 m
from the TX; no target (a background-only run). Noiseless in-run maps give
the direct cell's power exactly; the channel export's H_direct is checked
against numpy synthesis of the exported background rows."""

import io
import json
import math
import zipfile
from pathlib import Path

import numpy as np
import pytest

from seam_studio.schemas.actors import ScenarioSimulateRequest
from seam_studio.schemas.devices import Device
from seam_studio.schemas.scene import Scene
from seam_studio.schemas.sensing import SensingDatasetExportRequest
from seam_studio.schemas.simulation import SimulationConfig
from seam_studio.services import sensing_detection
from seam_studio.services.scenario import run_scenario
from seam_studio.services.sensing_dataset_export import DatasetSource, export_sensing_dataset
from seam_studio.services.simulation_backends import sionna_backend
from seam_studio.services.simulation_backends.sionna_backend import SionnaBackend

from .conftest import requires_sionna_rcs
from .test_trackb_background_sionna import _library, _prim, _write_geometry
from .test_trackb_cfar import ref_synth

pytestmark = requires_sionna_rcs

C = 299_792_458.0
FREQ = 3.5e9
GRID_S = {
    "scs_hz": 15_625.0, "n_fft": 2048, "n_active_sc": 1280, "cp": "normal",
    "symbol_duration_s": 1.0 / 14_400,
    "pilot": {"pattern": "comb", "subcarrier_step": 5, "symbol_step": 9},
}
K, N = 256, 16
DFP = 5 * 15_625.0
CELL_M = C / (K * DFP)
HANN_GAIN_DB = 10 * math.log10((2 * N / 3) * (2 * K / 3))
TX = (0.0, 0.0, 10.0)
BI_CELLS = 20
LEAKY = {
    "colocated": {"mode": "residual", "residual_db": -60.0},
    "bistatic": {"mode": "reference_cancel", "residual_db": -40.0},
}


@pytest.fixture()
def project(tmp_path: Path, monkeypatch) -> Path:
    monkeypatch.setattr(sionna_backend, "_FULL_FLUSH_EVERY", 10**9)
    proj = tmp_path / "trackb_dp.seam"
    _write_geometry(proj)
    return proj


@pytest.fixture()
def noiseless(monkeypatch):
    monkeypatch.setattr(
        sensing_detection, "noise_frame",
        lambda seed, frame, tx, rx, shape, sigma2, **kw: np.zeros(shape, dtype=complex),
    )


def _scene() -> Scene:
    return Scene(
        scene_id="trackb_dp",
        prims=[
            _prim("/ground", "ground", "trackb_ground", "ground"),
            _prim("/building", "building", "trackb_wall", "building"),
        ],
        devices=[
            Device(id="tx_a", kind="tx", position=list(TX), power_dbm=43.0),
            Device(id="rx_bi", kind="rx", position=[TX[0] + BI_CELLS * CELL_M, TX[1], TX[2]]),
            Device(id="rx_co", kind="rx", position=[TX[0] + 0.5, TX[1], TX[2]]),
        ],
        actors=[],
    )


def _run(project: Path, max_depth: int, **sensing):
    request = ScenarioSimulateRequest(num_frames=2, dt_s=0.5, include_paths=False, sensing={
        "enabled": True, "waveform": GRID_S, "detection": {"mode": "cfar"},
        "sensing_rx_ids": ["rx_bi", "rx_co"],
        "background": {"mode": "h0_removed", "max_depth": max_depth, "max_paths_per_link": None},
        **sensing,
    })
    config = SimulationConfig(backend="sionna", frequency_hz=FREQ, bandwidth_hz=2e7, max_depth=2,
                              reflection=True, num_samples=400_000, seed=7)
    return run_scenario(SionnaBackend(), project, _scene(), _library(), config, request)


def _sigma2_db(p_tx: float = 43.0, nf: float = 7.0) -> float:
    return -174 + 10 * math.log10(15_625.0) + nf - (p_tx - 10 * math.log10(1280))


def _cell_db(frame, rx: str, u: int):
    for d in frame.sensing.detections:
        if (d.rx_id, d.cell_tau, d.cell_nu) == (rx, u, 0):
            return d.power_db
    return None


def test_sionna_los_is_the_direct_path_the_residual_scales(project, noiseless):
    keep = _run(project, max_depth=0)
    leaky = _run(project, max_depth=0, direct_path=LEAKY)
    h0 = keep.frames[0].sensing.background_h0
    los = {p.rx_id: p for p in h0 if p.path_type == "los"}
    assert set(los) == {"rx_bi", "rx_co"} and len(h0) == 2
    bi = los["rx_bi"]
    assert bi.delay_ns * 1e-9 * K * DFP == pytest.approx(BI_CELLS, abs=1e-4)
    s2 = _sigma2_db()
    for a, b in zip(keep.frames, leaky.frames):
        k_bi = _cell_db(a, "rx_bi", BI_CELLS)
        assert k_bi == pytest.approx(bi.path_gain_db - s2 + HANN_GAIN_DB, abs=0.1)
        assert _cell_db(b, "rx_bi", BI_CELLS) == pytest.approx(k_bi - 40.0, abs=0.1)
        k_co = _cell_db(a, "rx_co", 0)
        assert k_co == pytest.approx(los["rx_co"].path_gain_db - s2 + HANN_GAIN_DB, abs=0.1)
        assert _cell_db(b, "rx_co", 0) == pytest.approx(k_co - 60.0, abs=0.1)
    links = leaky.metadata["sensing"]["direct_path"]["links"]
    assert links["tx_a>rx_bi"]["source"] == links["tx_a>rx_co"]["source"] == "background"
    assert links["tx_a>rx_co"]["direct_power_db_before"] == pytest.approx(
        los["rx_co"].path_gain_db, abs=1e-9)


def test_sionna_channel_export_direct_component(project):
    """With reflections on, H_direct is the LoS row x 10^(r/20) alone and
    H_total = background - LoS + H_direct (rel 1e-6 against numpy)."""
    result = _run(project, max_depth=2, direct_path=LEAKY)
    result.result_id = "sionna_scenario_001"
    request = SensingDatasetExportRequest(
        include_background_paths=True,
        include_channel={"components": ["background_h0", "direct", "total"]},
    )
    body = export_sensing_dataset(project, "p", _scene(), [DatasetSource(result)], request)
    zf = zipfile.ZipFile(project / body["export_dir"] / body["zip_name"])
    ch = np.load(io.BytesIO(zf.read("channel.npz")), allow_pickle=False)
    bg = np.load(io.BytesIO(zf.read("background.npz")), allow_pickle=False)
    manifest = json.loads(zf.read("manifest.json"))
    assert manifest["channel"]["direct_path"] == {
        "sionna_scenario_001": {"colocated": LEAKY["colocated"], "bistatic": LEAKY["bistatic"]}}
    f, t = ch["f_hz"], ch["t_s"]
    for row in range(len(ch["row"])):
        rx = str(ch["rx_id"][row])
        b = (bg["rx_id"] == rx) & (bg["frame_index"] == 0) & (bg["hypothesis"] == "h0")
        rows = list(zip(bg["path_gain_db"][b], bg["phase_rad"][b], bg["delay_ns"][b],
                        bg["doppler_hz"][b], bg["path_type"][b]))
        assert sum(r[4] == "los" for r in rows) == 1 and len(rows) > 1
        residual = -40.0 if rx == "rx_bi" else -60.0
        direct = ref_synth([r[:4] for r in rows if r[4] == "los"], f, t) * 10 ** (residual / 20)
        rest = ref_synth([r[:4] for r in rows if r[4] != "los"], f, t)
        solved = ref_synth([r[:4] for r in rows], f, t)

        def rel(a, ref):
            return float(np.linalg.norm(a - ref) / np.linalg.norm(ref))

        assert rel(ch["H_direct"][row], direct) < 1e-6
        assert rel(ch["H_background_h0"][row], solved) < 1e-6
        assert rel(ch["H_total"][row], rest + direct) < 1e-6
