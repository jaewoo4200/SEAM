"""G1, warn early: an ITU material that is undefined at the carrier of a solve
config (or at Sionna's 3.5 GHz load frequency) is named at import, at RF
assignment and in the validation report, from the one band table
(services/itu_bands.py).

Reproduces the gNB demo's run 1: a Sionna XML scene whose floor is
``itu_floorboard`` (ITU-R P.2040: 50 GHz and up) imported into a 28 GHz
project answered 201 with ``warnings: []``. No sionna-rt needed; the table
is compared with Sionna's own in tests/test_itu_band_failfast_sionna.py.
"""

import pytest
import trimesh

from seam_studio.schemas.scene import Actor, Prim, RFBinding
from seam_studio.services import itu_bands
from seam_studio.services.project_store import load_default_library
from seam_studio.services.scene_validator import validate_scene

from .itu_band_helpers import PID, band_scene, make_project


# ------------------------------------------------------------- band table


def test_band_table_knows_floorboard_and_merges_bands():
    assert itu_bands.bands_for("itu_floorboard")[0] == (50.0, 100.0)
    assert itu_bands.fmt_bands(itu_bands.bands_for("itu_floorboard")) == "50-450 GHz"
    assert itu_bands.fmt_bands(itu_bands.bands_for("concrete")) == "1-100 GHz and 110-330 GHz"
    assert itu_bands.defined_at("itu_floorboard", 28e9) is False
    assert itu_bands.defined_at("itu_floorboard", 60e9) is True
    assert itu_bands.defined_at("itu_concrete", 150e9) is True  # 110-330 GHz band
    assert itu_bands.defined_at("itu_concrete", 105e9) is False  # the gap
    assert itu_bands.defined_at("not_an_itu_material", 28e9) is None


def test_band_edges_are_inclusive_like_sionna():
    """Sionna tests lo <= f <= hi: brick at exactly 40 GHz solves."""
    assert itu_bands.defined_at("itu_brick", 40e9) is True
    assert itu_bands.defined_at("itu_brick", 1e9) is True
    assert itu_bands.defined_at("very_dry_ground", 10e9) is True
    assert itu_bands.defined_at("itu_floorboard", 50e9) is True
    assert itu_bands.defined_at("itu_brick", 41e9) is False


def test_band_check_rounds_like_sionnas_float32():
    """Sionna compares f / 1e9 in float32 (scene.frequency is mi.Float): a
    carrier a few kHz past an edge still rounds onto it and solves."""
    assert itu_bands.defined_at("itu_brick", 40.000001e9) is True
    assert itu_bands.defined_at("itu_concrete", 0.99999999e9) is True
    assert itu_bands.defined_at("itu_brick", 40.01e9) is False


def test_material_band_reason_load_beats_carrier():
    library = load_default_library()
    # Undefined at 3.5 GHz: Sionna cannot even load the scene, at any carrier.
    assert itu_bands.material_band_reason(library.get("itu_floorboard"), 28e9) == "load"
    assert itu_bands.material_band_reason(library.get("itu_floorboard"), 60e9) == "load"
    assert itu_bands.material_band_reason(library.get("ground"), 28e9) == "carrier"
    assert itu_bands.material_band_reason(library.get("ground"), 3.5e9) is None
    assert itu_bands.material_band_reason(library.get("itu_brick"), 60e9) == "carrier"
    # Constant materials are valid everywhere.
    assert itu_bands.material_band_reason(library.get("ground_28ghz"), 28e9) is None
    assert itu_bands.material_band_reason(library.get("human_body"), 900e9) is None


