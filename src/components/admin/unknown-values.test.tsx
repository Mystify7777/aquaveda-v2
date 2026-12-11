import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

import { AccountDetail } from "@/components/admin/account-detail";
import { AccountDirectory } from "@/components/admin/account-directory";
import { GovernanceHistory } from "@/components/admin/governance-history";
import { parseDirectoryQuery } from "@/lib/accounts/directory";
import type { AdminGovernanceEvent } from "@/lib/api/types/accounts";

/**
 * #294: the Admin pages used to crash (`undefined.toLowerCase()` in a presentation helper) when a record reached the renderer
 * without a role/state. These tests drive the REAL components with such records. The API module is mocked (as in the sibling
 * tests), so the boundary is bypassed on purpose: this is the defense-in-depth layer, and `directory-boundary.test.ts` /
 * `accounts.test.ts` cover the boundary itself.
 */
const mockGetDirectory = vi.fn();
const mockEntry = vi.fn();
const mockHistory = vi.fn();
const mockUseAuth = vi.fn();
vi.mock("@/lib/api/accounts", () => ({
  getAccountDirectory: (...a: unknown[]) => mockGetDirectory(...a),
  getAccountEntry: (...a: unknown[]) => mockEntry(...a),
  getAccountHistory: (...a: unknown[]) => mockHistory(...a),
}));
vi.mock("@/components/providers/auth-provider", () => ({ useAuth: () => mockUseAuth() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const base = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Person ${id}`,
  email: `${id}@example.test`,
  role: "USER",
  registeredAt: "2026-01-02T03:04:05.000Z",
  accountState: "ACTIVE",
  accountStateChangedAt: null,
  deletionPending: false,
  deletionRequestedAt: null,
  restriction: null,
  ...extra,
});
const pageOf = (items: unknown[], extra: Record<string, unknown> = {}) => ({ items, page: 1, limit: 20, total: items.length, totalPages: 1, ...extra });
const asAdmin = () => mockUseAuth.mockReturnValue({ status: "authenticated", user: { id: "admin-self", role: "ADMIN" } });
const rowFor = (name: string) => screen.getByRole("link", { name }).closest("tr") as HTMLElement;
const q = () => parseDirectoryQuery({});

beforeEach(() => {
  mockGetDirectory.mockReset();
  mockEntry.mockReset();
  mockHistory.mockReset();
  mockUseAuth.mockReset();
  mockHistory.mockReturnValue(new Promise(() => {}));
  asAdmin();
});

describe("directory: a record without a role or state renders, the rest of the page is intact", () => {
  it("renders every supported role/state AND absent, null, empty and unknown values without throwing", async () => {
    const supported = ["ACTIVE", "MUTED", "HARD_SUSPENDED", "DELETION_PENDING", "PERMANENTLY_DELETED"].map((accountState, i) =>
      base(`s${i}`, { accountState, role: ["USER", "EXPERT", "ADMIN"][i % 3] }),
    );
    const { accountState: _drop, ...noState } = base("legacy");
    void _drop;
    mockGetDirectory.mockResolvedValue(
      pageOf([
        ...supported,
        noState, // the key is missing entirely: the legacy-record shape that crashed the page
        base("nullstate", { accountState: null }),
        base("emptystate", { accountState: "" }),
        base("weird", { accountState: "PENDING_REVIEW" }),
        base("norole", { role: null }),
        base("badrole", { role: "ROOT" }),
      ]),
    );
    const { container } = render(<AccountDirectory query={q()} />);
    await screen.findByRole("table");

    expect(within(rowFor("Person s0")).getByText("Active")).toBeInTheDocument();
    expect(within(rowFor("Person s2")).getByText("Suspended")).toBeInTheDocument();
    expect(within(rowFor("Person s1")).getByText("Expert")).toBeInTheDocument();
    for (const id of ["legacy", "nullstate", "emptystate"]) expect(within(rowFor(`Person ${id}`)).getByText("Unknown state")).toBeInTheDocument();
    expect(within(rowFor("Person weird")).getByText("Pending review")).toBeInTheDocument();
    for (const id of ["norole", "badrole"]) expect(within(rowFor(`Person ${id}`)).getByText(id === "badrole" ? "Root" : "Unknown role")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\bundefined\b|\bnull\b/);
  });

  it("an unknown state gets the SAME neutral badge as a known outline state, never a status colour", async () => {
    mockGetDirectory.mockResolvedValue(pageOf([base("legacy", { accountState: null }), base("gone", { accountState: "PERMANENTLY_DELETED" }), base("ok")]));
    render(<AccountDirectory query={q()} />);
    await screen.findByRole("table");
    const unknown = within(rowFor("Person legacy")).getByText("Unknown state");
    const outline = within(rowFor("Person gone")).getByText("Permanently deleted");
    const active = within(rowFor("Person ok")).getByText("Active");
    expect(unknown.className).toBe(outline.className);
    expect(unknown.className).not.toBe(active.className);
  });

  it("the boundary's omitted count is shown: records are never silently dropped", async () => {
    mockGetDirectory.mockResolvedValue(pageOf([base("ok")], { omitted: 2, total: 3 }));
    render(<AccountDirectory query={q()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("2 records on this page could not be displayed");
    expect(screen.getByRole("link", { name: "Person ok" })).toBeInTheDocument();
    expect(screen.getByText("3 matching accounts · 1 shown on this page · 2 omitted on this page")).toBeInTheDocument();
  });

  it("without omitted records the count line is unchanged", async () => {
    mockGetDirectory.mockResolvedValue(pageOf([base("one"), base("two")]));
    render(<AccountDirectory query={q()} />);
    expect(await screen.findByText("2 accounts")).toBeInTheDocument();
    expect(screen.queryByText(/matching|shown on this page|omitted on this page/)).not.toBeInTheDocument();
  });

  it("a page where EVERY record was unusable says so (not 'past the last page')", async () => {
    mockGetDirectory.mockResolvedValue(pageOf([], { omitted: 1, total: 1 }));
    render(<AccountDirectory query={q()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("1 record on this page could not be displayed");
    expect(screen.getByText("1 matching account · 0 shown on this page · 1 omitted on this page")).toBeInTheDocument();
    expect(screen.queryByText(/past the last page/i)).not.toBeInTheDocument();
  });
});

describe("detail: an account without a role/state renders and offers no governance actions", () => {
  it("renders 'Unknown state' / 'Unknown role' and no mutation controls", async () => {
    mockEntry.mockResolvedValue(base("legacy", { accountState: null, role: null }));
    const { container } = render(<AccountDetail userId="legacy" historyPage={1} />);
    await screen.findByText("Person legacy");
    expect(screen.getAllByText("Unknown state").length).toBeGreaterThan(0);
    expect(screen.getByText("Unknown role")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /mute|suspend|lift/i })).not.toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\bundefined\b|\bnull\b/);
  });

  it("an entry whose state key is missing entirely does not crash the page", async () => {
    const { accountState: _drop, ...noState } = base("legacy2");
    void _drop;
    mockEntry.mockResolvedValue(noState);
    render(<AccountDetail userId="legacy2" historyPage={1} />);
    expect((await screen.findAllByText("Unknown state")).length).toBeGreaterThan(0);
  });
});

describe("governance history: unknown actions and transition states", () => {
  const event = (extra: Record<string, unknown>): AdminGovernanceEvent =>
    ({ id: "e", action: "MUTE", actorType: "SYSTEM", actor: null, previousState: "ACTIVE", resultingState: "MUTED", safeReason: null, occurredAt: "2026-01-02T03:04:05.000Z", ...extra }) as AdminGovernanceEvent;

  it("valid history renders exactly as before", () => {
    render(<GovernanceHistory events={[event({})]} />);
    expect(screen.getByText("Muted", { selector: "*" })).toBeInTheDocument();
  });

  it("missing/unknown action and transition states render neutral labels, never undefined/null", () => {
    const { container } = render(
      <GovernanceHistory
        events={[
          event({ id: "1", action: undefined, previousState: null, resultingState: "" }),
          event({ id: "2", action: "BRAND_NEW_ACTION", previousState: "SOMETHING_ELSE", resultingState: undefined }),
        ]}
      />,
    );
    expect(container.textContent).toContain("Unknown action");
    expect(container.textContent).toContain("Brand new action");
    expect(container.textContent).toContain("Unknown state");
    expect(container.textContent).not.toMatch(/\bundefined\b|\bnull\b/);
  });
});
