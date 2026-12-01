"""Tests for mesh_tools + rf_compiler (RF projection compile, HANDOFF sec 10)."""

import json
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
import pytest
import trimesh

from seam_studio.schemas.materials import RFMaterialLibrary
from seam_studio.schemas.scene import MeshRef, Prim, RFBinding, Scene
from seam_studio.services import mesh_tools, project_store
from seam_studio.services.rf_compiler import COMPILER_VERSION, compile_project

from .conftest import requires_sionna

WALL_ID = "/buildings/b01/wall"
GLASS_ID = "/buildings/b01/glass"
UNASSIGNED_ID = "/buildings/b01/misc"


def _build_glb(project_dir: Path) -> None:
    """Two named boxes with baked world transforms, exported as GLB."""
    wall = trimesh.creation.box(extents=[4.0, 0.2, 3.0])
    wall.apply_translation([0.0, 0.0, 1.5])
    glass = trimesh.creation.box(extents=[1.0, 0.05, 1.0])
    glass.apply_translation([2.0, 1.0, 1.5])
    tm_scene = trimesh.Scene()
    tm_scene.add_geometry(wall, geom_name="wall_box", node_name="wall_box")
    tm_scene.add_geometry(glass, geom_name="glass_box", node_name="glass_box")
    visual = project_dir / "visual"
    visual.mkdir(parents=True, exist_ok=True)
    tm_scene.export(visual / "scene.glb")


def _build_scene() -> Scene:
    return Scene(
        scene_id="compiler_test",
        name="Compiler Test",
        prims=[
            Prim(
                id=WALL_ID,
                name="wall",
                mesh_ref=MeshRef(mesh_name="wall_box"),
                rf=RFBinding(
                    material_id="itu_concrete",
                    assignment_status="user_confirmed",
                    assignment_sources=["user"],
                ),
            ),
            Prim(
                id=GLASS_ID,
                name="glass",
                mesh_ref=MeshRef(mesh_name="glass_box"),
                rf=RFBinding(
                    material_id="itu_glass",
                    assignment_status="user_confirmed",
                    assignment_sources=["user"],
                ),
            ),
            Prim(id=UNASSIGNED_ID, name="misc", mesh_ref=MeshRef(mesh_name="wall_box")),
        ],
    )


@pytest.fixture()
def library() -> RFMaterialLibrary:
    return project_store.load_default_library()


@pytest.fixture()
def project(tmp_path: Path) -> Path:
    project_dir = tmp_path / "compiler_test.sionnatwin"
    _build_glb(project_dir)
    return project_dir


def test_compile_groups_and_meshes(project: Path, library: RFMaterialLibrary) -> None:
    result = compile_project(project, _build_scene(), library)

    assert result.ok is True
    assert result.errors == []
    assert [g.rf_material_id for g in result.material_groups] == [
        "itu_concrete",
        "itu_glass",
    ]

    concrete, glass = result.material_groups
    assert concrete.prim_ids == [WALL_ID]
    assert glass.prim_ids == [GLASS_ID]
    assert concrete.mesh_file == "rf/meshes/itu_concrete.ply"
    assert glass.mesh_file == "rf/meshes/itu_glass.ply"

    for group in result.material_groups:
        ply_path = project / group.mesh_file
        assert ply_path.is_file()
        mesh = trimesh.load_mesh(ply_path)
        assert len(mesh.faces) > 0
        assert group.face_count == len(mesh.faces)


def test_compile_world_coordinates(project: Path, library: RFMaterialLibrary) -> None:
    result = compile_project(project, _build_scene(), library)
    glass_mesh = trimesh.load_mesh(project / result.material_groups[1].mesh_file)
    # glass_box was translated to [2, 1, 1.5] before export (baked transform).
    assert np.allclose(glass_mesh.bounds.mean(axis=0), [2.0, 1.0, 1.5], atol=1e-5)


