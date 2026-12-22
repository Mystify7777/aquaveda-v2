import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { UserText } from "@/components/content/user-text";
import { IssueDescription } from "@/components/issues/issue-description";
import { IssueReportBody } from "@/components/issues/issue-report-body";
import { makeIssueDetail } from "@/test-utils/issue-detail";

const LONG = Array.from({ length: 20 }, (_, i) => `Paragraph line ${i + 1}`).join("\n");
const clampOf = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-slot="description-clamp"]');
const detailsOf = (c: HTMLElement) => c.querySelector<HTMLDetailsElement>("details");

describe("IssueDescription (#334)", () => {
  it("short text: exactly UserText's output, no wrapper, no control", () => {
    const short = "Line one\nLine two";
    const a = render(<IssueDescription text={short} />);
    const b = render(<UserText text={short} />);
    expect(a.container.innerHTML).toBe(b.container.innerHTML);
    expect(a.container.querySelector("details, summary, button")).toBeNull();
    expect(clampOf(a.container)).toBeNull();
  });

  it("non-string / empty input keeps UserText's empty state without a control", () => {
    const { container } = render(<IssueDescription text={null} />);
    expect(screen.getByText("No content provided.")).toBeInTheDocument();
    expect(container.querySelector("details")).toBeNull();
  });

  it("long text: clamped wrapper + native details directly after it, closed, summary only", () => {
    const { container } = render(<IssueDescription text={LONG} />);
    const clamp = clampOf(container)!;
    expect(clamp).not.toBeNull();
    expect(clamp.className).toContain("max-h-[17rem]");
    expect(clamp.className).toContain("overflow-hidden");
    expect(clamp.className).toContain("has-[+details[open]]:max-h-none");
    expect(clamp.className).toContain("has-[+details[open]]:[mask-image:none]");

    const d = detailsOf(container)!;
    expect(clamp.nextElementSibling).toBe(d); // the `+` combinator the un-clamp relies on
    expect(d.open).toBe(false);
    expect([...d.children].map((c) => c.tagName)).toEqual(["SUMMARY"]);
  });

  it("toggle is keyboard-reachable native disclosure: summary has no custom role/tabindex/aria", async () => {
    const { container } = render(<IssueDescription text={LONG} />);
    const summary = container.querySelector("summary")!;
    for (const attr of ["role", "tabindex", "aria-expanded", "aria-controls", "onclick"]) {
      expect(summary.hasAttribute(attr)).toBe(false);
    }
    expect(container.querySelector("button")).toBeNull();
    expect(summary).toHaveTextContent("Show full description");
    expect(summary).toHaveTextContent("Show less"); // swapped by CSS on [open]; both are in the DOM

    await userEvent.setup().click(summary);
    expect(detailsOf(container)!.open).toBe(true);
    await userEvent.setup().click(summary);
    expect(detailsOf(container)!.open).toBe(false);
  });

  it("one copy of the full text, always in the document (clamp is visual, not removal)", () => {
    render(<IssueDescription text={LONG} />);
    expect(screen.getAllByText(/Paragraph line 20/)).toHaveLength(1);
    expect(screen.getAllByText(/Paragraph line 1$/)).toHaveLength(1);
  });

  it("rendering of the text itself is unchanged: the clamped content equals UserText's output", () => {
    const { container } = render(<IssueDescription text={LONG} />);
    const plain = render(<UserText text={LONG} />);
    expect(clampOf(container)!.innerHTML).toBe(plain.container.innerHTML);
  });

  it("plain-text protections hold inside a long description: no markup, no handlers, no links", () => {
    const hostile = `${LONG}\n<img src=x onerror=alert(1)><script>boom()</script> [x](javascript:alert(1)) **bold**`;
    const { container } = render(<IssueDescription text={hostile} />);
    expect(container.querySelector("img, script, a")).toBeNull();
    expect(container.querySelector("[onerror], [onclick]")).toBeNull();
    expect(container).toHaveTextContent("<img src=x onerror=alert(1)><script>boom()</script>");
    expect(container.querySelector("strong")).toHaveTextContent("bold");
  });

  it("Server Component: no client state, effects or handlers", () => {
    const src = readFileSync(path.join(__dirname, "issue-description.tsx"), "utf8");
    expect(src).not.toMatch(/"use client"|useState|useEffect|useRef|onClick|onToggle/);
  });

  it("IssueReportBody uses it: long descriptions get the control, short ones do not", () => {
    const long = render(<IssueReportBody issue={makeIssueDetail({ description: LONG })} />);
    expect(detailsOf(long.container)).not.toBeNull();
    long.unmount();
    const short = render(<IssueReportBody issue={makeIssueDetail()} />);
    expect(detailsOf(short.container)).toBeNull();
  });
});
