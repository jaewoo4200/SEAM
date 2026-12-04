// Capture the documentation screenshots in docs/images/ from a live dev app.
//
// Drives the real UI headlessly through the dev-only window.__stwStore /
// __stwScene / __stwCamera / __stwControls handles, so every shot shows the
// actual product (no mockups) and the set can be regenerated after UI changes.
// One long file on purpose: the 20 shot recipes share the helpers below, and
// whoever re-captures one shot needs its recipe and those helpers side by side.
//
// Prerequisites: backend on :8000 and the Vite dev server running (any port).
//   node scripts/capture_docs_shots.mjs [--base http://localhost:4610]
//                                       [--out docs/images]
//                                       [--only 06_paths,07_radio_map]
//                                       [--shot-project vfy_shot]
//                                       [--engine mock|sionna]
//
// The Sample Demo shots run on the project "sample_demo" (seed it with
// POST /api/projects {"name": "Sample Demo", "template": "demo"}); the
// first-run shots (19, 01, 02, 06, 07, 20) run on the Starter (seed it with
// POST /api/projects {"name": "Starter (1 TX · 1 RX)", "template": "starter"};
// a backend started with explicit project roots does not create it, and the
// body must be UTF-8: curl from Git Bash sends the middle dot in the console
// code page and gets HTTP 400, node fetch does not). The solves use each
// project's stored config (backend "auto") unless --engine overrides it.
//
// View state: before the app loads, the page seeds stw.uiLevel.v1 =
// "advanced", stw.resultsTab.v1 = "all" and a dismissed checklist, so every
// shot starts from the full (Advanced, All) screen whatever the browser
// decides. A SHOTS entry may set `project` (default sample_demo), `level`
// ("basic" | "advanced", default advanced), `tab` (Results tab, default all;
// "links" in Basic when the entry names none) and `firstRun: "fresh"` (the
// Getting started card at 0 / 7, shown just before the capture and dismissed
// again afterwards). The loop opens the project and applies them before `run`.
// Shots that need a textured drone-scan project (UAV/trajectory/POV) run on the
// project named by --shot-project (a copy of ftc_drone_textured, the "FTC
// Drone (textured)" project with tx_001, rx_001 and the UAV uav_001) and are
// skipped with a warning if it does not exist; 15_osm_import needs
// osm_test_hyu. 17_rx_route and 18_rx_route_playback give rx_001 of the
// Sample Demo the walkthrough route of trajectory_uav.md, run it from the UE
// trajectory panel (Scene routes) and remove the route again afterwards;
// 20_motion_card gives rx_001 of the Starter the same route and runs a
// scenario from the Motion card. Seed a fresh Sample Demo and Starter so the
// other shots show no Undo history. Every viewport
// shot shows the viewport owner banner (Scene, RX route playback, Trajectory
// playback). Solves persist results into whatever projects are used — run
// the backend on a scratch project root (SEAM_PROJECT_ROOTS) with copies, not
// real projects.

import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

// puppeteer-core is a frontend devDependency; resolve it from there so this
// script works no matter which directory it is run from.
const require = createRequire(new URL("../frontend/package.json", import.meta.url));
const puppeteer = require("puppeteer-core");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const BASE = opt("base", "http://localhost:4610");
const OUT = opt("out", "docs/images");
const ONLY = opt("only", "").split(",").filter(Boolean);
const SHOT_PROJECT = opt("shot-project", "vfy_shot");
// Solver backend for the solves the shots trigger ("mock" | "sionna"); empty
// keeps each project's stored config (the default "auto").
const ENGINE = opt("engine", "");
// The Starter project (template "starter") keeps the id "starter".
const STARTER = "starter";
// The default project of a SHOTS entry that names none.
const DEFAULT_PROJECT = "sample_demo";
const FIRST_RUN_DISMISSED = { v: 1, dismissed: true, collapsed: false, done: [] };
const FIRST_RUN_FRESH = { v: 1, dismissed: false, collapsed: false, done: [] };

const CHROME_CANDIDATES = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];
const exe = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!exe) {
  console.error("No Chrome/Edge executable found; edit CHROME_CANDIDATES.");
  process.exit(1);
}

mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Open a project and wait until the mesh count is stable (GLB mounted). */
async function openProject(page, id) {
  await page.evaluate(async (pid) => {
    const st = window.__stwStore.getState();
    if (st.projectId !== pid) await st.openProject(pid);
  }, id);
  await page.waitForFunction(
    () => {
      const w = window;
      let m = 0;
      w.__stwScene.traverse((o) => {
        if (o.isMesh && !o.isLineSegments2) m++;
      });
      if (m > 0 && m === w.__lastMeshCount) w.__stableTicks = (w.__stableTicks || 0) + 1;
      else w.__stableTicks = 0;
      w.__lastMeshCount = m;
      return w.__stableTicks >= 3;
    },
    { timeout: 180_000, polling: 1000 },
  );
  if (ENGINE) {
    await page.evaluate((backend) => {
      const st = window.__stwStore.getState();
      st.setPathsConfig({ backend });
      st.setRadioMapConfig({ backend });
    }, ENGINE);
  }
  await sleep(800);
}

/** Frame the whole scene: bbox from world-space bounding spheres (present
 *  after the first render), camera placed along an azimuth/elevation ray. */
async function autoFrame(page, { az = 0.8, el = 0.45, pad = 1.15 } = {}) {
  await page.evaluate(
    ({ az, el, pad }) => {
      const scene = window.__stwScene;
      const cam = window.__stwCamera;
      const ctrl = window.__stwControls;
      let min = [Infinity, Infinity, Infinity];
      let max = [-Infinity, -Infinity, -Infinity];
      scene.updateMatrixWorld(true);
      scene.traverse((o) => {
        if (!o.isMesh || o.isLineSegments2 || !o.visible) return;
        const g = o.geometry;
        if (!g) return;
        if (!g.boundingSphere) g.computeBoundingSphere();
        const bs = g.boundingSphere;
        if (!bs || !isFinite(bs.radius)) return;
        const c = bs.center.clone().applyMatrix4(o.matrixWorld);
        const s = o.getWorldScale(o.position.clone().set(1, 1, 1));
        const r = bs.radius * Math.max(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
        // Skip helper geometry: TransformControls (selection gizmo) carries
        // ~1e5-radius invisible drag planes that exploded the bbox and flung
        // the camera 250 km out (black viewport on any selection shot).
        if (r > 5e3) return;
        min = [Math.min(min[0], c.x - r), Math.min(min[1], c.y - r), Math.min(min[2], c.z - r)];
        max = [Math.max(max[0], c.x + r), Math.max(max[1], c.y + r), Math.max(max[2], c.z + r)];
      });
      const cx = (min[0] + max[0]) / 2;
      const cy = (min[1] + max[1]) / 2;
      const cz = (min[2] + max[2]) / 2;
      const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
      const dist = (diag / 2 / Math.tan(((cam.fov ?? 50) * Math.PI) / 360)) * pad;
      // Z-up world: azimuth in the XY plane, elevation toward +Z.
      const dx = Math.cos(az) * Math.cos(el);
      const dy = Math.sin(az) * Math.cos(el);
      const dz = Math.sin(el);
      ctrl.target.set(cx, cy, cz);
      cam.position.set(cx + dx * dist, cy + dy * dist, cz + dz * dist);
      ctrl.update();
    },
    { az, el, pad },
  );
  await sleep(600);
}

/** Point the camera at a world-space target from `dist` metres along an
 *  azimuth/elevation ray (Z-up), for shots that show one part of the scene. */
async function frameAt(page, { target, dist, az = 0.8, el = 0.45 }) {
  await page.evaluate(
    ({ target, dist, az, el }) => {
      const cam = window.__stwCamera;
      const ctrl = window.__stwControls;
      const [cx, cy, cz] = target;
      ctrl.target.set(cx, cy, cz);
      cam.position.set(
        cx + Math.cos(az) * Math.cos(el) * dist,
        cy + Math.sin(az) * Math.cos(el) * dist,
        cz + Math.sin(el) * dist,
      );
      ctrl.update();
    },
    { target, dist, az, el },
  );
  await sleep(600);
}

const store = (page, code, arg) => page.evaluate(code, arg);

/** Apply a SHOTS entry's view: level, Results tab (both stored per viewer,
 *  as the toolbar switch and the tab strip do) and no revealed advanced
 *  group left over from an earlier shot. */
async function applyView(page, { level = "advanced", tab } = {}) {
  await store(
    page,
    ({ level, tab }) => {
      const st = window.__stwStore.getState();
      st.setUiLevel(level);
      window.__stwStore.setState({ revealed: {} });
      window.__stwStore.getState().setResultsTab(tab);
    },
    { level, tab: tab ?? (level === "basic" ? "links" : "all") },
  );
}

/** Show the Getting started card as on a new browser (0 / 7) or dismiss it
 *  again. Store state only, so nothing is saved for the next page load. */
async function setFirstRun(page, state) {
  await store(page, (fr) => window.__stwStore.setState({ firstRun: fr }), state);
  await sleep(300);
}

// The receiver route of the Sample Demo walkthrough (trajectory_uav.md §2),
// also used on the Starter (same geometry and rx_001; getting_started §6):
// rx_001 stands on the road at (10, 0, 1.5); one point about 15 m east gives
// a 2-point route, paced like a new route of the GUI (1.5 m/s, once).
const DEMO_ROUTE_RX = "rx_001";
const DEMO_ROUTE = {
  waypoints: [
    [10, 0, 1.5],
    [25, 0, 1.5],
  ],
  dt_s: 1,
  speed_m_s: 1.5,
  mode: "once",
};

/** Give rx_001 the walkthrough route (one scene save, as Finish does) and
 *  wait until the scene the store holds carries it. */
async function ensureDemoRoute(page) {
  await store(
    page,
    async ({ id, route }) => {
      const st = window.__stwStore.getState();
      const d = st.scene.devices.find((x) => x.id === id);
      const same = d?.route && JSON.stringify(d.route.waypoints) === JSON.stringify(route.waypoints);
      if (!same) await st.setDeviceRoute(id, route);
    },
    { id: DEMO_ROUTE_RX, route: DEMO_ROUTE },
  );
  await page.waitForFunction(
    (id) => Boolean(window.__stwStore.getState().scene?.devices.find((x) => x.id === id)?.route),
    { timeout: 30_000 },
    DEMO_ROUTE_RX,
  );
}

/** Remove the walkthrough route again so later shots and reruns see the
 *  Sample Demo as seeded. */
async function removeDemoRoute(page) {
  await store(
    page,
    async (id) => {
      const st = window.__stwStore.getState();
      st.backToScene();
      if (st.scene?.devices.find((x) => x.id === id)?.route) await st.setDeviceRoute(id, null);
      window.__stwStore.getState().dismissNotice?.();
    },
    DEMO_ROUTE_RX,
  );
}

/** Scroll an inspector section (a Collapsible header button whose title
 *  starts with `title`) to the top of its panel, opening it if closed. */
async function scrollToInspectorSection(page, title) {
  const found = await page.evaluate((t) => {
    // Visible buttons only: hidden tab panels and Basic-hidden groups stay
    // mounted (display: none) and may hold a section of the same title.
    const btn = [...document.querySelectorAll("button[aria-expanded]")].find(
      (b) => b.getClientRects().length > 0 && (b.textContent ?? "").replace(/[▸▾]/g, "").trim().startsWith(t),
    );
    if (!btn) return false;
    if (btn.getAttribute("aria-expanded") !== "true") btn.click();
    btn.scrollIntoView({ block: "start" });
    return true;
  }, title);
  if (!found) console.warn(`  [scrollToInspectorSection] no section titled "${title}"`);
  await sleep(300);
  return found;
}

/** Clear lingering toasts so they don't pollute the shot. An error toast is
 *  always cleared and logged (it usually means the shot is wrong); the notice
 *  toast is kept for shots whose caption shows it (`keepNotice`). */
async function dismissToasts(page, { keepNotice = false } = {}) {
  const error = await page.evaluate((keep) => {
    const st = window.__stwStore.getState();
    const err = st.error ? String(st.error) : "";
    st.dismissError?.();
    if (!keep) st.dismissNotice?.();
    return err;
  }, keepNotice);
  if (error) console.warn(`  [error toast] ${error.slice(0, 200)}`);
  await sleep(200);
}

/** Expand a dock card (the ▸ button in its header): every card except
 *  Metrics starts collapsed on a fresh browser profile. */
async function expandPanel(page, id) {
  await store(page, (pid) => window.__stwStore.getState().setPanelCollapsed(pid, false), id);
}

/** Put a floated card back into the right dock, collapsed as on a fresh
 *  profile, so the next shots see the default layout. */
async function restorePanel(page, id) {
  await store(
    page,
    (pid) => {
      const st = window.__stwStore.getState();
      st.setPanelDock(pid, "right");
      st.setPanelCollapsed(pid, true);
    },
    id,
  );
}

/** Open a collapsible section by its title (button.solver-caret, the Section
 *  primitive of SolverControls / ChannelPanel / the Results card). Sections
 *  such as Radio map, Beamforming and Exports start collapsed; an already
 *  open one is left open (aria-expanded). With `scroll`, the section header is
 *  scrolled to the top of its panel so a section low in the Simulation panel
 *  (Radio map, Beamforming) is on screen. Returns false when none matched. */
async function expandSection(page, title, { scroll = false } = {}) {
  const found = await page.evaluate(
    ({ t, scroll }) => {
      const want = t.toLowerCase();
      // Visible buttons only (see scrollToInspectorSection).
      const btn = [...document.querySelectorAll("button.solver-caret")].find(
        (b) =>
          b.getClientRects().length > 0 && (b.textContent ?? "").replace(/[▸▾]/g, "").trim().toLowerCase() === want,
      );
      if (!btn) return false;
      if (btn.getAttribute("aria-expanded") !== "true") btn.click();
      if (scroll) btn.scrollIntoView({ block: "start" });
      return true;
    },
    { t: title, scroll },
  );
  if (!found) console.warn(`  [expandSection] no section titled "${title}"`);
  await sleep(300);
  return found;
}

/** While the entity-POV inset is mounted the main pass is hand-rendered, and a
 *  headless screenshot can catch the swap chain after a clear (black main
 *  viewport). Render one frame synchronously, freeze it as a data-URL <img>
 *  overlaid on the canvas, screenshot, then remove the overlay. */
async function freezeMainCanvas(page) {
  const diag = await page.evaluate(async () => {
    const scene = window.__stwScene;
    const rootObj = scene.__r3f?.root ?? scene.children.find((c) => c.__r3f)?.__r3f?.root;
    const s = rootObj?.getState ? rootObj.getState() : rootObj;
    if (!s?.gl) return "no r3f gl state";
    const gl = s.gl;
    const canvas = gl.domElement;
    const lum = (url) =>
      new Promise((res) => {
        const im = new Image();
        im.onload = () => {
          const c = document.createElement("canvas");
          c.width = 64;
          c.height = 40;
          const ctx = c.getContext("2d");
          ctx.drawImage(im, 0, 0, 64, 40);
          const d = ctx.getImageData(0, 0, 64, 40).data;
          let t = 0;
          for (let i = 0; i < d.length; i += 4) t += d[i] + d[i + 1] + d[i + 2];
          res(t / (d.length / 4) / 3);
        };
        im.src = url;
      });
    const tryRender = async (cam) => {
      if (cam) {
        gl.setRenderTarget(null);
        gl.setScissorTest(false);
        gl.setViewport(0, 0, s.size.width, s.size.height);
        gl.autoClear = true;
        gl.render(s.scene, cam);
      }
      const url = canvas.toDataURL("image/png");
      return { url, l: await lum(url) };
    };
    // Candidates, cheapest first: the buffer as-is (component already drew
    // main + POV corner), then explicit re-renders per camera handle.
    const asIs = await tryRender(null);
    let best = { ...asIs, tag: "as-is" };
    if (best.l < 8) {
      const a = await tryRender(s.camera);
      if (a.l > best.l) best = { ...a, tag: "state.camera" };
    }
    if (best.l < 8 && window.__stwCamera && window.__stwCamera !== s.camera) {
      const b = await tryRender(window.__stwCamera);
      if (b.l > best.l) best = { ...b, tag: "__stwCamera" };
    }
    // Insert the frozen frame as the canvas's NEXT SIBLING so it wins the
    // same stacking context as the canvas (a fixed body-level overlay can
    // land underneath the viewer's own stacking context).
    const img = document.createElement("img");
    img.id = "__shot_freeze";
    img.src = best.url;
    const parent = canvas.parentElement;
    if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
    Object.assign(img.style, {
      position: "absolute",
      left: `${canvas.offsetLeft}px`,
      top: `${canvas.offsetTop}px`,
      width: `${canvas.clientWidth}px`,
      height: `${canvas.clientHeight}px`,
      pointerEvents: "none",
    });
    canvas.insertAdjacentElement("afterend", img);
    return `freeze via ${best.tag} (lum ${best.l.toFixed(1)}; as-is ${asIs.l.toFixed(1)}; cams ${s.camera === window.__stwCamera ? "same" : "DIFFERENT"})`;
  });
  console.log(`  [freeze] ${diag}`);
  await sleep(300);
}

async function unfreezeMainCanvas(page) {
  await page.evaluate(() => document.getElementById("__shot_freeze")?.remove());
}

/** name → stage function. Ordered so same-project shots share an open. */
const SHOTS = [
  // ---- Starter in Basic: First 10 minutes / tutorial set -------------------
  // 19 first: the checklist at 0 / 7, before any solve on the Starter.
  {
    name: "19_first_run",
    project: STARTER,
    level: "basic",
    tab: "links",
    firstRun: "fresh",
    async run(page) {
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.setMode("visual");
        st.clearSelection();
      });
      await autoFrame(page, { az: -2.2, el: 0.5 });
    },
  },
  {
    name: "01_visual_mode",
    project: STARTER,
    level: "basic",
    tab: "links",
    async run(page) {
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.setMode("visual");
        st.clearSelection();
      });
      await autoFrame(page, { az: -2.2, el: 0.5 });
    },
  },
  {
    name: "02_inspector",
    project: STARTER,
    level: "basic",
    tab: "links",
    async run(page) {
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.setMode("visual");
        st.selectDevice("tx_001");
      });
      await sleep(1500); // let the POV inset render its first frames
      await autoFrame(page, { az: -2.2, el: 0.35, pad: 0.9 });
      await freezeMainCanvas(page); // POV inset mounted → hand-render the main pass
    },
    async after(page) {
      await unfreezeMainCanvas(page);
      await store(page, () => window.__stwStore.getState().clearSelection());
    },
  },
  {
    name: "06_paths",
    project: STARTER,
    level: "basic",
    tab: "links",
    async run(page) {
      await store(page, async () => {
        const st = window.__stwStore.getState();
        st.setMode("results");
        await st.simulatePaths();
        window.__stwStore.setState({ showPaths: true, showRadioMap: false, showBeamforming: false });
      });
      await autoFrame(page, { az: -2.0, el: 0.55, pad: 0.95 });
    },
  },
  {
    name: "07_radio_map",
    project: STARTER,
    level: "basic",
    tab: "coverage",
    async run(page) {
      await store(page, async () => {
        const st = window.__stwStore.getState();
        st.setMode("results");
        await st.simulateRadioMap();
        window.__stwStore.setState({ showRadioMap: true, showPaths: false });
      });
      // The Radio map solver section starts collapsed; open it and scroll it
      // up so its fields are in the shot.
      await expandSection(page, "Radio map", { scroll: true });
      // Seen from high up the map reads as a flat heatmap; from a low angle
      // the outdoor Starter's wide line-of-sight area (red, past the ground)
      // looked like a slab standing behind the buildings.
      await autoFrame(page, { az: -2.0, el: 1.2, pad: 0.8 });
    },
    keepNotice: true, // the caption shows the completion toast
  },
  // Last of the Starter set: the route edit brings Undo history.
  {
    name: "20_motion_card",
    project: STARTER,
    level: "basic",
    tab: "motion",
    async run(page) {
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.clearSelection();
        st.setMode("results");
        window.__stwStore.setState({ showPaths: true, showRadioMap: false, showBeamforming: false });
      });
      await ensureDemoRoute(page);
      // The Motion card's own button: with rx_001 routed and the car's
      // trajectory both ticked it reads "Simulate scenario".
      await page.waitForFunction(
        () => {
          const b = document.querySelector("[data-motion-run]");
          return b && b.getClientRects().length > 0 && !b.disabled && b.textContent.trim() === "Simulate scenario";
        },
        { timeout: 30_000 },
      );
      await page.evaluate(() => document.querySelector("[data-motion-run]").click());
      await page.waitForFunction(
        () => {
          const st = window.__stwStore.getState();
          return !st.busy && (st.scenario?.frames?.length ?? 0) > 0;
        },
        { timeout: 600_000, polling: 1000 },
      );
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.setScenarioFrame(Math.floor(st.scenario.frames.length / 2));
      });
      await sleep(900);
      await page.evaluate(() =>
        document.querySelector('[data-seam-target="motion-card"]')?.scrollIntoView({ block: "start" }),
      );
      await frameAt(page, { target: [10, 0, 4], dist: 110, az: -1.75, el: 0.7 });
    },
    async after(page) {
      await removeDemoRoute(page);
    },
  },
  // ---- sample_demo (Advanced, All) ------------------------------------------
  {
    name: "03_rf_materials",
    async run(page) {
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.clearSelection();
        st.setMode("rf");
      });
      await autoFrame(page, { az: -2.2, el: 0.5 });
    },
  },
  {
    name: "04_validation",
    async run(page) {
      await store(page, async () => {
        const st = window.__stwStore.getState();
        st.setMode("validation");
        await st.runValidation?.();
      });
      await sleep(800);
    },
  },
  {
    name: "05_ai_assist",
    async run(page) {
      await store(page, async () => {
        const st = window.__stwStore.getState();
        st.setMode("ai");
        await st.suggestMaterials();
      });
      await sleep(800);
    },
  },
  {
    name: "08_beamforming",
    async run(page) {
      await store(page, async () => {
        const st = window.__stwStore.getState();
        st.setMode("results");
        await st.runBeamforming();
        window.__stwStore.setState({ showBeamforming: true, showRadioMap: false });
      });
      // Beamforming (array, mode, sweep) is its own collapsed section below
      // Radio map; open it and scroll it up.
      await expandSection(page, "Beamforming", { scroll: true });
      await autoFrame(page, { az: -2.0, el: 0.5, pad: 0.95 });
    },
    keepNotice: true, // the caption shows the summary toast
  },
  {
    name: "09_channel_analysis",
    async run(page) {
      await store(page, async () => {
        const st = window.__stwStore.getState();
        st.setMode("results");
        // Positional signature (txId, rxId, numCfrPoints, scsKhz, opts) —
        // mirrors the ChannelPanel's manual Analyze button.
        await st.analyzeChannel("tx_001", "rx_001", 128, 30, { persist: true });
        // A calmer backdrop than the radio-map heatmap for a charts shot.
        window.__stwStore.setState({ showRadioMap: false, showPaths: true });
        // Float the Channel analysis panel over the viewer so the dashboard
        // is the visual subject of the shot.
        st.setPanelDock("channel", "float");
        st.setPanelFloatRect("channel", { x: 640, y: 80, w: 640, h: 820 });
        st.raisePanel("channel");
      });
      await expandPanel(page, "channel");
      await sleep(1200);
      // The dashboard sections are collapsed by default; expand the main one.
      await expandSection(page, "Channel analysis");
      await sleep(1200);
    },
    async after(page) {
      await restorePanel(page, "channel");
    },
  },
  {
    name: "10_dataset",
    async run(page) {
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.setMode("results");
        st.setPanelDock("mlDataset", "float");
        st.setPanelFloatRect("mlDataset", { x: 640, y: 80, w: 620, h: 720 });
        st.raisePanel("mlDataset");
      });
      await expandPanel(page, "mlDataset");
      await sleep(800);
    },
    async after(page) {
      await restorePanel(page, "mlDataset");
    },
  },
  // ---- textured drone-scan project (disposable duplicate) ------------------
  {
    name: "11_ftc_textured",
    project: SHOT_PROJECT,
    async run(page) {
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.setMode("visual");
        st.clearSelection();
      });
      await autoFrame(page, { az: -0.9, el: 0.55 });
    },
  },
  {
    name: "12_uav_trajectory",
    project: SHOT_PROJECT,
    async run(page) {
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.setMode("visual");
        const uav = (st.scene.actors ?? []).find((a) => a.kind === "uav");
        if (uav) st.selectActor(uav.id);
      });
      await autoFrame(page, { az: -0.6, el: 0.5, pad: 0.85 });
      await freezeMainCanvas(page); // POV inset mounted → hand-render the main pass
    },
    async after(page) {
      await unfreezeMainCanvas(page);
    },
  },
  {
    name: "13_trajectory_playback",
    project: SHOT_PROJECT,
    async run(page) {
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.setMode("results");
        st.clearSelection();
        // Since PR #4 the Rays toggle (showPaths) draws the per-frame rays of
        // the UE trajectory view in place of the static paths, so it stays on;
        // setTrajFrame engages the trajectory view (motionLayers) and shows
        // the moving UE marker. The stored trajectory carries its frame paths.
        window.__stwStore.setState({ showPaths: true, showRadioMap: false });
        st.setTrajFrame(3);
      });
      await sleep(900);
      await autoFrame(page, { az: -1.2, el: 0.5, pad: 0.9 });
    },
  },
  {
    name: "14_pov_inset",
    project: SHOT_PROJECT,
    async run(page) {
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.setMode("visual");
        // Leave the trajectory view of shot 13 (setTrajFrame would re-engage
        // it): static markers, frame 0.
        window.__stwStore.setState({ showTrajectoryRays: false, trajPlaying: false, trajFrame: 0 });
        st.selectDevice("tx_001");
      });
      await sleep(1500); // let the POV inset render its first frames
      await autoFrame(page, { az: -0.9, el: 0.45 });
      await freezeMainCanvas(page); // POV inset mounted → hand-render the main pass
      await sleep(800);
    },
    async after(page) {
      await unfreezeMainCanvas(page);
    },
  },
  // ---- OSM import result ----------------------------------------------------
  {
    name: "15_osm_import",
    project: "osm_test_hyu",
    async run(page) {
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.setMode("visual");
        st.clearSelection();
      });
      await autoFrame(page, { az: -2.3, el: 0.7 });
    },
  },
  // ---- Import dialog ---------------------------------------------------------
  {
    name: "16_import_dialog",
    async run(page) {
      await store(page, () => window.__stwStore.getState().setMode("visual"));
      const clicked = await page.evaluate(() => {
        const btn = [...document.querySelectorAll("button")].find(
          (b) => b.getClientRects().length > 0 && b.textContent?.trim() === "Import",
        );
        if (!btn) return false;
        btn.click();
        return true;
      });
      if (!clicked) throw new Error("Import button not found");
      await sleep(900);
    },
    async after(page) {
      await page.keyboard.press("Escape");
      await sleep(300);
    },
  },
  // ---- sample_demo: receiver route (trajectory_uav.md §2) --------------------
  // Last, so the route edits (and the Undo button their history brings) stay
  // out of the other Sample Demo shots.
  {
    name: "17_rx_route",
    async run(page) {
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.setMode("visual");
        st.backToScene();
        // Rays of the earlier solves would hide the dashed route.
        window.__stwStore.setState({ showPaths: false, showRadioMap: false, showBeamforming: false });
      });
      await ensureDemoRoute(page);
      // Selecting the receiver shows its card with the Route section (open by
      // default); the viewport draws the route dashed in the receiver's color.
      await store(page, (id) => window.__stwStore.getState().selectDevice(id), DEMO_ROUTE_RX);
      await sleep(1200); // POV inset first frames
      await scrollToInspectorSection(page, "Route");
      await frameAt(page, { target: [17.5, 0, 1.5], dist: 120, az: -1.75, el: 0.75 });
      await freezeMainCanvas(page); // POV inset mounted → hand-render the main pass
    },
    async after(page) {
      await unfreezeMainCanvas(page);
    },
  },
  {
    name: "18_rx_route_playback",
    async run(page) {
      await ensureDemoRoute(page);
      await store(page, () => {
        const st = window.__stwStore.getState();
        st.clearSelection();
        st.setMode("results");
        // Float the UE trajectory card over the right side so its Run: select,
        // the scene-route row and the playback strip are in the shot.
        st.setPanelDock("trajectory", "float");
        st.setPanelFloatRect("trajectory", { x: 1000, y: 90, w: 590, h: 880 });
        st.raisePanel("trajectory");
      });
      await expandPanel(page, "trajectory");
      await sleep(800);
      // The panel's own button: Run: defaults to "Scene routes (1 receiver)"
      // while a receiver has a route, so this solves along rx_001's route.
      // Visible buttons only: the Motion card (hidden on All) has a button
      // of the same name.
      const clicked = await page.evaluate(() => {
        const btn = [...document.querySelectorAll("button")].find(
          (b) => b.getClientRects().length > 0 && (b.textContent ?? "").trim().startsWith("Simulate trajectory"),
        );
        if (!btn || btn.disabled) return false;
        btn.click();
        return true;
      });
      if (!clicked) throw new Error("Simulate trajectory button not found or disabled");
      await page.waitForFunction(
        (id) => {
          const st = window.__stwStore.getState();
          return !st.busy && (st.trajectory?.samples ?? []).some((s) => (s.ue_id ?? id) === id);
        },
        { timeout: 600_000, polling: 1000 },
        DEMO_ROUTE_RX,
      );
      await store(page, () => {
        const st = window.__stwStore.getState();
        window.__stwStore.setState({ showPaths: true, showRadioMap: false, showBeamforming: false });
        st.setTrajFrame(2); // "step 3 / 8" as in the guide
      });
      await sleep(900);
      await frameAt(page, { target: [26, 0, 4], dist: 100, az: -1.75, el: 0.7 });
    },
    async after(page) {
      await restorePanel(page, "trajectory");
      await removeDemoRoute(page);
    },
  },
];

