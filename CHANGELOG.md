# Changelog

All notable changes to SEAM Studio are documented in this file. The format
follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and
the project uses [semantic versioning](https://semver.org/) (0.x: minor
releases may add API fields). Item numbers (#NN) refer to the feature
requests of the blind-spot paper session. Releases up to v0.1.15 are
described in the GitHub release notes.

## [Unreleased]

## [0.1.20] - 2026-12-07

A beginner-first screen on top of the v0.1.19 one (feedback: "the UI is too
cluttered for a beginner"). The full screen stays as the Advanced level, so
existing workflows do not change. No request body, solver default or stored
project changes; the only backend addition is the Starter template.

### Added

- **Basic and Advanced levels.** A **Basic | Advanced** switch in the
  toolbar. Basic shows the controls a first project needs and hides research
  options (Engine, Seed, Max depth, Samples, mechanisms, candidate and kept
  path counts, Live & AI, the radio-map period, the Channel analysis live
  parameters, sweeps and spectrograms, the ISAC and sensing sections, the
  scenario sensing form, sensing and AODT actions, the Metrics dashboard's
  per-figure PNG / SVG / CSV buttons, and other research options such as
  Synthetic array, Deterministic, atmospheric absorption, GT vs DT
  playback, the A/B radio-map compare, flight-log validation and the
  sensing dataset export) behind one
  "▸ N advanced options" line per group; a click shows the group for the
  session. A chip under the Simulation title ("Advanced settings in use: …")
  names a hidden option that differs from its preset. Hidden options keep
  their values and are still sent with every run. Advanced is the v0.1.19
  screen. The level is kept per browser, never in a project.
- **Task tabs in Results:** Links, Coverage, Motion, Sensing (Advanced
  only), Data and All. All is the v0.1.19 single column; Advanced starts on
  All, Basic on Links. A solve opens the tab of its result unless you are on
  All or Data; in Basic, which has no Sensing tab, a sensing result opens
  All. Every tab stays mounted; floated and left-docked cards ignore the
  tabs.
- **Getting started checklist.** A new browser shows a card at the top of
  the left sidebar with seven steps (select an object, assign an RF
  material, Simulate paths, Simulate radio map, analyze a link, make the
  receiver move, import your own scene). Steps tick themselves; **Show me**
  switches to the right mode, tab and section. × closes it, **?** in the
  toolbar reopens it. The solve steps tick only when a solve finishes in this
  browser (Auto update counts): results that a project opens with, or that
  Run history loads, do not tick a step, and a ticked step stays ticked.
- **Starter (1 TX · 1 RX) project** (`POST /api/projects` with
  `"template": "starter"`): the Sample Demo's geometry with `tx_001`,
  `rx_001`, the car `car_001` and the `default` config, and an RF material on
  every mesh prim, so the first Sionna solve sees both buildings and the
  tree. It is stored as an outdoor scene (Env **Outdoor**), so it gets the
  outdoor solver and radio-map presets. Its car drives the road at 5 m/s
  (3 s per 15 m leg), so a Motion run fitted to a walking receiver shows it
  moving a few metres per frame; the Sample Demo's car keeps 30 m/s.
  `seam-studio` and a source checkout create it in the default project
  folder when it is missing; a folder named with `--project-root` or
  `SEAM_PROJECT_ROOTS` never gets it. A new browser opens it first. The
  Sample Demo is unchanged.
- **Next steps card** (Basic): when the open scene has no transmitter or no
  receiver, for example right after an import, a card above the scene tree
  says what is missing and offers **+TX**, **+RX** and **Simulate paths**.
- **Sensing sites** (Basic): the scene tree groups receivers that stand at a
  transmitter (the Sample Demo's `*_rx` sensing receivers) under one
  collapsed row.
- **Motion card** on the Motion tab (both levels): **What moves?** lists the
  routed receivers and the actors with a trajectory, one button runs a
  scenario (everything ticked) or a trajectory (only receivers ticked), and a
  transport plays the result. It sends the same requests as the classic
  cards. Basic keeps the classic **UE trajectory** and **Scenario playback**
  cards behind a line; Advanced shows them below the Motion card and alone
  on All. Activating that line scrolls the first revealed card into view
  and puts keyboard focus on its header.
- **Guides:** `getting_started` is now "First 10 minutes" on the Starter in
  Basic, with the checklist's seven steps as its sections. TUTORIAL starts on
  the Starter, takes one path per step and adds up to 15 minutes; its
  optional paragraphs moved to the new **Going further** guide. A new
  **Sensing in 10 minutes** guide leads into the sensing reference. Every
  guide states the level it needs.
- **CI checks the guides' UI labels:** `scripts/check_guide_labels.mjs`
  fails when a bold label in a guide does not exist in `frontend/src`, and
  warns when a Basic guide names a control that Basic hides.

### Changed

- **Beginner-readable errors** (both levels): backend messages such as
  `scene has no transmitter` show as a sentence that says what to do, with
  the raw text in brackets. A paths solve on a scene without a TX or an RX,
  and a radio map on a scene without a TX, now end in an error that stays
  instead of a success notice.
- Hints and the viewport banner name the Motion tab in Basic, where the
  classic cards are hidden. In Advanced the actor inspector hint now reads
  "Animates in Results › UE trajectory." (it named the Scenario playback
  card, but the shortcut runs a trajectory) and the empty Metrics hint names
  the UE trajectory card (there is no "Trajectory panel"). In Basic the
  empty Exports hint leaves out **Sensing dataset (.npz)** until the
  advanced line of **Actions ▾** is opened, because Basic hides that action.
- The Backend select explains auto and mock in its tooltip. The beamforming
  array selects have accessible names, the Accuracy buttons report their
  pressed state, and the Channel analysis section headers report
  expanded/collapsed.
- The left sidebar ends with a little free space, so its last rows (the
  scene tree's actors) scroll clear of the floating **Undo** / **Redo**
  buttons.
- `scripts/build_website_guides.py` refreshes a re-captured screenshot on the
  website (it copied only missing ones) and lists the two new guides.

### Upgrading

Your browser keeps the full screen (Advanced, All tab) and opens the project
it remembered. Nothing moved: the only additions are the **Basic | Advanced**
switch and the **?** button in the toolbar, the tab strip above Results, and
the Starter in the project list. The Getting started card stays closed until
you press **?**. A browser that never opened SEAM Studio on this
address (a new port, cleared site data) starts in Basic; switch once with
**Basic | Advanced**. When you start without `--project-root`, a Starter
project is created in your default project folder if it is missing (deleting
it brings it back on the next start); an explicit `--project-root` or
`SEAM_PROJECT_ROOTS` folder never gets it. Nothing else on disk changes.
Scripts that drive the app in a browser: automated browsers
(`navigator.webdriver`) keep the Advanced screen; to pin it explicitly, set
`stw.uiLevel.v1` to `"advanced"` and `stw.firstRun.v1` to
`{"v":1,"dismissed":true,"collapsed":false,"done":[]}` in localStorage
before the app loads.

## [0.1.19] - 2026-12-04

### Added

- **Receiver routes on the scenario clock (PR #4).**
  `ScenarioSimulateRequest.trajectory_result_id` names a saved UE
  trajectory result; its routed receivers follow the recorded samples on the
  scenario time axis (linear position, the leg's velocity, the sample
  orientation; held at the last sample with zero velocity) while actors move
  along their own trajectories. A routed receiver that also rides an actor
  takes the route's pose. 400 for a route without routed receivers, a
  receiver missing from the scene or duplicate / non-finite sample times;
  `metadata.trajectory_result_id` records the route. Scenario frames'
  `device_states` carry the routed `orientation_deg` / `velocity_m_s`, and
  `metadata.solver_inputs.frames` records the routed orientation. The GUI
  scenario form has a "Receiver motion" selector (Scene routes and actors,
  or Override with trajectory).
- **Unsaved preview solves (PR #4).** `POST /simulate/paths` takes
  `persist: false` (a result with id `live_preview`, not stored) and
  `preview_move` (`{kind: "device" | "actor", id, position}`, implies
  `persist: false`): the solve uses the moved pose and returns it in
  `metadata.preview_poses`. `preview_move` with `persist: true` is a 422.
- **`POST /projects/{id}/results/{kind}/{result_id}/frame-rays` (PR #4)**
  (`kind` = `scenario` | `trajectory`): the per-frame rays of a saved
  result, `max_returned_paths_per_tx` per TX; frames without stored paths
  are re-solved at the recorded poses with the current geometry, materials
  and device settings (a warning says so).
- **`SimulationConfig.max_returned_paths_per_tx` (PR #4):** keeps the
  strongest N completed paths per TX across its receivers (solver order and
  the aligned `metadata.doppler_hz` kept); `max_num_paths_per_src` stays the
  solver's candidate budget. Unset (the default) it is left out of dumps and
  hashes.
- **Playback rays (PR #4):** the viewport and the Paths table show the rays
  of the current scenario / trajectory frame; trajectory samples record the
  waypoint `orientation_deg` when the route authors one.
- **Receiver routes (`Device.route`).** A receiver can carry its own route
  (waypoints, speed or time per step, once / loop / ping-pong, optional
  orientation per waypoint); its `position` is the route's start. Scenarios
  move routed receivers on the scenario clock (`metadata.device_route_ids`,
  and a warning when the scenario ends before a route does); a
  `trajectory_result_id` replaces the routes of the receivers it contains.
  Plain solves use the start pose and the route's starting velocity. The
  inspector has a Route section (draw from the receiver, pick start and
  end, import JSON, waypoint table, speed or time per step, mode, preview,
  Remove route), the scene tree a "route" badge, and the viewport a dashed
  path. Adding, editing and removing a route are undo steps.
- **Viewport owner banner.** Names what positions the devices (Scene, Route
  preview, RX route playback, Scenario frame N / M, GT vs DT playback) and
  offers Back to scene; in Visual a chip says when a clock plays only in
  Results.
- Validation codes `ATTACHED_DEVICE_MISSING` (warning),
  `ROUTE_START_MISMATCH`, `ROUTE_VELOCITY_SET` and
  `ROUTE_ORIENTATION_MISMATCH` (errors).
- **`rcs_model_peak_dbsm` next to `rcs_dbsm` for TR 38.901 targets.** A
  sensing result's `targets[]` (also in the RFData `sensing.json`) and a
  scenario's `metadata.sensing.targets[id]` gain the largest deterministic
  (σ_S = 1) monostatic RCS the target's model can return: σ_M for model 1,
  the largest lobe G_max for model 2 (human +2.14 dBsm against σ_M −1.37).
  `rcs_dbsm` stays σ_M. A target with `random_components` also reports
  `random_components: true` in `targets[]`, and the labels add "+ random
  σ_S": its random σ_S can lift an echo above the peak (up to +10.03 dB for
  a human). Left out for constant targets, coverage maps and results stored
  earlier (a retrack copies its source's value); not part of any request
  dump, hash or cache key. SEAM v0.1.18 and older cannot read a sensing
  result that has a TR 38.901 target (`GET /results/sensing` and the
  RFData / AODT sensing exports answer 500 there: the fields are unknown to
  them); scenario results are unaffected. The mock backend
  still uses σ_M for both models. The Results panel shows "σ_M −1.37 (model
  1 mean) · model 2 peak 2.14 dBsm", the inspector the same for the bound
  model, and the coverage summary names its σ a point σ.
- GUI: **Reset panel layout** in the Panels menu clears the stored panel
  layout and returns every card to its default place and state.

### Changed

- GUI (PR #4): Paths "Auto update" is on by default and refreshes rays with
  preview solves while a device or actor is moved; scenario runs from the
  GUI always store per-frame paths (the "Include paths (per frame)" box is
  gone); the "Trajectory rays" toggle is now "UE trajectory".
- Trajectory `include_paths` samples keep the paths of the per-TX limit
  when `max_returned_paths_per_tx` is set (unset: the strongest 100 per
  sample, as before).
- Trajectory results of routes with `orientations_deg` (a request v0.1.17
  already accepts) now store `orientation_deg` in every routed sample;
  v0.1.17 and older cannot read such a result (`GET /results/trajectory`
  and the rfdata export answer 500 there: the field is unknown to them).
- Doppler on stored comm rays: route runs now record
  `metadata.doppler_spread_hz` for moving UEs and static receivers (v0.1.17:
  single-UE runs only), and the rays of trajectory samples and of scenario
  frames with `include_paths` carry the solver's per-path `doppler_hz`
  (v0.1.17: none). Mock solves have no comm-path Doppler, so their results
  do not change.
- GUI, PR #4 with the v0.1.18 undo and Delete rules: an Undo or Redo that
  adds, removes or changes a device or actor returns the viewport from a
  UE trajectory, scenario or playback view to the static scene (as a
  viewport move does), drops the preview poses and rays of the replaced
  scene, and re-solves the rays when Auto update is on; a step that changes
  no device or actor (a prim, a config, a field) keeps the rays shown in
  Visual. Deleting a device or actor (scene tree, Delete key, Clear) leaves
  those views the same way, so a deleted routed receiver no longer stays on
  screen with its rays. The Delete key does
  nothing in the viewport while such a view draws the selected device or
  actor in place of its own marker; its scene-tree row still deletes it.
- GUI: after a manual Simulate paths the local scene is kept (the PR's way
  to avoid a 409 on the next edit) only when the solve's own result
  reference is the only change on the server; when another tab or a
  script saved meanwhile, the server scene is loaded, so the next edit can
  no longer overwrite that save.
- GUI: the two solve buttons have one name everywhere: the Simulation
  panel's Compute paths and Compute radio map are now Simulate paths and
  Simulate radio map, as on the toolbar and the Results card. API names
  and result kinds are unchanged.
- GUI: one marker per device in every view. The receiver itself moves
  during a route preview, a scenario and a measurement playback, stays
  selectable, and shows no gizmo while a clock drives it; dragging a routed
  receiver moves its whole route.
- GUI: the UE trajectory panel runs the receivers' saved routes (a per-run
  include checkbox); drawing there saves the route on the receiver and
  starts it at the receiver, so the same clicks give one more leg than
  before. For saved routes Follow terrain is off by default and the time
  step comes from the routes' speed. The straight start → end run stays.
- GUI: "+ Attach RX here" became a receiver select with Move onto actor;
  the checkbox list attaches in place.
- GUI: multi-point picks show Finish, and the banner says Enter or Esc
  saves and × discards.
- A device import onto a routed receiver moves its route; a live state push
  skips routed receivers.
- The scene-load fallback log names the validation error.
- **Compatibility.** A scene without routes is saved byte for byte as
  before; its hashes do not change. SEAM v0.1.18 and older cannot read a
  scene that contains a route. They silently show the last saved state
  without a route (edits made after the first route are not shown). Saving
  from the editor then fails with "scene changed on disk" (409). Imports,
  renames, material edits and Undo there do overwrite the file; the routed
  version is then kept among the last 20 undo snapshots, and this version's
  Undo restores it. Keep a copy of the project folder before opening it in
  an older version. PUT /scene rejects (422) a routed receiver whose
  position is not its start, that sets `velocity_m_s`, or whose start
  orientation differs; a route on a transmitter or on a receiver attached
  to an actor.
- GUI: the pick banner ("Route for rx_001 · 2 points · … Finish ×") no
  longer sits centred under the viewport buttons. It takes the owner
  banner's place below them, keeps clear of the open viewport panel and the
  POV inset (below the inset when the viewport is too narrow), and wraps
  its text.
- GUI: the Results column opens shorter. On a fresh browser profile the Radio
  map solver section and every dock card except Metrics start collapsed (a
  stored panel layout keeps its state). Beamforming and Live & AI are their own
  collapsed sections (they sat inside Global), and the three export rows moved
  into a collapsed Exports section at the bottom of Results. A section you open
  stays open while you switch tabs. No option was removed, and the request
  bodies are unchanged: a test compares the paths, radio-map, scenario and
  beamforming bodies byte for byte with the previous layout.
- GUI: collapsible section headers are buttons (keyboard operable, with
  `aria-expanded`), and each dock card's collapse button names its card.
- Guides and the tutorial (English and Korean) follow the current panels and
  labels, and the documentation screenshots were re-captured.

### Fixed

- Non-synthetic arrays (PR #4): path vertices, objects and interaction
  types are sliced to the reference antenna ports, as tau and the
  coefficients already were (in-process backend and engine worker).
- `frame-rays` and the engine-worker drag preview no longer answer 500 on
  Windows accounts without the symlink privilege: a Sionna re-solve reads
  the project in place when its RF projection is current, and otherwise
  compiles in a temporary copy (`rf/` and `mapping/` copied, other files
  hard-linked, symlinked or copied) that is removed afterwards, so the
  project folder is never written. The copy leaves out the v0.1.18
  `history/`, `redo/` and `recovery/` folders and in-flight `*.tmp` files of
  a concurrent scene save, which could otherwise fail it with a 500.
- The GUI keeps a stored `max_num_paths_per_src` (Paths "Candidate paths /
  source") and sends `max_returned_paths_per_tx` (Paths "Keep paths / TX",
  empty = all; also optional on `frame-rays`) only when the user sets it, so
  an untouched stored config keeps the `config_snapshot` / `sim_config_hash`
  of v0.1.16 and v0.1.17.
- `frame-rays` re-solves with the result's stored `max_num_paths_per_src`;
  it no longer raises the candidate budget to the default when the stored
  config has no `max_returned_paths_per_tx`.
- "Simulate paths along trajectory" solved the attached receiver at the
  actor's base and stretched a time-per-step flight; it now uses the mount
  offset and the actor's pace.
- Deleting or clearing devices left their ids in actors' Attached devices.
- The pick banner's × could not be clicked.

- **An ITU material that a Sionna solve cannot use is named early, and a
  multi-frame Sionna run with it stops at once (G1).** Importing a Sionna XML
  scene with `itu_floorboard` into a 28 GHz project answered 201 with
  `warnings: []`, and the 130-frame scenario then answered 200 after 48.8 s
  with every frame failed. One band table (`services/itu_bands.py`, a mirror
  of Sionna RT 2.2's ITU-R P.2040 table, compared with it by a live test) now
  feeds the import, `POST /rf/assign` and `/rf/batch-assign` (new
  `warnings`), the validator's `MATERIAL_OUT_OF_BAND` (every ITU material,
  every solve config, prims and actors; it knew only the ground family above
  10 GHz and only the first config) and the Sionna solve warnings. Each
  message names the material, its band, the carrier and the fix. The
  scenario, trajectory, playback build, radio-map sweep and dataset
  generation answer **422** before the first solve when the Sionna backend
  cannot use a material at the carrier; sensing coverage (no carrier is set)
  stops only for a material Sionna cannot load. The background ensemble
  already stopped with 400 at realization 0 ("background solve failed"); it
  now answers 422 before solving, with the band message. Single solves keep
  their 200 with 0 paths and the warning. The mock backend, alternate engine
  venvs and frame-specific failures keep today's behaviour. A scene with no
  stored solve config (a blank project) is checked at the 28 GHz default the
  solve routes fall back to. The import gives one warning per material,
  listing its shapes. Band edges are inclusive and compared in float32, as
  Sionna does.
- `MATERIAL_OUT_OF_BAND` suggested actions follow the reason: a material
  Sionna cannot load gets only "assign a constant-model material"; any other
  ITU material outside its band gets the swap and the carrier move. An ITU
  ground outside its band keeps master's single action (swap to
  `ground_28ghz`).
- `itu_floorboard` (defined from 50 GHz) cannot be solved by the Sionna
  backend at any carrier: Sionna evaluates every ITU material at 3.5 GHz
  while it loads a scene. The messages say so instead of asking to move the
  carrier into 50-100 GHz.
- The Sionna solve warnings used sionna-rt 2.0.1's bands: concrete at 150 GHz
  (defined from 110 GHz in Sionna 2.2) no longer gets a warning that the solve
  will fail.
- The radio-map legend named SINR and RSS maps "Path gain". It now names the
  metric and its unit.

### Documentation (no result changes)

- The sensing guide now lets you predict the echo level of a TR 38.901
  target (`docs/guides/sensing.md` §2, "Predicting the echo level"). A
  `human` target runs model 2 by default (the highest model its type
  defines), whose level follows the front and back lobes of eq. 7.9.2-3 and
  peaks at G_max = +2.14 dBsm. The −1.37 dBsm in the target table, and the
  `rcs_dbsm` a sensing result reports for a TR 38.901 target, is σ_M, the
  model-1 mean, which model 2 does not use. The guide gives the full model-2
  formula with its bistatic term and floor, the lobe peaks of every type,
  where the scattering point sits (1.5 m for a 1.75 m human), what σ_S does
  with and without random components, that the aspect is measured against the
  target's own yaw (the direction of travel), a worked example, and how far
  the mock and the coverage map, which use σ_M as a point RCS, can sit from
  Sionna. Sionna and SEAM compute these echoes correctly: a 28 GHz monostatic
  demo whose echoes were 1.3 to 3.5 dB "above nominal" matches the model-2
  closed form to 1e-5 dB in all 130 frames. Code comments on `rcs_dbsm` and
  `TR38901_NOMINAL_RCS_DBSM` say the same; no value, hash or stored result
  changes.

## [0.1.18] - 2026-12-02

### Fixed

- Undo no longer removes devices or empties the scene. Every solve, prune,
  label and the first save of a template or imported project used to record
  an undo step, so Undo first did nothing visible, then removed devices added
  earlier, and finally restored the empty scaffold of the project. Undo now
  steps only through authored edits (devices, actors, prims, configs,
  environment, name, coordinates, assets), keeps the current result list, and
  skips steps of older history rings that differ only in results. A new
  project from the demo template starts with nothing to undo. The empty
  scaffold of a template or imported project is never an undo target.
- Undo can be undone: the scene an undo replaces goes onto a redo stack
  (`<project>/redo/`, bounded like `history/`). Before, undo deleted what it
  used.
- Scene revisions only grow (`max(on-disk, request) + 1`), and `PUT /scene`
  checks the revision under the store's scene lock. A stale tab could
  overwrite an undo before, because the undo reused a revision number.
- The Delete key no longer removes a device or actor by accident. Delete or
  Backspace used to remove the selection from any focus that was not a text
  field, in every tab, so clicking Compute paths and then pressing Backspace
  removed the selected RX. Now only Delete deletes, only in the Visual and
  RF Materials tabs, only while the 3D viewport or the scene tree has the
  focus, never while a dialog is open, and the notice offers Undo.
- The Undo button and Ctrl/Cmd+Z use the new undo route and the notice
  names what changed ("Undo: restored rx_002", "Undo: changed car_001").
  An empty history is a notice, not an error. Holding Ctrl/Cmd+Z or
  double-clicking Undo steps once, and a step waits for scene saves still
  in flight. The Undo offer after a deletion stays for 5 s even when an Auto
  recompute runs.
- A solve finishing while you edit no longer drops the edit. The result
  reference write of every solve (and prune, label) read the scene outside
  the scene lock and wrote it back later, so a device added or an undo made
  in between was overwritten.
- A corrupt scene file recovers to the last scene the server wrote
  (`<project>/recovery/scene.last-good.json`, refreshed on every save), then
  to the undo history as before.
- Redo refuses to run over an edit made meanwhile by an older SEAM version,
  which does not know `redo/`.

### Added

- `POST /api/projects/{id}/scene/undo` and `POST /api/projects/{id}/scene/redo`
  return `{scene, change, undo_depth, redo_depth}`. `change` lists the
  authored difference by id (devices, actors, prims: `added`, `removed`,
  `changed`, capped at 20 ids, with full `*_count` totals) and
  `fields_changed` for other scene fields. `GET /scene/history` adds
  `redo_depth`. `POST /scene/restore` keeps its Scene response.
- A **Redo** button next to Undo, and Ctrl/Cmd+Shift+Z (or Ctrl+Y).

## [0.1.17] - 2026-12-01

### Added

- **#32(a) Deterministic solvers.** `sensing.rcs_solver.deterministic`
  (scenario sensing; also `rcs_solver` on `POST /simulate/sensing`) builds
  `RCSSolver(deterministic=True)` for the echo solve, and
  `SimulationConfig.deterministic` builds `PathSolver(deterministic=True)` for
  paths solves, the scenario comm-link solve, `include_comm_paths` and the
  ISAC comm half (the subprocess engine worker too). Both default to `false`
  (the v0.1.16 solvers); the background keeps `background.deterministic`
  (default `true`). With all three on, two runs give bit-identical frames
  (echo set, order and powers; background lists). A deterministic echo
  solve lists each link's echoes in a canonical order (sorted by their
  values, `sensing_NNNN` renumbered): the deterministic RCS solver returned
  the same echoes in another order in 1 of 10 runs on the `isac_drone_fr1`
  demo, and 22 repeated runs were bit-identical after the sort. A
  deterministic paths solve lists each (RX, TX) block's paths in a canonical
  order too (sorted by delay, gain, phase, Doppler, interaction types,
  vertices, primitive and material ids; `path_id` renumbered,
  `metadata.doppler_hz` permuted with them), so three repeated diffuse
  solves of more than 1000 paths match in order, `path_id` and Doppler;
  without the flag the paths keep Sionna's order. Single-sensing metadata
  records `rcs_solver` / `path_solver` `{"deterministic": …}`.
- **#17 `sensing.rcs_seed_policy` (`fixed` | `per_frame` | `per_cpi`) and
  `sensing.rcs_seed`.** Seeds the per-frame echo solve only (comm paths and
  the background keep `config.seed`, so the background cache key is
  unchanged): `per_frame` uses
  `int(numpy.random.SeedSequence([base, frame]).generate_state(1)[0])` with
  base = `rcs_seed` or `config.seed`; `per_cpi` equals `per_frame` (one CPI
  per frame). `SensingFrame.rcs_seed` stores each frame's seed (absent for
  `fixed` without `rcs_seed`); `metadata.sensing.rcs_seed_policy` records
  the policy, base and rule. A hovering TR 38.901 UAV with random components
  decorrelates frame to frame (lag-1 r = 0.018 over 30 frames, bound 0.548).
  Limitation: Sionna compiles the seed into the echo kernel, so with
  `random_components` every seed new to the machine recompiles it (RTX 4070
  SUPER, 8 frames: 87 ms per frame with `fixed`, 280 ms with `per_frame`;
  82 ms when a new process re-runs the same base seed from Dr.Jit's disk
  cache). It cannot be avoided without patching Sionna.
- **#34 `metadata.solver_inputs`.** Every paths, sensing, scenario, ISAC,
  sensing-coverage and H0-ensemble result records what its solves were
  given: the RF projection paths and sha256, the radio materials as applied
  at the solve frequency (εr, σ, scattering, XPD, thickness), each solver's
  name, role, final kwargs, deterministic flag, seed and hidden actors, the
  arrays, devices, targets and actors; scenarios add per-frame device /
  target diffs (≤ 1000 entries), ensembles each realization's changed
  materials and devices. An independent `sionna.rt` script that reads only
  this block and the XML reproduces the echo and H0 LoS / specular paths
  with Δτ = 0 ns, ΔP ≤ 3.1e-7 dB. Radio-map, mesh radio-map, trajectory,
  channel, playback and retrack results carry no block. On an alternate
  engine (`config.engine`) the block records what the worker reports it
  applied (`deterministic`, final kwargs), devices at zero velocity, actors
  at their baked pose with `actor_states_applied: false` when per-frame
  states were passed, and `radio_materials: null`.
- **#32(c) `echo_model`.** `metadata.echo_model` (single sensing, ISAC) and
  `metadata.sensing.echo_model` (scenarios) state the echo legs (Sionna:
  LoS, specular, refraction) and that targets are rigid translating bodies
  (no rotational / micro-Doppler); the mock states its LoS-only model. The
  warning when scattering / diffraction is requested stays.
- **#36 `link_rule`.** `metadata.sensing.link_rule`, the sensing dataset
  manifest's `conventions.link_rule` and the README state that link SNR,
  range sum and Doppler come from the single strongest direct echo, else
  the strongest multipath echo (`multipath` true).
- **#25 `sensing.direct_path` (direct path / self-interference residual).**
  `{colocated: {mode: keep | ideal_cancel | residual, residual_db: -60},
  bistatic: {mode: keep | reference_cancel, residual_db: -40}}` treats each
  TX → sensing-RX link's direct path (the background's `los` path, H1 when
  solved else H0) in the CFAR map, the H0 threshold calibration (scenario
  and ensemble sources alike), `h0_frame(..., direct_path=)` and the channel
  export: removed, or scaled to its power + `residual_db`. A co-located RX
  (<= 1 m) without a solved LoS gets a fixed -30 dB coupling, a bistatic RX
  without any background a free-space LoS with both devices' element gains
  and the LoS polarization factor (a cross-polarized pair gets none). Both
  modes default to `keep`, the v0.1.16 map: as solved, so an RX exactly at
  its TX (the usual monostatic setup) has no traced LoS and no leakage,
  and one 1 µm to 1 m away has the full free-space leakage; `residual`
  gives either a finite leakage. `h0_frame` needs `frequency_hz` only to
  synthesize a co-located leak. On a bin-centred link
  the direct cell moves by residual_db to within 1.4e-14 dB (noiseless,
  mock and Sionna) and 0.011 dB with noise at -20 dB; `ideal_cancel` gives
  the noise-only run's cell P_FA exactly (138 / 102,400 vs 334 with keep).
  `metadata.sensing.direct_path` records the modes and, per link, the
  source and direct power before / after.
- **#29 Leak-proof dataset split and observation / truth layout.**
  `split.unit` `frame` (default) | `result` (every frame of a result in one
  split) | `trajectory` (every result flying one target trajectory: the
  sha256 of the scene trajectories, a parked co-target entering as its
  position, when they reproduce the stored frames, else of the stored flown
  path, else the result; a retrack result shares the unit of the solved run
  its chain of retracks started from, `retrack_of:<root id>` under `result`
  when that run is not exported, also when an intermediate retrack is
  deleted or not exported) with
  the units, their keys and splits in `manifest.split`; `layout:
  "separate"` writes `observations.<fmt>` (node kinematics, measured range /
  Doppler and bins, NaN unless `detected`, `detected`),
  `observations_detections.<fmt>` (the truth-blind stored CFAR detections,
  see #26; `detection_index` is the row's rank in the frame's truth-blind
  subset, so the file does not change when only the oracle gate moves),
  `truth.<fmt>` (labels, solver truth, estimates) and
  `truth_summary.json` (the truth-scored run statistics and label balance,
  which leave the manifest) instead of `links.<fmt>`, joined on (result_id,
  frame_index, tx_id, rx_id, row); the README follows the layout and the
  split unit. `channel.npz` gains a `split` array and the component
  `direct` (#25). An offline detector + tracker replay that reads the
  observation files gives bit-identical output after `truth.*` is deleted
  or overwritten with NaN / +1000 m. The observation rows still follow the
  links layout (one row per link and target), and `detected` with its
  measured values comes from the oracle measurement model.
- **#26 Truth-free association.** `tracking.association` `oracle`
  (default, the v0.1.16 labels) | `nn` | `gnn` | `jpda` with
  `association_gate_chi2` (9.21) on the joint range-sum / Doppler innovation
  (`association_measurements`, both by default; a row without Doppler is
  gated at the same tail probability for one dof): the tracker associates
  the frame's unlabelled measurements (CFAR detections, one per map peak,
  from the truth-blind subset only: per link the first
  `max_detections_per_link` stored cells, never the cells the oracle gate
  added after them, so moving the gate leaves the input unchanged; in
  threshold mode the detected link reports without labels) per link with
  R from the measurement's SNR only (a CFAR detection's `snr_est_db`; in
  threshold mode, which has no estimate, the report's `snr_db`, the true
  SNR). The rule is implemented
  once, in `sensing_detection.truth_blind_detections`, with the cap of
  `metadata.sensing.options.detection.max_detections_per_link` (256 when
  absent). `nn` is greedy by d²,
  `gnn` takes the maximum-cardinality least-d² assignment (scipy), `jpda`
  is a single-scan JPDA over the maximum-cardinality joint events with
  moment-matched updates. Tracks start without labels from a 4-ellipsoid
  anchor search (anchors from the 12 fullest ellipsoids) with leverage,
  chi-square, support (min(2, G − 4) further ellipsoids) and Doppler fit
  tests (the worst Doppler is dropped and the velocity refitted); the
  start's velocity variance follows the Doppler fit (≥ 25 (m/s)²). With 4
  or 5 ellipsoids a track still starts, but on weaker evidence (a
  4-ellipsoid start rests on the anchors' χ²(1) range test, skipped at
  leverage > 0.99, and the Doppler fit; a 5-ellipsoid start on one
  supporting ellipsoid), so such layouts start clutter-only tracks more
  readily than 6 or more. The start search is bounded (0.01 s on 4 TX ×
  16 RX), as is the CFAR peak search (26 ms for 1024 detections per link
  on 16 links). Each target is reported from its labelled track that
  took the most measurements in the frame (`duplicate_track_frames`
  counts frames with several); on the mock Grid S CFAR case gnn tracks at
  1.19 m median. With `nn` / `gnn` / `jpda` the default tie-break
  `ground` still applies to an unlabelled track when every target of the
  run is a car or human (else `highest`): use `highest` or `prior` for a
  truth-free run. Frames store
  `SensingFrame.association` (measurements with evaluation-only origins,
  tracks, assignments, JPDA weights) and estimates add `track_id`,
  `assoc_assigned`, `assoc_misassociated`, `assoc_missed` (truth-scored),
  with run totals in `metadata.sensing`. On the same detection list with
  injected false alarms and a multipath ghost, the nn / gnn assignments and
  scores equal an independent numpy reference on 29 of 29 track-frames
  (the solvers equal a brute force on 575 random gate tables, where GNN
  differs from NN on 90). JPDA equals GNN when no gate is shared. +10 dB on
  every true echo leaves a non-oracle CFAR run bit-identical.
  `sensing.fusion.tie_break` `ground` (default, actor kind = oracle) |
  `highest` | `prior` (`prior_z_m`) picks the fusion root without a prior.
- **#27 EKF covariance, NIS / NEES and filter options.**
  `tracking.diagnostics` stores per frame `track_covariance` (the 21
  upper-triangle entries of P), `track_innovation` (ν, S per accepted
  scalar), `track_nis` / `track_nis_dof` and the evaluation-only
  `track_nees` / `track_nees_pos`, with mean NIS, ANEES and in-95 %
  fractions per target. NIS covers the accepted scalars only (gated ones
  are counted in `track_gated`); the ANEES intervals are χ²(dof·N_eff)/N_eff
  with N_eff = N(1 − ρ)/(1 + ρ) (`nees_n_eff`, `nees_pos_n_eff`), ρ the
  lag-1 autocorrelation r of the NEES series plus the short-run bias
  (1 + 4r)/N and half its standard error √((1 − r²)/N), clipped to
  [0, 0.99]. The interval is approximate: on consistent AR(1)-correlated
  NEES series (dof 6, 1000 runs per case) the mean falls outside it in
  3.4–5.1 % of the runs at 50 frames and 3.4–4.5 % at 300 (nominal 5 %),
  in 2.6–8.5 % at 10 and 2.8–8.4 % at 20 frames, and in about 3 % for an
  uncorrelated short run. `tracking.r_inflation` (1) scales R,
  `process_model: "singer"` (`singer_tau_s` 2 s) uses Singer-equivalent
  process noise on the 6-D state, and `filter` `iekf` (`iekf_iterations` 3)
  or `ukf` (α 1, β 2, κ 0) replace the scalar EKF step. Over 100 Monte
  Carlo runs of a DWNA flight with four links, the position ANEES is 3.006
  (EKF, 300 frames), 2.960 (IEKF) and 2.961 (UKF, 100 frames), inside
  χ²(300)/100's 95 % interval [2.54, 3.50]. NEES recomputed from the stored
  covariance agrees to < 1e-9.
- **#28 Retrack.** `POST /projects/{id}/results/{result_id}/retrack` reruns
  the fusion + tracker of a stored scenario result (no solve) on external
  detections (`frame_index`, `tx_id`, `rx_id`, `range_sum_m`, `doppler_hz`,
  `snr_db`, optional `sigma_range_m` / `sigma_doppler_hz`; R never from the
  truth; explicit σs are scaled by √`r_inflation` too, and an omitted
  `tracking` reuses the source's) with optional `tracking`, `association`
  and `fusion`, and stores a new scenario result (backend `retrack`,
  `metadata.retrack` with the source, `detections_sha256`, options,
  `labels` and `measurement_noise`; `request_hash` set). Its frames keep the
  source's link reports and nodes and drop echoes, background, CFAR
  detections and `rcs_seed`; its detection statistics count the request
  rows. Each row is one measurement (no peak consolidation: send one row
  per map peak). Oracle replays need the rows' `target_id` (accepted, left
  out of the published schema); fully unlabelled nn / gnn / jpda rows get
  evaluation-only labels from a 3σ-plus-one-cell truth gate. Rows fuse as
  noisy measurements unless they repeat a noise-free source's own
  measurements. Limits: 100,000 rows, 1024 per frame and link, bounded
  `snr_db`, `sigma_*`, `range_sum_m`, `doppler_hz` and `singer_tau_s` ≥
  1e-3 s (400 / 422, no server error). A run's own detections reproduce its
  estimates bit for bit (threshold and CFAR, mock and Sionna, oracle and
  nn), and a retrack of only the monostatic link reports of a mock
  threshold run equals an independent per-target replay of those links
  (`test_subset_retrack_matches_an_independent_replay`).
  `SensingTracker.track_frame` is the shared pure step. Retrack results
  are not solved runs: auto-prune (`SEAM_AUTO_PRUNE_KEEP`) never removes
  them, a retrack never prunes its source, and
  the channel export and the H0 ensemble answer 400 naming the source.
  `metadata.retrack.root_result_id` names the solved run a chain of
  retracks started from.
- UI: Paths panel "Deterministic"; scenario sensing "Deterministic RCS
  solver" and "RCS seed" (fixed / per frame / per CPI); the sensing summary
  shows the echo legs and seed policy, the frame readout the echo seed.
  Scenario sensing "Co-located leak" / "Bistatic direct" (#25) with the
  summary's direct-path line; the sensing-dataset dialog's "Split" (none /
  frame / run / trajectory) and "Layout" (combined / observations + truth)
  selects (#29). Tracking: "Association", "Assoc. gate χ²", "R inflation",
  "Filter", "Process" (DWNA / Singer τ), "Tie-break" and "Diagnostics
  (NIS / NEES)" (#26, #27), the association / ANEES line under the EKF
  table, NIS and misassociations in the frame readout, and "Retrack loaded
  run" (#28; run history marks those runs `retrack`).

### Changed

- **#33 Static ITU groups carry their library slab thickness.** The
  compiler writes a static ITU group with a library thickness as an
  `itu-radio-material` bsdf (`mat-itu_*`, with its `type`, `thickness` and
  `color`; a null thickness keeps the v0.1.16 `diffuse` bsdf) and
  `itu_solver_params.thickness_m` into the manifest (override variants:
  their `thickness_m`; actors: `actors[].thickness_m`), and the backend
  sets it on the loaded material. The still render
  (`POST /projects/{id}/render`) loads these bsdfs and draws a static ITU
  group in its preview color, as v0.1.16 did; actor and override-variant
  bsdfs stay neutral gray, as in v0.1.16.
  Until now every static ITU surface solved as Sionna's 0.1 m default slab,
  so **the paths, echoes, backgrounds and coverage of every Sionna run with
  ITU materials change** (reflection too: a 0.30 m concrete slab reflects
  −8.09 dB at 3.5 GHz normal incidence, the 0.1 m default −7.49 dB; with
  the library scattering coefficient 0.2 a Sionna run gives −8.27 dB, the
  slab model to 2e-6 dB). On the `isac_drone_fr1` demo the comm link gains
  move by up to 0.61 dB and the co-located H0 totals by 0.60 dB, while the
  bistatic H0 totals move by < 0.001 dB and the drone echoes not at all. The
  manifest gains `compiler_version` 2 and a projection without it
  recompiles once, with a warning that names the compiler upgrade when the
  material bindings and visual files are unchanged (otherwise the v0.1.16
  message for the change). Static groups and actor materials whose library
  thickness is null (metal, ground, asphalt, …) keep the 0.1 m default.
  Every run, playback and alternate engines included, reports them in one
  warning (`rf: material <ids> has no thickness; solver default 0.1 m
  used`) that names the union of the materials its solves named; a solve
  that hides the sensing targets' meshes (echo, background, comm with
  targets) leaves out a material only those targets use, so a sensing run
  can name fewer materials than a paths run. Materials that share one ITU
  built-in use the thickness of the first static group (without a per-prim
  thickness override) in the XML and the solver alike, with a warning when
  the static groups' thicknesses differ; actor materials never decide it.
- Result metadata gains keys on every run: `solver_inputs` (all result
  kinds above), `echo_model` (sensing, ISAC; `metadata.sensing` of
  scenarios) and `link_rule` (`metadata.sensing`); single-sensing metadata
  also `rcs_solver` / `path_solver`. The dataset
  manifest's `conventions`
  gains `link_rule` (and each `results[].sensing` the scenario's
  `echo_model` and `link_rule`). Frames, link reports and estimates of runs
  without the new options are unchanged, and `config_snapshot`,
  `sim_config_hash`, `sensing_request` and `request_hash` stay the v0.1.16
  values (the new options are left out while at their defaults): with only
  v0.1.16 options, 14 mock runs (scenarios with and without background /
  CFAR / tracking, single sensing, ISAC, coverage, paths, pd curve, H0
  ensemble) and the Sionna free-space scenario, sensing and paths runs
  serialize byte-identically to v0.1.16 once these keys and the wall-clock
  `solve_s` fields are set aside. A golden test
  (`tests/test_trackb_p1_v0116_golden.py`, data generated on v0.1.16) pins
  the default EKF estimates, link reports, CFAR detections and dataset
  columns to 1e-9 relative.
- **#29 Sensing dataset manifest and zip.** The manifest gains `files`, the
  sha256, size and role (`meta`, `combined`, `observation`, `truth`) of
  every other zip entry, so `manifest.json` is now the last entry of the
  zip (the response's `files` list keeps its order). Column roles are now
  `meta` | `observation` | `truth` | `label` | `estimate` (was `meta` |
  `feature` | `label` | `estimate` | `track`): e.g. `snr_db`, `doppler_hz`,
  `bistatic_range_m`, `pd` and the angles are `truth`, the node kinematics,
  measured values, bins and `detected` are `observation`, `target_id` and
  `reason` are `label`, `position_true` / `velocity_true` are `truth` and
  the track columns `estimate`; echo / background path columns are `truth`.
  Column names, order and every table value of the default export (split
  unit `frame`, layout `combined`) are unchanged (npz arrays, csv and
  parquet bytes identical to v0.1.16); the README's role section follows,
  and its quick-start example now trains on the observation columns
  (`measured_range_m`, `measured_doppler_hz`) instead of the truth columns
  `snr_db` / `bistatic_range_m`.
- **#26 / #27 tracking metadata.** `metadata_dump` now also leaves out
  default-valued v0.1.17 fields inside nested options, so
  `metadata.sensing.options.tracking` of a run without the new tracking
  keys is the v0.1.16 dict; `tracking_model` names the chosen filter,
  process model, R inflation and association (the v0.1.16 sentence while
  all are default).

### Notes

- Live acceptance on the `isac_drone_fr1` demo (16 links, NR 30 kHz CFAR,
  `background: h0_removed`, 20 frames at 0.2 s): with the v0.1.17 options
  of a receiver's view
  (`association: "gnn"`, `diagnostics`, `rcs_seed_policy: "per_frame"`,
  co-located `direct_path` residual −60 dB) the Hann map without clutter
  removal detects 101 of 320 link frames and the truth-free tracker never
  starts (the drone's echo is its own CFAR peak on at most 4 of the 16
  links of a frame, among about 408 peaks). With `mean_subtract` 317 of
  320 are detected; the oracle tracks at 0.83 m median (p90 2.96 m) and
  gnn at 1.07 m (p90 3.82 m, final 1.63 m; 86 measurements taken, 4
  misassociated, 236 missed; 2 track starts, 13 `duplicate_track_frames`).
  jpda gives 1.11 m (88 / 2 / 232), a range-only gate 1.21 m (192 / 46 /
  171, 3 starts), and `r_inflation` 25 keeps one track (gnn 1.03 m, p90
  1.49 m, 252 / 39 / 104; jpda 1.06 m). The EKF stays far from
  consistent: position ANEES 2334 for the oracle against a 95 % interval of
  2.02–4.16 (N_eff 20), 104 for gnn against 1.41–5.18 (N_eff 6.4), 36 with
  `r_inflation` 25 against 0.93–6.27 (N_eff 3.1): on NR maps the SNR rule's
  R is far below the CFAR peak scatter. The guide's tracking section has
  the table.
- Documented limitations: the CFAR measurement model (R from the peak's
  `snr_est_db` without a floor, the `mean_subtract` Doppler bias near 0 Hz
  not modelled) leaves truth-free tracking on Sionna NR maps unreliable
  (no start without clutter removal, most drone peaks missed, a duplicate
  track, ANEES far outside its interval), and a uniform `r_inflation`
  does not make the filter consistent; a map-fitted measurement model is
  out of scope for v0.1.17. `rcs_seed_policy` `per_frame` / `per_cpi` pay
  a kernel recompile per new seed (#17).
- A retrack of those runs' own association measurements with their labels
  reproduces their estimates and association records bit for bit (7,777
  rows, gnn and jpda, 0.14–0.15 s per frame, no solve; an oracle retrack of
  the detected link reports 0.02 s per frame). Without labels (truth-gate
  labels) the same truth-blind rows give the live track errors with gnn
  and nn (1.07 m median, 86 taken, 0 misassociated, 232 missed by the
  truth-gate labels) and jpda (1.11 m); the four monostatic links alone
  (1,907 rows) start one track at frame 13 and hold it at 1.39 m median
  (12 taken, 68 missed, ANEES 182 against 1.12–5.79). An observations-only
  replay of the separate dataset layout of these runs reproduces every
  association record (#29).
- The null-thickness warning (#33) on that demo: a paths run names
  `ground_28ghz, metal` (the UAV mesh is in the scene), a sensing run with
  comm paths only `ground_28ghz` (its echo and comm solves hide the UAV).
- Cost of the v0.1.17 options on that demo (wall time of the POST with the
  result stored, median of up to four runs, RTX 4070 SUPER): +0.17 s per
  frame (+18 %, 1.11 against 0.94 s) without clutter removal (gnn over
  about 408 map peaks per frame) and +0.07 s (+7 %, 1.10 against 1.03 s)
  with `mean_subtract` (about 390 peaks), results 28–30 % larger (9.1
  against 7.1 MB and 8.6 against 6.7 MB: the association records); the
  three deterministic solvers +6–11 % per frame (oracle 1.09 against
  1.03 s, gnn 1.22 against 1.10 s) and +42 MiB whole-GPU peak (2,127
  against 2,085 MiB, `nvidia-smi` sampled every 0.2 s).

## [0.1.16] - 2026-10-14

Track B: signal-level drone-echo detection (P0). Every new option is off by
default, and a run without it returns and stores exactly what v0.1.15 did.

### Added

- **#23 `sensing.waveform` (OFDM numerology).** `WaveformOptions` (`scs_hz`,
  `n_fft`, `n_active_sc`, `cp`, `symbol_duration_s`, `symbols_per_cpi`,
  pilot lattice `subcarrier_step` × `symbol_step`) on scenario sensing, ISAC,
  sensing coverage, pd-curve and channel analysis. With a waveform the
  coherent integration is the pilot REs per CPI, `cpi_pulses = K × N`
  (`10log10(K N)` dB, so it follows `cpi_s`: +6.99 dB from 10 to 50 ms), the
  noise floor is taken over `B_occ = n_active_sc × scs_hz`, and the range
  (c / B_occ bistatic) and Doppler (1 / (N T_p)) resolutions come from the
  grid. `detection_constants` adds `b_occ_hz`, `n_re_per_cpi`,
  `symbols_per_cpi`, `symbol_duration_s`, `pilot_fraction`, `grid_k`,
  `grid_n`, `n0_dbm_per_re` and `numerology`. Presets: NR 30 kHz 51 PRB
  (612 × 280 = 171,360 RE, 52.34 dB) and Grid S (256 × 16 = 4096 RE,
  36.12 dB). An explicit `cpi_pulses` that differs from the grid is
  overridden with a warning; without a waveform, an explicit `cpi_pulses`
  with a non-default `cpi_s` warns that the gain does not follow `cpi_s`.
  Sensing coverage and pd-curve gain a `cpi_s` request field (default
  0.01 s) for the numerology. A waveform whose symbols do not fit `cpi_s`,
  or with more than 10⁸ pilot REs per CPI, answers 400 before any solve on
  every route (scenario, ISAC, coverage, pd-curve). Channel analysis has no
  `cpi_s`: its numerology covers `symbols_per_cpi` symbols (else 10 ms).
- **#21 `sensing.background` (H0 / H1 background paths).** Per frame, a
  PathSolver solve of the TX → sensing-RX links with the target actors
  removed (H0, `background_h0`) and/or as absorbers (H1, `background_h1`),
  diffuse reflection on by default (the RCS solver traces none), plus
  `background_meta` (mechanisms, seed, cache hit, per-link power, `stored`,
  `error`). `cache: "static_nodes"` solves once while nodes and non-target
  actors stay put; `deterministic: true` by default; `max_paths_per_link`
  (default 256) keeps the strongest paths per link, dropped before the
  solver paths become rows, with one run warning counting the rest;
  `store` (default `"h0"`) keeps H0 in the result while H1 feeds the CFAR
  map in memory only (`"both"`, `"none"`). A failed background solve is
  never cached. Scenarios without a sensing target are allowed when the
  background is on.
- **#22 `include_channel` / `include_background_paths` (sensing dataset
  export).** `channel.npz` with complex64 slow-time CFR tensors
  `H[row, symbol, subcarrier]` per (frame, sensing link) and component
  (`echo`, `background_h0`, `background_h1`, `total`) on the pilot or active
  grid, an optional thermal-noise array keyed by seed (the same noise the
  run's CFAR map used) and the LS estimate. Echo rows gain `a_re`, `a_im`,
  `tx_power_dbm`, `interaction_types`, `rf_material_ids`, `prim_ids`
  (manifest `schema_version` 2 only for these opt-in exports); `background.*`
  tables hold the stored H0 / H1 rows. The response counts
  `num_background_rows`, `num_channel_rows` and `channel_elements`.
  Components that need an H1 the run did not store (`background_h1`,
  `total`, `pilot_ls`) answer 400.
- **#24 `sensing.detection` (delay-Doppler map and CFAR).** `mode: "cfar"`
  builds each link's delay-Doppler map from echo + background + thermal
  noise on the waveform's pilot grid (Hann or rect window, zero padding,
  optional mean subtraction and zero-Doppler notch) and runs 2-D CA- or
  OS-CFAR with an analytic threshold from `pfa_cell` or one calibrated on H0
  frames (`h0_result_id`, per cell or per frame with `system_pfa`; the
  calibration noise has its own stream, 0x5EA031, and `system_pfa` needs an
  H0 source covering every link of the run). Notched rows, and with
  `mean_subtract` its 0 Hz row (notched) and every row it empties, do not
  train the CFAR; a cell with fewer training cells is mapped onto the N_t
  scale. Every detection is stored in `SensingFrame.detections`; a link
  detects when a detection falls inside the oracle gate around the cell
  nearest its echo (`detection_index`, reason `cfar_miss` otherwise), and
  the run reports the achieved cell, link-frame and system P_FA with
  Clopper–Pearson intervals (the cell one at the effective sample of the
  per-map dispersion). Maps over 2²⁴ cells, a Hann axis of one pilot, a
  notch over every row or a tested row without training cells answer 400.
- **#30 `POST /simulate/sensing-background-ensemble` (H0 calibration
  ensemble).** Re-solves the H0 background of one stored scenario frame per
  realization: realization 0 nominal, later ones with seeded radio-material
  eps_r / sigma scales, one position offset per node site and a CFO per
  bistatic sensing RX. Stores the paths and the seed only; H0 noise frames
  are redrawn on demand bit for bit. New result kind
  `sensing_background_ensemble` (listed, labelled and pruned like the
  others), read back with `GET /results/sensing-background-ensemble`
  (`summary=true` leaves out the paths). A realization whose solve fails
  answers 400 instead of storing an empty H0.
- **Frontend.** Scenario ▸ Sensing gains a Waveform preset (None, NR 30 kHz
  51 PRB, Grid S), Background (Off, H0, H1, both), Detection (Threshold,
  CFAR) with P_FA per cell, Clutter removal (Auto = mean subtract when a
  background is on) and the CFAR threshold source (analytic, an H0
  ensemble or a background-only H0 run); the run readouts show the
  numerology, the background solves and the achieved P_FA, and the run
  history lists the `sensing_background_ensemble` kind.

### Changed

- `pydantic>=2.12` (was 2.7): the stored v0.1.16 fields use
  `Field(exclude_if=...)`, which pydantic 2.11 ignores (it would dump the
  fields as null and break `/openapi.json`). `pip install` upgrades an
  older pydantic to satisfy the floor.
- Sensing can be enabled on a scene without a sensing target when a
  background is solved; the run is then background-only (H0), and the UI
  switches Background to H0 for such a scene.
- Stored results: the new `SensingFrame` and `SensingLinkReport` fields are
  left out of the JSON while unset, so results of runs without the new
  options are byte-identical to v0.1.15.

### Notes

- The pilot lattice (`subcarrier_step`, `symbol_step`) replaces a scalar
  pilot fraction: Grid S (comb-5 in frequency, every 9th symbol) needs both.
- `WaveformOptions.symbol_duration_s` exists for grids whose symbol is not
  an NR one (Grid S: 1/14,400 s).
- `background.deterministic` and `max_paths_per_link` come with the
  background solve (#32(a) for the background only; the RCS solver is
  unchanged).
- A cached background frame stores no paths; `background_meta` names the
  frame that holds them.
- CFAR detections live in `SensingFrame.detections` (they belong to a map,
  not a target); a link report points at its match with `detection_index`.
- The held-out P_FA acceptance test is #30's, with the beta-binomial
  interval (n_cal 10,000, P_FA 1e-2: 74–129 alarms); calibration reports use
  Clopper–Pearson.
- The calibrated threshold is `sorted(values)[n - floor(n p)]`.
- Ensemble material perturbations are applied in memory for one solve and
  restored; the stored project and its RF projection are never written.
  `scope: "prim"` answers 400 (material groups are merged meshes).
- The channel-export noise seed defaults to each result's
  `sensing.noise_seed`, so the exported noise is the noise its CFAR map used.
- The extended echo columns appear only in exports with `include_channel` or
  `include_background_paths`; default exports keep schema version 1.
- The existing CFR helpers (`channel_analysis.compute_cfr`,
  `material_impact._cfr`, `aodt_export._cfr`) are unchanged; new code
  synthesizes through `channel_synthesis.synthesize_cfr`.
- In CFAR mode the measured range and Doppler come from the map, and
  `measurement_noise` is ignored with a warning.
- `detection.mode "cfar"` requires `sensing.waveform`.
- The background ensemble solves with the source run's backend, and a
  realization without a material or position draw (nominal, or CFO only)
  reuses realization 0's paths instead of solving again.
- A moving target re-solves H1 every frame. On the `isac_drone_fr1` demo
  (16 links, mode `both`, CFAR, 8 frames) the defaults (256 paths per link,
  H1 not stored) take 1.2 s per frame for a 4.6 MB result, against 11.1 s
  and 403 MB with every path kept and H1 stored.
