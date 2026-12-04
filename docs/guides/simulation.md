# Simulating: paths, radio maps, beamforming, and channel analysis

> **English** · [한국어](simulation.ko.md)

**Level: Basic.** Basic for the main path; sections marked Advanced need the Advanced level (press **Advanced** in the toolbar). Everything you compute in SEAM Studio happens in **Results** mode: ray paths,
coverage radio maps, MIMO beamforming, and per-link channel analysis. This
guide walks through each solver, the knobs that matter, and how to read the
results. The whole workflow runs on the **Mock backend** if Sionna RT is not
installed, so you can follow along without a GPU.

---

## 1. Results mode layout

Click the **Results** tab in the toolbar. The right sidebar holds the
**Simulation** panel with five collapsible sections — **Global** and
**Paths** open, **Radio map**, **Beamforming** and **Live & AI** collapsed
(click a section title to open it) — plus the **Results** panel (action
buttons, overlay toggles, path table, and further collapsible sections down
to **Run history** and **Exports**). The **Channel analysis**, **Metrics
dashboard**, **UE trajectory**, **Scenario playback**, and **ML dataset**
panels are dockable cards below them. On a new browser profile only Metrics
dashboard starts expanded; click **▸** in a card's header to open the
others. Open the **Panels ▾** menu in the toolbar to float any of them or
dock them to either sidebar, from any mode; its last row, **Reset panel
layout**, puts them all back. Task tabs above the column (**Links**,
**Coverage**, **Motion**, **Data**, **All**) show one task at a time. Basic
hides **Live & AI** and the classic **UE trajectory** and **Scenario
playback** cards behind a `▸ … advanced …` line: switch to Advanced to see
them.

The **Global** section is the shared solver configuration — every solver
(paths, radio map, beamforming, channel) reads it:

