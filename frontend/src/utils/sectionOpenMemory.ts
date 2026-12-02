/** Open / closed state of collapsible sections that must survive an unmount.
 *
 * The Results tab's SolverControls and ResultExplorer unmount on every switch
 * to another mode tab (App.tsx renders them only in `case "results"`), so a
 * component-local `useState(defaultOpen)` reset every section the user had
 * expanded. This module-level map keeps the user's choice for the session;
 * a reload starts again from each section's default (nothing is persisted).
 */

import { useCallback, useState } from "react";

const openByKey = new Map<string, boolean>();

/** The user's last choice for `key`, or `fallback` if they made none. */
export function rememberedOpen(key: string, fallback: boolean): boolean {
  return openByKey.get(key) ?? fallback;
}

/** Record the user's choice for `key`. */
export function rememberOpen(key: string, open: boolean): void {
  openByKey.set(key, open);
}

/** `useState` for a section's open flag; with a `key` the flag is read from and
 *  written to the session memory above, without one it is component-local. */
export function useSectionOpen(
  key: string | undefined,
  defaultOpen: boolean,
): [boolean, () => void] {
  const [open, setOpen] = useState(() =>
    key === undefined ? defaultOpen : rememberedOpen(key, defaultOpen),
  );
  const toggle = useCallback(() => {
    setOpen((o) => {
      if (key !== undefined) rememberOpen(key, !o);
      return !o;
    });
  }, [key]);
  return [open, toggle];
}
