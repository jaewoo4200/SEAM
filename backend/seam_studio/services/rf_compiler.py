"""RF projection compiler: canonical scene -> Sionna RT / Mitsuba projection.

Implements HANDOFF.md section 10 in Mode 2 (group source geometry by RF
material). Outputs, all relative to the project folder:

    rf/meshes/<rf_material_id>.ply   world-space geometry per material group
    rf/generated_scene.xml           Mitsuba 3 XML (version 2.1.0)
    rf/compile_manifest.json         group/material data for backends
    mapping/object_map.json          prim id -> mesh/group mapping
    mapping/face_group_map.json      prim id -> face_group (or null)

Determinism contract: groups are sorted by material id and no timestamps are
emitted, so recompiling an unchanged project is byte-identical. Missing
assets or unextractable meshes degrade to skipped prims plus warnings - a
compile never crashes because the visual projection is incomplete.
"""

import hashlib
import json
import math
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Optional

import numpy as np
import trimesh

from seam_studio.schemas.common import SCHEMA_VERSION
from seam_studio.schemas.compile import CompileResult, MaterialGroup
from seam_studio.schemas.materials import RFMaterial, RFMaterialLibrary
from seam_studio.schemas.scene import Actor, Prim, Scene
from seam_studio.schemas.validation import ValidationReport
from seam_studio.services import mesh_tools

MESH_DIR_REL = "rf/meshes"
# Emitter revision stamped into the compile manifest: projection_is_stale
# recompiles a projection written by another revision once (the fingerprint
# covers bindings, not what the compiler writes for them). 2 (v0.1.17, #33):
# static ITU groups carry their library slab thickness.
COMPILER_VERSION = 2
SCENE_XML_REL = "rf/generated_scene.xml"
MANIFEST_REL = "rf/compile_manifest.json"
OBJECT_MAP_REL = "mapping/object_map.json"
FACE_GROUP_MAP_REL = "mapping/face_group_map.json"


def rf_fingerprint(scene: Scene, library: RFMaterialLibrary) -> str:
    """Content hash of everything that shapes the compiled RF projection.

    Covers mesh-prim material bindings (incl. per-prim overrides, face groups,
    and non-identity prim transforms — those are baked into the compiled
    meshes) and the RF parameters of every referenced material, plus actor
    material/shape. Cheap to compute (no mesh loading), so backends can detect
    a stale rf/generated_scene.xml before solving - editing a material in the
    UI otherwise never reaches Sionna, which reads the on-disk projection.

    Deliberately EXCLUDES device placement (devices are added at solve time,
    never baked into the XML) and actor pose (scenario/live flows move the
    cached Sionna actor objects per frame without recompiling; plain solves
    reposition actors from the manifest's baked_position at solve time).
    """
    import hashlib

    used: set[str] = set()
    prim_rows = []
    for prim in scene.prims:
        if prim.mesh_ref is None:
            continue
        if prim.rf.material_id:
            used.add(prim.rf.material_id)
        row = [
            prim.id,
            prim.mesh_ref.asset_uri,
            prim.mesh_ref.mesh_name,
            prim.mesh_ref.face_group or "",
            prim.rf.material_id or "",
            prim.rf.thickness_m,
            prim.rf.scattering_coefficient,
            prim.rf.xpd_coefficient,
        ]
        # Transforms are baked into the compiled meshes, so an edit must force
        # a recompile. Appended ONLY when non-identity so every existing
        # project's fingerprint stays byte-identical (no fleet-wide recompile).
        if not _is_identity_transform(prim.transform):
            t = prim.transform
            row.append(
                [list(t.translation), list(t.rotation_quat_xyzw), list(t.scale)]
            )
        prim_rows.append(row)
    actor_rows = []
    for actor in scene.actors:
        if actor.rf_material_id:
            used.add(actor.rf_material_id)
        actor_rows.append(
            [
                actor.id,
                actor.rf_material_id or "",
                actor.shape.type,
                list(actor.shape.size_m),
                actor.shape.mesh_ref.mesh_name if actor.shape.mesh_ref else "",
            ]
        )
    material_rows = []
    for mat in library.materials:
        if mat.id not in used:
            continue
        material_rows.append(
            [
                mat.id,
                mat.model,
                mat.itu_name or "",
                mat.relative_permittivity,
                mat.conductivity_s_per_m,
                mat.thickness_m,
                mat.scattering_coefficient,
                mat.xpd_coefficient,
                mat.transmissive,
            ]
        )
    payload = {
        "prims": sorted(json.dumps(r, default=str) for r in prim_rows),
        "actors": sorted(json.dumps(r, default=str) for r in actor_rows),
        "materials": sorted(json.dumps(r, default=str) for r in material_rows),
    }
    blob = json.dumps(payload, sort_keys=True)
    return "sha256:" + hashlib.sha256(blob.encode("utf-8")).hexdigest()


# Why a projection is stale (projection_stale_reason). The backend words its
# recompile warning from this; only STALE_COMPILER has its own wording, the
# others keep the v0.1.16 message.
STALE_MANIFEST = "manifest"  # missing / unreadable manifest
STALE_BINDINGS = "bindings"  # fingerprint missing or changed
STALE_COMPILER = "compiler"  # written by another compiler revision
STALE_VISUAL = "visual"  # visual asset files changed since the compile


