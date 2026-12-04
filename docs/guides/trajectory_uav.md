# Trajectories and UAVs: moving receivers, playback, and POV views

> **English** · [한국어](trajectory_uav.ko.md)

**Level: Basic.** Basic for the main path; sections marked Advanced need the Advanced level (press **Advanced** in the toolbar). A static TX→RX solve tells you one snapshot; a **trajectory** tells you how the
link evolves as a receiver flies, drives, or walks through the scene. This
guide covers a receiver's own route (saved in the scene), the UE trajectory
run that solves along it, UAV actors with attached antennas, the banner that
says what moves the devices in the viewport, and the per-entity POV inset.
Everything here works with the Mock backend alone — no GPU or Sionna RT
installation required.

---

## 1. Three ways to move a receiver

| Approach | Where | What moves |
|---|---|---|
| **Receiver route** | **Visual** mode → select an RX → inspector **Route** section | The receiver itself. Its route is saved in the scene; a scenario moves it along the route, and a UE trajectory run solves along it. |
| **UE trajectory run** | **Results** mode → **Motion** tab: the **Motion** card, or the **UE trajectory** card (Advanced) | Runs the saved routes (**Scene routes (N receivers)** in the UE trajectory card) or, in Advanced, one receiver along a straight line that is not saved; one solve per step, with rays. |
| **Actor flight path** | Select an actor → inspector **Trajectory** section | The actor (e.g. a UAV) follows its own waypoints; a receiver attached to it rides along. |

A receiver follows its own route **or** rides an actor, never both. One rule
holds in every view: **one device = one marker**. The receiver's own marker
is the one that moves, it stays selectable, and a banner at the top left of
the viewport names the clock that moves it.

A UE trajectory run gives a time series of samples (**RSS / path gain / SINR
/ RMS delay spread / path count** per step) plus per-step rays you can play
back in the viewer.

---

## 2. Walkthrough: give `rx_001` a route

This uses the Sample Demo (`rx_001` "Street RX" stands on the road, and the
car `car_001` drives along that road). Each step names the exact button.

1. **Select the receiver.** In **Visual** mode, click `rx_001` in the scene
   tree or in the viewport. The inspector shows its card with a **Route**
   section (open by default) that reads *Fixed at its position.*
2. **Draw the route.** Press **Draw from here**. The route always starts at
   the receiver: a line follows the mouse from `rx_001`, and the banner at
   the top of the viewport reads
   `Route for rx_001 · 0 points · Enter or Esc saves · × discards`.
   Click one point on the road about 15 m east of the receiver, then press
   **Finish (1)** (or Enter, or Esc). One click is enough: the route is
   `rx_001`'s position plus the point you clicked. Click more points for more
   legs. **×** discards the points and shows *Route not saved.*
   Clicked points sit at **Height above surface (m)** (1.5 by default) above
   the surface you click.
