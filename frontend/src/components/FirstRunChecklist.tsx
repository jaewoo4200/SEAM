/**
 * The "Getting started" card at the top of the left sidebar (UI overhaul
 * stage 4): seven steps that tick themselves from store state and store
 * actions. Shown while `firstRun.dismissed` is false (a fresh profile); the
 * toolbar's ? button reopens it. Its state is per viewer (stw.firstRun.v1).
 *
 * In RF mode the card renders a compact view (header plus the first undone
 * step), so the scene tree the material step needs is not pushed down. The
 * compact view is render-only: `firstRun.collapsed` is not changed.
 */

import type { CSSProperties } from "react";
import { useAppStore } from "../store/appStore";
import { FIRST_RUN_STEPS, showMePlan } from "../firstRunSteps";
import type { FirstRunStep } from "../firstRunSteps";
import { routedReceivers } from "../utils/motionPanels";
import { focusTarget } from "../utils/focusAfter";
import { runShowMe } from "../utils/showMe";

const GUIDES_URL = "https://jaewoo4200.github.io/SEAM/en/guides/index.html";

/** Where focus goes when × unmounts the card (blueprint 1.5). */
const HELP_SELECTOR = '[data-seam-target="toolbar:help"]';

/** Undo the global button chrome for the header's glyph buttons. */
const GLYPH_BUTTON: CSSProperties = {
  background: "transparent",
  border: "none",
  padding: "0 4px",
  color: "inherit",
  cursor: "pointer",
};

export default function FirstRunChecklist() {
  const firstRun = useAppStore((s) => s.firstRun);
  const mode = useAppStore((s) => s.mode);
  const setCollapsed = useAppStore((s) => s.setFirstRunCollapsed);
  const setDismissed = useAppStore((s) => s.setFirstRunDismissed);

  if (firstRun.dismissed) return null;

  const done = new Set(firstRun.done);
  const doneCount = FIRST_RUN_STEPS.filter((s) => done.has(s.id)).length;
  const firstUndone = FIRST_RUN_STEPS.find((s) => !done.has(s.id)) ?? null;
  const collapsed = firstRun.collapsed;
  const compact = mode === "rf";

  return (
    <section className="getting-started" aria-labelledby="getting-started-title">
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand Getting started" : "Collapse Getting started"}
          style={GLYPH_BUTTON}
          onClick={() => setCollapsed(!collapsed)}
        >
          <span aria-hidden="true">{collapsed ? "▸" : "▾"}</span>
        </button>
        <strong id="getting-started-title">Getting started</strong>
        <span style={{ color: "var(--muted)" }}>{`${doneCount} / ${FIRST_RUN_STEPS.length}`}</span>
        <button
          type="button"
          aria-label="Close Getting started"
          title="Close (reopen it with ? in the toolbar)"
          style={{ ...GLYPH_BUTTON, marginLeft: "auto" }}
          onClick={() => {
            focusTarget(HELP_SELECTOR);
            setDismissed(true);
          }}
        >
          ×
        </button>
      </div>
      {!collapsed && compact && firstUndone && (
        <div>
          <div className="gs-title" style={{ marginTop: 4 }}>
            {firstUndone.title}
          </div>
          <p className="gs-hint">{firstUndone.hint}</p>
        </div>
      )}
      {!collapsed && !compact && (
        <>
          <ol>
            {FIRST_RUN_STEPS.map((step) => (
              <StepItem key={step.id} step={step} done={done.has(step.id)} first={step === firstUndone} />
            ))}
          </ol>
          {firstUndone === null && (
            <p style={{ margin: "6px 0 0" }}>
              All steps done.{" "}
              <a href={GUIDES_URL} target="_blank" rel="noreferrer">
                More in the guides
              </a>
            </p>
          )}
        </>
      )}
    </section>
  );
}

function StepItem({ step, done, first }: { step: FirstRunStep; done: boolean; first: boolean }) {
  return (
    <li className={done ? "done" : undefined}>
      <span aria-hidden="true">{done ? "✓" : "○"}</span>{" "}
      <span className="gs-title">{step.title}</span>
      {done && <span className="sr-only"> (done)</span>}{" "}
      <button type="button" aria-label={`Show me: ${step.title}`} onClick={() => showMe(step)}>
        Show me
      </button>
      {first && <p className="gs-hint">{step.hint}</p>}
    </li>
  );
}

/** Read the store at click time: the plan depends on the level, the current
 *  Results tab and whether a receiver already has a route. */
function showMe(step: FirstRunStep): void {
  const { uiLevel, resultsTab, scene } = useAppStore.getState();
  runShowMe(showMePlan(step.id, uiLevel, resultsTab, routedReceivers(scene).length > 0));
}
