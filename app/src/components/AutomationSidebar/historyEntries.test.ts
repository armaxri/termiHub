import { describe, expect, it } from "vitest";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import type { ScheduleRunResult, ScheduleView } from "@/types/schedule";
import { lastHistorySummary, mergeHistory, scheduleGaps, schedulesOfRuns } from "./historyEntries";

const at = (hour: number) => `2026-10-01T${String(hour).padStart(2, "0")}:00:00Z`;
const run = (id: string, hour: number) =>
  ({ id, automationId: "a", automationName: "Backup", endedAt: at(hour) }) as AutomationRun;
const schedule = (id: string, history: ScheduleRunResult[]) =>
  ({
    id,
    name: `Schedule ${id}`,
    action: { kind: "automation", automationId: "a" },
    history,
  }) as unknown as ScheduleView;
const names = new Map([["a", "Backup"]]);
const skipped = (hour: number): ScheduleRunResult => ({
  at: at(hour),
  outcome: "skipped",
  message: "why",
});

describe("the one History", () => {
  it("lists a scheduled time without a run, newest first among the runs", () => {
    const schedules = [schedule("s1", [skipped(8), skipped(3)]), schedule("s2", [skipped(5)])];
    const gaps = scheduleGaps(schedules, names);
    expect(gaps.map((g) => [g.scheduleName, g.at])).toEqual([
      ["Schedule s1", at(8)],
      ["Schedule s2", at(5)],
      ["Schedule s1", at(3)],
    ]);
    const list = mergeHistory([run("r1", 9), run("r2", 6), run("r3", 4)], gaps, new Map());
    expect(list.map((e) => (e.kind === "run" ? e.run.id : e.gap.at))).toEqual([
      "r1",
      at(8),
      "r2",
      at(5),
      "r3",
      at(3),
    ]);
  });

  it("never lists a night twice: an attempt with runs is in the list already", () => {
    const ran: ScheduleRunResult = { at: at(2), outcome: "failed", runIds: ["r1"] };
    const completed: ScheduleRunResult = { at: at(1), outcome: "completed" };
    expect(scheduleGaps([schedule("s1", [ran, completed])], names)).toEqual([]);
    const failedToStart: ScheduleRunResult = { at: at(2), outcome: "failed", message: "no" };
    expect(scheduleGaps([schedule("s1", [failedToStart])], names)).toHaveLength(1);
  });

  it("names the schedule of a run, and what the run left out", () => {
    const attempt: ScheduleRunResult = {
      at: at(2),
      outcome: "completed",
      message: "Ran on 1 terminal (db-1: needs a password)",
      runIds: ["r1", "r2"],
    };
    const of = schedulesOfRuns([schedule("s1", [attempt])]);
    expect(of.get("r2")).toEqual({ name: "Schedule s1", leftOut: "db-1: needs a password" });
    const [entry] = mergeHistory([run("r1", 2)], [], of);
    expect(entry).toMatchObject({ kind: "run", schedule: { name: "Schedule s1" } });
  });

  it("names a deleted automation as such", () => {
    expect(scheduleGaps([schedule("s1", [skipped(1)])], new Map())[0].automationName).toBe(
      "Deleted automation"
    );
  });

  it("puts a called run under its caller, one step in (#6342)", () => {
    const called = (id: string, hour: number, by: string) =>
      ({ ...run(id, hour), startedByRunId: by }) as AutomationRun;
    // A run between them in time, and the caller ended after both.
    const list = mergeHistory(
      [run("caller", 9), run("other", 8), called("child", 7, "caller"), called("x", 6, "gone")],
      [],
      new Map()
    );
    expect(list.map((e) => (e.kind === "run" ? [e.run.id, e.depth ?? 0] : null))).toEqual([
      ["caller", 0],
      ["child", 1],
      ["other", 0],
      ["x", 0],
    ]);
  });

  it("never loses runs that start each other in a cycle", () => {
    const a = { ...run("a", 2), startedByRunId: "b" } as AutomationRun;
    const b = { ...run("b", 1), startedByRunId: "a" } as AutomationRun;
    const list = mergeHistory([a, b], [], new Map());
    expect(list.map((e) => (e.kind === "run" ? e.run.id : null))).toEqual(["a", "b"]);
  });
});

describe("the closed History's summary (#6431)", () => {
  const now = new Date("2026-10-01T18:00:00Z");
  const failed = { ...run("r1", 1), status: "failed" } as AutomationRun;

  it("names the newest run's outcome and time", () => {
    expect(lastHistorySummary([failed], [], now)).toEqual({
      text: expect.stringMatching(/^Last: Failed · \S+/),
      tone: "error",
      failed: 0,
    });
  });

  it("names a newer scheduled time at which nothing ran", () => {
    const gaps = scheduleGaps(
      [schedule("s1", [{ at: at(2), outcome: "skipped", missedDueAt: at(2), message: "x" }])],
      names
    );
    expect(lastHistorySummary([failed], gaps, now)?.text).toMatch(/^Last: Missed · \S+/);
  });

  it("says nothing without a run", () => {
    expect(lastHistorySummary([], [], now)).toBeNull();
  });

  it("says and marks a run that completed with failed steps as its row does (#8585)", () => {
    const tolerated = {
      ...run("r3", 4),
      status: "completed",
      continuedFailures: 1,
    } as AutomationRun;
    const last = lastHistorySummary([tolerated], [], now);
    expect(last?.tone).toBe("warning");
    expect(last?.text).toMatch(/^Last: Completed, 1 step failed · \S+/);
  });

  describe("an older failure the newest entry hides (#6448)", () => {
    const completed = { ...run("r2", 12), status: "completed" } as AutomationRun;
    const failedToStart = scheduleGaps(
      [schedule("s1", [{ at: at(3), outcome: "failed", message: "x" }])],
      names
    );

    it("counts the failed runs and scheduled times behind a completed run", () => {
      const last = lastHistorySummary([completed, failed], failedToStart, now);
      expect(last?.text).toMatch(/^Last: Completed · \S+/);
      expect(last?.tone).toBe("success");
      expect(last?.failed).toBe(2);
    });

    it("never counts the newest entry itself", () => {
      expect(lastHistorySummary([failed], [], now)?.failed).toBe(0);
      const gapOnly = lastHistorySummary([], failedToStart, now);
      expect(gapOnly?.tone).toBe("error");
      expect(gapOnly?.failed).toBe(0);
    });

    it("counts only what failed after the History was last open", () => {
      expect(lastHistorySummary([completed, failed], failedToStart, now, at(2))?.failed).toBe(1);
      expect(lastHistorySummary([completed, failed], failedToStart, now, at(4))?.failed).toBe(0);
    });
  });
});
