# RF materials

> **English** · [한국어](rf_materials.ko.md)

RF materials are electromagnetic surface descriptions consumed by the RF
projection and the ray-tracing backends. They are deliberately disjoint from
visual/PBR materials: the only cosmetic field they carry is `preview_color`,
which drives the frontend's RF overlay mode and has no electromagnetic
meaning.

## Library files

The app ships a built-in library at
`backend/seam_studio/data/default_rf_materials.yaml`. Creating a project copies it
to `<project>/rf/materials.yaml`, which the project may edit and extend;
from then on the project file is authoritative for that project (if it is
missing, the built-in defaults are used).

Format (`RFMaterialLibrary` / `RFMaterial` in
`backend/seam_studio/schemas/materials.py`):

```yaml
materials:
  - id: itu_concrete                  # ^[a-z0-9_]+$
    display_name: ITU Concrete
    category: concrete
    model: itu_frequency_dependent    # or: constant
    itu_name: itu_concrete            # Sionna RT built-in name; null for custom
    relative_permittivity: null       # used only by model: constant
    conductivity_s_per_m: null        # used only by model: constant
    thickness_m: 0.30                 # default slab thickness; null allowed
    scattering_coefficient: 0.20      # 0..1
    xpd_coefficient: 0.10             # 0..1
    transmissive: true                # can radio waves pass through?
    preview_color: "#9e9e9e"          # frontend overlay only
    notes: Default structural concrete (ITU-R P.2040).
    builtin: true                     # false for user-defined/edited materials
```

## ITU vs constant models

- `model: itu_frequency_dependent` — permittivity and conductivity are
  derived from the ITU-R P.2040 parameterization *at the simulation
  frequency*. These map onto Sionna RT's built-in materials via `itu_name`
  (e.g. `itu_concrete`, `itu_medium_dry_ground`), so
  `relative_permittivity` / `conductivity_s_per_m` stay `null` in the YAML.
- `model: constant` — `relative_permittivity` and `conductivity_s_per_m` are
  used exactly as given, at every frequency. Use this for measured or
  literature values (asphalt, vegetation, calibrated customs). Constant
  materials are valid only over the frequency range their values were taken
  from — note it in `notes`.

## Default library

| id | display name | category | model | itu_name | thickness_m | scat. | xpd | transmissive | preview |
|---|---|---|---|---|---|---|---|---|---|
| `itu_concrete` | ITU Concrete | concrete | itu | `itu_concrete` | 0.30 | 0.20 | 0.10 | yes | `#9e9e9e` |
| `itu_brick` | ITU Brick | brick | itu | `itu_brick` | 0.24 | 0.20 | 0.10 | yes | `#b5551d` |
| `itu_glass` | ITU Glass | glass | itu | `itu_glass` | 0.012 | 0.02 | 0.05 | yes | `#4fc3f7` |
| `itu_wood` | ITU Wood | wood | itu | `itu_wood` | 0.03 | 0.20 | 0.10 | yes | `#8d6e63` |
| `metal` | Metal | metal | itu | `itu_metal` | — | 0.05 | 0.05 | no | `#b0bec5` |
| `ground` | Ground (medium dry) | ground | itu | `itu_medium_dry_ground` | — | 0.30 | 0.15 | no | `#795548` |
| `asphalt_custom` | Asphalt (custom) | asphalt | constant (εr 5.72, σ 0.005 S/m) | — | — | 0.25 | 0.10 | no | `#37474f` |
| `vegetation_custom` | Vegetation (custom) | vegetation | constant (εr 5.0, σ 0.10 S/m) | — | 1.0 | 0.60 | 0.30 | yes | `#43a047` |
| `unknown_rf` | Unknown RF material | unknown | constant (εr 3.0, σ 0.01 S/m) | — | — | 0.20 | 0.10 | yes | `#e91e63` |

`unknown_rf` is a deliberate placeholder: assign it when a surface cannot be
classified yet, so it is visibly tracked instead of silently defaulting.

## Valid frequency bands of ITU materials

