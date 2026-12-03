import type { Vec3 } from "../types/api";

/** The polyline the UE trajectory card previews in the viewport: nothing
 *  while the card is hidden (collapsed), else the last drawn route, else the
 *  straight start -> end segment. */
export function trajPreviewFor(
  visible: boolean,
  routes: readonly { waypoints: readonly (readonly number[])[] }[],
  start: Vec3,
  end: Vec3,
): Vec3[] | null {
  if (!visible) return null;
  const lastRoute = routes[routes.length - 1];
  return lastRoute ? (lastRoute.waypoints as Vec3[]) : [start, end];
}

/** The panel's preview for a run: nothing while hidden, nothing for scene
 *  routes (the viewer draws each routed receiver's own dashed path), the
 *  straight start -> end segment otherwise. */
export function trajRunPreview(
  visible: boolean,
  runMode: "routes" | "straight",
  start: Vec3,
  end: Vec3,
): Vec3[] | null {
  if (!visible || runMode === "routes") return null;
  return [start, end];
}
