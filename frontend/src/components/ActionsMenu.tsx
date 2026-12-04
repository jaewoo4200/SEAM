/**
 * The toolbar's "Actions ▾" dropdown (moved out of Toolbar.tsx so it renders
 * in the node tests without the toolbar's lazy OSM picker).
 */

import { Fragment, useEffect, useRef, useState } from "react";
import { useAppStore } from "../store/appStore";
import { ADVANCED_GROUPS, advancedLineText, namesPreview } from "../advancedGroups";
import { visibleActionLabels } from "../utils/actionItems";

export interface ActionItem {
  label: string;
  onClick: () => void;
  title?: string;
  /** Renders the item with the destructive .danger accent (red). */
  danger?: boolean;
}

/** The Basic menu's "N advanced actions" entry sits before this item. */
const LINE_BEFORE = "Delete project…";

/** Collapses the secondary toolbar actions into a single dropdown so the bar
 *  stays tidy. Simulate paths remains a standalone primary button. Basic
 *  shows only the items `visibleActionLabels` lists, plus a line that reveals
 *  the advanced ones for the session (toolbar:actions) and keeps the menu
 *  open. `defaultOpen` is for the render tests. */
export default function ActionsMenu({
  disabled,
  items,
  defaultOpen = false,
}: {
  disabled: boolean;
  items: ActionItem[];
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const uiLevel = useAppStore((s) => s.uiLevel);
  const revealed = useAppStore((s) => s.revealed);
  const toggleReveal = useAppStore((s) => s.toggleReveal);
  const shownLabels = visibleActionLabels(uiLevel, revealed);
  const shown = items.filter((item) => shownLabels.includes(item.label));
  const group = ADVANCED_GROUPS["toolbar:actions"];
  const lineOpen = revealed["toolbar:actions"] === true;
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocDown(e: PointerEvent): void {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Close the menu if the toolbar becomes disabled mid-open (e.g. an action
  // kicked off a busy state).
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  return (
    <span className="actions-menu" ref={wrapRef}>
      <button
        className={"actions-trigger" + (open ? " open" : "")}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        Actions <span className="actions-caret">▾</span>
      </button>
      {open && (
        <div className="actions-dropdown" role="menu">
          {shown.map((item) => (
            <Fragment key={item.label}>
              {uiLevel === "basic" && item.label === LINE_BEFORE && (
                <button
                  type="button"
                  role="menuitem"
                  className="adv-line"
                  aria-expanded={lineOpen}
                  title={
                    `${group.names.join(", ")}. Shown for this session; ` +
                    "the Basic / Advanced switch in the toolbar shows every option."
                  }
                  disabled={disabled}
                  onClick={() => toggleReveal("toolbar:actions")}
                >
                  {lineOpen ? "▾" : "▸"} {advancedLineText(group.names.length, group.noun)}
                  <span className="adv-line-names">: {namesPreview(group.names)}</span>
                </button>
              )}
              <button
                role="menuitem"
                className={item.danger ? "danger" : undefined}
                title={item.title}
                disabled={disabled}
                onClick={() => {
                  setOpen(false);
                  item.onClick();
                }}
              >
                {item.label}
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </span>
  );
}
