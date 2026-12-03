"""A scene without routes serializes byte for byte as before Device.route (decision 10).

The reference dumps and hashes under data/route_compat_base/ were recorded on the base
code (b125855) before the schema change; see that commit. Never regenerate them to absorb
a difference.
"""

import json
from pathlib import Path

import pytest

from seam_studio.api.simulate import _provenance_hashes
from seam_studio.schemas.devices import Device
from seam_studio.schemas.scene import ActorTrajectory, Scene
from seam_studio.services.demo_project import build_scene, demo_sensing_config

BASE = Path(__file__).parent / "data" / "route_compat_base"
HASHES = json.loads((BASE / "hashes.json").read_text(encoding="utf-8"))


def _ftc() -> Scene:
    return Scene.model_validate_json((BASE / "ftc_outdoor.input.json").read_text(encoding="utf-8"))


SCENES = {"ftc_outdoor": _ftc, "demo_template": build_scene}


@pytest.mark.parametrize("name", sorted(SCENES))
def test_dump_equals_recorded_base(name):
    recorded = (BASE / f"{name}.json").read_text(encoding="utf-8")
    assert SCENES[name]().model_dump_json(indent=2) == recorded


@pytest.mark.parametrize("name", sorted(SCENES))
def test_recorded_base_round_trips(name):
    recorded = (BASE / f"{name}.json").read_text(encoding="utf-8")
    assert Scene.model_validate_json(recorded).model_dump_json(indent=2) == recorded


@pytest.mark.parametrize("name", sorted(SCENES))
def test_provenance_hashes_unchanged(name):
    assert _provenance_hashes(SCENES[name](), None) == HASHES[name]


def test_provenance_hashes_with_config_unchanged():
    got = _provenance_hashes(build_scene(), demo_sensing_config())
    assert got == HASHES["demo_template_with_sensing_config"]


def test_route_free_devices_have_no_route_key():
    for build in SCENES.values():
        for dev in build().model_dump(mode="json")["devices"]:
            assert "route" not in dev
    assert "route" not in Device(id="tx_001", kind="tx", position=[0.0, 0.0, 1.0]).model_dump()


def test_actor_trajectory_field_order_unchanged():
    assert list(ActorTrajectory().model_dump()) == ["waypoints", "dt_s", "speed_m_s", "loop", "mode"]


def test_actor_trajectory_json_schema_unchanged():
    recorded = json.loads((BASE / "actor_trajectory_schema.json").read_text(encoding="utf-8"))
    assert ActorTrajectory.model_json_schema() == recorded
