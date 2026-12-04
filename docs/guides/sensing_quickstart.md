# Sensing in 10 minutes

> **English** · [한국어](sensing_quickstart.ko.md)

**Level: Advanced.** One monostatic sensing run on the Sample Demo, then a
scenario that detects and tracks a drone. Sensing needs the **Advanced** level:
Basic hides the sensing actions and the **Sensing** tab. Each step links the
section of the [sensing reference](sensing.md) that goes deeper. The mock
backend runs every step, so you need no GPU.

---

## 1. Open the Sample Demo

1. Press **Advanced** in the toolbar.
2. Choose **Sample Demo** in the project select.

The Sample Demo is ready for sensing. It has a drone `uav_001` flying an L at
40 m, a sensing receiver `tx_001_rx` at the rooftop transmitter `tx_001`, two
more sensing sites on street masts (`tx_002` with `tx_002_rx`, `tx_003` with
`tx_003_rx`) and a stored config for sensing, **Sensing demo (3.5 GHz)**.

A Sample Demo created before v0.1.15 has one site and no sensing config. The
[introduction of the reference](sensing.md) shows how to create a fresh one.

## 2. Look at the target

1. Press **Visual**. Click the drone `uav_001` in the scene tree.
2. In the inspector, open the **Sensing target** section.

The drone is already bound as a radar target. Its radar cross-section (RCS)
says how much power it sends back. The reference explains
[what RCS is](sensing.md#1-what-rcs-is) and
[every binding field](sensing.md#2-binding-an-actor).

## 3. One sensing solve

1. Press **Results**.
2. Choose **Actions ▾ → Sensing solve**.
3. The result shows on the **Sensing** tab. If you are on **All** (where
   Advanced starts), it shows there.
4. In the **Show:** row of the **Results** card, tick **Sensing**.

Echo paths now run from each transmitter to the drone and back to a
receiver. Their color is the Doppler shift: red approaching, gray static,
blue receding. The sensing card lists the target and its strongest echoes.
`tx_001` with `tx_001_rx` is a monostatic pair (the receiver stands at the
transmitter); every other pair is bistatic. More in
[Running a sensing solve](sensing.md#3-running-a-sensing-solve) and
[Reading Doppler](sensing.md#4-reading-doppler).

## 4. Detect and track the drone over time

1. In the **Simulation** card, open **Preset** and choose the stored config
   **Sensing demo (3.5 GHz)**. At the default 28 GHz the drone's echo stays
   below the detection threshold.
2. Press the **Motion** tab. Open the **Scenario playback** card: click **▸**
   in its header.
3. Set **Num frames** to `19` and **dt** to `0.5`. That covers the drone's 9 s
   flight.
4. Tick **Sensing (ISAC)** below **dt**.
5. Keep **Integrated pulses** at `4096`. Tick **Measurement noise** and
   **Tracking (EKF)**.
6. Press **Simulate scenario**.

Every frame now solves the drone's echoes on the 9 TX × sensing-RX links,
fuses the detected links into a position and carries an EKF track. On the
Sample Demo 18 of the 19 frames detect the drone, all 19 are tracked, and the
median track error is about 0.4 m. The reference explains each field:
[Sensing over time](sensing.md#6-sensing-over-time-detection-and-multistatic-fusion).

## 5. Where to go next

The **Sensing** tab holds three more sections. Each has a chapter in the
reference:

- **ISAC trade-off**: beams and slot sharing between communication and
  sensing ([section 7](sensing.md#7-isac-trade-off-beams-and-slot-sharing)).
- **Sensing coverage**: where a target would be detected
  ([section 8](sensing.md#8-sensing-coverage-map)).
- **Detector (Pd curve)**: detection probability against false alarms
  ([section 9](sensing.md#9-detector-models-and-pdpfa-monte-carlo)).

**Actions ▾ → Sensing dataset (.npz)** exports labeled sensing data for
machine learning ([section 10](sensing.md#10-sensing-dataset-export)).

---

## Related docs

- [sensing.md](sensing.md): the full sensing reference
- [trajectory_uav.md](trajectory_uav.md): UAV actors, trajectories and the scenario clock
- [getting_started.md](getting_started.md): the first 10 minutes in Basic
