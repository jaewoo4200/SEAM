"""Reference numbers of the TR 38.901 RCS models that the sensing guide quotes.

The guide (docs/guides/sensing.md, "Predicting the echo level") tells users
that rcs_dbsm / TR38901_NOMINAL_RCS_DBSM is sigma_M, the model-1 mean, and
that a model-2 echo follows lobes that peak at G_max. These tests pin those
numbers to Sionna's own tables so the guide and the constants cannot drift.
"""

from __future__ import annotations

import math
from pathlib import Path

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


# --- Claims the guide makes in prose -------------------------------------

_GUIDES = Path(__file__).resolve().parents[2] / "docs" / "guides"
_HUMAN_SIGMA_M = -1.37  # model-1 sigma_M (dBsm)


def _guide(lang: str) -> str:
    name = "sensing.md" if lang == "en" else "sensing.ko.md"
    return (_GUIDES / name).read_text(encoding="utf-8")


def _section(text: str, start: str, end: str) -> str:
    i = text.index(start)
    return text[i:text.index(end, i)]


_MOCK_PARA = {"en": ("**Mock and coverage map.**", "## 3."),
              "ko": ("**mock과 커버리지 맵.**", "## 3.")}
_ASPECT_PARA = {"en": ("- **Aspect.**", "**Worked example**"),
                "ko": ("- **Aspect.**", "**계산 예**")}


def _mock_minus_sionna_db(tx_h: float, ground: float, d_phi: float) -> float:
    """Monostatic echo gain of the mock (sigma_M at the cuboid centre, 0.875 m)
    minus Sionna's model 2 (scattering point 1.5 m), human base on the ground."""
    r_mock = math.hypot(ground, tx_h - 0.875)
    r_sionna = math.hypot(ground, tx_h - 1.5)
    d_theta = math.degrees(math.atan2(abs(tx_h - 1.5), ground))
    return ((_HUMAN_SIGMA_M - 40 * math.log10(r_mock))
            - (_human_model2_db(d_theta, d_phi) - 40 * math.log10(r_sionna)))


def test_guide_mock_gap_envelope_is_dense_worst_case():
    # TX 1.3 to 10 m in 1 cm steps, ground 2 to 30 m in 10 cm steps. The gap
    # is monotonic in d_phi (it only lowers Sionna), so 0 and 90 deg bound it.
    gaps = [_mock_minus_sionna_db(1.3 + i * 0.01, 2.0 + j * 0.1, d_phi)
            for i in range(871) for j in range(281) for d_phi in (0.0, 90.0)]
    low, high = min(gaps), max(gaps)
    assert low == pytest.approx(-4.72, abs=0.01)
    assert high == pytest.approx(3.70, abs=0.01)
    en = _section(_guide("en"), *_MOCK_PARA["en"])
    ko = _section(_guide("ko"), *_MOCK_PARA["ko"])
    assert f"{-low:.1f} dB below" in en and f"{high:.1f} dB above" in en
    assert f"{-low:.1f} dB 낮은" in ko and f"{high:.1f} dB 높은" in ko


def test_guide_model1_agreement_is_monostatic_and_deterministic():
    # Sionna's model 1 is sigma_M - 3 sin(beta/2); the mock and the coverage
    # map use sigma_M with no beta term and never draw sigma_S.
    def model1(beta_deg):
        return _HUMAN_SIGMA_M - 3 * math.sin(math.radians(beta_deg) / 2)
    assert model1(90.0) - _HUMAN_SIGMA_M == pytest.approx(-2.12, abs=5e-3)
    assert model1(180.0) - _HUMAN_SIGMA_M == pytest.approx(-3.0, abs=1e-9)
    en = _section(_guide("en"), *_MOCK_PARA["en"])
    ko = _section(_guide("ko"), *_MOCK_PARA["ko"])
    for para, mono in ((en, "monostatic"), (ko, "모노스태틱")):
        assert mono in para
        assert "`random_components`" in para
        assert "3·sin(β/2)" in para


def test_guide_aspect_covers_scenario_frames():
    # In a scenario every frame takes the travel yaw, even with an explicit
    # velocity_m_s (services/scenario.py _actor_states_at); only a single
    # solve keeps the authored yaw when velocity_m_s is set.
    from types import SimpleNamespace

    from seam_studio.schemas.scene import Actor, ActorTrajectory
    from seam_studio.services.scenario import _actor_states_at
    from seam_studio.services.sensing import resolve_target, resolve_target_state

    walker = Actor(
        id="p1", kind="human", position=[0.0, 0.0, 0.0],
        orientation_deg=[0.0, 0.0, 0.0],
        sensing={"model": "tr38901", "object_type": "human",
                 "velocity_m_s": [1.0, 0.0, 0.0]},
        trajectory=ActorTrajectory(waypoints=[[0, 0, 0], [0, 10, 0]], dt_s=1.0),
    )
    assert resolve_target(walker).orientation_deg[0] == 0.0  # authored
    (state,) = _actor_states_at(SimpleNamespace(actors=[walker]), 0.5)
    framed = resolve_target_state(walker, state, [0.0, 10.0, 0.0])
    assert framed.orientation_deg[0] == pytest.approx(90.0)  # travel yaw
    assert framed.velocity_m_s == (1.0, 0.0, 0.0)  # explicit velocity kept
    for lang in ("en", "ko"):
        para = _section(_guide(lang), *_ASPECT_PARA[lang])
        assert "Simulate scenario" in para
        assert "`velocity_m_s`" in para


def test_guide_wraps_the_azimuth_offset():
    # Demo frame 0: back lobe (phi_c = 180), phi = -161.9, theta = 94.6.
    unwrapped = -161.9 - 180.0
    wrapped = (unwrapped + 180.0) % 360.0 - 180.0
    assert wrapped == pytest.approx(18.1, abs=1e-9)
    assert _human_model2_db(94.6 - 90.0, unwrapped) == pytest.approx(-5.56, abs=1e-9)
    assert _human_model2_db(94.6 - 90.0, wrapped) == pytest.approx(1.975, abs=5e-3)
    for lang, roof in (("en", "roof"), ("ko", "지붕")):
        text = _guide(lang)
        assert "[−180°, 180°)" in text
        formula = _section(text, "Δφ = φ − φ_c", "G_max = 2.14")
        assert roof in formula
