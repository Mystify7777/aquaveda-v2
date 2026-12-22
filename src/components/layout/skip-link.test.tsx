import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { SkipLink } from "@/components/layout/skip-link";

describe("SkipLink", () => {
  it("is a real link to the given in-page target", () => {
    render(<SkipLink href="#discussion-heading">Skip to discussion</SkipLink>);
    expect(screen.getByRole("link", { name: "Skip to discussion" })).toHaveAttribute("href", "#discussion-heading");
  });

  it("is hidden until focused (sr-only → focus:not-sr-only) with a visible focus ring, and tabbable", async () => {
    render(<SkipLink href="#x">Skip</SkipLink>);
    const link = screen.getByRole("link", { name: "Skip" });
    expect(link.className).toContain("sr-only");
    expect(link.className).toContain("focus:not-sr-only");
    expect(link.className).toContain("focus:ring-2");
    expect(link).not.toHaveAttribute("tabindex");
    await userEvent.setup().tab();
    expect(link).toHaveFocus();
  });
});
