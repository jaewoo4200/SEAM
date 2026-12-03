# Getting Started: First Launch and UI Tour

> **English** · [한국어](getting_started.ko.md)

This guide takes you from a fresh install to knowing your way around the
SEAM Studio window: the toolbar, the five mode tabs, the scene tree, the
inspector, and the dockable panels. No GPU, no Sionna, no LLM required —
everything here works with the built-in **Mock backend**. For the full
installation reference see [INSTALL.md](../../INSTALL.md).

---

## 1. Install and launch

There are two ways to run SEAM Studio. Pick one.

### Route A — pip install (the packaged app)

```bash
pip install seam-studio
seam-studio
```

The `seam-studio` command starts the server on **http://127.0.0.1:8000**
and opens your browser. On first run it bootstraps the **Sample Demo**
project into `~/.seam/projects`, so the app never starts empty. Useful
flags: `--port 9000`, `--project-root D:\twins`, `--no-browser`.

### Route B — source checkout (dev servers)

Clone the repo, run the install script once
([INSTALL.md](../../INSTALL.md) walks through it), then start both servers:

```bash
# Windows
powershell -ExecutionPolicy Bypass -File scripts\start.ps1
# Linux/macOS
bash scripts/start.sh
```

This runs the backend on :8000 and the Vite dev frontend on
**http://localhost:5173** — open the :5173 address. The rest of this guide
assumes the dev URL, but the packaged app looks identical.

---

## 2. The toolbar

![Visual mode with the Sample Demo project: scene tree on the left, textured 3D viewport in the middle, mode tabs and status chips in the toolbar](../images/01_visual_mode.png)
*Visual mode on the Sample Demo project — scene tree, the seven devices (`tx_001`, `rx_001`, `tx_001_rx`, `tx_002` / `tx_002_rx`, `tx_003` / `tx_003_rx`), the actors `car_001` / `human_001` / `uav_001`, and the toolbar.*

From left to right, the top toolbar shows:

1. The **SEAM Studio** title and the **project select**. The Sample Demo
   project loads automatically; switch projects here.
2. **Rename** and **Duplicate** — rename the current project's display
   name inline (Enter to save, Esc to cancel) or deep-copy the whole
   project folder and open the copy.
3. **Import** — bring in a new scene as a new project, either a
   **Mitsuba XML** file (or a .zip bundle with meshes and textures) or an
   **OpenStreetMap** rectangle fetched by coordinate.
4. The five **mode tabs**:

   | Tab | What it does |
   |---|---|
   | **Visual** | 3D scene navigation, picking, scene tree, inspector. |
   | **RF Materials** | Color overlay per RF material; assign from a dropdown. |
   | **Validation** | Scene validation warnings (unassigned materials, etc.). |
   | **AI Assist** | AI material suggestions with review/approve workflow. |
   | **Results** | All simulations: paths, radio map, beamforming, channel, … |

