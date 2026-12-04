# 15-Minute First Session Tutorial (TUTORIAL)

> **English** · [한국어](TUTORIAL.ko.md)

**Level: Basic.** A hands-on guide that takes a first-time SEAM Studio user
through a full loop **in 15 minutes** on the **Starter (1 TX · 1 RX)** project:
scene exploration → material assignment → path simulation → radio map →
beamforming → channel analysis → device movement → a scenario with the car →
trajectory live rays → ML dataset generation. Each step takes one path. The
optional knobs, stored configs, theory notes and the HTTP API live in
[Going further](docs/guides/going_further.md).

Before you start, finish the installation via [INSTALL.md](INSTALL.md) and bring up the server:

```bash
# Windows
powershell -ExecutionPolicy Bypass -File scripts\start.ps1
# Linux/macOS
bash scripts/start.sh
```

> The **button/tab names in this tutorial are exactly the real UI labels** (e.g. `Simulate paths`,
> `Beamforming`, `Analyze`, `Simulate scenario`). The entire flow works
> with the Mock backend alone, so you can follow along without GPU/Sionna.
> Several sections and cards start collapsed: click a title marked **▸** to open it.

---

## 0. Open the app (1 min)

1. Open **http://localhost:5173** in your browser.
2. A new browser opens the **Starter (1 TX · 1 RX)** project in **Basic**. It
   has one transmitter `tx_001`, one receiver `rx_001` and a car `car_001`.
3. If your browser used SEAM Studio before, it opens in **Advanced**. Press
   **Basic** in the toolbar, then choose **Starter (1 TX · 1 RX)** in the
   project select at the top left.

The **Getting started** card at the top left lists a short version of this
tutorial. Follow it, or close it with its **×** (the **?** in the toolbar
brings it back).

Check the two status chips on the right of the toolbar:

- **Sionna** / **Mock only**: ray tracing backend availability.
- Provider name / **AI off**: AI suggestion provider status (the **⚙** button next to it opens the AI settings).

Even if both are Mock/off, you can complete the entire tutorial.

---

## 1. Tour the five modes (1 min)

There are 5 **mode tabs** in the center of the toolbar. Click through them and
watch how the left/right panels change.

![Visual mode: scene tree, devices/actors, toolbar with the five mode tabs](docs/images/01_visual_mode.png)
*Visual mode on the Starter project: the scene tree on the left, the mode tabs and status chips in the toolbar.*

| Tab | What it does |
|---|---|
| **Visual** | Orbit/pan/zoom the textured 3D scene, object picking, scene tree, inspector. |
| **RF Materials** | Color overlay per RF material. Assign materials to a selection. |
| **Validation** | Scene validation warnings (unassigned RF materials, visual/RF contradictions, missing thickness, invalid mesh references, etc.). |
| **AI Assist** | AI material suggestions that you approve, reject or edit before they apply. |
| **Results** | All simulations, sorted into the tabs **Links**, **Coverage**, **Motion**, **Data** and **All**. |

In **Visual** mode, left-drag to orbit and scroll to zoom. Click a window
(`window_01`). The inspector shows its **Visual material** (`blue_glass_pbr`)
and its **RF material** (`itu_glass`) side by side.