def test_generated_xml(project: Path, library: RFMaterialLibrary) -> None:
    result = compile_project(project, _build_scene(), library)
    assert result.scene_xml == "rf/generated_scene.xml"

    root = ET.parse(project / "rf" / "generated_scene.xml").getroot()
    assert root.tag == "scene"
    assert root.attrib["version"] == "2.1.0"

    bsdf_ids = [b.attrib["id"] for b in root.findall("bsdf")]
    assert bsdf_ids == ["mat-itu_concrete", "mat-itu_glass"]

    shapes = root.findall("shape")
    assert [s.attrib["id"] for s in shapes] == ["shape-itu_concrete", "shape-itu_glass"]
    filenames = [s.find("string").attrib["value"] for s in shapes]
    assert filenames == ["meshes/itu_concrete.ply", "meshes/itu_glass.ply"]
    for shape in shapes:
        ref = shape.find("ref")
        assert ref.attrib["name"] == "bsdf"
        assert ref.attrib["id"] == shape.attrib["id"].replace("shape-", "mat-")
        assert shape.find("boolean").attrib == {"name": "face_normals", "value": "true"}


def test_unassigned_prim_skipped(project: Path, library: RFMaterialLibrary) -> None:
    result = compile_project(project, _build_scene(), library)
    assert UNASSIGNED_ID in result.skipped_prim_ids
    assert any(UNASSIGNED_ID in w for w in result.warnings)
    for group in result.material_groups:
        assert UNASSIGNED_ID not in group.prim_ids


def test_manifest_and_mappings(project: Path, library: RFMaterialLibrary) -> None:
    result = compile_project(project, _build_scene(), library)
    assert result.manifest == "rf/compile_manifest.json"

    manifest = json.loads(
        (project / "rf" / "compile_manifest.json").read_text(encoding="utf-8")
    )
    assert manifest["scene_id"] == "compiler_test"
    assert [g["rf_material_id"] for g in manifest["groups"]] == [
        "itu_concrete",
        "itu_glass",
    ]
    for group in manifest["groups"]:
        # itu_* library materials are not "constant" model -> no custom params.
        assert group["custom_material"] is None
        assert group["face_count"] > 0
    # ITU-backed groups carry the library scattering/XPD for the backend's
    # solve-time overlay (the XML cannot represent them for ITU materials),
    # and since v0.1.17 the library slab thickness (#33).
    by_id = {g["rf_material_id"]: g for g in manifest["groups"]}
    assert by_id["itu_concrete"]["itu_solver_params"] == pytest.approx(
        {"scattering_coefficient": 0.20, "xpd_coefficient": 0.10, "thickness_m": 0.30}
    )
    assert by_id["itu_glass"]["itu_solver_params"] == pytest.approx(
        {"scattering_coefficient": 0.02, "xpd_coefficient": 0.05, "thickness_m": 0.012}
    )
    assert manifest["compiler_version"] == COMPILER_VERSION
    assert UNASSIGNED_ID in manifest["skipped_prim_ids"]

    object_map = json.loads(
        (project / "mapping" / "object_map.json").read_text(encoding="utf-8")
    )
    assert object_map[WALL_ID] == {
        "mesh_name": "wall_box",
        "rf_material_id": "itu_concrete",
        "group_mesh_file": "rf/meshes/itu_concrete.ply",
    }
    assert object_map[GLASS_ID]["rf_material_id"] == "itu_glass"

    face_group_map = json.loads(
        (project / "mapping" / "face_group_map.json").read_text(encoding="utf-8")
    )
    assert face_group_map[WALL_ID] is None
    assert face_group_map[GLASS_ID] is None

    for rel in result.generated_files:
        assert (project / rel).is_file()