5. **Panels ▾** — lists every dockable panel with its current dock state;
   click a row to float it. The last row, **Reset panel layout**, puts every
   panel back (see [section 5](#5-dockable-panels)).
6. The **Env** select — `Auto (indoor)`, `Indoor`, or `Outdoor`. On
   `Auto` the app infers the environment and applies matching solver
   presets; the inferred value shows in parentheses.
7. Two **status chips**:
   - **Sionna** / **Mock only** — whether the real ray-tracing backend is
     installed and has a working Dr.Jit backend (a CUDA GPU, or LLVM on the
     CPU; `/api/health` says why when it does not). `Mock only` is fine for
     learning the UI.
   - Provider name (e.g. `rule_based`) / **AI off** — which AI suggestion
     provider is active. The **⚙** button next to it opens the AI settings
     (LM Studio / Ollama endpoint and default model).
8. **Actions ▾** (Validate, Compile RF, Beamforming, Sensing solve, Export
   RFData, Channel dataset (.npz), Sensing dataset (.npz), AODT export
   (parquet), AODT import (parquet), Delete project…) and the blue
   **Simulate paths** button.

---

## 3. Visual mode tour

Stay on the **Visual** tab and look at the left sidebar.

### Scene tree

The tree mirrors the scene hierarchy (`/buildings/b01/walls`,
`/roads/r01/surface`, …). Each mesh row carries a status dot showing its
RF-material assignment state, the assigned material id, and an eye toggle
(◉/◌) to hide or show it in the viewer. Click a row to select the object;
Ctrl-click to multi-select.

### Devices section

The **Devices** header has four buttons:

- **+TX** / **+RX** — add a transmitter or a receiver.
- **⤓ JSON** — import TX/RX devices from a JSON file (cartesian x/y/z or
  geographic lat/lon; see [point_import.md](../point_import.md)).
- **Clear all** — remove every radio device (click twice to confirm).

The Sample Demo ships with `tx_001` ("Rooftop TX", red ▲), `rx_001`
("Street RX", blue ●) and `tx_001_rx` ("TX 1 sensing RX", blue ●, at the
TX's position: the co-located radar receiver that sensing, ISAC and the
sensing coverage map use). Two more sensing sites (TRPs) on 10 m street
masts east of the scene form, with the rooftop TX, a triangle that covers
the drone's second leg (it starts outside it; see
[sensing §6](sensing.md#6-sensing-over-time-detection-and-multistatic-fusion)): `tx_002`
("TX 2", at (30, −30, 10) m) with `tx_002_rx` ("TX 2 sensing RX") and
`tx_003` ("TX 3", at (35, 35, 10) m) with `tx_003_rx` ("TX 3 sensing RX").
Each row has a × delete button. In the Visual and RF Materials tabs the
**Delete** key also removes the selected device or actor, but only while
the scene tree or the 3D viewport has the focus (click it first);
Backspace never deletes. Every removal shows a notice with an **Undo**
button. **↶ Undo** / **↷ Redo** (bottom left, or Ctrl+Z / Ctrl+Shift+Z,
Cmd on macOS) step through your scene edits only: solves and their results
are never undone, and the notice names what changed (for example
"Undo: restored rx_002"). The selection stays highlighted when you switch
tabs, but Delete does nothing outside Visual and RF Materials. While a route
preview, a UE trajectory, a scenario or a playback moves a device or actor,
the banner at the top left of the viewport names it (for example
`Scenario · frame 5 / 20 · t = 2.11 s`) and offers **Back to scene**; the
moving object stays selectable but has no gizmo, and Delete in the viewport
leaves it alone with a notice that says so. Its × in the scene tree still
deletes it. An undo or redo that changes a device or actor returns the
viewport to the static scene, so the restored marker is shown.

A receiver can also carry its own route: select it and use the **Route**
section of its inspector (**Draw from here**, **Pick start and end**,
**Import JSON…**). The scene tree then shows a **route** badge after it, and
a receiver that rides an actor shows **on** plus the actor id. See
[trajectory_uav.md](trajectory_uav.md) §2 for a step-by-step example.

### Actors section

Actors are movable scatterers with their own RF geometry. The **Actors**
header adds them with **+Car**, **+Human**, **+UAV**, and **+Custom**.
The demo includes `car_001` (a sedan driving down the road), `human_001`
(a pedestrian) and `uav_001` ("Drone", a TR 38.901 sensing target flying
an L at 40 m; see [sensing.md](sensing.md)). The sensing RX and the drone
arrived in v0.1.14, TX 2 and TX 3 (with their sensing RXs) and the 3.5 GHz
`sensing_fr1` config in v0.1.15: a Sample Demo created by an earlier
version keeps its original devices and actors (to get the current one,
create a fresh demo as the [sensing guide](sensing.md) intro shows).

### Navigating and picking

- **Left-drag** — orbit around the scene.
- **Right-drag** — pan.
- **Scroll wheel** — zoom.
- **Click an object** — select it (the inspector on the right updates).
  Clicking a device or actor also shows an X/Y/Z translate gizmo you can
  drag to move it. Dragging a receiver that has a route moves its whole
  route.

The muted **Scene** banner at the top left of the viewport means every
device stands at its saved position. When a preview or playback moves them,
the banner names it and shows **Back to scene**
([trajectory_uav.md](trajectory_uav.md) §5).

---

## 4. The inspector

![Inspector with the window prim selected: name and semantic tags, visual material and RF material side by side, and the material authoring buttons](../images/02_inspector.png)
*The inspector for `window_01` — semantic tags `building, window`, visual material `blue_glass_pbr`, RF material still unassigned.*

Click the window prim (`/buildings/b01/window_01`) in the tree or the
viewport. The inspector shows, top to bottom:

1. **Name & tags** — the prim's display name and its comma-separated
   **Semantic tags** (here `building, window`). Tags drive rule-based and
   AI material suggestions; both fields commit on Enter or blur.
2. Two side-by-side columns:
   - **Visual material** — what the object *looks like*: material name/id
     (`blue_glass_pbr`), texture, base color.
   - **RF material** — how it *behaves electromagnetically*: material,
     assignment status badge (the demo window starts `unassigned`),
     sources, confidence, thickness, scattering, XPD.

   This split is the core idea of the app: a blue-glass texture tells you
   nothing certain about RF penetration loss, so the two bindings are
   authored and validated separately.
3. **Material authoring** — one home for every way to fix that:
   - a dropdown to assign an RF material directly (saved as
     user-confirmed),
   - **Suggest with AI** — asks the AI provider for a proposal and jumps
     to the AI Assist review screen,
   - **Split into connected parts…** — break a merged mesh (e.g. a whole
     city block exported as one blob) into per-part prims,
   - **SEAM-Agent (AI material authoring)…** — an agent that captures
     multi-view renders of the mesh, segments it, and proposes an RF
     material per region with evidence.

Selecting a device instead shows an editable device card (position,
power, antenna array, orientation); selecting an actor shows pose, size,
RF material, attached devices, and a waypoint trajectory editor.

---

## 5. Dockable panels

Result panels (Metrics dashboard, Channel analysis, UE trajectory,
Scenario playback, ML dataset) are dockable, photo-editor style. They sit
in the right sidebar of the Results tab, below the Simulation and Results
panels. On a new browser profile only the **Metrics dashboard** starts
expanded; the others start collapsed, so click the **▸** at the left of a
panel header to open it (**▾** closes it again). The browser remembers what
you open. Small buttons on the right of each panel header move it:

- **◧ / ◨** — dock to the left / right sidebar.
- **⧉** — detach as a **floating window** over the viewport; drag its
  header to move it, drag edges to resize.

A floated panel survives mode-tab switches — float the Channel analysis
panel and it stays visible while you edit the scene in Visual mode. The
**Panels ▾** toolbar menu reaches every panel from any mode: clicking a
row floats it (or focuses it if already floating), and the ◧/◨ buttons
next to each row dock it back. If a panel ends up somewhere you cannot find,
pick **Reset panel layout** at the bottom of the menu: every panel docks back
to the right sidebar, with Metrics expanded and the others collapsed.

---

## Where to go next

Work through the [15-minute tutorial](../../TUTORIAL.md) — it runs the
whole loop from material assignment to path simulation, radio maps, and
ML dataset export, entirely on the Mock backend if needed.

## Related docs

- [TUTORIAL.md](../../TUTORIAL.md) — 15-minute first session, end to end
- [INSTALL.md](../../INSTALL.md) — full installation guide (Sionna RT, local LLM)
- [architecture.md](../architecture.md) — how frontend, backend, and engines fit together
- [scene_format.md](../scene_format.md) — the `.seam` project / scene format
- [rf_materials.md](../rf_materials.md) — the RF material library
- [ai_assistant.md](../ai_assistant.md) — AI material suggestion workflow