3. **Check what was saved.** The notice reads *Route of rx_001 saved*. The
   Route section now shows a summary such as
   `2 points · 15.0 m · one pass 10.0 s · once`, the waypoint table, and the
   pace fields. The scene tree shows a **route** badge after `rx_001` (its
   tooltip gives points, length and mode), and the viewport draws the route as
   a dashed line in the receiver's color.

   ![rx_001 selected in Visual mode: the dashed route along the road, the route badge in the scene tree, and the inspector's Route section with the summary, the waypoint table, the pace fields and the Preview row](../images/17_rx_route.png)
   *`rx_001` with its 2-point route: the dashed line along the road, the **route** badge in the scene tree, and the **Route** section with the summary, the waypoint table (**start**, **2**), **Speed (m/s)**, **Mode**, **Preview** and **Remove route**.*

4. **Preview it (no solve).** In the **Preview** row of the Route section,
   press **▶**. The `rx_001` marker moves along the dashed line in real time,
   and the banner reads `Route preview · rx_001 · t = 3.2 / 10.0 s`
   *(Inspector › Route)* with a **Back to scene** button. Drag the slider to
   scrub. A preview moves the marker only: it draws no rays. **⏸** pauses it;
   **Back to scene** ends it and puts the marker back at the start.
5. **Play it with rays.** Switch to **Results** mode and press the **Motion**
   tab. The **Motion** card lists, under **What moves?**, the row
   `rx_001 · 2 points · 15.0 m · 1.5 m/s · once` and one row per actor with a
   trajectory (`car_001`, `human_001` and `uav_001` on the Sample Demo), all
   ticked. Untick the actor rows so that only `rx_001` stays ticked: the button
   now reads **Simulate trajectory**. Press it, then the card's play button.
   `rx_001`'s own marker moves along its route with each step's rays, and the
   banner reads `RX route playback · rx_001 · step 3 / 8` *(Results › Motion)*.
   The run uses 8 points along the route; the UE trajectory card (section 3,
   Advanced) sets the point count and more.
6. **Run a scenario with the car.** Tick every row again. The button reads
   **Simulate scenario**. **Num frames** is 20, and **dt** already fits the
   routes, so the last frame reaches the end of `rx_001`'s route. If you
   change **dt** and the scenario gets shorter than a route, the card says so,
   and **Fit to routes** sets **dt** back. Press **Simulate scenario**, then
   the play button. `rx_001` walks its route while `car_001` drives the road,
   and the banner reads `Scenario · frame 5 / 20 · t = 2.11 s`
   *(Results › Motion)*. Click `rx_001`: it is selected, but it has no move
   gizmo, and a second banner line says
   *rx_001 moves with the Scenario. Back to scene to move or delete it here.*
   Press **Back to scene** to see every device at its saved position again.

   ![The Motion card after a scenario on the Motion tab, shown on the Starter (only the car has a trajectory there): What moves? with the routed rx_001 and car_001 ticked, the transport and Link metrics](../images/20_motion_card.png)
   *The **Motion** card after **Simulate scenario**: the rows of **What moves?**, the transport and **Link metrics**. The shot is the Starter, where only the car has a trajectory; the Sample Demo lists `human_001` and `uav_001` as well.*

7. **Remove the route.** Back in **Visual** mode with `rx_001` selected, press
   **Remove route** in the Route section. The notice reads
   *Removed the route of rx_001; it is fixed at its position. Undo restores
   the route.* The **route** badge and the dashed line disappear.
8. **Undo.** Press **↶ Undo** (bottom left) or Ctrl+Z. The route and the
   receiver's position come back together. Adding, editing and removing a
   route are one undo step each, and **↷ Redo** (Ctrl+Shift+Z) removes it
   again.

### Other ways to add a route

- **Pick start and end** — click a start and an end in the viewport. The
  receiver **moves to the start** (the pick banner says so), and the route
  goes from there to the end.
- **Import JSON…** — load waypoints from a JSON file (cartesian `x/y/z` or
  geographic `lat/lon`, auto-detected; geographic needs the scene's geodetic
  anchor). The receiver moves to the first imported point. Per-waypoint
  antenna orientations are kept, and the section then shows
  *Orientation per waypoint: k set (from import)* with a **Clear
  orientations** button. Underground points are listed in the saved notice
  (⚠). Format details: [../point_import.md](../point_import.md).

Once a route exists, **Redraw from here** draws a new one from the receiver
(it replaces the old route; Undo restores it).

### The waypoint table

Rows are labelled **start, 2, 3, …**. The **start** row is the receiver's
position and cannot be edited there (*The start is the receiver's position.
Drag the receiver or edit its Position to move the whole route.*). Each other
row has editable **X / Y / Z** fields (they save when you leave the field or
press Enter), **↑ / ↓** to reorder, **+** to insert a point after it, and
**×** to remove it. A route needs at least 2 points: with 2 points, × is
disabled (*A route needs at least 2 points. Use Remove route to make the
receiver fixed.*). Click a row label to highlight that waypoint on the dashed
line. A point below the ground or outside the scene bounds gets an amber ⚠
note on its row. Below the table, **+ Waypoint** appends a point after the
last one and **⌖ Pick waypoint** appends a point you click in the viewport.

Pace and mode:

- **Speed (m/s)** — constant travel speed; each leg takes its length / speed.
  A new route starts at 1.5 m/s. Clear the field (placeholder *time per step*)
  to pace by time instead.
- **Time per step (s)** — seconds per waypoint step, however far apart the
  points are; dimmed and unused while a speed is set.
- **Mode** — **Once (stop at the end)**, **Loop (jump back to the start)** or
  **Ping-pong (back and forth)**.

A value of 0 or less is refused under the fields (*Speed must be above 0 m/s*,
*Time per step must be above 0 s*, *Enter a number*).

### Moving a routed receiver

The receiver's position is the route's start. Dragging the receiver with the
gizmo, or editing **X / Y / Z** in its card (labelled *Position (moves the
whole route)*) and pressing **Apply**, moves the **whole route** by the same
offset in one save (one undo step). The dashed line follows the drag. With
**Auto update** on, the rays follow the drag too and re-solve after you
release. The velocity fields of a routed receiver are disabled: *Velocity:
Comes from the route.* If a receiver had a velocity or a different start
orientation when you gave it a route, the saved notice says what was cleared,
and Undo restores it.

A plain solve (Simulate paths, channel analysis, sensing, ISAC) uses the
receiver at the route's start, moving at the route's starting velocity (that
velocity gives Doppler on the Sionna backend).

---

## 3. The UE trajectory panel

**Level: Advanced.** The classic **UE trajectory** card, and the **Scenario
playback** card of the next subsection, show in Advanced, below the Motion card
on the **Motion** tab. Basic keeps them behind the `▸ 2 advanced cards` line of
the Motion card. They send the same requests as the Motion card, with more
choices.

![RX route playback in Results mode: the banner RX route playback · rx_001 · step 3 / 8 with Back to scene, the rays of that step ending at rx_001 on the road, and the UE trajectory panel with Run: Scene routes (1 receiver), the rx_001 row and the playback strip](../images/18_rx_route_playback.png)
*Step 3 of 8 of the run along `rx_001`'s route: the banner names the clock, `rx_001`'s own marker carries the step's rays, and the **UE trajectory** panel (floated here) shows **Run:** **Scene routes (1 receiver)**, the route row and the playback strip.*

**Run:** chooses what a run moves:

- **Scene routes (N receivers)** — the default when any receiver has a route.
  One row per routed receiver (`rx_001 · 2 points · 15.0 m · 1.5 m/s ·
  once`); untick a row's checkbox to leave it out of this run only. **Edit in
  Visual** selects that receiver in Visual mode, where its Route section edits
  it. There is no remove button here: remove a route in the inspector. The
  time step comes from the routes' pace (*Time step … s (from the routes'
  pace)*), so there is no **dt** field. When a run cannot reproduce a route
  exactly, a note says so: loop and ping-pong routes run one pass, routes of
  different duration share one clock, and routes paced by time per step with
  unequal legs move at an even pace. A **Scenario** plays all of them in full.