def test_compile_is_deterministic(project: Path, library: RFMaterialLibrary) -> None:
    compile_project(project, _build_scene(), library)
    xml_first = (project / "rf" / "generated_scene.xml").read_bytes()
    manifest_first = (project / "rf" / "compile_manifest.json").read_bytes()

    compile_project(project, _build_scene(), library)
    assert (project / "rf" / "generated_scene.xml").read_bytes() == xml_first
    assert (project / "rf" / "compile_manifest.json").read_bytes() == manifest_first


def test_stale_group_meshes_removed(project: Path, library: RFMaterialLibrary) -> None:
    compile_project(project, _build_scene(), library)
    assert (project / "rf" / "meshes" / "itu_glass.ply").is_file()

    scene = _build_scene()
    scene.prims = [p for p in scene.prims if p.id != GLASS_ID]
    result = compile_project(project, scene, library)

    assert [g.rf_material_id for g in result.material_groups] == ["itu_concrete"]
    assert not (project / "rf" / "meshes" / "itu_glass.ply").exists()
    assert (project / "rf" / "meshes" / "itu_concrete.ply").is_file()


def test_missing_visual_asset_placeholder(
    tmp_path: Path, library: RFMaterialLibrary
) -> None:
    project_dir = tmp_path / "empty_project.sionnatwin"
    project_dir.mkdir()

    result = compile_project(project_dir, _build_scene(), library)

    assert result.ok is True
    assert result.material_groups == []
    assert any("visual/scene.glb" in w for w in result.warnings)
    # All three prims skipped: two lost their asset, one had no RF material.
    assert set(result.skipped_prim_ids) == {WALL_ID, GLASS_ID, UNASSIGNED_ID}

    root = ET.parse(project_dir / "rf" / "generated_scene.xml").getroot()
    assert root.findall("shape") == []
    manifest = json.loads(
        (project_dir / "rf" / "compile_manifest.json").read_text(encoding="utf-8")
    )
    assert manifest["groups"] == []


def test_face_group_placeholder_warning(project: Path, library: RFMaterialLibrary) -> None:
    scene = _build_scene()
    # "wall_box" is a flat leaf mesh with no "wall_south" region under it, so
    # the Mode-2 split is unresolvable and degrades to the whole mesh with the
    # spec-aligned NO_FACE_GROUP code (see tests/test_face_group_split.py for
    # the resolvable split).
    scene.prims[0].mesh_ref = MeshRef(mesh_name="wall_box", face_group="wall_south")
    result = compile_project(project, scene, library)

    assert result.ok is True
    assert any(w.startswith("NO_FACE_GROUP: ") and WALL_ID in w for w in result.warnings)
    face_group_map = json.loads(
        (project / "mapping" / "face_group_map.json").read_text(encoding="utf-8")
    )
    assert face_group_map[WALL_ID] == "wall_south"


def test_extract_prim_mesh_applies_node_transform(tmp_path: Path) -> None:
    box = trimesh.creation.box(extents=[1.0, 1.0, 1.0])
    offset = np.eye(4)
    offset[:3, 3] = [10.0, -5.0, 2.0]
    tm_scene = trimesh.Scene()
    tm_scene.add_geometry(
        box, geom_name="moved_box", node_name="moved_node", transform=offset
    )
    project_dir = tmp_path / "xform.sionnatwin"
    (project_dir / "visual").mkdir(parents=True)
    tm_scene.export(project_dir / "visual" / "scene.glb")

    loaded = mesh_tools.load_visual_scene(project_dir, "visual/scene.glb")
    assert loaded is not None

    # Resolution by geometry name; world transform from the instancing node.
    by_geometry = mesh_tools.extract_prim_mesh(loaded, MeshRef(mesh_name="moved_box"))
    assert by_geometry is not None
    assert np.allclose(by_geometry.bounds.mean(axis=0), [10.0, -5.0, 2.0], atol=1e-5)

    # Resolution by scene-graph node name.
    by_node = mesh_tools.extract_prim_mesh(loaded, MeshRef(mesh_name="moved_node"))
    assert by_node is not None
    assert np.allclose(by_node.bounds.mean(axis=0), [10.0, -5.0, 2.0], atol=1e-5)

    # The source geometry must stay untouched (transform applied to a copy).
    assert np.allclose(loaded.geometry["moved_box"].bounds.mean(axis=0), [0.0, 0.0, 0.0])

    assert mesh_tools.extract_prim_mesh(loaded, MeshRef(mesh_name="nope")) is None


