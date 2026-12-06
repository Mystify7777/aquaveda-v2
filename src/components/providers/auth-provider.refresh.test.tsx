// @vitest-environment jsdom

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

import {
  ACCESS_TOKEN_REFRESH_DELAY_MS,
  ACCESS_TOKEN_TTL_MS,
  AuthProvider,
  useAuth,
} from "@/components/providers/auth-provider";
import { ApiError } from "@/lib/api/client";

const getCurrentUser = vi.fn();
const refreshSession = vi.fn();
const logoutRequest = vi.fn();
const initializeAuthSessionWithRetry = vi.fn();
const localStorageData = new Map<string, string>();
const localStorageMock = {
  clear: () => localStorageData.clear(),
  getItem: (key: string) => localStorageData.get(key) ?? null,
  removeItem: (key: string) => localStorageData.delete(key),
  setItem: (key: string, value: string) => localStorageData.set(key, String(value)),
};

vi.mock("@/lib/api/auth", () => ({
  getCurrentUser: () => getCurrentUser(),
  refreshSession: () => refreshSession(),
  login: vi.fn(),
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
  return <p data-testid="who">{value.status}:{value.user?.role ?? "-"}</p>;
}

const user = (role: string) => ({ id: "u1", name: "Ada", email: "a@example.test", role });

beforeEach(() => {
  getCurrentUser.mockReset();
  refreshSession.mockReset();
  logoutRequest.mockReset();
  initializeAuthSessionWithRetry.mockReset();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: localStorageMock,
  });
  localStorageMock.clear();
  initializeAuthSessionWithRetry.mockResolvedValue({ user: user("USER"), status: "authenticated" });
});

async function mount() {
  render(<AuthProvider><Probe /></AuthProvider>);
  await waitFor(() => expect(screen.getByTestId("who")).toHaveTextContent("authenticated:USER"));
}

describe("AuthProvider.refreshUser", () => {
  it("re-reads /auth/me into state without rotating tokens or reloading", async () => {
    await mount();
    getCurrentUser.mockResolvedValue(user("EXPERT"));
    let result: unknown;
    await act(async () => { result = await ctx.refreshUser(); });
    expect(result).toMatchObject({ role: "EXPERT" });
    expect(screen.getByTestId("who")).toHaveTextContent("authenticated:EXPERT");
    expect(refreshSession).not.toHaveBeenCalled();
  });

  it("a failed read resolves null and leaves the session state exactly as it was", async () => {
    await mount();
    getCurrentUser.mockRejectedValue(new Error("boom"));
    let result: unknown = "unset";
    await act(async () => { result = await ctx.refreshUser(); });
    expect(result).toBeNull();
    expect(screen.getByTestId("who")).toHaveTextContent("authenticated:USER");
  });

  it("a null user (no session) resolves null without changing state", async () => {
    await mount();
    getCurrentUser.mockResolvedValue(null);
    let result: unknown = "unset";
    await act(async () => { result = await ctx.refreshUser(); });
    expect(result).toBeNull();
    expect(screen.getByTestId("who")).toHaveTextContent("authenticated:USER");
  });

  it("a read superseded by logout is discarded", async () => {
    await mount();
    let resolveMe!: (u: unknown) => void;
    getCurrentUser.mockReturnValue(new Promise((r) => (resolveMe = r)));
    logoutRequest.mockResolvedValue(undefined);

    let pending!: Promise<unknown>;
    act(() => { pending = ctx.refreshUser(); });
    await act(async () => { await ctx.logout(); });
    expect(screen.getByTestId("who")).toHaveTextContent("anonymous:-");

    await act(async () => {
      resolveMe(user("EXPERT"));
      expect(await pending).toBeNull();
    });
    expect(screen.getByTestId("who")).toHaveTextContent("anonymous:-");
  });
});