- **Straight line start → end (not saved)** — moves the first receiver of the
  scene along a line for this run only (*Moves rx_001 (the first receiver).*;
  if that receiver has a route: *It has a saved route; this run ignores it.*).
  **⌖ Pick start → end in viewport** sets the two points with two clicks (a
  dashed yellow line previews the segment), **Start at RX** seeds **Start** /
  **End** from the first receiver, and **dt** sets seconds per step.

Below the run choice:

- **Draw from here** and **⤓ Import JSON…** add or replace a route and save it
  on the receiver, exactly like the Route section. With more than one
  receiver, a select picks which one (receivers that already have a route read
  *(redraw)*; receivers riding an actor are not listed). The drawn route
  starts at the receiver, so clicking N points gives N legs.
- **Follow terrain** drapes each waypoint onto the surface below it plus the
  **UE height** offset (outdoor slopes; leave it off indoors). For scene routes
  it is off by default: *Drapes the routes at solve time; a Scenario uses the
  stored waypoints.*
- **Include fixed UEs** (scene routes) also solves every receiver that is not
  in this run at its scene position each step.
- **Num points** (2–200) is the number of solve steps; every route is
  resampled to it.

Press **Simulate trajectory** (it reads **Simulate trajectory (2 UEs)** when
two or more routes run). Each step is a full TX→RX solve at the moved
position; with multiple TX the per-step **SINR** and interference appear too.

