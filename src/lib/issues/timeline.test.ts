import { describe, it, expect } from "vitest";

import { TIMELINE_COLLAPSE_THRESHOLD, isTimelineCollapsed } from "@/lib/issues/timeline";

describe("isTimelineCollapsed", () => {
  it("the approved presentation threshold is 8", () => {
    expect(TIMELINE_COLLAPSE_THRESHOLD).toBe(8);
  });

  it.each([
    [0, false],
    [1, false],
    [8, false],
    [9, true],
    [50, true],
  ])("%i events → collapsed=%s", (count, expected) => {
    expect(isTimelineCollapsed(count)).toBe(expected);
  });
});