def test_load_visual_scene_missing_file(tmp_path: Path) -> None:
    assert mesh_tools.load_visual_scene(tmp_path, "visual/scene.glb") is None


# ------------------------------------------------- per-prim override grouping


def _override_scene() -> Scene:
    """Two walls sharing one constant material but different thickness
    overrides, plus one ITU prim with a thickness override."""
    return Scene(
        scene_id="override_test",
        name="Override Test",
        prims=[
            Prim(
                id="/a/thin",
                name="thin",
                mesh_ref=MeshRef(mesh_name="wall_box"),
                rf=RFBinding(
                    material_id="asphalt_custom",
                    assignment_status="user_confirmed",
                    assignment_sources=["user"],
                    thickness_m=0.05,
                ),
            ),
            Prim(
                id="/a/thick",
                name="thick",
                mesh_ref=MeshRef(mesh_name="glass_box"),
                rf=RFBinding(
                    material_id="asphalt_custom",
                    assignment_status="user_confirmed",
                    assignment_sources=["user"],
                    thickness_m=0.30,
                ),
            ),
            Prim(
                id="/a/plain",
                name="plain",
                mesh_ref=MeshRef(mesh_name="wall_box"),
                rf=RFBinding(
                    material_id="asphalt_custom",
                    assignment_status="user_confirmed",
                    assignment_sources=["user"],
                ),
            ),
        ],
    )


def test_override_variants_split_groups(project: Path, library: RFMaterialLibrary) -> None:
    result = compile_project(project, _override_scene(), library)
    assert result.ok is True
    # plain + two thickness variants of the same material = 3 groups.
    assert len(result.material_groups) == 3
    by_prims = {tuple(g.prim_ids): g for g in result.material_groups}
    plain = by_prims[("/a/plain",)]
    thin = by_prims[("/a/thin",)]
    thick = by_prims[("/a/thick",)]
    assert plain.group_id is None and plain.overrides is None
    assert thin.group_id and thin.group_id.startswith("asphalt_custom__ovr_")
    assert thick.group_id and thick.group_id != thin.group_id
    assert thin.overrides == {"thickness_m": 0.05}
    assert thick.overrides == {"thickness_m": 0.30}
    # Every group exported its own mesh file named by its group id.
    assert thin.mesh_file == f"rf/meshes/{thin.group_id}.ply"
    assert (project / thin.mesh_file).is_file()

    # XML: variant bsdfs carry the EFFECTIVE thickness.
    root = ET.parse(project / "rf" / "generated_scene.xml").getroot()
    bsdfs = {b.attrib["id"]: b for b in root.findall("bsdf")}
    thin_bsdf = bsdfs[f"mat-{thin.group_id}"]
    assert thin_bsdf.attrib["type"] == "radio-material"
    thickness = {
        f.attrib["name"]: f.attrib["value"] for f in thin_bsdf.findall("float")
    }["thickness"]
    assert float(thickness) == pytest.approx(0.05)

    # Manifest: variant entries publish group_id + effective custom params.
    manifest = json.loads((project / "rf" / "compile_manifest.json").read_text())
    entries = {e["group_id"]: e for e in manifest["groups"]}
    assert entries[thin.group_id]["custom_material"]["thickness_m"] == pytest.approx(0.05)
    assert entries["asphalt_custom"]["overrides"] is None