def projection_stale_reason(
    project_dir: Path, scene: Scene, library: RFMaterialLibrary
) -> Optional[str]:
    """Why rf/generated_scene.xml no longer matches the scene's RF state
    (one of the STALE_* constants), or None when it is current.

    Compares the manifest's recorded fingerprint against the current scene;
    a missing/unreadable manifest (older compiles predate the field) counts
    as stale so one recompile upgrades it.
    """
    try:
        manifest = json.loads(
            (project_dir / MANIFEST_REL).read_text(encoding="utf-8")
        )
    except (OSError, ValueError):
        return STALE_MANIFEST
    recorded = manifest.get("rf_fingerprint")
    if not recorded or recorded != rf_fingerprint(scene, library):
        return STALE_BINDINGS
    # The fingerprint covers bindings, not the visual files the meshes are
    # extracted from — an out-of-band GLB rewrite must also read as stale.
    # Older manifests lack the stamp; treating that as stale upgrades them
    # with one recompile, same policy as a missing fingerprint. Checked
    # before the compiler stamp: STALE_COMPILER promises an unchanged scene.
    if manifest.get("visual_asset_stamp") != _visual_asset_stamp(project_dir, scene):
        return STALE_VISUAL
    # Written by another compiler revision (before v0.1.17: no stamp).
    if manifest.get("compiler_version") != COMPILER_VERSION:
        return STALE_COMPILER
    return None


def projection_is_stale(
    project_dir: Path, scene: Scene, library: RFMaterialLibrary
) -> bool:
    """True when rf/generated_scene.xml no longer matches the scene's RF
    state (see projection_stale_reason)."""
    return projection_stale_reason(project_dir, scene, library) is not None


def compile_project(
    project_dir: Path, scene: Scene, library: RFMaterialLibrary
) -> CompileResult:
    warnings: list[str] = []

    validation = _run_validation(scene, library, project_dir, warnings)
    if validation is not None and not validation.ok:
        # Routed-receiver pose codes describe the authored scene (PUT /scene
        # refuses them); solves compile from their own moved copy of it.
        from seam_studio.services.device_routes import ROUTE_POSE_CODES

        errors = [
            f"{issue.code}: {issue.message}"
            for issue in validation.issues
            if issue.severity == "error" and issue.code not in ROUTE_POSE_CODES
        ]
        if errors:
            return CompileResult(ok=False, errors=errors, validation=validation)

    candidates, skipped = _collect_candidates(scene, library, warnings)
    _warn_itu_name_collisions(candidates, scene, library, warnings)
    grouped = _extract_grouped_meshes(project_dir, candidates, library, skipped, warnings)

    generated: list[str] = []
    material_groups = _export_group_meshes(project_dir, grouped, generated)
    # Actors are compiled as individual shapes (never merged into a material
    # group) so the backend can move each one per frame and re-solve.
    actor_exports = _export_actor_meshes(project_dir, scene, library, warnings, generated)
    _write_bytes(
        project_dir / SCENE_XML_REL,
        _mitsuba_xml(material_groups, actor_exports, library),
    )
    generated.append(SCENE_XML_REL)

    manifest = _manifest(scene, library, material_groups, actor_exports, skipped, warnings)
    # Stamped at the call site so _manifest stays filesystem-free.
    manifest["visual_asset_stamp"] = _visual_asset_stamp(project_dir, scene)
    _write_json(project_dir / MANIFEST_REL, manifest)
    generated.append(MANIFEST_REL)

    object_map, face_group_map = _mappings(scene, material_groups)
    _write_json(project_dir / OBJECT_MAP_REL, object_map)
    generated.append(OBJECT_MAP_REL)
    _write_json(project_dir / FACE_GROUP_MAP_REL, face_group_map)
    generated.append(FACE_GROUP_MAP_REL)

    return CompileResult(
        ok=True,
        backend_format="mitsuba_xml",
        scene_xml=SCENE_XML_REL,
        manifest=MANIFEST_REL,
        mesh_dir=MESH_DIR_REL,
        material_groups=material_groups,
        generated_files=generated,
        skipped_prim_ids=skipped,
        validation=validation,
        warnings=warnings,
    )


# --------------------------------------------------------------- validation


def _run_validation(
    scene: Scene,
    library: RFMaterialLibrary,
    project_dir: Path,
    warnings: list[str],
) -> Optional[ValidationReport]:
    # Lazy import: the validator is a sibling module that may not be present
    # in a partial checkout; compiling without it degrades to a warning.
    try:
        from seam_studio.services.scene_validator import validate_scene
    except ImportError:
        warnings.append("scene_validator unavailable; compiled without validation")
        return None
    return validate_scene(scene, library, project_dir)


# ----------------------------------------------------------- prim selection


def _collect_candidates(
    scene: Scene, library: RFMaterialLibrary, warnings: list[str]
) -> tuple[list[Prim], list[str]]:
    """Mesh prims that carry both an RF material and a resolvable mesh_ref."""
    candidates: list[Prim] = []
    skipped: list[str] = []
    for prim in scene.prims:
        if prim.type != "mesh_primitive":
            continue
        if prim.rf.material_id is None:
            skipped.append(prim.id)
            warnings.append(f"prim {prim.id} has no RF material assigned; skipped")
            continue
        if prim.mesh_ref is None:
            skipped.append(prim.id)
            warnings.append(f"prim {prim.id} has no mesh_ref; skipped")
            continue
        if library.get(prim.rf.material_id) is None:
            skipped.append(prim.id)
            warnings.append(
                f"prim {prim.id} references unknown RF material "
                f"{prim.rf.material_id!r}; skipped"
            )
            continue
        candidates.append(prim)
    return candidates, skipped