The result strip shows the UE id, a *moving UE* chip, the sample count and
backend, and a **✕ Remove** button that clears the trail and ray overlay
immediately.

### In a scenario

**Simulate scenario** moves every routed receiver along its route on the
scenario clock, together with the actors. When a scenario ends before a
`once` route does, the backend warns how far short of its last waypoint the
receiver stops; **Fit to routes** in the panel avoids that. Once a UE
trajectory result exists, the **Scenario playback** panel also shows a
**Receiver motion** select: **Scene routes and actors (default)**, or
*Override with trajectory …* to replay a stored run instead. A stored run
replaces the routes of the receivers it contains; the other routed receivers
keep their own routes.

---

## 4. UAV actors

### Create and pose

In the scene tree's **Actors** row, press **+UAV** (next to **+Car**,
**+Human**, **+Custom**). The UAV spawns hovering above the scene center.
Select it and the inspector shows the actor card with a **Pose & size**
section: **Name**, **X / Y / Z (m)**, **Yaw (°)**, **Length / Width / Height
(m)**, then **Apply**. Positions are **Z-up ENU meters** (X east · Y north ·
Z up); yaw rotates about +Z. You can also drag the actor with the viewport
gizmo.

The UAV renders as a procedural quadrotor (fuselage, four rotor arms, skids,
gimbal camera). In large outdoor scenes the *visual* model is scaled up to
device-marker visibility — a real 0.6 m drone would be sub-pixel at campus
scale — while the RF projection keeps the true `size_m` box.

![UAV actor selected: translation gizmo, yellow waypoint line over the campus, POV inset uav_001 → TX tx_001, and the inspector with POSE & SIZE, ATTACHED DEVICES, and TRAJECTORY waypoint rows](../images/12_uav_trajectory.png)
*A selected `uav_001`: gizmo + yellow flight path in the viewport, the live POV inset (uav_001 → TX tx_001), and the actor inspector with the attach controls (**Choose receiver…** / **Move onto actor**, **Attach in place (keeps its position)**) and the waypoint table.*

### Attached devices — how an actor becomes an RF endpoint

Actors are scatterers; **rays terminate at antennas**. To make a UAV an RF
endpoint, open **Attached devices**:

