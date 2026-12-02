/**
 * Minimal browser globals so the zustand store module can be evaluated under
 * `node --test` (imported FIRST by tests that load `store/appStore`). Storage
 * is an in-memory map; `fetch` is replaced per test by `captureRequests`.
 */

const memory = new Map<string, string>();

const storage = {
  getItem: (k: string) => (memory.has(k) ? (memory.get(k) as string) : null),
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k),
  clear: () => memory.clear(),
  key: (i: number) => Array.from(memory.keys())[i] ?? null,
  get length() {
    return memory.size;
  },
};

const g = globalThis as unknown as Record<string, unknown>;
if (!("localStorage" in g)) g.localStorage = storage;
if (!("window" in g)) {
  g.window = { location: { href: "http://localhost/" }, innerWidth: 1280, innerHeight: 800 };
}

export interface CapturedRequest {
  method: string;
  url: string;
  body: unknown;
}

/** Replace `fetch` with a recorder that answers every call with a 503, so the
 *  store's action fails AFTER its request body was built and sent. */
export function captureRequests(): CapturedRequest[] {
  const seen: CapturedRequest[] = [];
  g.fetch = async (url: string, init?: { method?: string; body?: string }) => {
    seen.push({
      method: init?.method ?? "GET",
      url: String(url),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    });
    return new Response(JSON.stringify({ detail: "stubbed" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  };
  return seen;
}
