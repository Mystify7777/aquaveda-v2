"use client";

import { usePathname } from "next/navigation";

import { RequireAuth } from "@/components/auth/require-auth";

const PROTECTED_GATE_CLASS_NAME =
    "flex min-h-[calc(100dvh-12rem)] w-full flex-1 items-center justify-center px-4 py-10 text-center sm:min-h-[calc(100dvh-14rem)] sm:px-6 sm:py-12";

/**
 * Shared protected-route boundary with route-specific presentation hooks.
 *
 * Authentication semantics remain centralized in RequireAuth. This boundary
 * supplies one centered page frame for every protected route while retaining
 * the dashboard's route-specific copy.
 */
export function ProtectedRouteBoundary({ children }: { children: React.ReactNode }) {
    const pathname = usePathname();

    const isDashboard = pathname === "/dashboard";

    return (
        <RequireAuth
            gateClassName={PROTECTED_GATE_CLASS_NAME}
            gateTitle={isDashboard ? "Your dashboard" : undefined}
            gateDescription={
                isDashboard
                    ? "Sign in to view your activity and AquaVeda's platform totals."
                    : undefined
            }
        >
            {children}
        </RequireAuth>
    );
}
