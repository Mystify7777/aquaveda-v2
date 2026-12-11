import { describe, expect, it, vi } from "vitest";

import { REFRESH_COORDINATION_KEY, REFRESH_LOCK_NAME, createRefreshCoordinator } from "@/lib/auth-refresh";

type U = { id: string };
const USER: U = { id: "u1" };
const REJECTED = Object.assign(new Error("REFRESH_FAILED"), { expected: true });

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}
const memoryStorage = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, String(v)), data };
};
/** An exclusive, FIFO lock manager with real Web Locks semantics (shared by every simulated tab). */
function lockManager() {
  const tails = new Map<string, Promise<unknown>>();
  const request = vi.fn(async (name: string, callback: () => Promise<unknown>) => {
    const previous = (tails.get(name) ?? Promise.resolve()).catch(() => undefined);
    let release!: () => void;
    tails.set(name, new Promise<void>((r) => (release = r)));
    await previous;
    try {
      return await callback();
    } finally {
      release();
    }
  });
  return { request } as unknown as Pick<LockManager, "request"> & { request: typeof request };
}
const isExpected = (e: unknown) => (e as { expected?: boolean })?.expected === true;
const make = (over: Partial<Parameters<typeof createRefreshCoordinator<U>>[0]> & { refresh: () => Promise<U>; getCurrentUser?: () => Promise<U | null> }) =>
  createRefreshCoordinator<U>({
    getCurrentUser: async () => null,
    isExpectedRejection: isExpected,
    now: () => 1_000,
    getLocks: () => undefined,
    getStorage: () => memoryStorage(),
    ...over,
  });

