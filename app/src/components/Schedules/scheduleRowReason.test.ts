import { describe, expect, it } from "vitest";
import type { ScheduleRunResult, ScheduleView } from "@/types/schedule";
import { scheduleRowReason } from "./scheduleRowReason";

const result = (over: Partial<ScheduleRunResult>): ScheduleRunResult => ({
  at: new Date().toISOString(),
  outcome: "completed",
  ...over,
});
const view = (over: Partial<ScheduleView> = {}) =>
  ({
    id: "s1",
    name: "Nightly",
    enabled: true,
    confirmedAt: "x",
    running: false,
    ...over,
  }) as ScheduleView;
const steps = (over: Partial<ScheduleView>, blocked: string | null = null, repairable = false) =>
  scheduleRowReason({ schedule: view(over), blocked, repairable })?.steps.map((s) => s.id);
const labels = (over: Partial<ScheduleView>) =>
  scheduleRowReason({ schedule: view(over), blocked: null, repairable: false })?.steps.map(
    (s) => s.label
  );

describe("scheduleRowReason (#10265)", () => {
  it("leads a missed run with Run now…, then History", () => {
    const missed = {
      lastResult: result({
        outcome: "skipped",
        missedDueAt: new Date().toISOString(),
        message: "termiHub was closed or the computer was asleep",
      }),
    };
    expect(steps(missed)).toEqual(["runNow", "history"]);
    expect(labels(missed)).toEqual(["Run now…", "History"]);
  });

  it("leads a skipped run with Run now…, then History", () => {
    const skipped = {
      lastResult: result({ outcome: "skipped", message: "Skipped: no terminal was open" }),
    };
    expect(
      scheduleRowReason({ schedule: view(skipped), blocked: null, repairable: false })?.kind
    ).toBe("notRun");
    expect(steps(skipped)).toEqual(["runNow", "history"]);
  });

  it("offers Run now… after Edit on a failed run", () => {
    const failed = { lastResult: result({ outcome: "failed", message: "web-1: disk full" }) };
    expect(steps(failed)).toEqual(["edit", "runNow", "history"]);
    expect(labels(failed)).toEqual(["Edit", "Run now…", "History"]);
  });

  it("does not offer Run now… while it is blocked", () => {
    const failed = { lastResult: result({ outcome: "failed", message: "web-1: disk full" }) };
    expect(steps(failed, "Blocked · its connections were deleted.", true)).toEqual(["repair"]);
    expect(steps({}, "Blocked · its connections were deleted.")).toEqual(["edit"]);
  });

  it("draws nothing for a healthy or a running schedule", () => {
    expect(steps({})).toBeUndefined();
    expect(
      steps({ running: true, lastResult: result({ outcome: "failed", message: "x" }) })
    ).toBeUndefined();
  });
});
