"use client";

import * as React from "react";

import {
    getCurrentUser,
    login as loginRequest,
    logout as logoutRequest,
    refreshSession,
    register as registerRequest,
} from "@/lib/api/auth";
import type { AccountRestriction } from "@/lib/api/account-restriction";
import { createRefreshCoordinator, REFRESH_COORDINATION_KEY } from "@/lib/auth-refresh";
import { initializeAuthSessionWithRetry, isExpectedRefreshRejection, restrictionForAccountState } from "@/lib/auth-state";
import type { AuthUser } from "@/lib/api/types";
import { ApiError } from "@/lib/api/client";

export type AuthStatus =
    | "initializing"
    | "authenticated"
    | "anonymous"
    | "session-failure"
    | "unavailable"
    // Hard-suspended account recognized from /auth/me (#251). `user` is null: the
    // normal authenticated application surface is never entered.
    | "suspended";

type AuthContextValue = {
    status: AuthStatus;
    user: AuthUser | null;
    /**
     * `muted` (status stays "authenticated": read access kept, not logged out),
     * `suspended` (status "suspended"), otherwise null. Derived from /auth/me's
     * `accountState`; the backend remains the authority (#248 covers per-request codes).
     */
    restriction: AccountRestriction | null;
    login: typeof loginRequest;
    register: typeof registerRequest;
    logout: () => Promise<void>;
    refreshUser: () => Promise<AuthUser | null>;
    retryInitialization: () => Promise<void>;
};

const AuthContext = React.createContext<AuthContextValue | null>(null);