def _warn_itu_name_collisions(
    candidates, scene: Scene, library: RFMaterialLibrary, warnings: list[str]
) -> None:
    """Warn when 2+ REFERENCED library materials share one itu_name.

    ITU-backed materials emit their Sionna built-in name as the bsdf id
    ("mat-<itu_name>"), so same-itu_name materials merge into ONE
    RadioMaterial in the loaded scene — their per-material scattering/XPD
    (manifest itu_solver_params) cannot be told apart and only one value
    survives. Found via DeepVerse verification: a "duplicate metal, set
    S=0.4" workflow silently no-opped.
    """
    used_ids = {
        p.rf.material_id
        for p in candidates
        if p.rf.material_id is not None
    }
    used_ids.update(a.rf_material_id for a in scene.actors if a.rf_material_id)
    static_ids = _plain_static_material_ids(candidates)
    by_itu: dict[str, list[str]] = {}
    for mat_id in sorted(used_ids):
        material = library.get(mat_id)
        if (
            material is not None
            and material.model == "itu_frequency_dependent"
            and material.itu_name
        ):
            by_itu.setdefault(material.itu_name, []).append(mat_id)
    for itu_name, ids in sorted(by_itu.items()):
        if len(ids) > 1:
            warnings.append(
                f"materials {', '.join(ids)} share itu_name={itu_name!r} — "
                "they merge into ONE Sionna RadioMaterial, so per-material "
                "scattering/XPD overrides cannot be distinguished (only one "
                "value survives). To vary scattering, edit the original "
                "material or duplicate it as a CONSTANT-model material instead"
                + _shared_thickness_note(
                    [i for i in ids if i in static_ids], library
                )
            )


def _plain_static_material_ids(candidates) -> set[str]:
    """Material ids of the static prims that land in a plain (shared-bsdf)
    group: an ITU prim forms its own variant group only through a thickness
    override (_override_plan), and actors always get their own bsdf."""
    return {
        p.rf.material_id
        for p in candidates
        if p.rf.material_id is not None and p.rf.thickness_m is None
    }


def _shared_thickness_note(ids: list[str], library: RFMaterialLibrary) -> str:
    """#33: the slab thickness of materials sharing one ITU built-in also
    collapses. ``ids`` are the plain static groups on that built-in, in group
    order; the shared bsdf is written for the first one and the backend keeps
    its thickness, so the XML and the solver agree; say which one when they
    differ. Actor-only materials are left out (each actor has its own bsdf)."""
    values = {mat_id: library.get(mat_id).thickness_m for mat_id in ids}
    if len(set(values.values())) < 2:
        return ""
    listed = ", ".join(
        f"{mat_id}: {'none' if v is None else f'{v:g} m'}" for mat_id, v in values.items()
    )
    return (
        f". Their slab thickness differs too ({listed}); surfaces without a "
        f"per-prim thickness override all solve with the first one's ({ids[0]}; "
        "none = Sionna's 0.1 m default)"
    )


def _override_plan(
    prim: Prim, material: Optional[RFMaterial], warnings: list[str]
) -> tuple[str, dict[str, float]]:
    """Resolve a prim's grouping key and its honored per-prim RF overrides.

    Constant-model materials honor thickness/scattering/XPD overrides via a
    dedicated radio-material bsdf. ITU-backed materials can only honor
    thickness (the itu-radio-material plugin's sole tunable — same path the
    actor export uses); scattering/XPD overrides on ITU materials are ignored
    with a warning. Prims with identical honored overrides share one variant
    group, so output stays deterministic.
    """
    rf = prim.rf
    requested: dict[str, float] = {}
    if rf.thickness_m is not None:
        requested["thickness_m"] = float(rf.thickness_m)
    if rf.scattering_coefficient is not None:
        requested["scattering_coefficient"] = float(rf.scattering_coefficient)
    if rf.xpd_coefficient is not None:
        requested["xpd_coefficient"] = float(rf.xpd_coefficient)
    if not requested:
        return rf.material_id, {}

    is_itu = bool(material and material.model == "itu_frequency_dependent" and material.itu_name)
    honored = dict(requested)
    if is_itu:
        dropped = [k for k in ("scattering_coefficient", "xpd_coefficient") if k in honored]
        for k in dropped:
            honored.pop(k)
        if dropped:
            warnings.append(
                f"prim {prim.id}: {', '.join(dropped)} override(s) are not "
                f"representable for ITU material {rf.material_id!r} "
                "(Sionna built-in tables); ignored"
            )
        if not honored:
            return rf.material_id, {}

    digest = hashlib.sha256(
        json.dumps(honored, sort_keys=True).encode("utf-8")
    ).hexdigest()[:8]
    return f"{rf.material_id}__ovr_{digest}", honored


def _is_identity_transform(t) -> bool:
    """True when a Prim.transform is the identity (the universal convention:
    world coordinates are baked into the GLB vertex data)."""
    eps = 1e-12
    return (
        all(abs(v) < eps for v in t.translation)
        and all(abs(v) < eps for v in t.rotation_quat_xyzw[:3])
        and abs(t.rotation_quat_xyzw[3] - 1.0) < eps
        and all(abs(v - 1.0) < eps for v in t.scale)
    )


def _transform_matrix(t) -> Optional["object"]:
    """4x4 world matrix for a non-identity Prim.transform, else None.

    Schema stores the quaternion as xyzw; trimesh's quaternion_matrix expects
    wxyz — reorder explicitly.
    """
    if _is_identity_transform(t):
        return None

    x, y, z, w = (float(v) for v in t.rotation_quat_xyzw)
    m = trimesh.transformations.quaternion_matrix([w, x, y, z])
    m[:3, :3] = m[:3, :3] @ np.diag([float(v) for v in t.scale])
    m[:3, 3] = [float(v) for v in t.translation]
    return m


