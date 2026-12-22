import { describe, it, expect } from "vitest";

import {
  DESCRIPTION_CLAMP_LINES,
  ESTIMATED_CHARS_PER_LINE,
  estimateWrappedLines,
  isLongDescription,
} from "@/lib/issues/description";

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");

describe("estimateWrappedLines", () => {
  it("counts newline-separated lines; blank lines count as one", () => {
    expect(estimateWrappedLines("one")).toBe(1);
    expect(estimateWrappedLines("a\nb\nc")).toBe(3);
    expect(estimateWrappedLines("a\n\nb")).toBe(3);
    expect(estimateWrappedLines("")).toBe(1);
  });

  it("wraps long lines by the estimated width and treats CRLF like LF", () => {
    expect(estimateWrappedLines("x".repeat(ESTIMATED_CHARS_PER_LINE))).toBe(1);
    expect(estimateWrappedLines("x".repeat(ESTIMATED_CHARS_PER_LINE + 1))).toBe(2);
    expect(estimateWrappedLines("a\r\nb\r\nc")).toBe(3);
  });
});

describe("isLongDescription (approximately 12 lines)", () => {
  it("the approved clamp is 12 lines", () => {
    expect(DESCRIPTION_CLAMP_LINES).toBe(12);
  });

  it("12 lines is not long; 13 is", () => {
    expect(isLongDescription(lines(12))).toBe(false);
    expect(isLongDescription(lines(13))).toBe(true);
  });

  it("one long paragraph: 12 estimated lines is not long, one character more is", () => {
    expect(isLongDescription("x".repeat(ESTIMATED_CHARS_PER_LINE * 12))).toBe(false);
    expect(isLongDescription("x".repeat(ESTIMATED_CHARS_PER_LINE * 12 + 1))).toBe(true);
  });

  it("short, empty and non-string values are never long", () => {
    expect(isLongDescription("Burst pipe\nnear the school")).toBe(false);
    expect(isLongDescription("")).toBe(false);
    for (const v of [null, undefined, 42, {}, ["a"]]) expect(isLongDescription(v)).toBe(false);
  });
});