- To put an existing receiver on the actor, choose it in the select (it
  starts at **Choose receiver…**) and press **Move onto actor**. The receiver
  moves on top of the actor (the button's tooltip gives the exact point) and
  rides along. The notice reads *Moved rx_001 onto uav_001. Undo puts it
  back.* A receiver with a route is listed as *rx_001 (has a route)* and
  cannot be chosen: remove its route first.
- To create a new receiver there, choose **New receiver** and press **Move
  onto actor**. **+ Attach TX here** creates a transmitter (a UAV relay or
  base station).
- **Attach in place (keeps its position)** lists every device with a
  checkbox: tick one to attach it where it stands.

Attached devices **ride along when the actor moves**, so paths always solve
from the actor's current position. The scene tree shows an **on uav_001**
badge after a rider, and the rider's Route section says how to give it its
own route instead (*rx_001 rides uav_001. Detach it in uav_001's Attached
devices to give it its own route.*).

### Flight path — the Trajectory section

Check **Define waypoints** in the **Trajectory** section to give the actor a
flight path. Each waypoint row has:

- the row number (click to highlight that waypoint in the 3D view),
- editable **X / Y / Z** fields,
- **↑ / ↓** to reorder (swap with the previous/next waypoint),
- **+** to insert a waypoint after this one (midpoint to the next; +2 m in X
  after the last),
- **×** to remove it (blocked at 2 waypoints — a trajectory needs at least a
  segment; uncheck **Define waypoints** to remove the whole path).

Below the table: **+ Waypoint** appends the actor's position, **⌖ Pick
waypoint** appends a clicked point from the viewport, and **Record current
pos** captures the pose you just dragged to. **dt** (s), **Speed** (m/s)
and **Mode** (`once` / `loop` / `pingpong`) control the animation, which
plays in a scenario: the **Motion** card on the **Motion** tab, or the
**Scenario playback** card in Advanced (`Simulate scenario` animates every
actor along its own waypoints).

**Pacing: dt or Speed.** By default the path is paced by **dt**: every
segment takes `dt` seconds, however long it is. Waypoints placed far apart
then mean a very fast actor. A drone with waypoints 50 m apart at
`dt = 0.25 s` flies at 200 m/s, and its Doppler follows that speed. Below the
Speed field the inspector shows the speed this implies (*implied N m/s from
dt*, plus the peak when legs differ; amber when the peak is over 3× the
kind's typical speed). Enter a **Speed** to move at that constant pace
instead: each segment then takes its length / speed, so unequal legs take
proportionally longer. The placeholder is a typical speed for the kind (car
10, human 1.4, UAV 10, custom 5 m/s). It is only a suggestion, and the field
stays blank (dt pacing) until you type a value. While a speed is set, **dt**
is dimmed and unused but kept, and clearing the speed returns to dt pacing.
The same pacing drives scenario frames, the sensing target's t = 0 velocity,
datasets that sample the actor (`actor_id`), the AODT scatterer route, and
**⚡ Simulate paths along trajectory**. Stored as `trajectory.speed_m_s`
(see [../scene_format.md](../scene_format.md)). A receiver route uses the
same pacing rules.

A trajectory also gives the actor a velocity for Doppler (Sionna backend).
`Simulate scenario` applies each frame's velocity. Every other paths solve
(Simulate paths, channel analysis, datasets, UE trajectories including
**⚡ Simulate paths along trajectory**, GT playback) leaves the actor at its
authored pose but moves it at its
trajectory velocity at t = 0. A path that reflects off the actor therefore
carries its Doppler even when the TX and RX are static, and a device
attached to the actor moves with it. The exception is a dataset that
samples the actor's own path: that actor stays at rest (see §4 of
[sensing.md](sensing.md)).

That velocity is the trajectory tangent × speed. At an exact waypoint time
it is the outgoing leg's velocity, at the end of a `once` trajectory it is 0
(the actor stops), and at a pingpong turnaround it is the reversed leg.
Before v0.1.14 those frames reported the average of the two legs (7.07 m/s
at a 90° turn at 10 m/s) or half the speed, so Doppler and `velocity_true`
at waypoint frames changed in v0.1.14.

### ⚡ Simulate paths along trajectory

The **`⚡ Simulate paths along trajectory`** button (enabled with ≥ 2
waypoints *and* an attached RX) sends the actor's flight path to the
trajectory engine: **one TX→RX solve at each step along the flight path, with
per-step rays**. The attached RX is what flies the path, at its mount offset
above the actor (the same point a scenario puts it), and one pass takes the
actor's own time (its dt per waypoint, or length / speed). Without an attached
RX the tooltip tells you to attach one (*Attached devices → Move onto
actor*); a path whose waypoints all coincide disables it (*This flight path
has no length.*). Results land in the **UE trajectory** card (Advanced) like any other
run; the Motion card's transport plays them at both levels. The banner calls
the playback **Trajectory playback**.

---

## 5. Who moves the devices — the viewport banner

A slim banner at the top left of the viewport always names what positions
the devices right now, and where that is controlled:

| Banner | Shown when | Controlled in |
|---|---|---|
| `Scene` (muted, no button) | every device at its saved position | — |
| `Route preview · rx_001 · t = 3.2 / 10.0 s` | a route preview runs | *(Inspector › Route)* |
| `RX route playback · rx_001 · step 3 / 8` | a UE trajectory run of scene routes plays | *(Results › UE trajectory)* |
| `Straight-line run · rx_001 · step 3 / 8` | a straight start → end run plays | *(Results › UE trajectory)* |
| `Trajectory playback · rx_005 · step 3 / 8` | another stored run plays (an actor's ⚡ flight, older results) | *(Results › UE trajectory)* |
| `Scenario · frame 5 / 20 · t = 2.11 s` | a scenario plays | *(Results › Scenario playback)* |
| `GT vs DT playback · rx_001 · frame 5 / 40` | a measurement playback plays | *(Results › GT vs DT playback)* |

In Basic the trajectory and scenario rows read *(Results › Motion)*: Basic
keeps the UE trajectory and Scenario playback cards behind the Motion card's
advanced line.

Every banner except `Scene` has a **Back to scene** button: it stops the
playback or preview and puts every device back at its saved position. Extra
words after the counter explain more: `· stale` (the scene changed since the
result was computed), `· per-receiver scrub`, `· rx_009 is no longer in the
scene`, and for a straight-line run of a routed receiver `· rx_001 (not its
saved route)`. While you pick points, the pick banner takes its place (see
step 2 of the walkthrough).

The viewer follows these rules:

- **One marker per device.** In every view the device's own marker moves: the
  routed receiver during a route preview, a UE trajectory run, a scenario and
  a GT vs DT playback. No second "moving UE" sphere appears next to it. Only a
  sample of a receiver that is no longer in the scene is drawn separately, as
  a grey marker labelled `rx_009 (not in scene)`.
- **A moving device stays selectable, but has no gizmo.** Selecting it adds a
  second banner line that says why, for example *rx_001 moves with the RX
  route playback. Back to scene to move or delete it here.* During a scenario
  every device is placed by the frame, so a device that does not move reads
  *The Scenario is showing frame poses. Back to scene to move or delete
  tx_001.*
- **Delete in the viewport leaves such a device alone** and says so in a
  notice (*rx_001 is moving with the RX route playback. Back to scene to
  delete it here, or delete it in the scene tree.*). Its × in the scene tree
  still deletes it.
- **Editing a moving device's position or route** saves the edit, then
  returns to the scene with the notice *Saved rx_001. Back to the scene: the
  Scenario was moving rx_001.* Other edits (power, antenna) keep the view.
- **Running a trajectory engages playback.** A fresh **Simulate trajectory**
  (or ⚡ from an actor) turns the **UE trajectory** overlay toggle on (the
  toggle of the **Show:** row, at both levels; not the Advanced card) and
  shows that step's rays at the receiver. Scrubbing the slider or pressing ▶
  moves the receiver and re-draws the per-frame rays.
- **Pressing `Simulate paths` fully disengages playback.** The viewer
  switches to the fresh static paths result: the **UE trajectory** toggle
  turns off, playback stops, and the frame (and any per-UE scrubs) reset to
  0, so every receiver is back at its saved position next to the new rays.
  Both overlays remain independently toggleable afterwards.
- **Reopening a project arrives disengaged.** A stored trajectory result
  auto-loads so the transport and charts are ready, but the **UE
  trajectory** toggle starts off, and the banner reads `Scene` until you
  press ▶, scrub, or re-enable the toggle.
- **Visual mode.** A playback is drawn in Visual only while Paths are shown
  with **Auto update** on; then the banner's tooltip warns *Moving or editing
  a device ends this view (Auto update).* Otherwise Visual shows the scene
  and a chip in the banner says *Scenario is shown in Results* (or the run's
  name) with **Open Results** and **Back to scene**.

A trajectory result adds a playback transport under the **UE trajectory**
card (Advanced; the Motion card has a simpler one): **▶ / ⏸**, a frame slider with a `frame/total` counter, **⟳** repeat,
and a speed select (0.5×–4×). Multi-UE runs add per-UE scrub bars and a
**KPI UE** selector.

![Playback engaged mid-flight: magenta per-frame rays converging on the moving rx_001 marker while the static TX and scene stay intact](../images/13_trajectory_playback.png)
*Playback engaged mid-flight — the per-frame rays converge on `rx_001` as it moves; the TX and the scene stay in place. The banner at the top left reads `Trajectory playback · rx_001 · step 4 / 8` (Results › UE trajectory): this is an older stored run of the project, not a run of saved routes.*

---

## 6. The entity POV inset

Click any **TX**, **RX**, or actor and a live inset opens in the top-right of
the viewport: it renders **that entity's point of view toward its link
partner**. The header reads e.g. **`TX tx_001 →`** with a partner selector
(a TX looks at the first RX by default; everything else looks at the first
TX). During trajectory or scenario playback the inset tracks the live
rendered pose. The source's own airframe is hidden in the POV pass, so a
UAV's camera is not blocked by its own rotors. The camera button saves the
POV view as a full-resolution PNG; **×** closes the inset (it reopens on the
next selection).

![TX selected: POV inset TX tx_001 → RX rx_001 with the green ray toward the RX, and the device inspector showing ANTENNA ORIENTATION with Yaw/Pitch/Roll, Look at…, and Aim](../images/14_pov_inset.png)
*With `tx_001` selected, the inset shows TX tx_001 → RX rx_001 along the green LOS ray. The inspector's ANTENNA ORIENTATION section (Yaw / Pitch / Roll, `Look at…`, `Aim`) points the boresight at another device.*

Related: the device inspector's **ANTENNA ORIENTATION** section sets
**Yaw (°) / Pitch (°) / Roll (°)** directly, or pick a target under
**Look at…** and press **Aim** to point the boresight at it — handy for
aiming a directional TX at the UAV you just flew.

---

## 7. Where the numbers go

The playback strip shows per-frame KPIs (t, position, **RSS**, **Path gain**,
**SINR**/**SNR**, **RMS delay**, **Paths**). For the full time-series, open the
**Metrics dashboard** panel: once a trajectory result exists it adds
paper-style charts — *Trajectory: power vs time* (RSS/SINR, derived RSRP),
*RMS delay spread vs time*, *path count vs time*, plus Doppler and
serving-cell/handover views when available — each with PNG/SVG/CSV export.
Trajectory samples also feed ML datasets (`trajectory` sampling mode, see
[../ml_datasets.md](../ml_datasets.md)) and the RFData export
(`trajectory.csv`).

---

## Related docs

- [simulation.md](simulation.md) — the static solves this guide builds on (paths, radio maps, channel analysis)
- [../point_import.md](../point_import.md) — JSON waypoint/device import formats (cartesian & geographic)
- [../scene_format.md](../scene_format.md) — the `route` field of a receiver in the scene file
- [../../TUTORIAL.md](../../TUTORIAL.md) — 15-minute first session, including a quick trajectory run
- [datasets_export.md](datasets_export.md) — ML datasets (trajectory sampling mode) and RFData export
- [../dynamic_scattering.md](../dynamic_scattering.md) — how moving actors are compiled into RF geometry
- [materials_and_ai.md](materials_and_ai.md) — assigning RF materials (actors have an RF material too)
- [playback_dashboard.md](playback_dashboard.md) — replaying a recorded drive/flight (camera, LiDAR, beam power) against the twin
- [sensing.md](sensing.md) — actors as radar targets, sensing over scenario frames, EKF tracking
