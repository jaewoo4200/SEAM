# Getting started: your first 10 minutes

> **English** · [한국어](getting_started.ko.md)

**Level: Basic.** Ten minutes on the **Starter (1 TX · 1 RX)** project: one
transmitter, one receiver and a car. You select an object, assign an RF
material, simulate paths and a radio map, analyze the link, make the receiver
move and import your own scene. These are the seven steps of the
**Getting started** card in the app, in the same order and words. You need no
GPU, no Sionna and no LLM: everything works on the built-in mock backend.

---

## Before you start

There are two ways to run SEAM Studio. Pick one. The full reference is
[INSTALL.md](../../INSTALL.md).

### Route A: pip install (the packaged app)

```bash
pip install seam-studio
seam-studio
```

The `seam-studio` command starts the server on **http://127.0.0.1:8000** and
opens your browser. It creates the Starter project in `~/.seam/projects` (and,
on the first run, the Sample Demo project too). Useful flags: `--port 9000`,
`--project-root D:\twins`, `--no-browser`. A folder you name with
`--project-root` never gets the Starter.

### Route B: source checkout (dev servers)

Clone the repo and run the install script once
([INSTALL.md](../../INSTALL.md) walks through it). Then start both servers:

```bash
# Windows
powershell -ExecutionPolicy Bypass -File scripts\start.ps1
# Linux/macOS
bash scripts/start.sh
```

Open **http://localhost:5173**. The packaged app looks the same.

---

## What you see first

![A new browser on the Starter project in Basic: the Getting started card with 0 / 7 at the top of the left sidebar, the scene tree with tx_001, rx_001 and car_001 below it, and the Basic | Advanced switch and the ? button in the toolbar](../images/19_first_run.png)
*A new browser opens the Starter in Basic. The **Getting started** card shows `0 / 7`.*

A new browser opens the Starter project in the **Basic** level. Basic shows
the controls a first project needs. The **Getting started** card sits at the
top of the left sidebar. It lists the seven steps below and ticks each one by
itself when you do it. **Show me** next to a step takes you to the right place.

If your browser has used SEAM Studio before, it opens in **Advanced** with the
card closed. Then:

1. Press **Basic** in the toolbar.
2. Press **?** in the toolbar. The card opens.
3. Choose **Starter (1 TX · 1 RX)** in the project select (top left).

---

## The ten minutes

### 1. Look around and select an object

1. Stay in **Visual**, the first mode tab in the toolbar.
2. Drag with the left mouse button to orbit. Drag with the right button to
   pan. Scroll to zoom.
3. Click a building. The inspector on the right shows it.
4. Compare its two columns. **Visual material** is how the object looks.
   **RF material** is how it behaves for radio waves.
5. Click the red marker on the roof. That is the transmitter `tx_001`. The
   blue marker on the street is the receiver `rx_001`.

![Visual mode on the Starter: two buildings, a tree, the road with the car, the red transmitter on the roof and the blue receiver on the street](../images/01_visual_mode.png)
*Visual mode on the Starter: the scene tree on the left, the 3D view in the middle, the toolbar on top.*

![The inspector with tx_001 selected](../images/02_inspector.png)
*The inspector with `tx_001` selected.*

### 2. Assign an RF material

1. Press **RF Materials** in the toolbar.
2. Click the road. Its RF material `asphalt_custom` is only a suggestion so
   far.
3. In the **RF material library** on the right, click the `asphalt_custom`
   row.
4. Press **Assign to selection (1)**.

The road's status becomes `user_confirmed`, and the project saves it. The
buildings and the tree of the Starter already have confirmed materials. If you
assign one of them a new material, the button asks once more before it
replaces the old one.

### 3. Simulate paths

1. Press the blue **Simulate paths** button in the toolbar, next to
   **Actions ▾** (on a narrow window it wraps to a second toolbar row).
2. The app switches to **Results** and opens the **Links** tab.
3. Rays now run from `tx_001` to `rx_001`. Cyan is line of sight, magenta a
   reflection, orange a diffraction.
4. The table under the rays lists one path per row with its power and delay.
   Click a row to see where that path bounces.

The mock backend draws synthetic rays, which is enough to learn the app. With
Sionna RT installed, the same button traces real rays. A yellow warning box after the first Sionna solve (for example `rf
projection was missing; compiled on demand` or a material with no thickness)
is information only; the solve ran.

![Results mode on the Links tab after Simulate paths: rays from tx_001 to rx_001 and the path table](../images/06_paths.png)
*The Links tab after **Simulate paths**: one link, `tx_001` to `rx_001`.*

### 4. Simulate radio map

1. Press the **Coverage** tab at the top of the Results column.
2. Press **Simulate radio map** at the top of the **Results** card.
3. A colored map covers the ground. The legend names the metric and its unit.
   Red is the strongest signal: the open area in line of sight of the rooftop
   transmitter. The grid reaches past the edge of the ground, and cells that no
   path reaches stay blank.

To change the grid, open the **Radio map** section of the **Simulation** card.
Set **Cell size**, **Height** or **Metric**, then press **Simulate radio map**
again.

![A radio map over the Starter scene with its legend](../images/07_radio_map.png)
*A radio map on the Coverage tab.*

### 5. Analyze a link