def test_same_override_values_share_one_group(
    project: Path, library: RFMaterialLibrary
) -> None:
    scene = _override_scene()
    scene.prims[1].rf.thickness_m = 0.05  # now identical to /a/thin
    result = compile_project(project, scene, library)
    variant = [g for g in result.material_groups if g.overrides]
    assert len(variant) == 1
    assert sorted(variant[0].prim_ids) == ["/a/thick", "/a/thin"]


def test_itu_thickness_override_uses_itu_plugin(
    project: Path, library: RFMaterialLibrary
) -> None:
    scene = _build_scene()
    scene.prims[0].rf.thickness_m = 0.42  # itu_concrete wall
    result = compile_project(project, scene, library)
    wall = next(g for g in result.material_groups if g.prim_ids == [WALL_ID])
    assert wall.group_id and wall.group_id.startswith("itu_concrete__ovr_")
    root = ET.parse(project / "rf" / "generated_scene.xml").getroot()
    bsdf = next(b for b in root.findall("bsdf") if b.attrib["id"] == f"mat-{wall.group_id}")
    assert bsdf.attrib["type"] == "itu-radio-material"
    assert bsdf.find("string").attrib["value"] == "concrete"
    thickness = next(f for f in bsdf.findall("float") if f.attrib["name"] == "thickness")
    assert float(thickness.attrib["value"]) == pytest.approx(0.42)


def test_itu_scattering_override_warns_and_stays_plain(
    project: Path, library: RFMaterialLibrary
) -> None:
    scene = _build_scene()
    scene.prims[0].rf.scattering_coefficient = 0.7  # not representable for ITU
    result = compile_project(project, scene, library)
    wall = next(g for g in result.material_groups if WALL_ID in g.prim_ids)
    assert wall.group_id is None and wall.overrides is None
    assert any("not representable for ITU" in w for w in result.warnings)


def test_itu_solver_params_follow_library_edits(
    project: Path, library: RFMaterialLibrary
) -> None:
    """Editing an ITU material's scattering in the library must re-fingerprint
    AND land in the manifest (the solve-time overlay reads the manifest)."""
    from seam_studio.services.rf_compiler import rf_fingerprint

    scene = _build_scene()
    before = rf_fingerprint(scene, library)
    edited = next(m for m in library.materials if m.id == "itu_concrete")
    edited.scattering_coefficient = 0.55
    assert rf_fingerprint(scene, library) != before

    compile_project(project, scene, library)
    manifest = json.loads(
        (project / "rf" / "compile_manifest.json").read_text(encoding="utf-8")
    )
    concrete = next(
        g for g in manifest["groups"] if g["rf_material_id"] == "itu_concrete"
    )
    assert concrete["itu_solver_params"]["scattering_coefficient"] == 0.55


@requires_sionna
def test_itu_scattering_reaches_loaded_scene(
    project: Path, library: RFMaterialLibrary
) -> None:
    """Library scattering/XPD on ITU-backed materials must land on the LOADED
    Sionna materials: upstream defaults are 0 and the XML cannot carry them,
    so only the manifest overlay can (found via paper E2 - scattering=True
    produced zero material contrast on every ITU surface)."""
    from seam_studio.services.simulation_backends.sionna_backend import (
        SionnaBackend,
        _ensure_sionna_variant,
    )

    compile_project(project, _build_scene(), library)
    warnings: list[str] = []
    _ensure_sionna_variant(warnings)
    from sionna.rt import load_scene

    rt_scene = load_scene(str(project / "rf" / "generated_scene.xml"))

    def value(name: str, attr: str) -> float:
        mats = rt_scene.radio_materials
        mat = mats.get(name) or mats.get(f"mat-{name}")
        assert mat is not None, f"{name} missing from loaded scene"
        v = getattr(mat, attr)
        try:
            return float(v[0])
        except TypeError:
            return float(v)

    # The silent-drop this guards against: Sionna's own default is zero.
    assert value("itu_concrete", "scattering_coefficient") == 0.0
    # #33: the XML alone already carries the library slab thickness (Sionna's
    # default would be 0.1 m).
    assert value("itu_concrete", "thickness") == pytest.approx(0.30, rel=1e-6)
    assert value("itu_glass", "thickness") == pytest.approx(0.012, rel=1e-6)

    SionnaBackend._apply_custom_materials(project, rt_scene, warnings)

    lib = {m.id: m for m in library.materials}
    for mat_id in ("itu_concrete", "itu_glass"):
        assert value(mat_id, "scattering_coefficient") == pytest.approx(
            lib[mat_id].scattering_coefficient
        )
        assert value(mat_id, "xpd_coefficient") == pytest.approx(
            lib[mat_id].xpd_coefficient
        )
    assert not any("could not apply" in w for w in warnings), warnings