const browser = await puppeteer.launch({
  executablePath: exe,
  headless: true,
  protocolTimeout: 300_000,
  args: [
    "--window-size=1600,1000",
    "--hide-scrollbars",
    "--force-color-profile=srgb",
    // English browser chrome (file-input "Choose File") to match the UI.
    "--lang=en-US",
    // Real GPU rasterization: SwiftShader presents multi-pass manual-frameloop
    // WebGL (entity-POV inset) as a black main viewport in screenshots.
    "--enable-gpu",
  ],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000, deviceScaleFactor: 1 });
  // Seed the view keys before the app reads them, so every load starts on the
  // full screen (Advanced, All, checklist dismissed); the loop then sets each
  // shot's level and tab.
  await page.evaluateOnNewDocument((firstRun) => {
    localStorage.setItem("stw.uiLevel.v1", "advanced");
    localStorage.setItem("stw.resultsTab.v1", "all");
    localStorage.setItem("stw.firstRun.v1", JSON.stringify(firstRun));
  }, FIRST_RUN_DISMISSED);
  page.on("pageerror", (e) => console.warn("  [pageerror]", String(e).slice(0, 160)));
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForFunction(() => window.__stwStore && window.__stwScene, {
    timeout: 120_000,
  });
  // Projects list must be loaded before openProject calls.
  await page.waitForFunction(
    () => window.__stwStore.getState().projects?.length > 0,
    { timeout: 60_000 },
  );

  const wanted = ONLY.length ? SHOTS.filter((s) => ONLY.includes(s.name)) : SHOTS;
  const failures = [];
  for (const shot of wanted) {
    const dest = path.join(OUT, `${shot.name}.png`);
    process.stdout.write(`shot ${shot.name} ... `);
    try {
      const project = shot.project ?? DEFAULT_PROJECT;
      const ok = await page.evaluate(
        (pid) => window.__stwStore.getState().projects.some((p) => p.project_id === pid),
        project,
      );
      if (!ok) {
        console.log(`SKIP (project ${project} not found)`);
        continue;
      }
      await openProject(page, project);
      await applyView(page, shot);
      await shot.run(page);
      await dismissToasts(page, { keepNotice: shot.keepNotice });
      if (shot.firstRun === "fresh") {
        await store(page, () => window.__stwStore.getState().clearSelection());
        await setFirstRun(page, FIRST_RUN_FRESH);
      }
      await page.screenshot({ path: dest, type: "png" });
      console.log(`ok → ${dest}`);
      if (shot.firstRun === "fresh") await setFirstRun(page, FIRST_RUN_DISMISSED);
      if (shot.after) await shot.after(page);
    } catch (e) {
      failures.push(shot.name);
      console.log(`FAIL: ${String(e).slice(0, 200)}`);
    }
  }
  if (failures.length) {
    console.error(`\n${failures.length} shot(s) failed: ${failures.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log(`\nAll ${wanted.length} shots captured into ${OUT}/`);
  }
} finally {
  await browser.close();
}