1. Press the **Links** tab.
2. Scroll to the **Channel analysis** card and click **▸** in its header.
3. Click the **Channel analysis** section inside the card to open it.
4. Keep **TX** at `tx_001` and **RX** at `rx_001`.
5. Press **Analyze**.

The card shows the **Link budget** of the link and its channel charts. The
**Metrics dashboard** card shows the same numbers as paper-style charts.

### 6. Make the receiver move

1. Press the **Motion** tab.
2. The **Motion** card asks you to give the receiver a route first. Press
   **Draw from here**.
3. Click two or three points on the road, further along it from `rx_001`.
4. Press Enter. The route is saved, and a dashed line shows it.
5. Under **What moves?**, `rx_001` and the car `car_001` are both ticked.
6. Press **Simulate scenario**.
7. Press the play button of the card. `rx_001` walks its route while the car
   drives, and the rays follow every frame. **Link metrics** lists the link
   of the current frame.
8. Press **Back to scene** in the banner at the top left of the 3D view. Every
   device returns to its saved position.

The **dt** field already fits the longest route or actor path, so one run
covers the whole route. The car drives the road at 5 m/s, which takes 12 s;
when your route is shorter, the receiver waits at its end while the car
finishes.

![The Motion card after a scenario: What moves? with rx_001 and car_001 ticked, the transport and Link metrics](../images/20_motion_card.png)
*The **Motion** card after **Simulate scenario**.*

### 7. Import your own scene

1. Press **Import** in the toolbar.
2. Choose **OpenStreetMap** to fetch the buildings of a real place, or
   **Mitsuba XML** to load a scene file.
3. Fill in the dialog and press **Import**. [scene_import.md](scene_import.md)
   explains each field.
4. The new project opens. It has no transmitter and no receiver yet, so a
   **Next steps** card appears above the scene tree.
5. In that card, press **+TX**, then **+RX**, then **Simulate paths**.

The **Getting started** card now shows `7 / 7`.

---

## Where to go next

- [TUTORIAL.md](../../TUTORIAL.md): a 15-minute session on the same Starter,
  one path per step, with beamforming and an ML dataset.
- [Sensing in 10 minutes](sensing_quickstart.md): a first radar sensing run.
- [Going further](going_further.md): the optional knobs, stored configs and the
  programmatic API.
- Topic guides: [simulation.md](simulation.md),
  [trajectory_uav.md](trajectory_uav.md), [scene_import.md](scene_import.md),
  [materials_and_ai.md](materials_and_ai.md).

---

## The window at a glance

### Toolbar, left to right

1. The project select, then **Rename** and **Duplicate**.
2. **Import**: a new scene as a new project.
3. The five mode tabs:

   | Tab | What it does |
   |---|---|
   | **Visual** | 3D navigation, picking, scene tree, inspector. |
   | **RF Materials** | Color overlay per RF material; assign materials. |
   | **Validation** | Scene checks (unassigned materials and more). |
   | **AI Assist** | AI material suggestions that you review and apply. |
   | **Results** | Every simulation: paths, radio map, beamforming, channel, motion, datasets. |

4. **Panels ▾**: every dockable card. Its last row, **Reset panel layout**,
   puts every card back in the right sidebar.
5. **Env**: `Auto`, `Indoor` or `Outdoor` solver presets.
6. **Basic | Advanced**: the level. Basic hides research options. Advanced
   shows every option. Your browser remembers the choice.
7. Two status chips: **Sionna** or **Mock only** (is real ray tracing
   installed?), and the AI provider or **AI off**. **⚙** opens the AI settings.
8. **?** reopens the **Getting started** card.
9. **Actions ▾** (validate, compile, exports and more) and the blue
   **Simulate paths** button.

### The Results column

Tabs sort the column by task: **Links** (paths, beamforming, channel analysis,
metrics), **Coverage** (radio maps), **Motion** (moving receivers and actors),
**Data** (ML datasets, exports, run history) and **All** (everything in one
column). The Advanced level adds a **Sensing** tab. A solve opens the tab of
its result, unless you are on **All** or **Data**.

In Basic, a group of hidden options shows one line such as
`▸ 2 advanced options: Engine, Seed`. Click it to show them for this session.
When a hidden option differs from its preset, a chip under the card title
names it (`Advanced settings in use: …`). Hidden options keep their values and
are still sent with every run.

### Dockable cards

The cards below the Results card (Metrics dashboard, Channel analysis, ML
dataset and others) open with **▸** and close with **▾**. The buttons on the
right of a card header move it: **◧ / ◨** dock it left or right, and **⧉**
floats it over the 3D view. A floating card stays when you switch mode tabs.

### Scene tree

The **Devices** header adds a transmitter or a receiver with **+TX** and
**+RX**. **⤓ JSON** imports devices from a file
([point_import.md](../point_import.md)). **↶ Undo** and **↷ Redo** (bottom
left, or Ctrl+Z and Ctrl+Shift+Z) step through scene edits. Solves are never
undone.

---

## Related docs

- [TUTORIAL.md](../../TUTORIAL.md): 15-minute first session, end to end
- [INSTALL.md](../../INSTALL.md): full installation guide (Sionna RT, local LLM)
- [architecture.md](../architecture.md): how frontend, backend and engines fit together
- [scene_format.md](../scene_format.md): the `.seam` project and scene format
- [rf_materials.md](../rf_materials.md): the RF material library
- [ai_assistant.md](../ai_assistant.md): the AI material suggestion workflow
