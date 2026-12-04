# Going further: optional knobs, stored configs, theory and the API

> **English** · [한국어](going_further.ko.md)

**Level: Advanced.** The [15-minute tutorial](../../TUTORIAL.md) keeps one path per
step. This guide holds what it leaves out: the optional AI and calibration features,
the solver knobs, presets and stored configs, the radio-map variants, the theory
behind the channel metrics, the figure export for papers, and the classic Scenario
playback and UE trajectory cards. Each section is named after the tutorial step it
extends. Most of it needs the **Advanced** level: press **Advanced** in the toolbar.
Endpoints that have no UI button are listed in the README section
[Programmatic API](../../README.md#programmatic-api-endpoints-without-ui-buttons).

---

## 2. Assign one material: going further

(Optional) In the **AI Assist** tab, pressing *Suggest RF materials (all unassigned)*
makes a rule-based provider propose candidates (e.g. `window_01 → itu_glass`, with evidence shown).
On each card, only after you **Approve / Reject / Edit** and then press **Apply decisions (N)**
does it actually apply. Nothing is auto-applied.

**(Optional) Bulk-assign with a natural-language rule.** Instead of getting a proposal
one prim at a time, if you put a **single natural-language instruction** such as "windows are glass,
walls whose name contains concrete are itu_concrete" into the rule input of AI Assist
(`POST /api/projects/{id}/ai/generate-rules`), it turns into a reviewable list of
**assignment rules**. Each rule is of the form `strings to include in name → RF material id`
(case-insensitive substring match), and rules pointing to a material not in the project library
are discarded with a warning (the model cannot create a material that doesn't exist). After you
check and edit the rules, pressing **Apply rules (N)** (`POST …/ai/apply-rules`) brings the matched
prims into the **exact same review/apply screen** as ordinary proposals, with `rule_assigned` as the
rationale, and the scene does not change until you approve. Prims you already **rejected** are kept
as-is and are not proposed again.

**(Optional) Get an explanation of validation results.** If you're unsure what the warnings from
**Validate** mean and what to do about them, press **Explain with AI** in the Validation panel (`POST …/ai/explain-validation`).
It runs scene validation and then explains each issue in plain language (e.g. "3 prims are unassigned,
and at 28 GHz the ITU ground material is out of band, so change it to `ground_28ghz`"). It is a
read-only feature that never changes the scene, and each issue comes with `suggested_actions`
(recommended actions) that the UI shows with one click. If there is no AI server, the rule-based
provider returns a template explanation built from the issue code.

**(Optional) Import a measurement CSV.** Paste measured link data (receive position + measured path gain)
as CSV and import it via `POST /api/projects/{id}/calibrate/measurements/import-csv` to parse it into a
`MeasurementSample` list (with the number of skipped rows and warnings), which you can later query again
via `GET …/calibrate/measurements`. These measurements become the input for the material calibration
and RF disambiguation above.

**(Optional) RF disambiguation — distinguishing visually identical materials via measurements.**
Materials that look identical to the eye, like glass, yet differ greatly in RF penetration loss
(about 2.5–23.6 dB at mmWave) cannot be told apart by camera/texture name alone. If you feed in
a few candidate materials and the measured per-link path gain and call
`POST /api/projects/{id}/calibrate/disambiguate`, it binds each candidate to the relevant prim,
re-simulates, and returns the candidate with the lowest RMSE against the measurements
(`best_material_id`). If the RMSE difference between candidates is less than 0.05 dB, it judges
that location as indistinguishable, leaves `best_material_id` empty, and returns an "indistinguishable"
warning (add a measurement closer to the prim). The actual material separation happens on the Sionna
backend; the mock is for testing the flow.

**(Optional) Impact evaluation — how important is this material to the link.**
`POST /api/projects/{id}/analyze/material-impact` solves the same TX→RX in both the assigned-material
scene and a single baseline-material scene (`baseline_material_id`, default `itu_concrete`) and returns
per-location **NMSE / cosine similarity / dRSS / capacity (Mbps)** (KICS 2026). If NMSE is close to 0 dB
and dRSS is large, that location means getting the material right matters, whereas if NMSE is very low and
cosine≈1·dRSS≈0, it means the geometry/LoS dominates the link and the material effect is small
(locations exceeding `sensitive_nmse_db`, default −60 dB, are marked material-sensitive).

---

## 3. Path simulation: solver knobs, presets and stored configs

In the **Global** section of the **Simulation** panel you can adjust **Backend** (auto/mock/sionna),
**Frequency** (default 28 GHz), **Seed**, and so on. The **Paths** section has
**Max depth**, a **Samples / it (log 10)** slider, and mechanism checkboxes (Line of
sight, Specular reflection, Diffuse reflection, Refraction, Diffraction, Edge
diffraction, Lit-region diffraction). To clear the rays, use **Remove**.

**Accuracy presets (Preset).** Instead of tweaking solver knobs one by one, picking a
representative deployment scenario from the **Preset** dropdown sets the relevant knobs at once:
**28 GHz Indoor Lab** (depth 5, reflection+refraction+scattering, 0.25 m grid), **28 GHz Outdoor Campus**
(depth 3, reflection+scattering, 2 m), **3.5 GHz Urban Macro** (depth 4, reflection+refraction+diffraction, 5 m),
**60 GHz Indoor** (depth 4, reflection+refraction, 0.25 m). A preset changes both the path settings and the
radio-map grid together, and does not touch the backend/TX/RX selection. If you change a knob by hand it
automatically switches to **Custom**. A preset is only a starting point, not the right answer, so if you have
measurements, reduce the residual with material calibration.

**Stored configs.** A project can store several simulation configs; the Sample Demo has **Default 28 GHz**
(`default`, the one a project opens with) and **Sensing demo (3.5 GHz)** (`sensing_fr1`). They are listed at the
top of the **Preset** dropdown, under *Stored configs*. Picking one loads it unchanged into the Paths and Radio
map settings, and every solve after that runs with it and tags its result with the config's id (the line below
the dropdown reads *Results tagged `sensing_fr1`*). Editing a knob switches the dropdown to **Custom** as above
and adds *(edited)* to that line; the id stays. With `sensing_fr1` active, the button at the bottom of the panel
reads **Save to stored config "Sensing demo (3.5 GHz)"** and writes your edits back into that config; with the
first config active it is **Save as project default**, as before.

---

## 4. Radio map: SINR, region refinement and the mesh radio map

**Multi-TX SINR·serving-cell map.** If there are multiple TX in the scene, set **Metric** to
**SINR (multi-TX)** (`sinr_db`) to draw a true-SINR (`S/(I+N)`) map that reflects co-channel interference. In this case the result also
carries the **serving TX** of each cell (the strongest TX at that cell) (`serving_tx`), so you can
color-distinguish which cell is served by which base station (in a single-TX scene, SINR falls back to SNR).

**Region refinement.** If you want to look at just a region of interest more finely, you don't need to
re-solve the whole map — specify that region's center/size (`center_xy`/`size_xy`) and recompute with a
smaller **Cell size**. Cells that weren't computed are left blank rather than fabricating a value.

**Mesh radio map (surface coverage).** To paint coverage **onto actual wall/floor/road surfaces** instead
of a horizontal plane, select the target prims, open the **Mesh radio map** section of the
**Results** panel and press **Run mesh radio map**
(`POST /api/projects/{id}/simulate/mesh-radio-map`). It places a probe receiver at each triangle's center,
lifted slightly along the face normal, and solves; if the triangles exceed the budget (`max_triangles`,
default 2000) it samples one every k. The 3D view drapes the color directly over the facades/floors, so
you can spot coverage blind spots right on the surface.

---

## 6. Channel analysis: live parameters and theory

### Live parameters — adjust parameters instantly → auto re-analysis

In the **Live parameters** block of the Channel analysis panel, you can directly adjust the following
values via sliders/inputs: **Frequency (GHz)**, **Bandwidth (MHz)**, **TX power (dBm)**,
**Noise figure (dB)**, **SCS (kHz)** (subcarrier spacing; 15=LTE, 30=5G FR1 default,
60/120 also selectable). When you change a value, **if the current TX↔RX pair is already analyzed,
it re-analyzes automatically** (debounced), and the Link budget and metrics refresh immediately. Next to
SCS, the **N_RB** (number of resource blocks = ⌊BW/(12·SCS)⌋) at the current bandwidth is also shown.
The **Reset to config** button restores these values to the current solver settings and TX device values.

### 3GPP measurement metrics (one-line summary)

Along with RSS·SNR·SINR·path loss, the Link budget shows 3GPP TS 38.215 style measurement quantities:

- **RSRP** (Reference Signal Received Power): average received power per resource element (RE) =
  `RSS − 10log10(N_sc)`. The wideband RSS distributed evenly over the occupied subcarriers.
- **RSSI** (Received Signal Strength Indicator): total in-band received power = signal+interference+noise
  linear sum (in a multi-TX scene it also includes interference power).
- **RSRQ** (Reference Signal Received Quality): link quality = `N_RB·RSRP/RSSI`;
  the signal-dominated upper bound ignoring interference/noise is `10log10(1/12) = −10.79 dB` (with interference, below that).

### Multi-TX co-channel interference (SINR)

If there are multiple TX in the scene, it takes **the sum of the ray-traced received power that every TX
other than the serving TX creates at the RX** as co-channel interference `I`. In this case the Link budget's
**SINR = S/(I+N)** becomes lower than the noise-only SNR, the **interference power** and the
**number of interferers (num_interferers)** are also shown, and RSSI·RSRQ·Shannon capacity all reflect this
interference. If there is no interfering TX, it falls back to `SINR = SNR`. It assumes a
**full-buffer worst case** where all interfering TX transmit simultaneously on the same resources
(no scheduler/partial-load model), and the serving cell can be changed by TX selection.

### Exporting figures for papers

- All figures render in a **white background · Times New Roman (serif) paper style**.
- Each chart frame has built-in **PNG / SVG / CSV export** buttons, so you can save the figure directly
  as a bitmap/vector or extract the raw data as CSV.
- There is also an **Export all (CSV)** button that gets the entire KPI table as a `metric,value,unit` CSV.

### Viewport export buttons — Snapshot vs Render

The camera and film buttons at the top left of the viewport save scene images:

- **Snapshot** (camera icon) — **save PNG as you see it (WYSIWYG).** Exports the current screen (including rays·markers·overlays)
  at the full canvas resolution. Suitable for paper/slide snapshots.
- **Render** (film icon) — **Mitsuba offline render.** Renders (slowly, but) a physically shaded image separately via
  physically based path tracing. Note that this is not the real-time view you see on screen but an
  offline render result.

---

## 8. Actors + scenario: the Scenario playback card

The tutorial runs a scenario from the **Motion** card. In Advanced, the classic
**Scenario playback** card below it adds the **Receiver motion** choice and the
**Sensing (ISAC)** form ([Sensing in 10 minutes](sensing_quickstart.md)):

1. In **Results** mode, open the **Scenario playback** panel (a dock card that starts collapsed:
   click **▸** in its header).
2. Set **Num frames** (e.g. 20) and **dt** (s). Every frame traces its own rays. A receiver that
   has its own route walks it on the same clock (give `rx_001` one in its inspector's **Route**
   section: [trajectory_uav.md §2](trajectory_uav.md)); when a route
   lasts longer than the scenario, the panel offers **Fit to routes**. Once you have run a UE
   trajectory (section 9), a **Receiver motion** select also appears here: keep **Scene routes
   and actors (default)**, or pick *Override with trajectory …* to replay that run instead.
3. Press **Simulate scenario**.
4. With the playback transport (▶ / ⏸, frame slider, ⟳ loop, speed 0.5×–4×), play the timeline
   and check the per-frame **Link metrics** (RSS / SINR / number of paths). The banner at the
   top left of the viewport reads `Scenario · frame 5 / 20 · t = 0.40 s`; while it shows, the
   devices stand at their frame poses and have no move gizmo. **Back to scene** puts them back
   at their saved positions.

---

## 9. Trajectory live rays: the UE trajectory card

The tutorial runs a trajectory from the **Motion** card, with the UE trajectory
card's defaults. In Advanced, the **UE trajectory** card also runs a straight line
that is not saved, sets the point count and follows the terrain
([trajectory_uav.md](trajectory_uav.md) §3 explains every field):

1. In the **UE trajectory** panel of **Results** mode (a dock card that starts collapsed: click
   **▸** in its header), keep **Run:** at **Straight line start → end (not saved)** (the only
   choice while no receiver has a route; it moves `rx_001`, the first receiver, for this run
   only) and set the movement segment (**Start** / **End**), **Num points** and **dt**.
   You can enter start/end directly as numbers, or press
   **⌖ Pick start → end in viewport** to specify them by **clicking two points in the viewport** —
   the first click becomes start, the second becomes end, and you can plot the path while looking
   at the scene geometry as if drawing it.
2. While picking, a **dashed preview line** connecting start→end is drawn in the viewport
   so you can visually confirm the actual movement segment.
3. (Optional) Turning on the **Follow terrain** checkbox snaps each waypoint's z to the terrain
   surface below it and then raises it by the height offset — use it to keep the RX height constant
   on sloped outdoor terrain (turn it off for indoor scenes).

(Optional) Turning on **Live sync** in the **Live & AI** section (collapsed, at the bottom of the
**Simulation** panel) polls the scene every 2 seconds and reflects the device/actor positions in
the viewer.

---

## Related docs

- [../../TUTORIAL.md](../../TUTORIAL.md): the 15-minute tutorial these sections extend
- [simulation.md](simulation.md): paths, radio maps, beamforming and channel analysis in depth
- [materials_and_ai.md](materials_and_ai.md): RF materials, validation and AI Assist
- [trajectory_uav.md](trajectory_uav.md): receiver routes, the UE trajectory card and UAV actors
- [sensing_quickstart.md](sensing_quickstart.md): a first sensing run
