"""Reference numbers of the TR 38.901 RCS models that the sensing guide quotes.

The guide (docs/guides/sensing.md, "Predicting the echo level") tells users
that rcs_dbsm / TR38901_NOMINAL_RCS_DBSM is sigma_M, the model-1 mean, and
that a model-2 echo follows lobes that peak at G_max. These tests pin those
numbers to Sionna's own tables so the guide and the constants cannot drift.
"""

from __future__ import annotations

import math

import pytest

from seam_studio.schemas.sensing import (
    TR38901_MODEL_TYPES,
    TR38901_NOMINAL_RCS_DBSM,
    SensingTargetSpec,
    resolve_model_type,
)

# G_max per lobe as the guide's target table lists them (dBsm).
GUIDE_G_MAX = {
    "uav-large-size": {"front": 1.02, "back": 3.99, "left": 7.43, "right": 7.43,
                       "roof": 13.55, "bottom": 13.55},
    "human": {"front": 2.14, "back": 2.14},
    "vehicle-single-sp": {"front": 15.52, "back": 14.56, "left": 20.75,
                          "right": 20.75, "roof": 21.26},
    "vehicle-multi-sp": {"front": 14.99, "back": 13.90, "left": 20.60,
                         "right": 20.60, "roof": 21.12},
    "agv-single-sp": {"front": 13.02, "back": 11.01, "left": 7.33,
                      "right": 7.33, "roof": 11.79},
    "agv-multi-sp": {"front": 13.00, "back": 10.98, "left": 7.27,
                     "right": 7.27, "roof": 11.77},
}


def _human_model2_db(d_theta_deg: float, d_phi_deg: float) -> float:
    """Monostatic eq. 7.9.2-3 for the human (beta = 0), as the guide gives it."""
    g_max, phi_3db, theta_3db, sigma_max = 2.14, 216.65, 55.7, 7.7
    sv = min(12.0 * (d_theta_deg / theta_3db) ** 2, sigma_max)
    sh = min(12.0 * (d_phi_deg / phi_3db) ** 2, sigma_max)
    return max(g_max - min(sv + sh, sigma_max), g_max - sigma_max)


def test_human_defaults_to_model_2():
    spec = SensingTargetSpec(model="tr38901", object_type="human")
    assert resolve_model_type("human", spec) == 2
    spec1 = SensingTargetSpec(model="tr38901", object_type="human", model_type=1)
    assert resolve_model_type("human", spec1) == 1


def test_guide_worked_example_numbers():
    # TX at 1.3 m, human scattering point at 1.5 m, ground range 2.5 m.
    d_theta = math.degrees(math.atan2(0.2, 2.5))
    assert d_theta == pytest.approx(4.574, abs=1e-3)
    assert _human_model2_db(d_theta, 0.0) == pytest.approx(2.06, abs=5e-3)
    assert _human_model2_db(d_theta, 30.0) == pytest.approx(1.83, abs=5e-3)
    assert _human_model2_db(d_theta, 90.0) == pytest.approx(-0.01, abs=5e-3)
    assert _human_model2_db(0.0, 90.0) == pytest.approx(0.07, abs=5e-3)
    # 10 m mast, 4 m ground range: the elevation term reaches the floor.
    d_theta_mast = math.degrees(math.atan2(8.5, 4.0))
    assert _human_model2_db(d_theta_mast, 0.0) == pytest.approx(-5.56, abs=1e-9)
    lam = 299_792_458.0 / 28e9
    slant = math.hypot(2.5, 0.2)
    offset = 20 * math.log10(lam) - 30 * math.log10(4 * math.pi) - 40 * math.log10(slant)
    assert offset == pytest.approx(-88.36, abs=5e-3)


def test_constants_match_sionna_tables():
    params = pytest.importorskip("sionna.rt.rcs.tr38901.parameters")
    for object_type, models in TR38901_MODEL_TYPES.items():
        for model_type in models:
            p = params.get_target_parameters(object_type, model_type)
            # rcs_dbsm / the "nominal" constant is sigma_M of the tables.
            assert p.sigma_m_db == TR38901_NOMINAL_RCS_DBSM[object_type]
            if model_type == 2:
                lobes = {lobe.name: lobe.g_max for lobe in p.lobes}
                assert lobes == GUIDE_G_MAX[object_type]
    human = params.get_target_parameters("human", 2)
    assert (human.k1, human.k2) == (0.5714, 0.1)
    assert {lobe.name: (lobe.phi_center, lobe.phi_3db, lobe.theta_center,
                        lobe.theta_3db, lobe.sigma_max) for lobe in human.lobes} == {
        "front": (0.0, 216.65, 90.0, 55.7, 7.7),
        "back": (180.0, 216.65, 90.0, 55.7, 7.7),
    }
    # Random sigma_S: dB mean -(ln 10 / 20) s^2, about -1.79 dB for the human.
    assert -(math.log(10) / 20) * human.sigma_s_db ** 2 == pytest.approx(-1.787, abs=1e-3)
