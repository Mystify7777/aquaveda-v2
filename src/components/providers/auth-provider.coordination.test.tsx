// @vitest-environment jsdom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

import { AuthProvider, useAuth } from "@/components/providers/auth-provider";
import { AUTH_BOOTSTRAP_MAX_ELAPSED_MS } from "@/lib/auth-state";

/**
 * #294 Pass 2: ONE logical session recovery must be ONE refresh request. Real provider + real auth modules + real API client;
 * only `fetch` is stubbed, with a deliberately STRICT server: the refresh token is single use, so ANY duplicate refresh gets a
 * 401 REFRESH_FAILED. (The real server is kinder inside its 60 s recovery window, #291; the client must not depend on that.)
 *
 * Evidence recorded before the fix, same harness, on the old code: Strict Mode mount sent `/me,/me,/refresh,/refresh` and
 * ended ANONYMOUS; two tabs sent two refreshes and one ended anonymous; a single tab sent exactly one.
 */
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const USER = { id: "u1", name: "Mira", email: "m@example.test", role: "USER", accountState: "ACTIVE" };
const storage = new Map<string, string>();
const localStorageMock = {
  clear: () => storage.clear(),
  getItem: (key: string) => storage.get(key) ?? null,
  removeItem: (key: string) => storage.delete(key),
  setItem: (key: string, value: string) => storage.set(key, String(value)),
};

type Server = { signedIn: boolean; refreshCalls: number; log: string[]; release: () => void; failRefresh: boolean };
let server: Server;

function installServer({ failRefresh = false, defer = true } = {}) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  server = { signedIn: false, refreshCalls: 0, log: [], release: () => release(), failRefresh };
  if (!defer) release();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://x").pathname.replace("/api/v1/auth", "");
      server.log.push(path);
      if (path === "/me") return json(200, { success: true, data: { user: server.signedIn ? USER : null }, message: "ok" });
      if (path === "/refresh") {
        const n = ++server.refreshCalls;
        await gate;
        if (!server.failRefresh && n === 1) {
          server.signedIn = true; // the first (and only legitimate) rotation sets the new cookies
          return json(200, { success: true, data: { user: USER }, message: "ok" });
        }
        return json(401, { success: false, data: null, message: "REFRESH_FAILED", code: "REFRESH_FAILED" });
      }
      throw new Error(`unrouted ${path}`);
    }),
  );
}

/** Exclusive, FIFO Web Locks, shared by every provider in this document (= every simulated tab). */
function installLocks() {
  const tails = new Map<string, Promise<unknown>>();
  const request = vi.fn(async (name: string, callback: () => Promise<unknown>) => {
    const previous = (tails.get(name) ?? Promise.resolve()).catch(() => undefined);
    let releaseLock!: () => void;
    tails.set(name, new Promise<void>((r) => (releaseLock = r)));
    await previous;
    try {
      return await callback();
    } finally {
      releaseLock();
    }
  });
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
  return request;
}

function Probe({ id }: { id: string }) {
  const v = useAuth();
  return <p data-testid={`s-${id}`}>{v.status}</p>;
}
const status = (id: string) => screen.getByTestId(`s-${id}`).textContent;
const settled = (ids: string[]) =>
  waitFor(() => {
    for (const id of ids) expect(status(id)).not.toBe("initializing");
  });
const tick = async (n = 6) => {
  for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  Object.defineProperty(window, "localStorage", { configurable: true, value: localStorageMock });
  localStorageMock.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "locks");
});