def test_issue_message_names_material_band_carrier_and_fix():
    library = load_default_library()
    (issue,) = itu_bands.scene_band_issues(band_scene("itu_floorboard"), library, 28e9)
    msg = issue.message()
    for part in ("'itu_floorboard'", "50-450 GHz", "28 GHz", "/floor", "3.5 GHz",
                 "pick another material"):
        assert part in msg, (part, msg)

    (ground,) = itu_bands.scene_band_issues(band_scene("ground"), library, 28e9)
    msg = ground.message()
    assert "1-10 GHz" in msg and "28 GHz" in msg and "ground_28ghz" in msg
    assert "lower the frequency to 10 GHz or below" in msg


def test_scene_band_issues_cover_actors_and_skip_uncompiled_prims():
    library = load_default_library()
    scene = band_scene("itu_concrete")
    scene.actors = [Actor(id="car_1", kind="car", position=[5.0, 0.0, 0.0])]  # metal 1-100
    # A group prim is never compiled, so its material cannot fail a solve.
    scene.prims.append(
        Prim(id="/grp", name="grp", type="group",
             rf=RFBinding(material_id="itu_floorboard", assignment_status="user_confirmed",
                          assignment_sources=["user"]))
    )
    (issue,) = itu_bands.scene_band_issues(scene, library, 150e9)
    assert issue.material_id == "metal" and issue.actor_ids == ("car_1",)
    assert issue.prim_ids == ()


def test_check_sionna_solvable_ignores_mock_and_alternate_engines():
    library = load_default_library()
    scene = band_scene("itu_floorboard")
    itu_bands.check_sionna_solvable("mock", scene, library, 28e9)
    itu_bands.check_sionna_solvable("sionna", scene, library, 28e9, engine="sionna_rt_0_19")
    with pytest.raises(itu_bands.UnsolvableMaterialError, match="itu_floorboard"):
        itu_bands.check_sionna_solvable("sionna", scene, library, 28e9)
    # Coverage only loads the scene: a carrier issue does not stop it.
    itu_bands.check_sionna_solvable(
        "sionna", band_scene("ground"), library, 28e9, reasons=("load",)
    )


# ----------------------------------------------------------- warn early


def test_validator_flags_every_out_of_band_itu_material_at_every_config():
    library = load_default_library()
    scene = band_scene("itu_floorboard")
    report = validate_scene(scene, library)
    (oob,) = [i for i in report.issues if i.code == "MATERIAL_OUT_OF_BAND"]
    assert oob.severity == "warning" and oob.prim_id == "/floor"
    assert "itu_floorboard" in oob.message and "50-450 GHz" in oob.message
    assert "28 GHz" in oob.message

    # Brick (1-40 GHz) at 60 GHz: not a ground material, flagged all the same.
    brick = band_scene("itu_brick", freqs=(60e9,))
    assert any(i.code == "MATERIAL_OUT_OF_BAND" for i in validate_scene(brick, library).issues)

    # Concrete at 150 GHz lies in Sionna 2.2's 110-330 GHz band: no warning.
    concrete = band_scene("itu_concrete", freqs=(150e9,))
    assert not any(
        i.code == "MATERIAL_OUT_OF_BAND" for i in validate_scene(concrete, library).issues
    )

    # Every solve config counts, not only the first.
    two = band_scene("ground", freqs=(3.5e9, 28e9))
    (oob,) = [i for i in validate_scene(two, library).issues if i.code == "MATERIAL_OUT_OF_BAND"]
    assert "28 GHz" in oob.message and "1-10 GHz" in oob.message


def _oob_actions(material: str, freq: float) -> list[str]:
    scene = band_scene(material, freqs=(freq,))
    (oob,) = [i for i in validate_scene(scene, load_default_library()).issues
              if i.code == "MATERIAL_OUT_OF_BAND"]
    return oob.suggested_actions