def test_itu_name_collision_warns(project: Path, library: RFMaterialLibrary) -> None:
    """Two referenced materials sharing one itu_name merge into one Sionna
    RadioMaterial, silently discarding one side's scattering/XPD — the compile
    must say so (DeepVerse finding: 'duplicate metal, set S=0.4' no-opped)."""
    dup = library.get("itu_concrete").model_copy(deep=True)
    dup.id = "itu_concrete_rough"
    dup.display_name = "Rough concrete clone"
    dup.scattering_coefficient = 0.4
    library.materials.append(dup)

    scene = _build_scene()
    scene.prims[1].rf.material_id = "itu_concrete_rough"  # glass prim -> clone
    result = compile_project(project, scene, library)
    assert result.ok
    hits = [w for w in result.warnings if "share itu_name='itu_concrete'" in w]
    assert hits, result.warnings
    assert "CONSTANT-model" in hits[0]

    # No false positive when every referenced itu_name is unique.
    clean = compile_project(project, _build_scene(), project_store.load_default_library())
    assert not any("share itu_name" in w for w in clean.warnings)


def test_on_demand_compile_keeps_compile_warnings(
    project: Path, library: RFMaterialLibrary
) -> None:
    """A solve that compiles a missing/stale projection must surface the
    compile's own warnings: the usual path is edit material -> Simulate, not an
    explicit /compile/sionna (DEV_HANDOFF since v0.1.4)."""
    from seam_studio.services.simulation_backends.sionna_backend import SionnaBackend

    dup = library.get("itu_concrete").model_copy(deep=True)
    dup.id = "itu_concrete_rough"
    library.materials.append(dup)
    scene = _build_scene()
    scene.prims[1].rf.material_id = "itu_concrete_rough"
    assert not (project / "rf" / "generated_scene.xml").exists()

    warnings: list[str] = []
    SionnaBackend()._ensure_projection(project, scene, library, warnings)
    collision = [i for i, w in enumerate(warnings) if "share itu_name='itu_concrete'" in w]
    on_demand = [i for i, w in enumerate(warnings) if "compiled on demand" in w]
    assert collision and on_demand, warnings
    assert collision[0] < on_demand[0]  # the compile's warnings, then the fixed line