def _extract_grouped_meshes(
    project_dir: Path,
    candidates: list[Prim],
    library: RFMaterialLibrary,
    skipped: list[str],
    warnings: list[str],
) -> dict[str, dict]:
    """Group extracted world-space meshes by RF material id (Mode 2).

    Prims with honored per-prim overrides form separate variant groups (see
    _override_plan); the returned buckets carry the material id and override
    dict alongside the (prim, mesh) pairs.
    """
    asset_scenes: dict[str, Optional[trimesh.Scene]] = {}
    for uri in sorted({prim.mesh_ref.asset_uri for prim in candidates}):
        tm_scene = mesh_tools.load_visual_scene(project_dir, uri)
        if tm_scene is None:
            warnings.append(
                f"visual asset missing: {uri}; RF projection compiled as a "
                "structured placeholder without its geometry"
            )
        asset_scenes[uri] = tm_scene

    grouped: dict[str, dict] = {}
    for prim in candidates:
        tm_scene = asset_scenes[prim.mesh_ref.asset_uri]
        if tm_scene is None:
            skipped.append(prim.id)
            continue
        mesh: Optional[trimesh.Trimesh] = None
        if prim.mesh_ref.face_group is not None:
            # Mode 2 intra-mesh split: prefer the named sub-mesh (child region).
            mesh = mesh_tools.extract_face_group_mesh(tm_scene, prim.mesh_ref)
            if mesh is None:
                # Fallback: use the whole named mesh and flag the unresolved
                # group with the spec-aligned NO_FACE_GROUP code.
                warnings.append(
                    f"NO_FACE_GROUP: face_group {prim.mesh_ref.face_group!r} not "
                    f"found under mesh {prim.mesh_ref.mesh_name!r} for prim "
                    f"{prim.id}; using whole mesh"
                )
        if mesh is None:
            mesh = mesh_tools.extract_prim_mesh(tm_scene, prim.mesh_ref)
        if mesh is None:
            skipped.append(prim.id)
            warnings.append(
                f"mesh {prim.mesh_ref.mesh_name!r} for prim {prim.id} not found "
                f"in {prim.mesh_ref.asset_uri}; skipped"
            )
            continue
        # Bake the prim's authored transform into the RF geometry. Identity is
        # the universal convention (world coords live in the GLB vertices),
        # but a scene written via the API may move a prim — the viewer applies
        # the same TRS, so the compiled projection must too. extract_* returns
        # fresh meshes, so applying in place is safe.
        matrix = _transform_matrix(prim.transform)
        if matrix is not None:
            mesh.apply_transform(matrix)
        group_id, overrides = _override_plan(
            prim, library.get(prim.rf.material_id), warnings
        )
        bucket = grouped.setdefault(
            group_id,
            {"material_id": prim.rf.material_id, "overrides": overrides, "items": []},
        )
        bucket["items"].append((prim, mesh))
    return grouped


# --------------------------------------------------------------- mesh export


def _export_group_meshes(
    project_dir: Path,
    grouped: dict[str, dict],
    generated: list[str],
) -> list[MaterialGroup]:
    mesh_dir = project_dir / MESH_DIR_REL
    mesh_dir.mkdir(parents=True, exist_ok=True)

    material_groups: list[MaterialGroup] = []
    current_files: set[str] = set()
    for group_id in sorted(grouped):
        bucket = grouped[group_id]
        prim_meshes = bucket["items"]
        combined = mesh_tools.concatenate_meshes([mesh for _, mesh in prim_meshes])
        # RF meshes are pure geometry: drop visual attributes (vertex colors
        # trigger Mitsuba loader warnings and bloat the PLY).
        combined.visual = trimesh.visual.ColorVisuals(mesh=combined)
        filename = f"{group_id}.ply"
        rel = f"{MESH_DIR_REL}/{filename}"
        (mesh_dir / filename).write_bytes(combined.export(file_type="ply"))
        current_files.add(filename)
        generated.append(rel)
        material_groups.append(
            MaterialGroup(
                rf_material_id=bucket["material_id"],
                # Plain groups keep group_id == material id (None marker);
                # override variants carry their derived id + honored values.
                group_id=None if group_id == bucket["material_id"] else group_id,
                overrides=bucket["overrides"] or None,
                prim_ids=sorted(prim.id for prim, _ in prim_meshes),
                mesh_file=rel,
                face_count=int(len(combined.faces)),
            )
        )

    # Remove meshes from previous compiles that no longer map to a group.
    # Actor meshes (actor_*.ply) are handled by _export_actor_meshes and must
    # not be pruned here.
    for stale in sorted(mesh_dir.glob("*.ply")):
        if stale.name.startswith("actor_"):
            continue
        if stale.name not in current_files:
            stale.unlink()
    return material_groups


# --------------------------------------------------------------- actor export


class ActorExport:
    """One compiled actor: its own mesh, shape id, and material binding.

    Kept out of the material groups so the shape stays individually
    addressable (position/orientation settable per frame) in Sionna RT.
    """

    __slots__ = ("actor_id", "mesh_file", "rf_material_id")

    def __init__(self, actor_id: str, mesh_file: str, rf_material_id: str):
        self.actor_id = actor_id
        self.mesh_file = mesh_file
        self.rf_material_id = rf_material_id