describe("same context: single-flight", () => {
  it("simultaneous callers share ONE refresh and ONE outcome", async () => {
    const d = deferred<U>();
    const refresh = vi.fn(() => d.promise);
    const c = make({ refresh });
    const calls = [c.refresh({ since: 0 }), c.refresh({ since: 0 }), c.refresh({ since: 0 })];
    expect(refresh).toHaveBeenCalledTimes(1);
    d.resolve(USER);
    const outcomes = await Promise.all(calls);
    expect(outcomes[0]).toBe(outcomes[1]);
    expect(outcomes[1]).toBe(outcomes[2]);
    expect(outcomes[0]).toMatchObject({ user: USER, rotated: true });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("a shared FAILURE is delivered to every caller (same error), still one request", async () => {
    const d = deferred<U>();
    const refresh = vi.fn(() => d.promise);
    const c = make({ refresh });
    const results = [c.refresh({ since: 0 }), c.refresh({ since: 0 })].map((p) => p.then(() => "ok", (e) => e));
    d.reject(REJECTED);
    expect(await Promise.all(results)).toEqual([REJECTED, REJECTED]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("settling clears the flight: the next call is a NEW refresh (nothing sticks)", async () => {
    const refresh = vi.fn(async () => USER);
    const c = make({ refresh });
    await c.refresh({ since: 0 });
    await c.refresh({ since: 0 });
    expect(refresh).toHaveBeenCalledTimes(2);
    const failing = make({ refresh: vi.fn(async () => { throw REJECTED; }) });
    await expect(failing.refresh({ since: 0 })).rejects.toBe(REJECTED);
    await expect(failing.refresh({ since: 0 })).rejects.toBe(REJECTED);
  });

  it("a failed refresh never triggers another refresh by itself", async () => {
    const refresh = vi.fn(async () => { throw new Error("boom"); });
    const getCurrentUser = vi.fn(async () => null);
    const c = make({ refresh, getCurrentUser });
    await expect(c.refresh({ since: 0 })).rejects.toThrow("boom");
    expect(refresh).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("across tabs: the exclusive Web Lock", () => {
  it("the lock is requested with the shared name, and an uncontended refresh asks nothing extra", async () => {
    const locks = lockManager();
    const getCurrentUser = vi.fn(async () => null);
    const c = make({ refresh: async () => USER, getCurrentUser, getLocks: () => locks });
    expect(await c.refresh({ since: 5_000 })).toMatchObject({ rotated: true });
    expect(locks.request).toHaveBeenCalledWith(REFRESH_LOCK_NAME, expect.any(Function));
    expect(getCurrentUser).not.toHaveBeenCalled();
  });

  it("two tabs recover together: the winner rotates once, the waiter ADOPTS the session via /me and never refreshes", async () => {
    const locks = lockManager();
    const storage = memoryStorage();
    let cookieJarSignedIn = false; // /me reflects the shared cookie jar
    const gate = deferred<U>();
    const refreshA = vi.fn(async () => { const u = await gate.promise; cookieJarSignedIn = true; return u; });
    const refreshB = vi.fn(async () => USER);
    const meB = vi.fn(async () => (cookieJarSignedIn ? USER : null));
    const tabA = make({ refresh: refreshA, getLocks: () => locks, getStorage: () => storage, now: () => 2_000 });
    const tabB = make({ refresh: refreshB, getCurrentUser: meB, getLocks: () => locks, getStorage: () => storage, now: () => 3_000 });
    const a = tabA.refresh({ since: 100 });
    const b = tabB.refresh({ since: 100 }); // queued behind A's lock
    await Promise.resolve();
    expect(refreshB).not.toHaveBeenCalled();
    gate.resolve(USER);
    const [outA, outB] = await Promise.all([a, b]);
    expect(outA.rotated).toBe(true);
    expect(outB).toMatchObject({ user: USER, rotated: false });
    expect(refreshA).toHaveBeenCalledTimes(1);
    expect(refreshB).not.toHaveBeenCalled();
    expect(meB).toHaveBeenCalledTimes(1);
  });

  it("the marker is only a TRIGGER to ask, never proof: marker moved but /me says signed out -> the waiter still refreshes", async () => {
    const storage = memoryStorage();
    storage.setItem(REFRESH_COORDINATION_KEY, "9000");
    const refresh = vi.fn(async () => USER);
    const me = vi.fn(async () => null);
    const c = make({ refresh, getCurrentUser: me, getLocks: () => lockManager(), getStorage: () => storage });
    expect(await c.refresh({ since: 1_000 })).toMatchObject({ rotated: true });
    expect(me).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("a marker NOT newer than this cycle means nobody rotated: no /me round trip", async () => {
    const storage = memoryStorage();
    storage.setItem(REFRESH_COORDINATION_KEY, "500");
    const me = vi.fn(async () => USER);
    const c = make({ refresh: async () => USER, getCurrentUser: me, getLocks: () => lockManager(), getStorage: () => storage });
    await c.refresh({ since: 1_000 });
    expect(me).not.toHaveBeenCalled();
  });

  it("unusable storage (cannot read the marker): the waiter asks /me instead of guessing", async () => {
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    const refresh = vi.fn(async () => USER);
    const c = make({ refresh, getCurrentUser: async () => USER, getLocks: () => lockManager(), getStorage: () => broken });
    expect(await c.refresh({ since: 0 })).toMatchObject({ user: USER, rotated: false });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("the lock is released when the refresh fails, so the next tab is not blocked", async () => {
    const locks = lockManager();
    const failing = make({ refresh: async () => { throw REJECTED; }, getLocks: () => locks });
    await expect(failing.refresh({ since: 0 })).rejects.toBe(REJECTED);
    const next = make({ refresh: async () => USER, getLocks: () => locks });
    expect(await next.refresh({ since: 0 })).toMatchObject({ rotated: true });
  });

  it("with the lock held, an expected rejection is final: no extra /me, no second refresh", async () => {
    const refresh = vi.fn(async () => { throw REJECTED; });
    const me = vi.fn(async () => USER);
    const c = make({ refresh, getCurrentUser: me, getLocks: () => lockManager() });
    await expect(c.refresh({ since: 1_000 })).rejects.toBe(REJECTED);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(me).not.toHaveBeenCalled();
  });
});

describe("no Web Locks (explicit, supported fallback)", () => {
  it("same-context single-flight still holds", async () => {
    const d = deferred<U>();
    const refresh = vi.fn(() => d.promise);
    const c = make({ refresh });
    const p = [c.refresh({ since: 0 }), c.refresh({ since: 0 })];
    d.resolve(USER);
    await Promise.all(p);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("an expected rejection is VERIFIED against /me before 'signed out': a peer may have rotated first", async () => {
    const c = make({ refresh: async () => { throw REJECTED; }, getCurrentUser: async () => USER });
    expect(await c.refresh({ since: 0 })).toMatchObject({ user: USER, rotated: false });
  });

  it("... and when /me agrees the session is gone, the ORIGINAL error is thrown (one refresh, no loop)", async () => {
    const refresh = vi.fn(async () => { throw REJECTED; });
    const me = vi.fn(async () => null);
    const c = make({ refresh, getCurrentUser: me });
    await expect(c.refresh({ since: 0 })).rejects.toBe(REJECTED);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(me).toHaveBeenCalledTimes(1);
  });

  it("transient failures are NOT verified or retried here: they propagate to the caller's bounded backoff", async () => {
    const transient = Object.assign(new Error("network"), { expected: false });
    const refresh = vi.fn(async () => { throw transient; });
    const me = vi.fn(async () => USER);
    const c = make({ refresh, getCurrentUser: me });
    await expect(c.refresh({ since: 0 })).rejects.toBe(transient);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(me).not.toHaveBeenCalled();
  });
});

describe("failure paths of the fallback and of the lock itself", () => {
  it("/me FAILS during fallback verification: that (transient) error is surfaced, NOT the original rejection, so the caller retries instead of concluding 'signed out'", async () => {
    const meDown = Object.assign(new Error("network down"), { expected: false });
    const refresh = vi.fn(async () => { throw REJECTED; });
    const me = vi.fn(async () => { throw meDown; });
    const c = make({ refresh, getCurrentUser: me });
    await expect(c.refresh({ since: 0 })).rejects.toBe(meDown);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(me).toHaveBeenCalledTimes(1);
    // nothing is stuck: the next attempt starts fresh
    refresh.mockResolvedValueOnce(USER as never);
    expect(await c.refresh({ since: 0 })).toMatchObject({ rotated: true });
  });

  it("the lock manager REJECTS before granting the lock: same explicit verified fallback as 'no Web Locks' (one refresh, /me verification)", async () => {
    const request = vi.fn(async () => { throw new DOMException("not allowed here", "SecurityError"); });
    const locks = { request } as unknown as Pick<LockManager, "request">;
    const refresh = vi.fn(async () => { throw REJECTED; });
    const me = vi.fn(async () => USER);
    const c = make({ refresh, getCurrentUser: me, getLocks: () => locks });
    expect(await c.refresh({ since: 0 })).toMatchObject({ user: USER, rotated: false }); // verified, kept
    expect(request).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);

    const gone = make({ refresh: vi.fn(async () => { throw REJECTED; }), getCurrentUser: async () => null, getLocks: () => locks });
    await expect(gone.refresh({ since: 0 })).rejects.toBe(REJECTED); // session really gone: terminal, original error
  });

  it("a refresh that already STARTED under the lock is never repeated when it fails: its error is rethrown as is", async () => {
    const lockOk = lockManager();
    const refresh = vi.fn(async () => { throw new Error("boom"); });
    const c = make({ refresh, getLocks: () => lockOk });
    await expect(c.refresh({ since: 0 })).rejects.toThrow("boom");
    expect(refresh).toHaveBeenCalledTimes(1); // no second attempt via the unlocked fallback
  });

  it("a lock manager that fails AFTER running the callback (abnormal) still cannot cause a second refresh", async () => {
    const refresh = vi.fn(async () => USER);
    const locks = { request: vi.fn(async (_n: string, cb: () => Promise<unknown>) => { await cb(); throw new Error("lock released abnormally"); }) } as unknown as Pick<LockManager, "request">;
    const c = make({ refresh, getLocks: () => locks });
    await expect(c.refresh({ since: 0 })).rejects.toThrow("lock released abnormally");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("storage WRITE failure after a successful refresh does not fail the refresh", async () => {
    const storage = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
    const c = make({ refresh: async () => USER, getLocks: () => lockManager(), getStorage: () => storage });
    expect(await c.refresh({ since: 0 })).toMatchObject({ user: USER, rotated: true });
  });

  it("storage that THROWS from getStorage() is treated as unavailable (unreadable marker, unwritable marker): still safe", async () => {
    const c = make({ refresh: async () => USER, getCurrentUser: async () => null, getLocks: () => lockManager(), getStorage: () => { throw new Error("blocked"); } });
    expect(await c.refresh({ since: 0 })).toMatchObject({ rotated: true });
  });
});