ITU-R P.2040 defines each ITU material only over certain bands, and Sionna RT
refuses to evaluate it outside them ("Properties of ITU material '…' are not
defined for this frequency"). SEAM checks every ITU material against one
table, `backend/seam_studio/services/itu_bands.py`, a mirror of Sionna RT
2.2's own (a test compares the two when sionna-rt is installed):

| ITU material | defined for |
|---|---|
| `itu_concrete` | 1-100 GHz and 110-330 GHz |
| `itu_brick` | 1-40 GHz and 110-330 GHz |
| `itu_plasterboard` | 1-400 GHz |
| `itu_plywood` | 1-40 GHz and 100-400 GHz |
| `itu_marble` | 1-60 GHz and 100-400 GHz |
| `itu_wood` | 0.001-400 GHz |
| `itu_glass` | 0.1-450 GHz |
| `itu_ceiling_board` | 1-450 GHz |
| `itu_chipboard` | 1-200 GHz |
| `itu_floorboard` | 50-450 GHz, **not usable with the Sionna backend** (see below) |
| `itu_metal` (`metal`) | 1-100 GHz |
| ground family (`ground`, `itu_very_dry_ground`, `itu_wet_ground`) | 1-10 GHz |

Band edges count as inside, and the check rounds the carrier to float32 as
Sionna does, so brick at exactly 40 GHz (or 40.000001 GHz) solves.

Two ways a material breaks a Sionna solve:

- **The carrier lies outside its bands** (an ITU ground at 28 GHz, brick at
  60 GHz). Pick another material (for ground, the constant `ground_28ghz`) or
  move the solve config's frequency into the band.
- **The material is undefined at 3.5 GHz.** Sionna RT evaluates every ITU
  material at its 3.5 GHz default while it loads a scene, before SEAM sets the
  solve's carrier, so such a scene never loads, whatever the carrier.
  `itu_floorboard` (from 50 GHz) is the material of the default library this
  hits: assign a constant-model material instead. There is no band-safe floor
  material between concrete and wood in the default library at 28 GHz.

Constant-model materials are valid at every frequency, as far as their
values are. Where SEAM tells you:

- **Import** (Mitsuba XML): an ITU ground above 10 GHz is remapped to
  `ground_28ghz` with a warning; any other out-of-band ITU material keeps its
  binding and the import's warnings name it, its band, the project's carrier
  (28 GHz by default) and the fix: one warning per material, listing the
  shapes that use it.
- **RF assignment** (`POST /rf/assign`, `/rf/batch-assign`): the answer's
  `warnings` name an assigned material that a solve config cannot use.
- **Validation**: a `MATERIAL_OUT_OF_BAND` warning per material and carrier,
  for every solve config (not only the first) and for actors as well as prims.
  A material Sionna cannot load is reported once, whatever the configs. Its
  suggested actions follow the reason: only "assign a constant-model
  material" for a material Sionna cannot load, the swap to `ground_28ghz` for
  a ground material, and the swap or a carrier move for any other.
- A scene that stores no solve config (a blank project from `POST /projects`)
  is checked at 28 GHz, the default every solve route falls back to; the
  message says it is the default.
- **Single solves** (paths, radio map, sensing, ISAC, beamforming) keep their
  200 answer with 0 paths and a warning naming the material, band and fix.
- **Multi-frame / multi-run Sionna routes** (scenario, trajectory, playback
  build, radio-map sweep, dataset generation) answer **422** before the first
  solve instead of solving every frame and answering 200 with every frame
  failed. The background ensemble already stopped with **400** at realization
  0 ("background solve failed"); it now answers **422** before solving, with
  the band message. Sensing coverage only loads the scene (it never
  sets the carrier), so it stops only for a material Sionna cannot load. The
  mock backend does not evaluate ITU models and keeps solving such scenes as
  before; alternate engine venvs (`config.engine`) are not checked.

## Per-prim overrides

A prim's `rf` binding may override the material's defaults without forking
the material:

```json
"rf": {
  "material_id": "itu_glass",
  "thickness_m": 0.008,
  "scattering_coefficient": null,
  "xpd_coefficient": null,
  "assignment_status": "user_confirmed",
  "assignment_sources": ["user"],
  "confidence": 1.0
}
```

Overrides are set through the assignment API (`AssignRequest.overrides`,
fields `thickness_m`, `scattering_coefficient`, `xpd_coefficient`). A `null`
override means "inherit", not "zero". Overrides are stored on the prim and
shown in the inspector, but **the MVP's Mode 2 grouped compile cannot
represent them**: the exported RF projection uses the library material's
parameters, and the compiler emits a warning per overridden prim.
Override-at-compile-time (prim override if set, else material default) is
the intended behavior once groups can split on parameter sets.

## Thickness semantics

`thickness_m` is the slab thickness `d` of Sionna's single-layer slab model
(ITU-R P.2040-4 eqs. 43–44). It sets the transmission loss through a
surface **and** its reflection coefficient: the slab's internal reflections
add to the front-face Fresnel term, so a 0.30 m and a 0.10 m concrete slab
reflect differently (|R|² −8.09 dB vs −7.49 dB at 3.5 GHz, normal
incidence).

- **Every compiled material reaches the solver with its thickness**
  (v0.1.17, #33). Constant materials carry it in their `radio-material`
  bsdf, actors and per-prim ITU variants in their `itu-radio-material`
  bsdf. A static ITU group whose library thickness is set is written as an
  `itu-radio-material` bsdf too (id `mat-itu_<type>`, with the `type`
  string, the `thickness` float and the `color`); one with a `null`
  thickness keeps the v0.1.16 plain `diffuse` bsdf. Sionna loads both
  forms the same way, and the still render (`POST
  /api/projects/{id}/render`) loads them too: it draws such a static
  `mat-itu_<type>` bsdf in its preview `color`, as v0.1.16 drew the
  `diffuse` form, while actor (`mat-actor-*`) and per-prim override-variant
  bsdfs stay neutral gray as in v0.1.16. The compile manifest repeats
  the thickness (`itu_solver_params.thickness_m`; `actors[].thickness_m`
  for actors) and the backend sets it on the loaded material at solve
  time. Before v0.1.17 every static ITU surface solved as Sionna's 0.1 m
  default slab whatever the library said; the compiler stamp
  (`compiler_version` 2 in `rf/compile_manifest.json`) recompiles such
  projections once, with the warning `rf projection was written by an
  older SEAM compiler (v0.1.17 adds the ITU slab thickness); recompiled
  once, scene unchanged`. That warning appears only when the material
  bindings and the visual files both still match the projection; when
  either changed too, the recompile gives the v0.1.16 message for that
  cause instead.
- **A `null` thickness** (metal, ground, asphalt and the other ground
  families in the default library) keeps Sionna's default slab,
  `DEFAULT_THICKNESS` = 0.1 m — not a half-space. Each Sionna run (paths,
  sensing, ISAC, scenario with or without comm paths, playback, alternate
  engines too) reports one warning,
  `rf: material <ids> has no thickness; solver default 0.1 m used`, that
  names the static groups and actor materials (e.g. `metal` of the default
  car or UAV) this applied to in any solve of the run: the union over its
  solves. A solve that hides the sensing targets' meshes (the echo,
  background and comm-with-targets solves, where the RCS model stands in
  for them) leaves out a material only those targets use, so a sensing run
  can name fewer materials than a paths run on the same scene; a material
  that a visible actor or a static group still uses is named. Set a
  thickness on the material (or a per-prim override) to choose the slab.
- **Materials sharing one ITU built-in** (two library materials with the
  same `itu_name`): the XML and the solver both take the thickness of the
  first static group (without a per-prim thickness override) in compiled
  group order (by group id), and a run warning names the two thicknesses
  when the static groups' thicknesses differ. Actor materials appear in the
  warning's list of materials sharing the built-in but never decide or
  enter the thickness comparison. Scattering and XPD keep the v0.1.16 rule
  and warning.
- **Transmissive materials** (glass, brick, concrete, wood, vegetation)
  need a thickness from *somewhere* — the material default or a per-prim
  override. If a transmissive material ends up with no thickness anywhere,
  validation emits a `MISSING_THICKNESS` warning (a warning, not an error:
  compilation proceeds and the solve uses the 0.1 m default above).
- Vegetation is a coarse effective-medium: its 1.0 m default thickness
  stands in for propagation through a foliage volume, not a solid wall.
- What a paths, sensing, scenario, ISAC, sensing-coverage or H0-ensemble
  run actually used is in its result: `metadata.solver_inputs.
  radio_materials` lists every loaded material's εr, σ, scattering and XPD
  coefficients and thickness as applied at the solve frequency (see the
  [sensing guide](guides/sensing.md#solver-determinism-rcs-seeds-and-solver-inputs-v0117)).
  Radio-map (coverage), mesh radio-map, trajectory, channel, playback and
  retrack results carry no such block, and a paths run on an alternate
  engine records `radio_materials: null` (the worker applies the materials
  in its own environment and does not report them back).

## Editing materials

`PUT /api/projects/{id}/rf/materials/{material_id}` upserts a material in the
project library (persisted to `rf/materials.yaml`). Edited or newly created
materials carry `builtin: false`. Removing a material that prims still
reference is not blocked at write time; the dangling reference surfaces as an
`UNKNOWN_RF_MATERIAL` validation issue.