def _actor_box_mesh(actor: Actor) -> trimesh.Trimesh:
    """Box actor baked at its authored pose: a box of ``size_m`` whose base
    sits at ``actor.position`` (position is the ground-contact base center, so
    the mesh centroid is lifted by height/2), rotated by the actor's yaw."""
    length, width, height = (float(v) for v in actor.shape.size_m)
    mesh = trimesh.creation.box(extents=[length, width, height])
    # orientation_deg convention is [yaw, pitch, roll] (matches Device).
    yaw_rad = math.radians(float(actor.orientation_deg[0]))
    if yaw_rad:
        rot = trimesh.transformations.rotation_matrix(yaw_rad, [0.0, 0.0, 1.0])
        mesh.apply_transform(rot)
    px, py, pz = (float(v) for v in actor.position)
    # position is the base-center: lift the origin-centered box by height/2.
    mesh.apply_translation([px, py, pz + height / 2.0])
    return mesh


def _actor_mesh(
    project_dir: Path, actor: Actor, warnings: list[str]
) -> Optional[trimesh.Trimesh]:
    """Build an actor's world-space RF mesh: a primitive box, or a named mesh
    extracted from the visual asset (same machinery as prims)."""
    if actor.shape.type == "mesh" and actor.shape.mesh_ref is not None:
        tm_scene = mesh_tools.load_visual_scene(
            project_dir, actor.shape.mesh_ref.asset_uri
        )
        if tm_scene is None:
            warnings.append(
                f"actor {actor.id} visual asset "
                f"{actor.shape.mesh_ref.asset_uri!r} missing; skipped"
            )
            return None
        mesh = mesh_tools.extract_prim_mesh(tm_scene, actor.shape.mesh_ref)
        if mesh is None:
            warnings.append(
                f"actor {actor.id} mesh {actor.shape.mesh_ref.mesh_name!r} not "
                f"found in {actor.shape.mesh_ref.asset_uri}; skipped"
            )
            return None
        # Y-up trap: standard glTF assets are Y-up, but actor meshes must be
        # Z-up world-baked — an un-rotated car compiles lying on its side with
        # no error anywhere downstream. The smallest-extent-along-Y signature
        # only holds for bodies that are wider than tall (cars, UAVs); a
        # correctly Z-up pedestrian or sign panel has its smallest extent
        # along Y legitimately, so the check is gated by actor kind. Boxy
        # vehicles whose width/height ratio is under the 1.2 margin (vans,
        # buses) slip through — a warning miss, never a false alarm.
        ext = [float(v) for v in mesh.extents]
        if (
            actor.kind in ("car", "uav")
            and ext[1] < ext[0]
            and ext[1] < ext[2]
            and ext[2] >= 1.2 * ext[1]
        ):
            warnings.append(
                f"actor {actor.id} mesh extents are smallest along Y "
                f"({ext[0]:.2f} x {ext[1]:.2f} x {ext[2]:.2f} m) — this looks "
                "like an un-rotated Y-up glTF asset. Actor meshes must be "
                "Z-up (world-baked); a Y-up vehicle compiles silently lying "
                "on its side"
            )
        return mesh
    return _actor_box_mesh(actor)


def _export_actor_meshes(
    project_dir: Path,
    scene: Scene,
    library: RFMaterialLibrary,
    warnings: list[str],
    generated: list[str],
) -> list[ActorExport]:
    """Export each actor as its own PLY + return the shape bindings.

    Deterministic: actors are processed sorted by id. Actors with an unknown
    RF material are skipped with a warning (the validator also flags this as an
    UNKNOWN_RF_MATERIAL error, so a validated compile never reaches here)."""
    mesh_dir = project_dir / MESH_DIR_REL
    exports: list[ActorExport] = []
    current_files: set[str] = set()
    for actor in sorted(scene.actors, key=lambda a: a.id):
        mat_id = actor.rf_material_id
        if mat_id is None or library.get(mat_id) is None:
            warnings.append(
                f"actor {actor.id} references unknown RF material {mat_id!r}; skipped"
            )
            continue
        mesh = _actor_mesh(project_dir, actor, warnings)
        if mesh is None:
            continue
        mesh_dir.mkdir(parents=True, exist_ok=True)
        # Pure geometry (drop visual attributes) like the group meshes.
        mesh.visual = trimesh.visual.ColorVisuals(mesh=mesh)
        filename = f"actor_{actor.id}.ply"
        rel = f"{MESH_DIR_REL}/{filename}"
        (mesh_dir / filename).write_bytes(mesh.export(file_type="ply"))
        current_files.add(filename)
        generated.append(rel)
        exports.append(ActorExport(actor.id, rel, mat_id))

    # Prune stale actor meshes from previous compiles.
    for stale in sorted(mesh_dir.glob("actor_*.ply")):
        if stale.name not in current_files:
            stale.unlink()
    return exports


# --------------------------------------------------------------- XML output


def _hex_to_rgb01(hex_color: str) -> str:
    values = (int(hex_color[i : i + 2], 16) / 255.0 for i in (1, 3, 5))
    return " ".join(f"{v:.6f}" for v in values)


def _bsdf_id(material: Optional[RFMaterial], material_id: str) -> str:
    # Sionna RT resolves RadioMaterials from the bsdf id with "mat-" stripped,
    # so ITU-backed materials must emit their Sionna built-in name (library id
    # "ground" -> "mat-itu_medium_dry_ground"). Constant/custom materials keep
    # their library id; backends attach their parameters from the manifest.
    if (
        material is not None
        and material.model == "itu_frequency_dependent"
        and material.itu_name
    ):
        return f"mat-{material.itu_name}"
    return f"mat-{material_id}"