def test_out_of_band_suggested_actions_follow_the_reason():
    # load: no carrier helps, so no frequency advice and no ground material.
    load = _oob_actions("itu_floorboard", 28e9)
    assert load and not any("frequency" in a.lower() for a in load), load
    assert not any("ground_28ghz" in a for a in load), load
    # carrier, ground: exactly what master answered.
    assert _oob_actions("ground", 28e9) == [
        "Swap to a constant material valid at this frequency (e.g. ground_28ghz)",
    ]
    # carrier, not ground: no ground suggestion; moving the carrier helps.
    brick = _oob_actions("itu_brick", 60e9)
    assert not any("ground_28ghz" in a for a in brick), brick
    assert any("frequency" in a for a in brick), brick


def test_validator_reports_an_unloadable_material_once_across_configs():
    """A 'load' issue does not depend on the carrier: one warning, not one
    per solve config."""
    scene = band_scene("itu_floorboard", freqs=(28e9, 60e9))
    oob = [i for i in validate_scene(scene, load_default_library()).issues
           if i.code == "MATERIAL_OUT_OF_BAND"]
    assert len(oob) == 1, [i.message for i in oob]


@pytest.mark.parametrize("material", ["itu_floorboard", "ground"])
def test_validator_checks_the_default_carrier_when_no_config_is_stored(material):
    """A blank project (POST /projects) stores no solve config; every solve
    route then falls back to SimulationConfig() at 28 GHz, so that is the
    carrier to check (and a 'load' issue is carrier-free anyway)."""
    scene = band_scene(material, freqs=())
    oob = [i for i in validate_scene(scene, load_default_library()).issues
           if i.code == "MATERIAL_OUT_OF_BAND"]
    assert len(oob) == 1, [i.message for i in oob]
    assert "28 GHz" in oob[0].message and "no solve config" in oob[0].message


def test_rf_assign_warns_in_a_project_without_solve_configs(api_client):
    make_project(api_client, "itu_concrete")
    from seam_studio.api.deps import get_store

    store = get_store()
    scene = store.load_scene(PID)
    scene.simulation_configs = []
    store.save_scene(PID, scene)
    resp = api_client.post(
        f"/api/projects/{PID}/rf/assign",
        json={"prim_ids": ["/floor"], "rf_material_id": "itu_floorboard"},
    )
    assert resp.status_code == 200, resp.text
    (warning,) = resp.json()["warnings"]
    assert "itu_floorboard" in warning and "28 GHz" in warning


def test_validator_flags_out_of_band_actor_material():
    library = load_default_library()
    scene = band_scene("itu_concrete", freqs=(150e9,))
    scene.actors = [Actor(id="car_1", kind="car", position=[5.0, 0.0, 0.0])]
    (oob,) = [i for i in validate_scene(scene, library).issues if i.code == "MATERIAL_OUT_OF_BAND"]
    assert "'metal'" in oob.message and "car_1" in oob.message


SCENE_XML = """<?xml version='1.0' encoding='utf-8'?>
<scene version="2.1.0">
  <bsdf type="itu-radio-material" id="mat-itu_floorboard">
    <string name="type" value="floorboard"/><rgb name="color" value="0.6 0.5 0.4"/>
  </bsdf>
  <bsdf type="itu-radio-material" id="mat-itu_concrete">
    <string name="type" value="concrete"/><rgb name="color" value="0.5 0.5 0.5"/>
  </bsdf>
  <shape type="ply" id="mesh-floor">
    <string name="filename" value="meshes/floor.ply"/><ref id="mat-itu_floorboard" name="bsdf"/>
  </shape>
  <shape type="ply" id="mesh-wall">
    <string name="filename" value="meshes/wall.ply"/><ref id="mat-itu_concrete" name="bsdf"/>
  </shape>
</scene>
"""


