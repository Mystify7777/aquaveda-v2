import { describe, it, expect } from "vitest";

import type { IssueActivityEntry, IssueStatus } from "@/lib/api/types/issue";
import { isVerificationFailed, lifecycleSteps } from "@/lib/issues/lifecycle-steps";

const CANONICAL: IssueStatus[] = ["open", "acknowledged", "in_progress", "resolved", "verified"];

const changed = (fromStatus: IssueStatus, toStatus: IssueStatus, id = "h:1"): IssueActivityEntry => ({
  id,
  type: "status_changed",
  timestamp: "2026-03-06T10:00:00.000Z",
  actor: null,
  note: null,
  fromStatus,
  toStatus,
});
const reported: IssueActivityEntry = {
  id: "h:0",
  type: "report_submitted",
  timestamp: "2026-03-05T10:00:00.000Z",
  actor: null,
  note: null,
};
const offered: IssueActivityEntry = { ...reported, id: "r:0", type: "responsibility_offered" };

describe("lifecycleSteps", () => {
  it("always lists the five canonical states in lifecycle order", () => {
    for (const status of CANONICAL) expect(lifecycleSteps(status).map((s) => s.status)).toEqual(CANONICAL);
  });

  it.each(CANONICAL.map((s, i) => [s, i] as const))("%s: earlier completed, exactly one current, later upcoming", (status, index) => {
    const steps = lifecycleSteps(status);
    expect(steps.filter((s) => s.state === "current")).toHaveLength(1);
    expect(steps[index].state).toBe("current");
    expect(steps.slice(0, index).every((s) => s.state === "completed")).toBe(true);
    expect(steps.slice(index + 1).every((s) => s.state === "upcoming")).toBe(true);
    expect(steps.map((s) => s.position)).toEqual([1, 2, 3, 4, 5]);
    expect(steps.every((s) => s.total === 5)).toBe(true);
  });

  it("an unrecognized status yields no steps instead of a guessed position", () => {
    expect(lifecycleSteps("archived" as IssueStatus)).toEqual([]);
  });
});

describe("isVerificationFailed", () => {
  it("true: in_progress and the latest status change is resolved → in_progress", () => {
    const log = [reported, changed("open", "acknowledged", "h:1"), changed("resolved", "in_progress", "h:2")];
    expect(isVerificationFailed("in_progress", log)).toBe(true);
  });

  it("ignores later non-status events (responsibility) when finding the latest status change", () => {
    expect(isVerificationFailed("in_progress", [reported, changed("resolved", "in_progress"), offered])).toBe(true);
  });

  it("missing: no events, or no status change at all", () => {
    expect(isVerificationFailed("in_progress", [])).toBe(false);
    expect(isVerificationFailed("in_progress", [reported, offered])).toBe(false);
  });

  it("mismatched: the latest status change is a normal start (acknowledged → in_progress)", () => {
    expect(isVerificationFailed("in_progress", [reported, changed("acknowledged", "in_progress")])).toBe(false);
  });

  it("stale: an earlier failed verification followed by a newer transition does not annotate", () => {
    const log = [reported, changed("resolved", "in_progress", "h:2"), changed("in_progress", "resolved", "h:3")];
    expect(isVerificationFailed("in_progress", log)).toBe(false); // latest is → resolved
    expect(isVerificationFailed("resolved", log)).toBe(false);
  });

  it("stale: the event matches but the current status moved on (only in_progress is annotated)", () => {
    const log = [reported, changed("resolved", "in_progress")];
    for (const status of CANONICAL.filter((s) => s !== "in_progress")) {
      expect(isVerificationFailed(status, log)).toBe(false);
    }
  });

  it("does not re-sort: the LAST entry in server order is the latest", () => {
    const log = [changed("resolved", "in_progress", "h:2"), changed("open", "acknowledged", "h:1")];
    expect(isVerificationFailed("in_progress", log)).toBe(false);
  });
});