def _emit_bsdf(root: ET.Element, bsdf_id: str, material: Optional[RFMaterial]) -> None:
    """One bsdf element per distinct id.

    ITU-backed materials: Sionna RT's loader converts every bsdf whose id
    matches (mat-)itu_* into a built-in ITU RadioMaterial, keeping its
    ``<string name="type">``, ``<float name="thickness">`` and color child
    (sionna/rt/scene_utils.py process_xml). A material with a library slab
    thickness (#33; without it every static ITU surface solved as Sionna's
    0.1 m default slab) is written as an ``itu-radio-material`` bsdf with
    that type, thickness and color, the form the actor and override-variant
    bsdfs already use: Sionna loads it exactly like the diffuse form, and the
    still-render path (scene_render) rewrites it to a plain diffuse, whereas
    a thickness float inside a plain ``diffuse`` bsdf makes Mitsuba refuse
    the scene (unreferenced property). A null thickness keeps the v0.1.16
    plain diffuse bsdf (Sionna's default slab); its reflectance is the
    preview color, visual-only. Library scattering/XPD travel via the
    manifest's itu_solver_params — the backend applies them onto the loaded
    materials at solve time (and re-applies the thickness).

    Everything else must be a "radio-material" plugin carrying its constant
    parameters directly - Sionna 1.x load_scene REJECTS shapes whose bsdf is
    not a radio material, so a diffuse bsdf for asphalt_custom would make the
    whole scene unloadable.
    """
    if (
        material is not None
        and material.model == "itu_frequency_dependent"
        and material.itu_name
    ):
        color = _hex_to_rgb01(material.preview_color)
        if material.thickness_m is None:
            bsdf = ET.SubElement(root, "bsdf", {"type": "diffuse", "id": bsdf_id})
            ET.SubElement(bsdf, "rgb", {"name": "reflectance", "value": color})
            return
        bsdf = ET.SubElement(root, "bsdf", {"type": "itu-radio-material", "id": bsdf_id})
        itu_class = material.itu_name.removeprefix("itu_")
        ET.SubElement(bsdf, "string", {"name": "type", "value": itu_class})
        ET.SubElement(
            bsdf, "float", {"name": "thickness", "value": f"{material.thickness_m:g}"}
        )
        ET.SubElement(bsdf, "rgb", {"name": "color", "value": color})
        return

    bsdf = ET.SubElement(root, "bsdf", {"type": "radio-material", "id": bsdf_id})
    props: list[tuple[str, Optional[float]]] = [
        ("relative_permittivity", material.relative_permittivity if material else None),
        ("conductivity", material.conductivity_s_per_m if material else None),
        ("scattering_coefficient", material.scattering_coefficient if material else None),
        ("xpd_coefficient", material.xpd_coefficient if material else None),
        ("thickness", material.thickness_m if material else None),
    ]
    for name, value in props:
        if value is not None:
            ET.SubElement(bsdf, "float", {"name": name, "value": f"{value:g}"})


def _emit_actor_bsdf(
    root: ET.Element, actor: "ActorExport", material: Optional[RFMaterial]
) -> str:
    """A UNIQUE bsdf per actor ("mat-actor-<id>").

    Sionna merges every shape sharing one bsdf into a single immovable
    "merged-shapes" object, so an actor must never share a bsdf with static
    geometry. ITU-backed materials use the "itu-radio-material" plugin (keeps
    the frequency-dependent ITU tables; the outdoor FTC scenes use the same
    plugin); constant materials embed their parameters via "radio-material".
    """
    bsdf_id = f"mat-actor-{actor.actor_id}"
    if (
        material is not None
        and material.model == "itu_frequency_dependent"
        and material.itu_name
    ):
        bsdf = ET.SubElement(root, "bsdf", {"type": "itu-radio-material", "id": bsdf_id})
        itu_class = material.itu_name.removeprefix("itu_")
        ET.SubElement(bsdf, "string", {"name": "type", "value": itu_class})
        if material.thickness_m:
            ET.SubElement(
                bsdf, "float", {"name": "thickness", "value": f"{material.thickness_m:g}"}
            )
        ET.SubElement(
            bsdf, "rgb", {"name": "color", "value": _hex_to_rgb01(material.preview_color)}
        )
        return bsdf_id
    bsdf = ET.SubElement(root, "bsdf", {"type": "radio-material", "id": bsdf_id})
    props: list[tuple[str, Optional[float]]] = [
        ("relative_permittivity", material.relative_permittivity if material else None),
        ("conductivity", material.conductivity_s_per_m if material else None),
        ("scattering_coefficient", material.scattering_coefficient if material else None),
        ("xpd_coefficient", material.xpd_coefficient if material else None),
        ("thickness", material.thickness_m if material else None),
    ]
    for name, value in props:
        if value is not None:
            ET.SubElement(bsdf, "float", {"name": name, "value": f"{value:g}"})
    return bsdf_id