In **Results** mode the right sidebar holds the **Simulation** and **Results**
cards and, below them, dockable cards such as **Metrics dashboard**,
**Channel analysis** and **ML dataset**. Click **▸** at the left of a card
header to open it. [The window at a glance](docs/guides/getting_started.md#the-window-at-a-glance)
explains the buttons that move a card.

---

## 2. Assign one material (2 min)

1. Switch to the **RF Materials** tab.
2. Click the road (`/roads/r01/surface`) in the scene or in the scene tree. Its
   material `asphalt_custom` is only suggested so far.
3. In the right sidebar, click the `asphalt_custom` row of the
   **RF material library**.
4. Press **Assign to selection (1)**.
5. The inspector now records the status **`user_confirmed`**, with the source
   noted as user-assigned. The value is saved to the project folder.

> To assign multiple objects at once, Ctrl-click them in the scene tree and
> then assign. AI suggestions and natural-language rules are in
> [Going further](docs/guides/going_further.md#2-assign-one-material-going-further).

---

## 3. Path simulation (Simulate paths) (2 min)

1. Press the blue **Simulate paths** button in the toolbar, next to
   **Actions ▾** (on a narrow window it wraps to a second toolbar row).
2. The app switches to **Results** and its **Links** tab.
3. TX→RX ray polylines are overlaid on the 3D scene. AODT-style legend:
   **LOS cyan / reflection magenta / diffraction orange**, TX red / RX blue markers.
4. The table below the rays shows one path per row: its type, power (dBm) and
   delay (ns). Click a row: the path's vertices and interactions are mapped to
   prim ids and RF materials, and a delay/power chart appears.

![Results mode with simulated paths and the Simulation panel](docs/images/06_paths.png)
*Ray paths on the Starter, on the Links tab: one link, `tx_001` to `rx_001`.*

A yellow warning box after the first Sionna solve (for example `rf
projection was missing; compiled on demand` or a material with no thickness)
is information only; the solve ran.

The **Global** section of the **Simulation** card holds **Backend**
(auto/mock/sionna) and **Frequency** (default 28 GHz). The **Paths** section
sets the accuracy with **Preview**, **Balanced** or **High**. To clear the
rays, press **Remove** in the **Paths** section. More solver knobs, presets
and stored configs:
[Going further](docs/guides/going_further.md#3-path-simulation-solver-knobs-presets-and-stored-configs).

---

## 4. Overlay toggles & radio map (2 min)

1. Press the **Coverage** tab at the top of the Results column.
2. Press **Simulate radio map** at the top of the **Results** card.
3. Received strength over a grid is laid onto the ground with a jet colormap.
   The legend names the metric with its unit.
4. To change the grid, open the **Radio map** section of the **Simulation**
   card (it starts collapsed; click its title). Set **Cell size** (m),
   **Height** (m) or **Metric** (**Path gain (dB)**, **RSS (dBm)** or
   **SINR (multi-TX)**), then press **Simulate radio map** again.

![Radio map heatmap with the Path gain legend](docs/images/07_radio_map.png)
*A computed radio map drapes a jet-colormap heatmap over the scene; the legend shows the dB range.*

To clear it, press **Remove** in the **Radio map** section.

**Overlay toggles:** the **Show:** row of the **Results** card turns each
overlay on and off: **Rays**, **Radio map** and the others. In Basic the row
lists only the overlays you have a result for. Lighting and display settings
live in the viewport panel: the sliders button at the top left of the viewport
opens it, and its **Reset defaults** button restores them.

SINR maps, region refinement and the mesh radio map are in
[Going further](docs/guides/going_further.md#4-radio-map-sinr-region-refinement-and-the-mesh-radio-map).

---

## 5. Beamforming: codebook sweep (Beamforming) (1 min)

1. Press the **Links** tab, then open the **Beamforming** section of the
   **Simulation** card (it starts collapsed).
2. Set the **Beamforming array** (**TX rows × cols**, **RX rows × cols**), e.g. 4 × 4.
3. Set **Mode** to **codebook sweep**. The **Sweep start** / **Sweep stop** / **Sweep step** (°) fields appear.
4. Press the **Beamforming** button in that section.

The result gives the TX-MRT / both-ends SVD beamforming gains (about 12 dB /
about 24 dB at 4×4). The codebook sweep heatmap shows the gain by angle.

---

## 6. Channel analysis and the Metrics dashboard (Analyze) (2 min)

1. On the **Links** tab, find the **Channel analysis** card (it starts
   collapsed) and click **▸** in its header.
2. Open its **Channel analysis** section.
3. Keep **TX** at `tx_001` and **RX** at `rx_001`.
4. Press **Analyze**.
5. **Link budget**, **CIR (power delay profile)**, **CFR magnitude** and a
   **Path-loss models vs RT** (path-loss models vs ray tracing) table appear.
   To clear them, press **Clear**.

The **Metrics dashboard** card (expanded on a new browser) shows every metric
of the last channel analysis at a glance: a KPI grid on top (RSS, RSRP, RSSI,
RSRQ, path loss, SNR, capacity, K-factor, delay spread and more; hover a cell
for its definition), and below it the **Power-delay profile**,
**CFR magnitude** and **Doppler fading envelope |h(t)|** charts. **Export all (CSV)** saves the whole
KPI table. Each chart's **PNG**, **SVG** and **CSV** buttons sit behind the
card's `▸ 1 advanced option` line in Basic (always shown in Advanced).

The live parameters (switch to Advanced), the 3GPP metric definitions and the
figure export for papers are in
[Going further](docs/guides/going_further.md#6-channel-analysis-live-parameters-and-theory).

---

## 7. Move a device → auto update (1 min)

1. Select **`rx_001`** (the receiver) in the scene tree or viewport.
2. Edit the **X (m)** / **Y (m)** / **Z (m)** fields in the inspector and press **Apply**.
3. The **Auto update** checkbox in the **Paths** section header is on by default, so the rays are
   recomputed every time you move the device (and follow it while you drag the gizmo). The
   **Radio map** and **Beamforming** sections have their own **Auto update** in their headers,
   off by default: tick them to recompute those results on every move too.

> Tip: a selected device or actor also shows an X/Y/Z translate gizmo in the
> viewport. Drag it to move the device; use the inspector's position fields
> for exact values.

---

## 8. Actors + scenario (Simulate scenario) (1 min)

The Starter has one moving **actor**: the car `car_001` (Sedan), which drives
along the road. An actor is compiled into its own RF geometry and moves per
frame. In this step the receiver walks a route while the car drives.

1. In **Results** mode, press the **Motion** tab. The **Motion** card is at the top.
2. If `rx_001` has no route yet, the card shows **Draw from here** first.
   Press it.
3. Click two or three points on the road, further along it from `rx_001`.
   Press Enter. The route is saved and drawn as a dashed line.
4. Under **What moves?**, `rx_001` and `car_001` are both ticked.
5. The **dt** field already fits the longest route or actor path. Press
   **Simulate scenario**.
6. Press the play button of the card. Every frame traces its own rays, and
   **Link metrics** shows RSS, SNR (SINR with several TX) and the path count
   of the current frame.
7. The banner at the top left of the viewport reads
   `Scenario · frame N / 20 · t = … s` (the time depends on your route; the run lasts at least the
   car's 12 s drive along the road, at 5 m/s). While it shows, the devices stand
   at their frame poses and have no move gizmo. **Back to scene** puts them
   back at their saved positions.

![The Motion card after a scenario: What moves? with rx_001 and car_001 ticked, the transport and Link metrics](docs/images/20_motion_card.png)
*The **Motion** card on the Motion tab after a scenario.*

To detect and track a drone with radar sensing, continue with
[Sensing in 10 minutes](docs/guides/sensing_quickstart.md).

---

## 9. Trajectory live rays (Simulate trajectory) (1 min)

1. In the **Motion** card, untick `car_001`. Only `rx_001` stays ticked.
2. The button now reads **Simulate trajectory**. Press it.
3. The receiver moves along its route, one full solve per step. The per-point
   **RSS / path gain / RMS delay spread** are computed.
4. Press the play button. The `rx_001` marker itself moves and the rays update
   along the route. The banner reads `RX route playback · rx_001 · step 3 / 8`;
   **Back to scene** returns it to its saved position.

The UE trajectory card (Advanced) adds the point count, terrain following and
straight-line runs that are not saved; see
[Going further](docs/guides/going_further.md#9-trajectory-live-rays-the-ue-trajectory-card).

---

## 10. ML dataset generation (Generate dataset) (1 min)

1. Press the **Data** tab. Open the **ML dataset** card (it starts collapsed:
   click **▸** in its header).
2. Set **Name**, **Sampling mode** (`random` / `grid` / `trajectory`),
   **Num samples** and **Height**.
3. Press **Generate dataset**.
4. When generation finishes, the dataset list shows the name/number of
   samples/creation time/size and download links (**npz**, **json**).

### Where files are saved

Outputs accumulate under the project folder (e.g. `projects/starter.seam/` in a source
checkout, `~/.seam/projects/starter.seam/` after a pip install):

| Artifact | Path |
|---|---|
| ML dataset | `export/datasets/<dataset_id>/dataset.npz` + `metadata.json` |
| RFData export (toolbar **Actions ▾ → Export RFData**; the files are then listed in the **Exports** section of the **Data** tab) | `export/rfdata/` (scenario_meta, devices, paths, trajectory.csv, radio_map.csv, calibration_points) |
| Path results | `results/{backend}_paths_{NNN}.json` (e.g. `results/mock_paths_001.json`, `results/sionna_paths_001.json`) |
| Compiled RF projection (**Actions ▾ → Compile RF**) | `rf/generated_scene.xml`, `rf/meshes/`, `rf/compile_manifest.json` |
| AI suggestion log | `ai/suggestions.jsonl` |

---

## Next steps

- What this tutorial leaves out (optional knobs, stored configs, theory, the HTTP API): [docs/guides/going_further.md](docs/guides/going_further.md)
- A first radar sensing run: [docs/guides/sensing_quickstart.md](docs/guides/sensing_quickstart.md)
- Swapping the engine version (per-Sionna-RT-version paths solve): [docs/engines.md](docs/engines.md)
- Feature/material/model evolution by Sionna version: [docs/sionna_versions.md](docs/sionna_versions.md)
- Limits of RT accuracy and mitigations (measurement calibration, diffuse scattering, etc.): [docs/accuracy.md](docs/accuracy.md)
- Architecture / scene·project format: [docs/architecture.md](docs/architecture.md),
  [docs/scene_format.md](docs/scene_format.md)
- RF material library and AI assistant: [docs/rf_materials.md](docs/rf_materials.md),
  [docs/ai_assistant.md](docs/ai_assistant.md)
- Radar sensing, ISAC over time, EKF tracking and the sensing dataset: [docs/guides/sensing.md](docs/guides/sensing.md)
- Roadmap (what has shipped and what remains): [docs/roadmap.md](docs/roadmap.md)
