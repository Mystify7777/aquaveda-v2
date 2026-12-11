// @vitest-environment jsdom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

import { ACCESS_TOKEN_REFRESH_DELAY_MS, AuthProvider, useAuth } from "@/components/providers/auth-provider";
import { ApiError } from "@/lib/api/client";

/**
 * #294 Pass 2: stale or superseded refresh results. A keep-alive refresh that is IN FLIGHT when the user logs in again (or out)
 * must neither overwrite the newer session nor sign the newer session out. Overlapping triggers (timer, focus, visibility)
 * must not multiply requests. Module-mocked API (same harness as auth-provider.refresh.test.tsx) so each promise is controlled.
 */
const getCurrentUser = vi.fn();
const refreshSession = vi.fn();
const loginRequest = vi.fn();
const logoutRequest = vi.fn();
const initializeAuthSessionWithRetry = vi.fn();
const store = new Map<string, string>();
const localStorageMock = {
  clear: () => store.clear(),
  getItem: (k: string) => store.get(k) ?? null,
  removeItem: (k: string) => store.delete(k),
  setItem: (k: string, v: string) => store.set(k, String(v)),
};
vi.mock("@/lib/api/auth", () => ({
  getCurrentUser: () => getCurrentUser(),
  refreshSession: () => refreshSession(),
  login: (p: unknown) => loginRequest(p),
  register: vi.fn(),
  logout: () => logoutRequest(),
}));
vi.mock("@/lib/auth-state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-state")>()),
  initializeAuthSessionWithRetry: (d: unknown) => initializeAuthSessionWithRetry(d),
}));

type Ctx = ReturnType<typeof useAuth>;
let ctx: Ctx;
function Probe() {
  const value = useAuth();
  React.useEffect(() => { ctx = value; });
  return <p data-testid="who">{value.status}:{value.user?.id ?? "-"}</p>;
}
const person = (name: string) => ({ id: name, name, email: `${name}@example.test`, role: "USER", accountState: "ACTIVE" });
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}
const terminal401 = () => new ApiError("REFRESH_FAILED", "http", 401);

beforeEach(() => {
  for (const m of [getCurrentUser, refreshSession, loginRequest, logoutRequest, initializeAuthSessionWithRetry]) m.mockReset();
  Object.defineProperty(window, "localStorage", { configurable: true, value: localStorageMock });
  localStorageMock.clear();
  vi.useFakeTimers();
  initializeAuthSessionWithRetry.mockResolvedValue({ user: person("ada"), status: "authenticated" });
  getCurrentUser.mockResolvedValue(person("ada"));
});
afterEach(() => {
  vi.useRealTimers();
});

async function mount() {
  render(<AuthProvider><Probe /></AuthProvider>);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  expect(screen.getByTestId("who")).toHaveTextContent("authenticated:ada");
}
const flush = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
const startTimerRefresh = () => act(async () => { await vi.advanceTimersByTimeAsync(ACCESS_TOKEN_REFRESH_DELAY_MS); });

describe("a stale refresh never overwrites or signs out a NEWER session", () => {
  it("a login that happens while a refresh is in flight wins: the stale refresh SUCCESS is discarded", async () => {
    await mount();
    const stale = deferred<ReturnType<typeof person>>();
    refreshSession.mockReturnValue(stale.promise);
    await startTimerRefresh();
    expect(refreshSession).toHaveBeenCalledTimes(1);

    loginRequest.mockResolvedValue(person("bea"));
    getCurrentUser.mockResolvedValue(person("bea")); // /me follows the newer session (the provider re-reads it on login)
    await act(async () => { await ctx.login({ email: "bea@example.test", password: "x" } as never); });
    expect(screen.getByTestId("who")).toHaveTextContent("authenticated:bea");

    await act(async () => { stale.resolve(person("ada")); });
    await flush();
    expect(screen.getByTestId("who")).toHaveTextContent("authenticated:bea"); // NOT overwritten by the older session's refresh
  });

  it("... and a stale TERMINAL failure does not sign the newer session out", async () => {
    await mount();
    const stale = deferred<ReturnType<typeof person>>();
    refreshSession.mockReturnValue(stale.promise);
    await startTimerRefresh();
    loginRequest.mockResolvedValue(person("bea"));
    getCurrentUser.mockResolvedValue(person("bea")); // /me follows the newer session (the provider re-reads it on login)
    await act(async () => { await ctx.login({ email: "bea@example.test", password: "x" } as never); });

    await act(async () => { stale.reject(terminal401()); });
    await flush();
    expect(screen.getByTestId("who")).toHaveTextContent("authenticated:bea");
  });

  it("after a superseded refresh the keep-alive resumes on the normal schedule (no tight retry loop)", async () => {
    await mount();
    const stale = deferred<ReturnType<typeof person>>();
    refreshSession.mockReturnValueOnce(stale.promise);
    await startTimerRefresh();
    loginRequest.mockResolvedValue(person("bea"));
    getCurrentUser.mockResolvedValue(person("bea")); // /me follows the newer session (the provider re-reads it on login)
    await act(async () => { await ctx.login({ email: "bea@example.test", password: "x" } as never); });
    await act(async () => { stale.reject(terminal401()); });
    await flush();
    refreshSession.mockResolvedValue(person("bea"));
    await act(async () => { await vi.advanceTimersByTimeAsync(ACCESS_TOKEN_REFRESH_DELAY_MS - 1_000); });
    expect(refreshSession).toHaveBeenCalledTimes(1); // not retried early
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(refreshSession).toHaveBeenCalledTimes(2); // the next scheduled cycle
  });

  it("a logout while a refresh is in flight: the late result is ignored and the user stays signed out", async () => {
    await mount();
    const late = deferred<ReturnType<typeof person>>();
    refreshSession.mockReturnValue(late.promise);
    await startTimerRefresh();
    logoutRequest.mockResolvedValue(undefined);
    await act(async () => { await ctx.logout(); });
    expect(screen.getByTestId("who")).toHaveTextContent("anonymous:-");
    await act(async () => { late.resolve(person("ada")); });
    await flush();
    expect(screen.getByTestId("who")).toHaveTextContent("anonymous:-");
  });
});

describe("overlapping triggers share one refresh and terminal failures clear state exactly once", () => {
  it("focus and visibility events during an in-flight refresh do not start another one", async () => {
    await mount();
    const inflight = deferred<ReturnType<typeof person>>();
    refreshSession.mockReturnValue(inflight.promise);
    await startTimerRefresh();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await flush();
    expect(refreshSession).toHaveBeenCalledTimes(1);
    await act(async () => { inflight.resolve(person("ada")); });
    await flush();
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("who")).toHaveTextContent("authenticated:ada");
  });

  it("an invalid/revoked session (terminal 401) clears client state and stops; it does not trigger another refresh", async () => {
    await mount();
    refreshSession.mockRejectedValue(terminal401());
    await startTimerRefresh();
    await flush();
    expect(screen.getByTestId("who")).toHaveTextContent("anonymous:-");
    await act(async () => { await vi.advanceTimersByTimeAsync(ACCESS_TOKEN_REFRESH_DELAY_MS * 3); });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(refreshSession).toHaveBeenCalledTimes(1);
  });

  it("transient failures keep the bounded backoff (existing behaviour): retried, never terminal", async () => {
    await mount();
    refreshSession.mockRejectedValueOnce(new ApiError("down", "network")).mockResolvedValue(person("ada"));
    await startTimerRefresh();
    await flush();
    expect(screen.getByTestId("who")).toHaveTextContent("authenticated:ada");
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(refreshSession).toHaveBeenCalledTimes(2);
  });
});
