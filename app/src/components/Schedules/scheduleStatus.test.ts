import { describe, expect, it } from "vitest";
import type { ScheduleRunResult, ScheduleView } from "@/types/schedule";
import {
  attemptLabel,
  attemptTone,
  lastRunAttention,
  lastRunText,
  earliestNextRun,
  scheduleChipDetails,
  scheduleConcerns,
  scheduleState,
  summarizeAttempt,
} from "./scheduleStatus";

const NOW = new Date(2026, 9, 1, 18, 0);
const at = (h: number, day = 1) => new Date(2026, 9, day, h, 0).toISOString();
const result = (over: Partial<ScheduleRunResult>): ScheduleRunResult => ({
  at: at(2),
  outcome: "completed",
  ...over,
});
const text = (over: Partial<ScheduleRunResult>) => lastRunText(summarizeAttempt(result(over)), NOW);
const view = (over: Partial<ScheduleView> = {}) =>
  ({ enabled: true, confirmedAt: "x", running: false, ...over }) as ScheduleView;

describe("scheduleState", () => {
  const state = (over: Partial<ScheduleView>, paused = false, blocked = false) =>
    scheduleState(view(over), paused, blocked, NOW);

  it("says when it next runs", () => {
    expect(state({ nextRunAt: at(2, 2) })).toBe("Next run tomorrow 02:00");
    expect(state({})).toBe("No next run");
  });

  it("says off, paused and running before anything else", () => {
    expect(state({ enabled: false, nextRunAt: at(2, 2) }, true)).toBe("Off");
    expect(state({ enabled: false, confirmedAt: undefined })).toBe("Off until you switch it on");
    expect(state({ running: true, nextRunAt: at(2, 2) }, true)).toBe("Running now");
    expect(state({ nextRunAt: at(2, 2) }, true)).toBe("Paused");
  });

  it("names no next run for one that cannot run", () => {
    expect(state({ nextRunAt: at(2, 2) }, false, true)).toBe("On");
  });
});

describe("summarizeAttempt and lastRunText: the whole reason, first", () => {
  it("completed, and completed with some left out", () => {
    expect(text({ message: "Ran on 2 terminals", startedAt: at(1) })).toBe(
      "Last run completed (today 01:00)"
    );
    expect(text({ message: "Ran on 1 terminal (db-1: needs a password)" })).toBe(
      "Last run left some out: db-1: needs a password (today 02:00)"
    );
  });

  it("failed, also as an older version recorded it", () => {
    const expected = "Last run failed: db-1: it broke (today 02:00)";
    expect(text({ outcome: "failed", message: "db-1: it broke" })).toBe(expected);
    expect(text({ outcome: "failed", message: "Ran on 1 terminal: db-1: it broke" })).toBe(
      expected
    );
    expect(text({ outcome: "failed" })).toBe("Last run failed: no reason recorded (today 02:00)");
  });

  it("missed is told apart from skipped, with the time it was due", () => {
    const reason = "termiHub was closed or the computer was asleep";
    const expected = `Last run missed: ${reason} (due today 02:00)`;
    expect(text({ outcome: "skipped", at: at(9), missedDueAt: at(2), message: reason })).toBe(
      expected
    );
    // As an older version recorded it: the due time inside the message.
    expect(
      text({
        outcome: "skipped",
        at: at(9),
        message: `Missed the run due at 2026-10-01 02:00 (${reason})`,
      })
    ).toBe(expected);
  });

  it("skipped and canceled", () => {
    expect(
      text({ outcome: "skipped", message: "Skipped: the previous run was still in progress" })
    ).toBe("Last run skipped: the previous run was still in progress (today 02:00)");
    expect(text({ outcome: "cancelled", message: "Ran on 1 terminal: canceled" })).toBe(
      "Last run was stopped (today 02:00)"
    );
  });

  it("only a run that did everything is green", () => {
    expect(attemptTone("completed")).toBe("success");
    expect(attemptTone("failed")).toBe("error");
    for (const kind of ["partly", "canceled", "skipped", "missed"] as const) {
      expect(attemptTone(kind)).toBe("warning");
    }
    expect(attemptLabel("missed")).toBe("Missed");
  });
});

describe("lastRunAttention", () => {
  const of = (over: Partial<ScheduleRunResult>, enabled = true) =>
    lastRunAttention(view({ enabled, lastResult: result(over) }));

  it("raises a failure, and a night that did not happen", () => {
    expect(of({ outcome: "failed" })).toBe("error");
    expect(of({ outcome: "skipped", missedDueAt: at(2) })).toBe("warning");
    expect(of({ outcome: "skipped" })).toBe("warning");
    expect(of({ message: "Ran on 1 terminal (db-1: needs a password)" })).toBe("warning");
  });

  it("is quiet about what the user did or switched off", () => {
    expect(of({})).toBeNull();
    expect(of({ outcome: "cancelled" })).toBeNull();
    expect(of({ outcome: "failed" }, false)).toBeNull();
    expect(lastRunAttention(view())).toBeNull();
  });
});

describe("the status-bar chip's details (#8586)", () => {
  it("picks the earliest next run and skips one without a time", () => {
    const first = view({ name: "First", nextRunAt: at(2, 2) });
    const picked = earliestNextRun([view({ name: "Later", nextRunAt: at(5, 2) }), view({}), first]);
    expect(picked).toBe(first);
    expect(earliestNextRun([view({})])).toBeNull();
  });

  it("says the next run, then the failures, then what did not run", () => {
    const concerns = scheduleConcerns([
      view({ name: "Nightly", lastResult: result({ outcome: "skipped", missedDueAt: at(2) }) }),
      view({ name: "Archive", lastResult: result({ outcome: "failed", startedAt: at(1) }) }),
      view({ name: "Fine", lastResult: result({}) }),
      view({ name: "Off", enabled: false, lastResult: result({ outcome: "failed" }) }),
    ]);
    const next = { name: "Nightly", at: at(2, 2), targets: "Build Box" };
    expect(scheduleChipDetails(next, concerns, NOW)).toEqual([
      "Next: “Nightly” tomorrow 02:00 on Build Box.",
      "Failed: “Archive” today 01:00.",
      "Missed: “Nightly” today 02:00.",
    ]);
    expect(scheduleChipDetails(null, [], NOW)).toEqual([]);
  });
});
