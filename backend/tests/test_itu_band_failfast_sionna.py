"""G1 on the real sionna-rt: the band table matches Sionna's, its predictions
match what a Sionna solve does, and the scenario of the gNB demo's run 1
(itu_floorboard at 28 GHz, sensing on) now stops with 422 before solving.

Skipped without a usable sionna-rt, like every live test.
"""

import time
from pathlib import Path

import pytest
import trimesh

from seam_studio.schemas.simulation import SimulationConfig
from seam_studio.services import itu_bands
from seam_studio.services.project_store import load_default_library
from seam_studio.services.simulation_backends.sionna_backend import SionnaBackend

from .conftest import requires_sionna, requires_sionna_rcs
from .itu_band_helpers import PID, band_scene, make_project

pytestmark = requires_sionna


def test_band_table_mirrors_sionna():
    from sionna.rt.constants import DEFAULT_FREQUENCY
    from sionna.rt.radio_materials.itu import ITU_MATERIALS_PROPERTIES

    assert float(DEFAULT_FREQUENCY) == itu_bands.SIONNA_LOAD_FREQUENCY_HZ
    sionna_bands = {
        name: tuple((float(lo), float(hi)) for lo, hi in props)
        for name, props in ITU_MATERIALS_PROPERTIES.items()
    }
    assert sionna_bands == itu_bands.ITU_BANDS_GHZ


def test_band_check_agrees_with_sionna_at_and_near_every_edge():
    """defined_at says what sionna's itu_material says, at each band edge
    and just inside / outside it (float32 rounding included)."""
    import mitsuba as mi
    from sionna.rt.radio_materials.itu import ITU_MATERIALS_PROPERTIES, itu_material

    mismatches = []
    for name, props in ITU_MATERIALS_PROPERTIES.items():
        for lo, hi in props:
            for ghz in (lo, hi, lo * (1 - 1e-9), hi * (1 + 1e-9), lo * (1 - 1e-6),
                        hi * (1 + 1e-6), 3.5, 28.0):
                try:
                    itu_material(name, mi.Float(ghz * 1e9))
                    sionna = True
                except ValueError:
                    sionna = False
                if itu_bands.defined_at(name, ghz * 1e9) is not sionna:
                    mismatches.append((name, ghz, sionna))
    assert mismatches == []


def _project(root: Path) -> Path:
    project = root / "band.seam"
    (project / "visual").mkdir(parents=True)
    tm = trimesh.Scene()
    floor = trimesh.creation.box(extents=(40.0, 40.0, 0.2))
    floor.apply_translation((0.0, 0.0, -0.1))
    tm.add_geometry(floor, geom_name="floor", node_name="floor")
    (project / "visual" / "scene.glb").write_bytes(tm.export(file_type="glb"))
    return project


@pytest.mark.parametrize(
    ("material", "frequency_hz"),
    [
        ("itu_floorboard", 28e9),  # carrier and load
        ("itu_floorboard", 60e9),  # in band, but Sionna cannot load it
        ("ground", 28e9),  # carrier (1-10 GHz)
        ("ground", 3.5e9),  # fine
        ("itu_brick", 60e9),  # carrier (1-40 and 110-330 GHz)
        ("itu_concrete", 150e9),  # fine: the 110-330 GHz band
    ],
)
def test_prediction_matches_the_sionna_solve(tmp_path, material, frequency_hz):
    library = load_default_library()
    scene = band_scene(material, freqs=(frequency_hz,))
    config = SimulationConfig(backend="sionna", frequency_hz=frequency_hz, max_depth=1,
                              num_samples=10_000)
    result = SionnaBackend().simulate_paths(_project(tmp_path), scene, library, config)
    failed = any(w.startswith("sionna backend failed") for w in result.warnings)
    predicted = itu_bands.scene_band_issues(scene, library, frequency_hz)
    assert failed == bool(predicted), (result.warnings, predicted)
    if predicted:
        # The single-solve route keeps its 200 + warnings; the warning names
        # the material, the band and the carrier.
        (issue,) = predicted
        assert issue.message() in result.warnings
        assert f"{frequency_hz / 1e9:g} GHz" in issue.message()
    else:
        assert result.paths, result.warnings


def test_paths_route_names_the_load_failure(api_client):
    """Floorboard at 60 GHz is in its band, yet Sionna cannot load it: the
    message must not tell the user to move the carrier into 50-450 GHz."""
    make_project(api_client, "itu_floorboard")
    resp = api_client.post(
        f"/api/projects/{PID}/simulate/paths",
        json={"config": {"backend": "sionna", "frequency_hz": 60e9, "max_depth": 1}},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["paths"] == []
    text = " | ".join(body["warnings"])
    assert "3.5 GHz" in text and "any carrier" in text and "constant-model" in text


@requires_sionna_rcs
def test_run1_scenario_stops_before_solving(api_client):
    """The demo's run 1 in small: floorboard floor, 28 GHz, sensing with an
    H0 background. 200 with every frame failed before; 422 now."""
    make_project(api_client, "itu_floorboard", with_target=True)
    body = {
        "num_frames": 4, "dt_s": 0.1,
        "config": {"backend": "sionna", "frequency_hz": 28e9, "max_depth": 1},
        "sensing": {"enabled": True, "background": {"mode": "h0_removed", "store": "h0"}},
    }
    t0 = time.perf_counter()
    resp = api_client.post(f"/api/projects/{PID}/simulate/scenario", json=body)
    elapsed = time.perf_counter() - t0
    assert resp.status_code == 422, resp.text
    detail = resp.json()["detail"]
    assert "'itu_floorboard'" in detail and "50-450 GHz" in detail and "28 GHz" in detail
    assert elapsed < 5.0  # nothing was solved

    # The same request on an in-band floor still solves every frame.
    make_project(api_client, "itu_concrete", with_target=True, project_id="itu_band_ok")
    ok = api_client.post("/api/projects/itu_band_ok/simulate/scenario", json=body)
    assert ok.status_code == 200, ok.text
    frames = ok.json()["frames"]
    assert len(frames) == 4
    assert not any("sionna backend failed" in w for w in ok.json()["warnings"])