// Server default JWT_ACCESS_EXPIRES is 15m. Keep a 2m safety margin and
// assert this shared timing invariant in auth-provider.refresh.test.tsx.
export const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;
export const ACCESS_TOKEN_REFRESH_SKEW_MS = 2 * 60 * 1000;
export const ACCESS_TOKEN_REFRESH_DELAY_MS = ACCESS_TOKEN_TTL_MS - ACCESS_TOKEN_REFRESH_SKEW_MS;
const MAX_REFRESH_RETRY_DELAY_MS = 60 * 1000;

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [status, setStatus] = React.useState<AuthStatus>("initializing");
    const [user, setUser] = React.useState<AuthUser | null>(null);
    const [restriction, setRestriction] = React.useState<AccountRestriction | null>(null);
    // ONE coordinator per provider: bootstrap, Strict Mode's re-run and the keep-alive timer all share its single-flight and
    // its cross-tab Web Lock (see lib/auth-refresh.ts). Created lazily so it is stable across re-renders and effect re-runs.
    const coordinatorRef = React.useRef<ReturnType<typeof createRefreshCoordinator<AuthUser>> | null>(null);
    if (coordinatorRef.current === null) {
        coordinatorRef.current = createRefreshCoordinator<AuthUser>({
            refresh: () => refreshSession(),
            getCurrentUser: () => getCurrentUser(),
            isExpectedRejection: isExpectedRefreshRejection,
        });
    }
    const requestGeneration = React.useRef(0);
    const retryGeneration = React.useRef(0);
    const manualRetryInFlight = React.useRef(false);
    const mounted = React.useRef(false);
    const initializationAbort = React.useRef<AbortController | null>(null);
    // Retry is an event callback. Read the latest status from a ref so a callback
    // captured by a previous render cannot silently ignore a retry after the
    // unavailable state has just been committed.
    const statusRef = React.useRef<AuthStatus>("initializing");
    React.useEffect(() => {
        statusRef.current = status;
    }, [status]);

    /** Apply a resolved session user; the only place restriction state is derived. */
    const setAuthenticated = React.useCallback((nextUser: AuthUser) => {
        const next = restrictionForAccountState(nextUser.accountState) as AccountRestriction | null;
        setRestriction(next);
        if (next === "suspended") {
            setUser(null);
            statusRef.current = "suspended";
            setStatus("suspended");
            return null;
        }
        setUser(nextUser);
        statusRef.current = "authenticated";
        setStatus("authenticated");
        return nextUser;
    }, []);

    /** login/register/refresh responses carry no accountState: learn it from /me, best effort. */
    const withAccountState = React.useCallback(async (sessionUser: AuthUser) => {
        try {
            return (await getCurrentUser()) ?? sessionUser;
        } catch {
            return sessionUser;
        }
    }, []);

    const login = React.useCallback(
        async (payload: Parameters<typeof loginRequest>[0]) => {
            const generation = ++requestGeneration.current;
            retryGeneration.current += 1;
            const nextUser = await loginRequest(payload);
            const resolved = await withAccountState(nextUser);
            if (generation === requestGeneration.current) setAuthenticated(resolved);
            return nextUser;
        },
        [setAuthenticated, withAccountState],
    );

    const register = React.useCallback(
        async (payload: Parameters<typeof registerRequest>[0]) => {
            const generation = ++requestGeneration.current;
            retryGeneration.current += 1;
            const nextUser = await registerRequest(payload);
            if (generation === requestGeneration.current) setAuthenticated(nextUser);
            return nextUser;
        },
        [setAuthenticated],
    );

    const logout = React.useCallback(async () => {
        const generation = ++requestGeneration.current;
        retryGeneration.current += 1;
        manualRetryInFlight.current = false;
        await logoutRequest();
        if (generation === requestGeneration.current) {
            setUser(null);
            setRestriction(null);
            setStatus("anonymous");
        }
    }, []);

    const refreshUser = React.useCallback(async () => {
        const generation = requestGeneration.current;
        try {
            const nextUser = await getCurrentUser();
            if (!nextUser || generation !== requestGeneration.current) return null;
            return setAuthenticated(nextUser);
        } catch {
            return null;
        }
    }, [setAuthenticated]);

    const runInitialization = React.useCallback(async (generation: number) => {
        initializationAbort.current?.abort();
        const controller = new AbortController();
        initializationAbort.current = controller;
        const startedAt = Date.now();
        let result: Awaited<ReturnType<typeof initializeAuthSessionWithRetry>>;

        try {
            result = await initializeAuthSessionWithRetry({
                getCurrentUser,
                // Bootstrap recovery goes through the SAME coordinated refresh as the timer (single-flight + Web Lock).
                refreshSession: async () => (await coordinatorRef.current!.refresh({ since: startedAt })).user,
                signal: controller.signal,
            });
        } finally {
            if (initializationAbort.current === controller) initializationAbort.current = null;
        }

        if (controller.signal.aborted || !mounted.current || generation !== retryGeneration.current || requestGeneration.current !== generation) return;
        if (result.user) {
            setAuthenticated(result.user);
        } else {
            setUser(null);
            setRestriction(result.status === "suspended" ? "suspended" : null);
            statusRef.current = result.status as AuthStatus;
            setStatus(result.status as AuthStatus);
        }
    }, [setAuthenticated]);

    const retryInitialization = React.useCallback(async () => {
        if (statusRef.current !== "unavailable" || manualRetryInFlight.current) return;
        manualRetryInFlight.current = true;
        const generation = ++retryGeneration.current;
        requestGeneration.current = generation;
        statusRef.current = "initializing";
        setStatus("initializing");
        try {
            await runInitialization(generation);
        } catch {
            if (mounted.current && generation === retryGeneration.current) {
                setStatus("unavailable");
            }
        } finally {
            if (generation === retryGeneration.current) {
                manualRetryInFlight.current = false;
            }
        }
    }, [runInitialization]);

    // Keep active sessions alive without tying authentication to pointer/keyboard
    // activity. The refresh cookie remains HttpOnly; tabs coordinate through the
    // browser lock manager and never exchange token material.
    React.useEffect(() => {
        if (status !== "authenticated") return;

        let disposed = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let refreshing = false;
        let retryAttempt = 0;
        let refreshCycleStartedAt = Date.now();
        let refreshDueAt = refreshCycleStartedAt + ACCESS_TOKEN_REFRESH_DELAY_MS;

        const schedule = (delayMs: number) => {
            if (timer) clearTimeout(timer);
            refreshDueAt = Date.now() + delayMs;
            timer = setTimeout(() => void refreshIfNeeded(), delayMs);
        };

        const refreshIfNeeded = async () => {
            if (disposed || refreshing || statusRef.current !== "authenticated") return;
            refreshing = true;
            // A login/logout/retry that happens while this refresh is in flight supersedes its result: a stale refresh must
            // neither overwrite the newer session nor sign the newer session out.
            const startedGeneration = requestGeneration.current;
            const superseded = () => startedGeneration !== requestGeneration.current;
            try {
                const outcome = await coordinatorRef.current!.refresh({ since: refreshCycleStartedAt });
                if (disposed) return;
                if (superseded()) {
                    schedule(ACCESS_TOKEN_REFRESH_DELAY_MS);
                    return;
                }
                retryAttempt = 0;
                refreshCycleStartedAt = outcome.completedAt;
                const resolved = await withAccountState(outcome.user);
                if (disposed) return;
                if (superseded()) {
                    schedule(ACCESS_TOKEN_REFRESH_DELAY_MS);
                    return;
                }
                setAuthenticated(resolved);
                schedule(ACCESS_TOKEN_REFRESH_DELAY_MS);
            } catch (error) {
                if (disposed) return;
                if (error instanceof ApiError && error.kind === "aborted") return;
                if (superseded()) {
                    schedule(ACCESS_TOKEN_REFRESH_DELAY_MS);
                    return;
                }
                const terminal = error instanceof ApiError &&
                    error.kind === "http" &&
                    error.status !== undefined &&
                    error.status >= 400 &&
                    error.status < 500 &&
                    error.status !== 408 &&
                    error.status !== 429;
                if (terminal) {
                    setUser(null);
                    setRestriction(null);
                    setStatus("anonymous");
                    try {
                        window.localStorage.removeItem(REFRESH_COORDINATION_KEY);
                    } catch {
                        // Authentication state is still cleared in memory.
                    }
                    return;
                }
                // Network errors, timeouts, 408/429 and 5xx are transient.
                // Exponential backoff is capped so recovery remains responsive.
                retryAttempt += 1;
                const delay = Math.min(1000 * (2 ** (retryAttempt - 1)), MAX_REFRESH_RETRY_DELAY_MS);
                schedule(delay);
            } finally {
                refreshing = false;
            }
        };
        const reconcile = () => {
            if (document.visibilityState === "visible" && Date.now() >= refreshDueAt) {
                if (timer) clearTimeout(timer);
                void refreshIfNeeded();
            }
        };

        schedule(ACCESS_TOKEN_REFRESH_DELAY_MS);
        document.addEventListener("visibilitychange", reconcile);
        window.addEventListener("focus", reconcile);
        return () => {
            disposed = true;
            if (timer) clearTimeout(timer);
            document.removeEventListener("visibilitychange", reconcile);
            window.removeEventListener("focus", reconcile);
        };
    }, [status, setAuthenticated, withAccountState]);

    React.useEffect(() => {
        mounted.current = true;
        const generation = ++retryGeneration.current;
        requestGeneration.current = generation;
        void runInitialization(generation);

        return () => {
            mounted.current = false;
            initializationAbort.current?.abort();
            initializationAbort.current = null;
            // Invalidates results from an in-flight retry on unmount/Strict Mode cleanup.
            if (retryGeneration.current === generation) retryGeneration.current += 1;
            manualRetryInFlight.current = false;
        };
    }, [runInitialization]);

    const value = React.useMemo(
        () => ({ status, user, restriction, login, register, logout, refreshUser, retryInitialization }),
        [status, user, restriction, login, register, logout, refreshUser, retryInitialization],
    );

    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
    const context = React.useContext(AuthContext);
    if (!context) throw new Error("useAuth must be used within AuthProvider");
    return context;
}