describe("AuthProvider bootstrap retry integration", () => {
  it("applies the successful result from the bounded bootstrap without a page reload", async () => {
    await mount();
    expect(initializeAuthSessionWithRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("who")).toHaveTextContent("authenticated:USER");
  });

  it("manual retry recovers shared auth state without a page reload", async () => {
    initializeAuthSessionWithRetry
      .mockResolvedValueOnce({ status: "unavailable", user: null })
      .mockResolvedValueOnce({ status: "authenticated", user: user("EXPERT") });
    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId("who")).toHaveTextContent("unavailable:-"));

    await act(async () => { await ctx.retryInitialization(); });
    expect(screen.getByTestId("who")).toHaveTextContent("authenticated:EXPERT");
    expect(initializeAuthSessionWithRetry).toHaveBeenCalledTimes(2);
  });

  it("manual retry retains explicit unavailable when backend still cannot be reached", async () => {
    initializeAuthSessionWithRetry
      .mockResolvedValueOnce({ status: "unavailable", user: null })
      .mockResolvedValueOnce({ status: "unavailable", user: null });
    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId("who")).toHaveTextContent("unavailable:-"));

    await act(async () => { await ctx.retryInitialization(); });
    expect(screen.getByTestId("who")).toHaveTextContent("unavailable:-");
    expect(initializeAuthSessionWithRetry).toHaveBeenCalledTimes(2);
  });

  it("does not start overlapping manual retries", async () => {
    let resolveRetry!: (value: unknown) => void;
    initializeAuthSessionWithRetry
      .mockResolvedValueOnce({ status: "unavailable", user: null })
      .mockReturnValueOnce(new Promise((resolve) => { resolveRetry = resolve; }));
    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId("who")).toHaveTextContent("unavailable:-"));

    let first!: Promise<void>;
    await act(async () => {
      first = ctx.retryInitialization();
      await Promise.resolve();
      await ctx.retryInitialization();
    });
    expect(initializeAuthSessionWithRetry).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolveRetry({ status: "authenticated", user: user("USER") });
      await first;
    });
    expect(screen.getByTestId("who")).toHaveTextContent("authenticated:USER");
  });

  it("ignores a late bootstrap result after logout supersedes it", async () => {
    let resolveBootstrap!: (value: unknown) => void;
    initializeAuthSessionWithRetry.mockReturnValueOnce(
      new Promise((resolve) => { resolveBootstrap = resolve; }),
    );
    logoutRequest.mockResolvedValue(undefined);
    render(<AuthProvider><Probe /></AuthProvider>);

    await act(async () => { await ctx.logout(); });
    expect(screen.getByTestId("who")).toHaveTextContent("anonymous:-");

    await act(async () => {
      resolveBootstrap({ status: "authenticated", user: user("USER") });
      await Promise.resolve();
    });
    expect(screen.getByTestId("who")).toHaveTextContent("anonymous:-");
  });
});


