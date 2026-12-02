/**
 * Which scene the client keeps after a manual solve appended its result
 * reference (appStore.refetchSceneInner(true)).
 *
 * The server writes a result reference under its scene lock and bumps the
 * revision by one (v0.1.18: revisions only grow, `max(on-disk, request) + 1`).
 * The client keeps its own scene object (PR #4: the viewport keeps its pose
 * state and the next PUT gets no 409) only when that one write is the sole
 * change since the client's revision. Any larger step means another writer
 * (another tab, a script, an undo elsewhere) saved meanwhile: the server
 * scene is taken, so the next local edit cannot silently overwrite it. A
 * server revision below the local one means a local save answered after the
 * GET; the local scene is the newer one then.
 */
import type { Scene } from "../types/api";

export function sceneAfterSolve(current: Scene | null, server: Scene): Scene {
  if (!current) return server;
  const local = current.revision ?? 0;
  const remote = server.revision ?? 0;
  if (remote < local) return current;
  if (remote === local + 1) {
    return { ...current, result_sets: server.result_sets, revision: server.revision };
  }
  return server;
}