def test_import_warns_for_floorboard_at_the_28ghz_default(api_client):
    """The demo's run 1: 201 with warnings: [] before."""
    ply = trimesh.creation.box(extents=[1.0, 1.0, 1.0]).export(file_type="ply")
    resp = api_client.post(
        "/api/projects/import",
        files=[
            ("file", ("lab.xml", SCENE_XML.encode("utf-8"), "application/xml")),
            ("meshes", ("meshes/floor.ply", ply, "application/octet-stream")),
            ("meshes", ("meshes/wall.ply", ply, "application/octet-stream")),
        ],
        data={"project_id": "lab_fb", "name": "lab", "environment": "indoor"},
    )
    assert resp.status_code == 201, resp.text
    band = [w for w in resp.json()["warnings"] if "itu_floorboard" in w]
    assert len(band) == 1, resp.json()["warnings"]
    assert "50-450 GHz" in band[0] and "28 GHz" in band[0] and "floor" in band[0]
    # The binding is kept (no band-safe floor material exists to swap to).
    scene = api_client.get("/api/projects/lab_fb/scene").json()
    assert {p["name"]: p["rf"]["material_id"] for p in scene["prims"]}["floor"] == "itu_floorboard"
    # Concrete (1-100 GHz) is in band: no warning for the wall.
    assert not any("itu_concrete" in w for w in resp.json()["warnings"])


def test_import_warns_once_per_material_not_per_shape(api_client):
    """A floor split into tiles that share one floorboard material gives one
    warning listing the shapes, as validation and assignment do."""
    tiles = "".join(
        f'<shape type="ply" id="mesh-tile{i}"><string name="filename" '
        f'value="meshes/tile{i}.ply"/><ref id="mat-itu_floorboard" name="bsdf"/></shape>'
        for i in range(3)
    )
    xml = SCENE_XML.replace("</scene>", tiles + "\n</scene>")
    ply = trimesh.creation.box(extents=[1.0, 1.0, 1.0]).export(file_type="ply")
    meshes = [("meshes", (f"meshes/{n}.ply", ply, "application/octet-stream"))
              for n in ("floor", "wall", "tile0", "tile1", "tile2")]
    resp = api_client.post(
        "/api/projects/import",
        files=[("file", ("lab.xml", xml.encode("utf-8"), "application/xml")), *meshes],
        data={"project_id": "lab_tiles", "name": "lab", "environment": "indoor"},
    )
    assert resp.status_code == 201, resp.text
    band = [w for w in resp.json()["warnings"] if "itu_floorboard" in w]
    assert len(band) == 1, band
    for name in ("floor", "tile0", "tile1", "tile2"):
        assert f"/{name}" in band[0], band[0]


def test_rf_assign_warns_for_an_out_of_band_material(api_client):
    make_project(api_client, "itu_concrete")
    resp = api_client.post(
        f"/api/projects/{PID}/rf/assign",
        json={"prim_ids": ["/floor"], "rf_material_id": "itu_floorboard"},
    )
    assert resp.status_code == 200, resp.text
    (warning,) = resp.json()["warnings"]
    assert "itu_floorboard" in warning and "50-450 GHz" in warning and "28 GHz" in warning

    ok = api_client.post(
        f"/api/projects/{PID}/rf/assign",
        json={"prim_ids": ["/floor"], "rf_material_id": "itu_concrete"},
    )
    assert ok.json()["warnings"] == []

    batch = api_client.post(
        f"/api/projects/{PID}/rf/batch-assign",
        json={"assignments": [{"prim_ids": ["/floor"], "rf_material_id": "ground"}]},
    )
    (warning,) = batch.json()["warnings"]
    assert "'ground'" in warning and "1-10 GHz" in warning


def test_assign_does_not_warn_about_prims_it_did_not_change(api_client):
    """/floor already holds floorboard; an assignment that updates no prim
    (unknown id) must not report the untouched /floor."""
    make_project(api_client, "itu_floorboard")
    batch = api_client.post(
        f"/api/projects/{PID}/rf/batch-assign",
        json={"assignments": [{"prim_ids": ["/nope"], "rf_material_id": "itu_floorboard"}]},
    )
    assert batch.status_code == 200, batch.text
    assert batch.json()["updated_prim_ids"] == []
    assert not any("floorboard" in w for w in batch.json()["warnings"]), batch.json()