def _mitsuba_xml(
    material_groups: list[MaterialGroup],
    actor_exports: list["ActorExport"],
    library: RFMaterialLibrary,
) -> bytes:
    """Mitsuba 3 scene XML for Sionna RT.

    Static-group bsdfs are deduplicated by id (two library materials mapping
    to the same ITU built-in share one bsdf). Each ACTOR gets its own unique
    bsdf so it can never be merged with static geometry and stays movable.
    """
    root = ET.Element("scene", {"version": "2.1.0"})
    emitted: set[str] = set()

    def emit_bsdf_for(material_id: str) -> None:
        material = library.get(material_id)
        bsdf_id = _bsdf_id(material, material_id)
        if bsdf_id in emitted:
            return
        emitted.add(bsdf_id)
        _emit_bsdf(root, bsdf_id, material)

    def emit_variant_bsdf(group: MaterialGroup) -> str:
        """A unique bsdf per override variant carrying the EFFECTIVE params.

        Constant-model variants embed library values with the prim overrides
        applied on top (radio-material plugin). ITU-backed variants use the
        itu-radio-material plugin with the thickness override — the same path
        the actor export uses, so Sionna keeps its frequency-dependent tables.
        """
        material = library.get(group.rf_material_id)
        bsdf_id = f"mat-{group.group_id}"
        if bsdf_id in emitted:
            return bsdf_id
        emitted.add(bsdf_id)
        ovr = group.overrides or {}
        if (
            material is not None
            and material.model == "itu_frequency_dependent"
            and material.itu_name
        ):
            bsdf = ET.SubElement(
                root, "bsdf", {"type": "itu-radio-material", "id": bsdf_id}
            )
            itu_class = material.itu_name.removeprefix("itu_")
            ET.SubElement(bsdf, "string", {"name": "type", "value": itu_class})
            thickness = ovr.get("thickness_m", material.thickness_m)
            if thickness:
                ET.SubElement(
                    bsdf, "float", {"name": "thickness", "value": f"{thickness:g}"}
                )
            ET.SubElement(
                bsdf,
                "rgb",
                {"name": "color", "value": _hex_to_rgb01(material.preview_color)},
            )
            return bsdf_id
        bsdf = ET.SubElement(root, "bsdf", {"type": "radio-material", "id": bsdf_id})
        props: list[tuple[str, Optional[float]]] = [
            (
                "relative_permittivity",
                material.relative_permittivity if material else None,
            ),
            ("conductivity", material.conductivity_s_per_m if material else None),
            (
                "scattering_coefficient",
                ovr.get(
                    "scattering_coefficient",
                    material.scattering_coefficient if material else None,
                ),
            ),
            (
                "xpd_coefficient",
                ovr.get(
                    "xpd_coefficient", material.xpd_coefficient if material else None
                ),
            ),
            ("thickness", ovr.get("thickness_m", material.thickness_m if material else None)),
        ]
        for name, value in props:
            if value is not None:
                ET.SubElement(bsdf, "float", {"name": name, "value": f"{value:g}"})
        return bsdf_id

    group_bsdf_ids: dict[str, str] = {}
    for group in material_groups:
        gid = group.group_id or group.rf_material_id
        if group.overrides:
            group_bsdf_ids[gid] = emit_variant_bsdf(group)
        else:
            emit_bsdf_for(group.rf_material_id)
            group_bsdf_ids[gid] = _bsdf_id(
                library.get(group.rf_material_id), group.rf_material_id
            )
    actor_bsdf_ids: dict[str, str] = {}
    for actor in actor_exports:
        actor_bsdf_ids[actor.actor_id] = _emit_actor_bsdf(
            root, actor, library.get(actor.rf_material_id)
        )

    for group in material_groups:
        gid = group.group_id or group.rf_material_id
        shape = ET.SubElement(root, "shape", {"type": "ply", "id": f"shape-{gid}"})
        ET.SubElement(
            shape,
            "string",
            {"name": "filename", "value": f"meshes/{gid}.ply"},
        )
        ET.SubElement(shape, "ref", {"id": group_bsdf_ids[gid], "name": "bsdf"})
        ET.SubElement(shape, "boolean", {"name": "face_normals", "value": "true"})

    for actor in actor_exports:
        shape = ET.SubElement(
            root, "shape", {"type": "ply", "id": f"shape-actor-{actor.actor_id}"}
        )
        # mesh_file is "rf/meshes/actor_<id>.ply"; XML filenames are relative
        # to the XML (which lives in rf/), so strip the leading "rf/".
        filename = actor.mesh_file
        if filename.startswith("rf/"):
            filename = filename[len("rf/"):]
        ET.SubElement(shape, "string", {"name": "filename", "value": filename})
        ET.SubElement(
            shape, "ref", {"id": actor_bsdf_ids[actor.actor_id], "name": "bsdf"}
        )
        ET.SubElement(shape, "boolean", {"name": "face_normals", "value": "true"})
    ET.indent(root, space="    ")
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


# ---------------------------------------------------------- manifest / maps


def _custom_material(
    material: Optional[RFMaterial], overrides: Optional[dict[str, float]] = None
) -> Optional[dict]:
    if material is None or material.model != "constant":
        return None
    ovr = overrides or {}
    return {
        "relative_permittivity": material.relative_permittivity,
        "conductivity_s_per_m": material.conductivity_s_per_m,
        "thickness_m": ovr.get("thickness_m", material.thickness_m),
        "scattering_coefficient": ovr.get(
            "scattering_coefficient", material.scattering_coefficient
        ),
        "xpd_coefficient": ovr.get("xpd_coefficient", material.xpd_coefficient),
    }


def _itu_solver_params(
    material: Optional[RFMaterial], overrides: Optional[dict[str, float]] = None
) -> Optional[dict]:
    """Library scattering/XPD (and slab thickness, #33) for an ITU-backed
    material; an override variant's thickness_m replaces the library one.

    The XML cannot carry these for ITU materials (the diffuse-bsdf path has no
    RF fields and the itu-radio-material plugin only takes thickness), and
    Sionna's built-in ITU materials default both to 0 — so the backend pushes
    them onto the loaded RadioMaterials at solve time
    (sionna_backend._apply_custom_materials). Before this existed, a library
    scattering value on an ITU material silently never reached the solver.
    """
    if (
        material is None
        or material.model != "itu_frequency_dependent"
        or not material.itu_name
    ):
        return None
    params: dict[str, float] = {}
    if material.scattering_coefficient is not None:
        params["scattering_coefficient"] = float(material.scattering_coefficient)
    if material.xpd_coefficient is not None:
        params["xpd_coefficient"] = float(material.xpd_coefficient)
    thickness = (overrides or {}).get("thickness_m", material.thickness_m)
    if thickness is not None:
        params["thickness_m"] = float(thickness)
    return params or None