describe("AuthProvider automatic refresh", () => {
  it("keeps the refresh schedule two minutes ahead of the 15-minute server default", () => {
    expect(ACCESS_TOKEN_TTL_MS).toBe(15 * 60 * 1000);
    expect(ACCESS_TOKEN_REFRESH_DELAY_MS).toBe(ACCESS_TOKEN_TTL_MS - 2 * 60 * 1000);
  });

  it("refreshes on schedule and cleans up its timer on unmount", async () => {
    vi.useFakeTimers();
    refreshSession.mockResolvedValue(user("USER"));
    getCurrentUser.mockResolvedValue(user("USER"));
    const view = render(<AuthProvider><Probe /></AuthProvider>);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByTestId("who")).toHaveTextContent("authenticated:USER");
    expect(refreshSession).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(ACCESS_TOKEN_REFRESH_DELAY_MS); });
    expect(refreshSession).toHaveBeenCalledTimes(1);

    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(ACCESS_TOKEN_TTL_MS); });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("reconciles an overdue refresh when the tab regains focus", async () => {
    vi.useFakeTimers();
    refreshSession.mockResolvedValue(user("USER"));
    getCurrentUser.mockResolvedValue(user("USER"));
    const view = render(<AuthProvider><Probe /></AuthProvider>);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    vi.setSystemTime(Date.now() + ACCESS_TOKEN_REFRESH_DELAY_MS + 1);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    view.unmount();
    vi.useRealTimers();
  });

  it("reconciles an overdue refresh when a hidden tab becomes visible", async () => {
    vi.useFakeTimers();
    refreshSession.mockResolvedValue(user("USER"));
    getCurrentUser.mockResolvedValue(user("USER"));
    const view = render(<AuthProvider><Probe /></AuthProvider>);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    vi.setSystemTime(Date.now() + ACCESS_TOKEN_REFRESH_DELAY_MS + 1);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    view.unmount();
    vi.useRealTimers();
  });

  it("clears authentication on terminal refresh failures", async () => {
    vi.useFakeTimers();
    refreshSession.mockRejectedValue(new ApiError("Refresh rejected", "http", 401, "REFRESH_FAILED"));
    const view = render(<AuthProvider><Probe /></AuthProvider>);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(ACCESS_TOKEN_REFRESH_DELAY_MS); });
    expect(screen.getByTestId("who")).toHaveTextContent("anonymous:-");
    expect(refreshSession).toHaveBeenCalledTimes(1);
    view.unmount();
    vi.useRealTimers();
  });

  it("retries transient network failures with bounded backoff", async () => {
    vi.useFakeTimers();
    refreshSession.mockRejectedValueOnce(new ApiError("Network unavailable", "network"));
    refreshSession.mockRejectedValueOnce(new ApiError("Server unavailable", "http", 503));
    refreshSession.mockResolvedValue(user("USER"));
    getCurrentUser.mockResolvedValue(user("USER"));
    const view = render(<AuthProvider><Probe /></AuthProvider>);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(ACCESS_TOKEN_REFRESH_DELAY_MS); });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(999); });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(refreshSession).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1999); });
    expect(refreshSession).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(refreshSession).toHaveBeenCalledTimes(3);
    view.unmount();
    vi.useRealTimers();
  });

  it("caps repeated transient refresh retries at sixty seconds", async () => {
    vi.useFakeTimers();
    refreshSession.mockRejectedValue(new ApiError("Network unavailable", "network"));
    const view = render(<AuthProvider><Probe /></AuthProvider>);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(ACCESS_TOKEN_REFRESH_DELAY_MS); });
    expect(refreshSession).toHaveBeenCalledTimes(1);

    for (const delay of [1000, 2000, 4000, 8000, 16000, 32000]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
    }
    expect(refreshSession).toHaveBeenCalledTimes(7);
    await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
    expect(refreshSession).toHaveBeenCalledTimes(7);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(refreshSession).toHaveBeenCalledTimes(8);
    view.unmount();
    vi.useRealTimers();
  });

  it("reuses the refreshed state after acquiring the cross-tab lock", async () => {
    vi.useFakeTimers();
    refreshSession.mockResolvedValue(user("USER"));
    getCurrentUser.mockResolvedValue(user("EXPERT"));
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: vi.fn(async (_name: string, callback: () => Promise<unknown>) => {
          window.localStorage.setItem("aquaveda-auth-refreshed-at", String(Date.now() + 1));
          return callback();
        }),
      },
    });
    const view = render(<AuthProvider><Probe /></AuthProvider>);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(ACCESS_TOKEN_REFRESH_DELAY_MS); });
    expect(navigator.locks.request).toHaveBeenCalledWith("aquaveda-auth-refresh", expect.any(Function));
    expect(getCurrentUser).toHaveBeenCalled();
    expect(refreshSession).not.toHaveBeenCalled();
    expect(screen.getByTestId("who")).toHaveTextContent("authenticated:EXPERT");
    view.unmount();
    vi.useRealTimers();
  });
});