describe("one recovery = one refresh request", () => {
  it("one tab, no Strict Mode: exactly one refresh (baseline)", async () => {
    installServer();
    render(<AuthProvider><Probe id="a" /></AuthProvider>);
    await waitFor(() => expect(server.refreshCalls).toBe(1));
    server.release();
    await settled(["a"]);
    expect(status("a")).toBe("authenticated");
    expect(server.refreshCalls).toBe(1);
  });

  it("React Strict Mode (the double effect of `next dev`): ONE refresh, the session is kept, final state authenticated", async () => {
    installServer();
    render(<React.StrictMode><AuthProvider><Probe id="a" /></AuthProvider></React.StrictMode>);
    await waitFor(() => expect(server.refreshCalls).toBeGreaterThanOrEqual(1));
    await tick(); // give a (wrongly) duplicated bootstrap every chance to send its second refresh BEFORE the first resolves
    expect(server.refreshCalls).toBe(1);
    server.release();
    await settled(["a"]);
    expect(status("a")).toBe("authenticated");
    expect(server.refreshCalls).toBe(1);
  });

  it("... and the same holds with Web Locks present (Strict Mode + lock)", async () => {
    installLocks();
    installServer();
    render(<React.StrictMode><AuthProvider><Probe id="a" /></AuthProvider></React.StrictMode>);
    await waitFor(() => expect(server.refreshCalls).toBeGreaterThanOrEqual(1));
    await tick();
    expect(server.refreshCalls).toBe(1);
    server.release();
    await settled(["a"]);
    expect(status("a")).toBe("authenticated");
  });

  it("two tabs loading together WITH Web Locks: the first rotates once, the second adopts the session via /me; both authenticated", async () => {
    const request = installLocks();
    installServer();
    render(
      <>
        <AuthProvider><Probe id="a" /></AuthProvider>
        <AuthProvider><Probe id="b" /></AuthProvider>
      </>,
    );
    await waitFor(() => expect(server.refreshCalls).toBe(1));
    await tick();
    expect(server.refreshCalls).toBe(1); // tab B is queued behind tab A's lock, it has NOT sent a second refresh
    server.release();
    await settled(["a", "b"]);
    expect([status("a"), status("b")]).toEqual(["authenticated", "authenticated"]);
    expect(server.refreshCalls).toBe(1);
    expect(request).toHaveBeenCalledWith("aquaveda-auth-refresh", expect.any(Function));
  });

  it("two tabs WITHOUT Web Locks (explicit fallback): both may send a refresh, the strict server rejects the loser, the loser VERIFIES via /me and keeps the session", async () => {
    installServer();
    render(
      <>
        <AuthProvider><Probe id="a" /></AuthProvider>
        <AuthProvider><Probe id="b" /></AuthProvider>
      </>,
    );
    await waitFor(() => expect(server.refreshCalls).toBe(2)); // no serialisation is possible without locks
    server.release();
    await settled(["a", "b"]);
    expect([status("a"), status("b")]).toEqual(["authenticated", "authenticated"]);
  });
});

describe("failure is shared, terminal and never recursive", () => {
  it("a rejected refresh (session gone): one request, anonymous, and NOTHING further is sent afterwards", async () => {
    installLocks();
    installServer({ failRefresh: true, defer: false });
    render(<React.StrictMode><AuthProvider><Probe id="a" /></AuthProvider></React.StrictMode>);
    await settled(["a"]);
    expect(status("a")).toBe("anonymous");
    const sent = server.log.length;
    await tick(10);
    expect(server.refreshCalls).toBe(1);
    expect(server.log.length).toBe(sent); // no recovery loop, no retry of a terminal failure
  });

  it("without Web Locks: a rejected refresh is verified once with /me, then anonymous; still exactly one refresh request", async () => {
    installServer({ failRefresh: true, defer: false });
    render(<AuthProvider><Probe id="a" /></AuthProvider>);
    await settled(["a"]);
    expect(status("a")).toBe("anonymous");
    expect(server.refreshCalls).toBe(1);
    await tick(10);
    expect(server.refreshCalls).toBe(1);
  });
});

describe("a failed recovery leaves nothing stuck: manual retry sends a NEW refresh and succeeds", () => {
  it("bootstrap fails transiently until 'unavailable', then retryInitialization recovers with exactly one more refresh", async () => {
    vi.useFakeTimers();
    // Jitter ratio is symmetric around 0.5: pin it so the retry schedule is deterministic.
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    try {
      let refreshCalls = 0;
      let down = true;
      let ctx!: ReturnType<typeof useAuth>;
      let signedIn = false;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const path = new URL(String(input), "http://x").pathname.replace("/api/v1/auth", "");
          if (path === "/me") return json(200, { success: true, data: { user: signedIn ? USER : null }, message: "ok" });
          if (path === "/refresh") {
            refreshCalls += 1;
            if (down) throw new TypeError("Failed to fetch"); // transport failure: transient, never 'signed out'
            signedIn = true;
            return json(200, { success: true, data: { user: USER }, message: "ok" });
          }
          throw new Error(path);
        }),
      );
      function Capture() {
        const v = useAuth();
        React.useEffect(() => { ctx = v; });
        return <p data-testid="s-a">{v.status}</p>;
      }
      render(<AuthProvider><Capture /></AuthProvider>);
      // initial attempt + the bounded retries: the whole bootstrap budget, derived from the policy rather than a magic number
      await act(async () => { await vi.advanceTimersByTimeAsync(AUTH_BOOTSTRAP_MAX_ELAPSED_MS + 1_000); });
      expect(screen.getByTestId("s-a")).toHaveTextContent("unavailable");
      const afterBootstrap = refreshCalls;
      expect(afterBootstrap).toBeGreaterThan(1); // retried within the budget; the exact schedule is asserted in lib/auth-state.test.js
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(refreshCalls).toBe(afterBootstrap); // no unbounded loop while unavailable

      down = false;
      await act(async () => { await ctx.retryInitialization(); });
      expect(screen.getByTestId("s-a")).toHaveTextContent("authenticated");
      expect(refreshCalls).toBe(afterBootstrap + 1); // the earlier failure left no stale flight behind
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });
});