def _visual_asset_stamp(project_dir: Path, scene: Scene) -> list[list]:
    """(uri, mtime_ns, size) per distinct visual asset the compile reads.

    rf_fingerprint deliberately hashes bindings only — but the compiled RF
    meshes are EXTRACTED from these files, so an out-of-band GLB edit (height
    inversion scripts, external DCC tools) must read as stale too. Without
    this the backend kept solving against the previously extracted PLYs after
    a GLB rewrite (observed live during the HYRAY height-inversion run)."""
    uris = {p.mesh_ref.asset_uri for p in scene.prims if p.mesh_ref is not None}
    uris |= {
        a.shape.mesh_ref.asset_uri
        for a in scene.actors
        if a.shape.type == "mesh" and a.shape.mesh_ref is not None
    }
    rows: list[list] = []
    for uri in sorted(uris):
        try:
            st = (project_dir / uri).stat()
            rows.append([uri, st.st_mtime_ns, st.st_size])
        except OSError:
            rows.append([uri, -1, -1])
    return rows


def _manifest(
    scene: Scene,
    library: RFMaterialLibrary,
    material_groups: list[MaterialGroup],
    actor_exports: list["ActorExport"],
    skipped: list[str],
    warnings: list[str],
) -> dict:
    groups = []
    for group in material_groups:
        material = library.get(group.rf_material_id)
        groups.append(
            {
                "rf_material_id": group.rf_material_id,
                # Override variants get their own group id (bsdf/shape/mesh
                # names derive from it); plain groups repeat the material id
                # so older manifest consumers keep working.
                "group_id": group.group_id or group.rf_material_id,
                "overrides": group.overrides,
                # itu_name lets backends resolve ITU built-ins whose library
                # id differs from the Sionna material name (e.g. "metal").
                "itu_name": material.itu_name if material else None,
                "prim_ids": group.prim_ids,
                "mesh_file": group.mesh_file,
                "face_count": group.face_count,
                # Effective (override-applied) constant params so backends'
                # defensive re-sync pushes the variant's values, not the
                # library defaults.
                "custom_material": _custom_material(material, group.overrides),
                # Scattering/XPD for ITU-backed groups, applied onto Sionna's
                # built-in materials at solve time (their upstream defaults
                # are 0 and the XML cannot carry these values).
                "itu_solver_params": _itu_solver_params(material, group.overrides),
            }
        )
    # Actors: individual shapes the backend moves per frame. Also carry any
    # actor material's constant parameters so _apply_custom_materials can
    # re-sync them (their bsdf may be shared with a static group or unique).
    actors = []
    scene_actor_by_id = {a.id: a for a in scene.actors}
    for actor in actor_exports:
        material = library.get(actor.rf_material_id)
        scene_actor = scene_actor_by_id.get(actor.actor_id)
        actors.append(
            {
                "actor_id": actor.actor_id,
                "mesh_file": actor.mesh_file,
                "rf_material_id": actor.rf_material_id,
                "itu_name": material.itu_name if material else None,
                "custom_material": _custom_material(material),
                # Library slab thickness the actor bsdf carries (#33; null =
                # Sionna's 0.1 m default, named in the run note).
                "thickness_m": material.thickness_m if material else None,
                # Pose the mesh was BAKED at. The fingerprint excludes actor
                # pose (editor moves must not force recompiles), so solve-time
                # repositioning measures its delta from this recorded pose.
                "baked_position": (
                    [float(v) for v in scene_actor.position] if scene_actor else None
                ),
                "baked_orientation_deg": (
                    [float(v) for v in scene_actor.orientation_deg]
                    if scene_actor
                    else None
                ),
            }
        )
    return {
        "schema_version": SCHEMA_VERSION,
        "compiler_version": COMPILER_VERSION,
        "scene_id": scene.scene_id,
        # Staleness stamp: backends recompile when this no longer matches the
        # scene (see rf_fingerprint / projection_is_stale).
        "rf_fingerprint": rf_fingerprint(scene, library),
        "groups": groups,
        "actors": actors,
        "skipped_prim_ids": skipped,
        "warnings": warnings,
    }


def _mappings(
    scene: Scene, material_groups: list[MaterialGroup]
) -> tuple[dict, dict]:
    """prim id -> mesh/group maps covering EVERY mesh prim in the scene.

    Uncompiled prims (no RF material / skipped) keep null rf fields, so the
    file has one stable schema whether written by the demo generator or by a
    compile - it is a full visual<->RF mapping, not just the compiled subset.
    """
    group_by_prim: dict[str, MaterialGroup] = {
        prim_id: group for group in material_groups for prim_id in group.prim_ids
    }
    object_map: dict[str, dict] = {}
    face_group_map: dict[str, Optional[str]] = {}
    for prim in scene.prims:
        if prim.mesh_ref is None:
            continue
        group = group_by_prim.get(prim.id)
        object_map[prim.id] = {
            "mesh_name": prim.mesh_ref.mesh_name,
            "rf_material_id": group.rf_material_id if group else None,
            "group_mesh_file": group.mesh_file if group else None,
        }
        face_group_map[prim.id] = prim.mesh_ref.face_group
    return object_map, face_group_map


# ------------------------------------------------------------------ file IO


def _write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def _write_json(path: Path, obj: dict) -> None:
    _write_bytes(path, (json.dumps(obj, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