def test_mesh_actor_yup_heuristic_warns(project: Path, library: RFMaterialLibrary) -> None:
    """An un-rotated Y-up glTF vehicle compiles lying on its side with no
    error (DeepVerse verification hit this silently). A mesh actor whose
    smallest bounding extent lies along Y — instead of Z, the height axis of
    any upright vehicle-class body — must draw a compile warning."""
    from seam_studio.schemas.scene import Actor, ActorShape

    # Car-shaped box in Y-up axes: 4.2 long (X), 1.5 tall (Y), 2.0 wide (Z).
    car = trimesh.creation.box(extents=[4.2, 1.5, 2.0])
    car.apply_translation([0.0, 0.75, 0.0])
    tm_scene = trimesh.Scene()
    tm_scene.add_geometry(car, geom_name="car_body", node_name="car_body")
    tm_scene.export(project / "visual" / "car.glb")

    scene = _build_scene()
    scene.actors.append(
        Actor(
            id="car_1",
            kind="car",
            shape=ActorShape(
                type="mesh",
                mesh_ref=MeshRef(mesh_name="car_body", asset_uri="visual/car.glb"),
            ),
            rf_material_id="metal",
            position=[5.0, 5.0, 0.0],
        )
    )
    result = compile_project(project, scene, library)
    assert result.ok
    hits = [w for w in result.warnings if "Y-up" in w and "car_1" in w]
    assert hits, result.warnings

    # A properly Z-up car (height smallest, along Z) stays quiet.
    zcar = trimesh.creation.box(extents=[4.2, 2.0, 1.5])
    zcar.apply_translation([0.0, 0.0, 0.75])
    tm_scene2 = trimesh.Scene()
    tm_scene2.add_geometry(zcar, geom_name="car_body", node_name="car_body")
    tm_scene2.export(project / "visual" / "car.glb")
    clean = compile_project(project, scene, library)
    assert not any("Y-up" in w for w in clean.warnings), clean.warnings


def test_mesh_actor_yup_heuristic_kind_gated(project: Path, library: RFMaterialLibrary) -> None:
    """The Y-up signature (smallest extent along Y) only holds for bodies
    wider than tall. A correctly Z-up pedestrian mesh (0.5 x 0.35 x 1.7) has
    its smallest extent along Y legitimately — kinds other than car/uav must
    never draw the warning (review finding: human/motorbike/sign false
    positives)."""
    from seam_studio.schemas.scene import Actor, ActorShape

    person = trimesh.creation.box(extents=[0.5, 0.35, 1.7])
    person.apply_translation([0.0, 0.0, 0.85])
    tm_scene = trimesh.Scene()
    tm_scene.add_geometry(person, geom_name="person", node_name="person")
    tm_scene.export(project / "visual" / "person.glb")

    scene = _build_scene()
    scene.actors.append(
        Actor(
            id="ped_1",
            kind="human",
            shape=ActorShape(
                type="mesh",
                mesh_ref=MeshRef(mesh_name="person", asset_uri="visual/person.glb"),
            ),
            rf_material_id="metal",
            position=[5.0, 5.0, 0.0],
        )
    )
    result = compile_project(project, scene, library)
    assert result.ok
    assert not any("Y-up" in w for w in result.warnings), result.warnings


def test_visual_asset_edit_marks_projection_stale(
    project: Path, library: RFMaterialLibrary
) -> None:
    """rf_fingerprint hashes bindings, not the GLB the meshes are extracted
    from — an out-of-band GLB rewrite (height-inversion scripts, external
    tools) previously kept serving the stale extracted PLYs (hit live during
    the HYRAY run). The manifest's visual_asset_stamp closes that hole."""
    from seam_studio.services.rf_compiler import projection_is_stale

    scene = _build_scene()
    result = compile_project(project, scene, library)
    assert result.ok
    assert projection_is_stale(project, scene, library) is False

    # Out-of-band rewrite: same bindings, different geometry bytes/mtime.
    glb = project / "visual" / "scene.glb"
    tall = trimesh.creation.box(extents=[4.0, 0.2, 9.0])
    tall.apply_translation([0.0, 0.0, 4.5])
    glass = trimesh.creation.box(extents=[1.0, 0.05, 1.0])
    glass.apply_translation([2.0, 1.0, 1.5])
    tm_scene = trimesh.Scene()
    tm_scene.add_geometry(tall, geom_name="wall_box", node_name="wall_box")
    tm_scene.add_geometry(glass, geom_name="glass_box", node_name="glass_box")
    tm_scene.export(glb)

    assert projection_is_stale(project, scene, library) is True
    # Recompiling clears the staleness again.
    assert compile_project(project, scene, library).ok
    assert projection_is_stale(project, scene, library) is False