| Field | What it does |
|---|---|
| **Preset** | Applies a canonical solver configuration to both Paths and Radio map: `28 GHz Indoor Lab`, `28 GHz Outdoor Campus`, `3.5 GHz Urban Macro`, `60 GHz Indoor`, `28 GHz UAV A2G`. Editing any knob by hand flips it to `Custom`. When the scene stores more than one simulation config (the Sample Demo's `Default 28 GHz` and `Sensing demo (3.5 GHz)`), they come first, under **Stored configs**: picking one loads it unchanged into Paths and Radio map, and every solve then carries its id as the result's `simulation_config_id` (shown below the select as *Results tagged …*, with *(edited)* once a knob changes; the id stays). A project opens on its first stored config with the environment preset's solver and grid fields laid over it, so on a project whose first config differs from that preset the line reads *(edited)* right after opening; picking the config loads it unchanged. **Save as project default** (below the panel) writes the Paths config back into the stored config it came from: while a later stored config is active the button reads **Save to stored config "…"** and keeps that config's id and name; with the first one active it saves the project default as before. |
| **Backend** | `auto` / `mock` / `sionna`. `auto` uses Sionna RT when it is installed and has a working Dr.Jit backend (a CUDA GPU, or LLVM on the CPU: see [INSTALL](../../INSTALL.md#the-real-sionna-rt-engine-installed-automatically)), and falls back to the mock solver otherwise; the result's warnings then say why. |
| **Engine** | Advanced only. Only shown when more than one Sionna RT version is registered — pick which version solves paths (e.g. `Sionna RT 1.2.2`). See [../engines.md](../engines.md). |
| **Frequency** (GHz) | Carrier frequency (default 28 GHz). |
| **Bandwidth** (MHz) | Channel bandwidth used for noise, CFR, and capacity. |
| **Noise figure** (dB) | Receiver noise figure for SNR/SINR. |
| **Seed** | Advanced only. Random seed — same seed, same rays. |

The **Beamforming array** settings have their own **Beamforming** section
(section 4). **Live sync** (polls the scene every 2 s and refreshes the
device and actor positions in the viewer) and **Attach viewport to AI** are
in the **Live & AI** section (Advanced).

**Device antennas.** Each TX and RX carries its own antenna (pattern,
polarization, array size) in the device inspector, but Sionna RT has one
scene-level TX array and one RX array: a Sionna paths, sensing or scenario
solve applies the first selected TX's (RX's) antenna to every TX (RX), and
since v0.1.14 it warns, naming the devices whose antennas differ.

---

## 2. Paths

![Ray paths drawn from the transmitter to the receiver over the 3D scene, with the Simulation panel open on the right](../images/06_paths.png)
*A paths solve on the Starter: one TX→RX link, the line-of-sight path in cyan, with the Simulation panel's Global and Paths sections.*

Three buttons named **Simulate paths** run the same solve:

- the blue one on the right of the toolbar (one-click, available in any
  mode),
- the one inside the **Paths** section of the Simulation panel (next to all
  the knobs, when you want to tune first), and
- the first one in the action row of the Results panel.

1. Press any of them. A toast reports the outcome, e.g.
   `Simulated 5 path(s) via sionna backend`.
2. Rays overlay the 3D scene as TX→RX polylines, colored by interaction:
   **LOS cyan, reflection magenta, diffraction orange, scattering green**.
   TX markers are red, RX markers blue.
3. The **Results** panel lists every path (**type / dBm / ns / #int**
   columns). Click a row to see its vertices and interactions mapped to prim
   ids and RF materials, plus a **Delay vs power** scatter and an
   **AoA / AoD** plot.

### Accuracy presets

Instead of tuning ray counts by hand, use the **Accuracy** segmented control
in the Paths section:

| Preset | Samples/it | Max depth |
|---|---|---|
| **Preview** | 10^5 | 2 |
| **Balanced** | 10^6 | 3 |
| **High** | 5×10^6 | 5 |

The rest of this section needs Advanced. Move the **Max depth** (0–12) or
**Samples / it (log 10)** (10^4–10^7) sliders yourself and the control shows **Custom**. Below them, mechanism
checkboxes (**Line of sight**, **Specular reflection**, **Diffuse
reflection**, **Refraction**, **Diffraction**, **Edge diffraction**,
**Lit-region diffraction**) pick which interactions the solver traces.
**Candidate paths / source** (`max_num_paths_per_src`) is the solver's
search budget per source; it bounds GPU memory and time. **Keep paths / TX**
(`max_returned_paths_per_tx`) keeps only the strongest N completed paths of
each transmitter in the result and the ray view; leave it empty to keep all.

### Overlay toggles and filters

The **Show:** row in the Results panel toggles each overlay independently —
**Rays**, **Radio map**, **Beamforming**, **UE trajectory**, **Scenario**,
**Playback**, **Beam lobe**, and **Sensing**. In Basic the row shows only the toggles whose result exists; Advanced
shows all eight. A toggle stays greyed out
until its result exists (Playback needs a project with a `sensor_data/`
playback pack, Beam lobe a codebook-sweep beamforming run).
The viewer controls filter what is drawn: **Strongest N** (or **All**),
**Min power** (dBm), **Color by** `type`/`power`/`depth`, and **Line width by
power**. To clear the ray overlay entirely, press **Remove** in the Paths
section. **Auto update** is on by default: the rays follow a device or actor
while you drag it (unsaved preview solves) and re-solve after a move and
after an undo or redo that changes a device or actor. Once you tick the box
yourself, every other scene edit re-solves too. Dragging a receiver that has
a route moves its dashed route with it, and the rays are solved at the start
of the moved route. Auto update also decides what Visual mode shows during a
playback: with Paths shown and Auto update on, Visual draws the UE
trajectory, scenario or GT vs DT playback, and moving or editing a device
ends it; otherwise Visual keeps the scene and the viewport banner says the
playback *is shown in Results* (see [trajectory_uav.md](trajectory_uav.md)
§5).

---

## 3. Radio map

![Jet-colormap coverage heatmap over the scene floor with the Path gain legend and a result toast](../images/07_radio_map.png)
*A radio map draped over the scene: jet colormap, the "Path gain" dB colorbar, and the completion toast.*

A radio map sweeps a receive grid over the scene and paints received strength
as a heatmap:

1. Open the **Radio map** section of the Simulation panel (it starts
   collapsed; click its title) and press **Simulate radio map**. The
   **Simulate radio map** button in the Results panel runs the same solve.
2. The heatmap appears with a **jet** colormap (blue = weak, red = strong),
   and a colorbar legend in the viewport shows the value range under the
   metric's name: **Path gain** (dB), **RSS** (dBm), or **SINR** (dB).
3. Options: **Cell size** (m), **Height** (m), and **Metric** —
   `Path gain (dB)`, `RSS (dBm)`, or `SINR (multi-TX)`. The section has its
   own **Accuracy** / **Max depth** / **Samples** / mechanism knobs (all
   but **Accuracy** in Advanced).
4. **Remove** clears the overlay. **Auto update** (in the section header, so
   it is reachable while the section is closed) recomputes on scene edits,
   and the **every** select (Advanced; 10 s / 30 s / 1 min / 5 min) re-solves
   on a fixed period for live-sensing scenes.

### Cell map vs mesh map

The map above is a **planar cell map** — a horizontal grid at a fixed height.
To paint coverage **onto actual surfaces** (walls, floors, roads), select the
target prims, open the **Mesh radio map** collapsible in the Results panel,
and press **Run mesh radio map**. It solves one probe per triangle and drapes
the color over the geometry; its own **Mesh map** checkbox toggles the
overlay, and the value range is reported as e.g. `Path gain range −95.2 … −61.4 dB (jet: low → high)`.

---

## 4. Beamforming array

![Beamforming result toast and the array configuration in the Beamforming section](../images/08_beamforming.png)
*A codebook sweep result: array setup in the Beamforming section and the summary toast.*

1. Open the **Beamforming** section of the Simulation panel (below Radio
   map; it starts collapsed) and set the **Beamforming array**:
   **TX rows × cols** and **RX rows × cols** (1/2/4/8/16 each, e.g. 4 × 4).
2. Pick a **Mode**:
   - **codebook sweep** — sweeps beam angles on both ends; reveals the
     **Sweep start / Sweep stop / Sweep step** (°) fields.
   - **TX-MRT** — maximum-ratio transmission at the TX.
   - **SVD** — both-ends SVD beamforming.
3. Press the **Beamforming** button (also available in the Results panel and
   via toolbar **Actions ▾ → Beamforming**).
4. The toast summarizes the run, e.g.
   `Beamforming 4x4→4x4 (mock) · codebook 25.0 dB · best TX 0° / RX 0°`,
   and a result card shows the single-element reference, the gain, and — for
   a codebook sweep — a jet heatmap of gain vs TX/RX angle. The **Auto
   update** checkbox in the Beamforming section header re-runs it on scene
   changes.

---

## 5. Channel analysis

![Floating Channel analysis panel with link budget KPIs and CIR/CFR charts](../images/09_channel_analysis.png)
*The Channel analysis panel floated over the viewport: link budget, CIR power-delay profile, and CFR magnitude.*

The **Channel analysis** panel is a dockable card in the right sidebar. It
starts collapsed on a new browser profile: click **▸** in its header, then
open its **Channel analysis** section. Reach it from **Panels ▾** and float
it if you want it side by side with the 3D view.

1. Pick the **TX** and **RX** devices. In Advanced, also set **CFR points**
   (frequency samples across the band, default 128).
2. In Advanced, adjust **Live parameters** if needed: **Frequency (GHz)**,
   **Bandwidth (MHz)**, **TX power (dBm)**, **Noise figure (dB)**, and
   **SCS (kHz)** (15/30/60/120). Next to SCS the derived **N_RB** (resource
   blocks = ⌊BW/(12·SCS)⌋) updates live; **Reset to config** restores the
   values from the solver config and TX device.
3. Press **Analyze**. The result line shows the pair with a **fixed link**
   badge (a snapshot at the current positions — moving-receiver sweeps live
   in the UE trajectory panel), the backend, frequency, 3D distance, and
   path count.

Below it:

- **Link budget** — **RSS**, **SNR**, **SINR**, **Interference** (with the
  interfering-TX count in multi-TX scenes), **Shannon** capacity,
  **K-factor**, **RMS DS** (delay spread), **Coh. BW**, and, when the channel
  is time-varying, **Doppler spread** and **Coh. time**. The channel counts
  as time-varying when the TX or RX has a velocity (or rides a moving
  actor, or follows a route that moves at t = 0), or when any actor in the scene has a trajectory that moves at
  t = 0 (Sionna backend; see [sensing.md](sensing.md) §4). That holds even
  when no path touches the moving actor: the Doppler spread then reads 0 Hz
  and Coh. time is not shown.
- **CIR (power delay profile)** — one stem per tap, colored by path type.
- **CFR magnitude** — |H| in dB across the band.
- **Path-loss models vs RT** — 3GPP model predictions with their delta
  against the ray-traced reference.

Once you change a Live parameter after an analysis, the panel re-analyzes the
same pair automatically (debounced). The **Auto update** checkbox re-runs the
last analysis whenever the scene changes (it needs one manual **Analyze**
first); **Clear** discards the result.

Three collapsed sections (Advanced) extend the panel: **Channel sweep** (chart a link
metric against a swept config field via **Run sweep**), **Doppler-time
spectrogram** (**Compute spectrogram** — an STFT heatmap of the time-varying
channel), and **Flight-log validation** (**Validate** measured vs predicted
path gain along a route).

---

## 6. Backends, persistence, and stale results

- **Every solver falls back to the Mock backend** when Sionna RT is not
  installed (the toolbar chip reads **Mock only**). The mock is deterministic
  and shape-compatible, so you can build and test full workflows on any
  laptop, then flip **Backend** to `sionna` on a real machine.
- **Mock rays are not physical.** The mock emits a fixed demo set (LOS + a
  ground bounce + one wall reflection) so the UI pipeline can be exercised —
  reflection and refraction points are *not* geometrically traced against the
  scene. Judge ray plausibility only on the Sionna backend.
- Results persist per project: paths land in
  `results/{backend}_paths_{NNN}.json` under the project folder, and the
  latest of each kind reloads with the project.
- **A/B compare (pin A → re-solve → B)** in the Results panel freezes the
  current paths + channel results as baseline **A**; change a parameter,
  re-solve, and the table shows A / B / Δ for path count, best-path power and
  gain, first arrival, RSRP/RSRQ/RSSI/RSS/SINR and RMS delay spread, plus two
  provenance chips: *solver config* (solver knobs only) and *scene* (devices,
  materials, geometry — a deliberate parameter edit should read *scene
  differs*). The pin is client-side and lives until you clear it or switch
  project; nothing extra is written to disk.
- The **Run history** collapsible in the Results panel is the results
  explorer: past runs grouped by kind, reloadable with one click, labelable,
  and prunable (**Keep latest** N per kind → **Prune old results**; labeled
  runs are spared).
- Whenever the scene changes after a compute, the result grows a **⚠ stale**
  badge — the numbers are never silently outdated; re-run to refresh.

---

## Related docs

- [Getting started guide](getting_started.md) — install, first project, modes tour
- [TUTORIAL](../../TUTORIAL.md) — the full 15-minute first session
- [Engines](../engines.md) — solving paths on alternate Sionna RT versions
- [Sionna versions](../sionna_versions.md) — feature/material evolution per version
- [Accuracy](../accuracy.md) — RT accuracy limits and measurement calibration
- [ML datasets](../ml_datasets.md) — turning solves into training data
