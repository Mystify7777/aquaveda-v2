import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

import { ProtectedRouteBoundary } from "@/components/auth/protected-route-boundary";

const mockUseAuth = vi.fn();
const mockUsePathname = vi.fn();

vi.mock("@/components/providers/auth-provider", () => ({
    useAuth: () => mockUseAuth(),
}));

vi.mock("next/navigation", () => ({
    usePathname: () => mockUsePathname(),
}));

function setStatus(status: "anonymous" | "session-failure" | "unavailable" | "initializing") {
    mockUseAuth.mockReturnValue({
        status,
        user: null,
        retryInitialization: vi.fn(),
    });
}

function expectCentered(gate: HTMLElement | null) {
    expect(gate).toHaveClass("flex", "w-full", "items-center", "justify-center", "text-center");
    expect(gate).toHaveClass("min-h-[calc(100dvh-12rem)]");
}

describe("ProtectedRouteBoundary", () => {
    beforeEach(() => {
        mockUseAuth.mockReset();
        mockUsePathname.mockReset();
    });

    it("renders a dashboard-specific authentication card for anonymous state", () => {
        mockUsePathname.mockReturnValue("/dashboard");
        setStatus("anonymous");

        render(
            <ProtectedRouteBoundary>
                <div>Protected content</div>
            </ProtectedRouteBoundary>,
        );

        expect(screen.getByRole("heading", { name: "Your dashboard" })).toBeInTheDocument();
        expect(
            screen.getByText("Sign in to view your activity and AquaVeda's platform totals."),
        ).toBeInTheDocument();

        const gate = screen.getByRole("heading", { name: "Your dashboard" }).closest("div")?.parentElement
            ?.parentElement;
        expectCentered(gate ?? null);

        expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
            "href",
            "/auth/login",
        );
        expect(screen.getByRole("link", { name: "Register" })).toHaveAttribute(
            "href",
            "/auth/register",
        );
    });

    it("centers the Dashboard unavailable state", () => {
        mockUsePathname.mockReturnValue("/dashboard");
        setStatus("unavailable");

        render(
            <ProtectedRouteBoundary>
                <div>Protected content</div>
            </ProtectedRouteBoundary>,
        );

        expectCentered(screen.getByRole("alert").parentElement);
        expect(screen.getByRole("button", { name: "Retry connection" })).toBeInTheDocument();
    });

    it("centers the Dashboard session-failure state", () => {
        mockUsePathname.mockReturnValue("/dashboard");
        setStatus("session-failure");

        render(
            <ProtectedRouteBoundary>
                <div>Protected content</div>
            </ProtectedRouteBoundary>,
        );

        expectCentered(screen.getByRole("alert").parentElement);
        expect(screen.getByRole("link", { name: "Sign in" })).toBeInTheDocument();
    });

    it.each([
        "/community/discussions/new",
        "/learn/new",
        "/learn/mine",
        "/learn/review",
    ])("centers anonymous authentication prompts on %s", (pathname) => {
        mockUsePathname.mockReturnValue(pathname);
        setStatus("anonymous");

        render(
            <ProtectedRouteBoundary>
                <div>Protected content</div>
            </ProtectedRouteBoundary>,
        );

        expect(screen.queryByText("Protected content")).not.toBeInTheDocument();
        expectCentered(screen.getByText("Sign in to continue with this contribution.").parentElement);
        expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/auth/login");
        expect(screen.getByRole("link", { name: "Register" })).toHaveAttribute("href", "/auth/register");
    });

    it.each([
        "/community/discussions/new",
        "/learn/new",
    ])("centers unavailable authentication state on %s", (pathname) => {
        mockUsePathname.mockReturnValue(pathname);
        setStatus("unavailable");

        render(
            <ProtectedRouteBoundary>
                <div>Protected content</div>
            </ProtectedRouteBoundary>,
        );

        expectCentered(screen.getByRole("alert").parentElement);
        expect(screen.getByRole("button", { name: "Retry connection" })).toBeInTheDocument();
    });

    it("passes through authenticated content without a gate frame", () => {
        mockUsePathname.mockReturnValue("/dashboard");
        mockUseAuth.mockReturnValue({
            status: "authenticated",
            user: { id: "u1", role: "USER" },
            retryInitialization: vi.fn(),
        });

        render(
            <ProtectedRouteBoundary>
                <div>Protected content</div>
            </ProtectedRouteBoundary>,
        );

        expect(screen.getByText("Protected content")).toBeInTheDocument();
    });
});
