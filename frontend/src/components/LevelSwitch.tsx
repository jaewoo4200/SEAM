/**
 * The toolbar's two-state "Basic | Advanced" switch (UI overhaul stage 2).
 * Always visible, never disabled: the level is view state only (P4), so it
 * may change while a solve runs. The choice is persisted per browser.
 */

import { useAppStore } from "../store/appStore";
import type { UiLevel } from "../uiPrefs";

const LEVELS: readonly { level: UiLevel; label: string; title: string }[] = [
  {
    level: "basic",
    label: "Basic",
    title: "Basic: the controls a first project needs. Advanced options stay one click away.",
  },
  { level: "advanced", label: "Advanced", title: "Advanced: every option." },
];

export default function LevelSwitch() {
  const uiLevel = useAppStore((s) => s.uiLevel);
  const setUiLevel = useAppStore((s) => s.setUiLevel);
  return (
    <span className="level-switch" role="group" aria-label="Interface level">
      {LEVELS.map((l) => (
        <button
          key={l.level}
          type="button"
          aria-pressed={uiLevel === l.level}
          title={l.title}
          onClick={() => setUiLevel(l.level)}
        >
          {l.label}
        </button>
      ))}
    </span>
  );
}

/** The toolbar's ? button (stage 4): reopens and expands the Getting started
 *  checklist. Also the focus target when the checklist's × closes it. */
export function HelpButton() {
  const setFirstRunDismissed = useAppStore((s) => s.setFirstRunDismissed);
  return (
    <button
      type="button"
      className="toolbar-help"
      data-seam-target="toolbar:help"
      aria-label="Getting started"
      title="Show the Getting started checklist"
      onClick={() => setFirstRunDismissed(false)}
    >
      ?
    </button>
  );
}
