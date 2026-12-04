/**
 * The Basic-only "Next steps" card at the top of the left sidebar (UI
 * overhaul): shown when the open scene has no TX or no RX (an
 * imported scene, a cleared device list), with buttons that add the missing
 * devices and run the first solve. Session state only (store `nextStepsFor`,
 * `nextStepsClosed`); the rules live in utils/nextSteps.ts.
 */

import { useEffect, useRef } from "react";
import { useAppStore } from "../store/appStore";
import { GLYPH_BUTTON } from "./common";
import { NEXT_STEPS_TITLE, focusAfterRow, nextStepsView } from "../utils/nextSteps";
import type { NextStepRow } from "../utils/nextSteps";
import { focusTarget } from "../utils/focusAfter";

/** Where focus goes when the card closes. */
const TREE_ADD_TX = '[data-seam-target="tree:add-tx"]';
const rowButton = (id: string) => `.next-steps [data-next-step="${id}"]`;

/** Undo the global button chrome for the header's × (as the checklist does). */
export default function NextStepsCard() {
  const uiLevel = useAppStore((s) => s.uiLevel);
  const projectId = useAppStore((s) => s.projectId);
  const scene = useAppStore((s) => s.scene);
  const pathResults = useAppStore((s) => s.pathResults);
  const busy = useAppStore((s) => s.busy);
  const shownFor = useAppStore((s) => s.nextStepsFor);
  const closed = useAppStore((s) => s.nextStepsClosed);
  const shownWith = useAppStore((s) => s.nextStepsWith);
  const markShown = useAppStore((s) => s.markNextStepsShown);
  const close = useAppStore((s) => s.closeNextSteps);
  const addDevice = useAppStore((s) => s.addDevice);
  const simulatePaths = useAppStore((s) => s.simulatePaths);
  const setMode = useAppStore((s) => s.setMode);

  const view = uiLevel === "basic" ? nextStepsView(scene, pathResults, { projectId, shownFor, closed, shownWith }) : null;
  // Shown because a TX or an RX is missing.
  const missingShown = view !== null && !view.canSimulate;

  // Once shown, the card stays up for this project until a path result newer
  // than the one loaded while a TX or an RX was missing, so "Ready for a
  // first run." follows the last +TX / +RX even when an older solve's result
  // is still loaded.
  useEffect(() => {
    if (missingShown && projectId) markShown(projectId, pathResults);
  }, [missingShown, projectId, pathResults, markShown]);

  // +TX / +RX remove their own row; the next row's button may still be
  // disabled (Simulate paths before both kinds exist). Focus it once it can
  // take focus, after the store update has rendered.
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    const target = pendingFocus.current;
    if (target && focusTarget(`${target}:not(:disabled)`)) pendingFocus.current = null;
  });

  if (!view || !projectId) return null;

  const add = (kind: "tx" | "rx") => {
    const target = rowButton(focusAfterRow(view.rows, kind));
    if (!focusTarget(`${target}:not(:disabled)`)) pendingFocus.current = target;
    void addDevice(kind);
  };
  const run = (row: NextStepRow) => {
    switch (row.id) {
      case "materials":
        setMode("rf");
        return;
      case "tx":
      case "rx":
        add(row.id);
        return;
      case "simulate":
        pendingFocus.current = null;
        focusTarget(TREE_ADD_TX);
        void simulatePaths();
        return;
    }
  };

  return (
    <section className="next-steps" aria-labelledby="next-steps-title">
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <strong id="next-steps-title">{NEXT_STEPS_TITLE}</strong>
        <button
          type="button"
          aria-label="Close Next steps"
          style={{ ...GLYPH_BUTTON, marginLeft: "auto" }}
          onClick={() => {
            pendingFocus.current = null;
            focusTarget(TREE_ADD_TX);
            close(projectId);
          }}
        >
          ×
        </button>
      </div>
      <p style={{ margin: "4px 0" }}>{view.lead}</p>
      {view.rows.map((row) => (
        <div key={row.id} style={{ display: "flex", alignItems: "center", gap: 6, margin: "4px 0" }}>
          <span style={{ flex: 1 }}>{row.text}</span>
          <button
            type="button"
            title={row.title}
            data-next-step={row.id}
            disabled={(row.id === "simulate" && !view.canSimulate) || (row.id !== "materials" && busy !== null)}
            onClick={() => run(row)}
          >
            {row.button}
          </button>
        </div>
      ))}
    </section>
  );
}
