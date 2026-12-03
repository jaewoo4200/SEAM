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

/** One canned answer of `stubResponses`. */
export interface StubRoute {
  /** HTTP method to match (any when absent). */
  method?: string;
  /** Substring of the URL (or a pattern) to match. */
  match: string | RegExp;
  /** Default 200. */
  status?: number;
  /** Response JSON; a function gets the parsed request body (e.g. echo a PUT). */
  body?: unknown | ((requestBody: unknown) => unknown);
  /** The answer waits for this promise (a save still in flight). */
  gate?: Promise<unknown>;
}

/** Replace `fetch` with a recorder that answers from `routes` (first match
 *  wins) and with a 503 for anything else, like `captureRequests`. */
export function stubResponses(routes: StubRoute[]): CapturedRequest[] {
  const seen: CapturedRequest[] = [];
  g.fetch = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    seen.push({ method, url: String(url), body });
    const route = routes.find(
      (r) =>
        (r.method === undefined || r.method === method) &&
        (typeof r.match === "string" ? String(url).includes(r.match) : r.match.test(String(url))),
    );
    if (!route) {
      return new Response(JSON.stringify({ detail: "stubbed" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (route.gate) await route.gate;
    const payload = typeof route.body === "function" ? (route.body as (b: unknown) => unknown)(body) : route.body;
    return new Response(JSON.stringify(payload ?? null), {
      status: route.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return seen;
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
