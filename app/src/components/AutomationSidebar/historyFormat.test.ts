import { describe, it, expect } from "vitest";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import type { AutomationRunOrigin } from "@/types/generated/AutomationRunOrigin";
import {
  automationRunLineOutcome,
  automationRunRowOutcome,
  runsSharingAMinute,
  runsToldApartByTarget,
  automationFilterOptions,
  automationRunDuration,
  automationRunOriginDetail,
  automationRunTrigger,
  automationRunTriggerParts,
  clearHistoryWords,
  historyRowTime,
  automationRunOutcome,
  automationRunStarter,
  automationRunProgress,
  automationRunStatusLabel,
  automationRunTargets,
  automationRunTargetParts,
  automationRunTargetText,
  automationRunTone,
  nextStepAfter,
  whyRunEnded,
  nextStepAfterGap,
  presentRowParts,
  runsOfAutomation,
  historyRunWays,
} from "./historyFormat";
import { failedRunChoice, failedRunWays } from "@/store/slices/automationRunActions";
import { describeFailedRun, failedRunLinkDropped } from "./runFailureText";
import { formatRelativeDay } from "@/utils/formatters";

function run(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: "r1",
    automationId: "a1",
    automationName: "Deploy",
    startedAt: "2026-09-20T00:00:00Z",
    endedAt: "2026-09-20T00:01:05Z",
    status: "completed",
    stepsCompleted: 1,
    total: 1,
    origin: "manual",
    ...overrides,
  };
}

describe("automation history format (#5818, slice 9)", () => {
  it("maps every origin to one of the five unified labels", () => {
    const labels: Record<AutomationRunOrigin, string> = {
      manual: "You",
      palette: "You",
      hotkey: "Hotkey",
      "on-connect": "Trigger",
      "on-disconnect": "Trigger",
      "on-output-match": "Trigger",
      scheduled: "Schedule",
      "run-by-automation": "Another automation",
    };
    for (const [origin, label] of Object.entries(labels)) {
      expect(automationRunStarter(origin as AutomationRunOrigin)).toBe(label);
    }
  });

  it("adds a detail only where two runs share a label", () => {
    expect(automationRunOriginDetail("manual")).toBeNull();
    expect(automationRunOriginDetail("palette")).toBe("From the command palette");
    expect(automationRunOriginDetail("on-connect")).toBe("When the connection opened");
    expect(automationRunOriginDetail("on-disconnect")).toBe("When the connection closed");
    expect(automationRunOriginDetail("on-output-match")).toBe("When the terminal output matched");
    expect(automationRunOriginDetail("scheduled")).toBeNull();
  });

  it("words and tones the outcome in US spelling", () => {
    expect(automationRunStatusLabel("cancelled")).toBe("Stopped");
    expect(automationRunStatusLabel("failed")).toBe("Failed");
    expect(automationRunTone("completed")).toBe("success");
    expect(automationRunTone("failed")).toBe("error");
    expect(automationRunTone("cancelled")).toBe("neutral");
  });

  it("names the schedule that started it", () => {
    expect(automationRunStarter("scheduled", "Every night")).toBe("Schedule “Every night”");
    expect(automationRunStarter("hotkey", "Every night")).toBe("Hotkey");
  });

  it("names you and the schedule of a run its Run now… started (#9564)", () => {
    expect(automationRunStarter("manual", "Every night")).toBe("You, from schedule “Every night”");
    expect(automationRunStarter("manual")).toBe("You");
  });

  describe("how it ended", () => {
    const steps: Automation = {
      id: "a1",
      name: "Deploy",
      tags: [],
      steps: [
        { kind: "wait", delayMs: 1 },
        { kind: "send-command", command: "make" },
      ],
      triggers: [],
      createdAt: "",
      updatedAt: "2026-09-19T00:00:00Z",
    };
    const failed = run({ status: "failed", failedStepIndex: 1, total: 2, stepsCompleted: 1 });

    it("names the step that failed and what it does", () => {
      expect(automationRunOutcome(failed, steps)).toBe("Failed at step 2 of 2 (Run command: make)");
      expect(automationRunOutcome({ ...failed, continuedFailures: 2 }, steps)).toMatch(
        / · 2 steps failed, the run went on$/
      );
    });

    it("names a step inside a loop by its place in it, and falls back to the loop (#8326)", () => {
      const looped: Automation = {
        ...steps,
        steps: [
          { kind: "wait", delayMs: 1 },
          {
            kind: "loop",
            loop: { kind: "count", count: 2 },
            body: [
              { kind: "wait", delayMs: 1 },
              { kind: "send-command", command: "make" },
            ],
          },
        ],
      };
      const inner = { ...failed, failedStepPath: "1-body-1" };
      expect(automationRunOutcome(inner, looped)).toBe(
        "Failed at step 2.2 of 2 (Run command: make)"
      );
      // A path that names no step any more, or a record without one: the loop.
      expect(automationRunOutcome({ ...failed, failedStepPath: "1-body-5" }, looped)).toMatch(
        /^Failed at step 2 of 2 \(Loop/
      );
      expect(automationRunOutcome(failed, looped)).toMatch(/^Failed at step 2 of 2 \(Loop/);
    });

    it("does not name a step of an automation that changed since, or is gone", () => {
      const edited = { ...steps, updatedAt: "2026-09-21T00:00:00Z" };
      expect(automationRunOutcome(failed, edited)).toBe("Failed at step 2 of 2");
      expect(automationRunOutcome(failed)).toBe("Failed at step 2 of 2");
    });

    it("tells a share of what is typed, which has no steps", () => {
      const typed: Automation = {
        ...steps,
        steps: [{ kind: "type-keys", chunks: [], timing: "recorded" }],
      };
      const half = run({ status: "failed", total: 12, stepsCompleted: 6 });
      expect(automationRunOutcome(half, typed)).toBe("Failed, 50 % typed");
      expect(automationRunProgress({ total: 12, stepsCompleted: 12 }, typed)).toBe("100 % typed");
    });
  });

  it.each([
    [{ kind: "waitTimedOut", minutes: 5 }, /press Continue/],
    [{ kind: "unattended" }, /Run it yourself/],
    [{ kind: "disconnected" }, /Connect the terminal/],
    [{ kind: "outputTimeout", pattern: "ok", isRegex: false, timeoutMs: 30_000 }, /more time/],
    [{ kind: "programExit", program: "x", exitCode: 2 }, /by hand/],
    [{ kind: "blocked", reason: "Step 2 is from a newer termiHub. Update termiHub." }, null],
  ])("says what to do after a failure of kind %o (#7158)", (failure, next) => {
    const text = nextStepAfter({ status: "failed", error: "raw", failure });
    if (next === null) expect(text).toBeNull();
    else expect(text).toMatch(next);
    expect(nextStepAfter({ status: "completed", error: "raw", failure })).toBeNull();
  });

  it("words why from the kind, never from the runner's text (#7158)", () => {
    const failure = {
      kind: "outputTimeout",
      pattern: "deployed",
      isRegex: false,
      timeoutMs: 60_000,
    };
    const why = whyRunEnded({
      status: "failed",
      error: 'wait-for-output timed out after 60000 ms waiting for text "deployed"',
      failure,
    });
    expect(why).toBe("Waited 60 s for “deployed”, but it never appeared.");
  });

  it("still shows an old record that has only its text (#7158)", () => {
    const old = { status: "failed", error: "wait-for-output timed out after 300 ms" } as const;
    expect(whyRunEnded(old)).toBe("Wait-for-output timed out after 300 ms");
    expect(nextStepAfter(old)).toBeNull();
    // A stored kind this version does not know falls back to the text too.
    expect(whyRunEnded({ ...old, failure: { kind: "fromTheFuture" } })).toBe(
      "Wait-for-output timed out after 300 ms"
    );
    // A stopped run says what stopped it.
    expect(whyRunEnded({ status: "cancelled", error: "stopped by “Deploy”" })).toBe(
      "Stopped by “Deploy”"
    );
    expect(whyRunEnded({ status: "completed" })).toBeNull();
  });

  it("says what to do about a time at which nothing ran", () => {
    expect(nextStepAfterGap({ kind: "missed", reason: null })).toContain("If a run is missed");
    expect(
      nextStepAfterGap({
        kind: "skipped",
        reason: "None of its connections was open, and the schedule is set to skip closed ones",
      })
    ).toContain("If a connection is closed");
    expect(nextStepAfterGap({ kind: "skipped", reason: "something else" })).toBeNull();
  });

  it("formats duration and progress", () => {
    expect(automationRunDuration(run())).toBe("1m 05s");
    expect(automationRunDuration(run({ endedAt: "bogus" }))).toBe("");
    expect(automationRunProgress(run({ stepsCompleted: 0, total: 1 }))).toBe("0 of 1 step");
    expect(automationRunProgress(run({ stepsCompleted: 2, total: 4 }))).toBe("2 of 4 steps");
  });

  it("names a macro fan-out's terminals, else the one terminal, else none", () => {
    expect(automationRunTargets(run({ targetLabels: ["a", "b"], targetLabel: "a" }))).toEqual([
      "a",
      "b",
    ]);
    expect(automationRunTargets(run({ targetLabel: "prod" }))).toEqual(["prod"]);
    expect(automationRunTargets(run())).toEqual([]);
  });

  it("filters runs by automation", () => {
    const runs = [run(), run({ id: "r2", automationId: "a2" })];
    expect(runsOfAutomation(runs, "a2").map((r) => r.id)).toEqual(["r2"]);
    expect(runsOfAutomation(runs, null)).toHaveLength(2);
  });

  it("offers each automation once, by its current name, sorted", () => {
    const runs = [
      run({ automationId: "a2", automationName: "Zeta" }),
      run({ automationId: "a1", automationName: "Old name" }),
      run({ automationId: "a2", automationName: "Zeta" }),
      run({ automationId: "gone", automationName: "Deleted one" }),
    ];
    const names = new Map([
      ["a1", "Alpha"],
      ["a2", "Zeta"],
    ]);
    expect(automationFilterOptions(runs, names)).toEqual([
      { value: "a1", label: "Alpha" },
      { value: "gone", label: "Deleted one" },
      { value: "a2", label: "Zeta" },
    ]);
  });
});

describe("runsSharingAMinute (#6214)", () => {
  const now = new Date(2026, 5, 1, 12, 0);
  const at = (minute: number, second: number) =>
    ({ endedAt: new Date(2026, 5, 1, 9, minute, second).toISOString() }) as const;

  it("names the runs whose end reads the same to the minute", () => {
    const runs = [
      { id: "a", ...at(30, 41) },
      { id: "b", ...at(30, 7) },
      { id: "c", ...at(29, 59) },
      { id: "d", endedAt: "garbage" },
    ];
    expect([...runsSharingAMinute(runs, now)].sort()).toEqual(["a", "b"]);
  });

  it("is empty when every run has its own minute", () => {
    expect(runsSharingAMinute([{ id: "a", ...at(1, 0) }], now).size).toBe(0);
  });
});

describe("a history row's line (#6318)", () => {
  const text = (part: string | null) => part;

  it("leaves out empty parts, so the row never doubles a separator", () => {
    const parts = presentRowParts(["Completed", "", "  ", null, "from palette"], text);
    expect(parts).toEqual(["Completed", "from palette"]);
    expect(parts.join(" · ")).toBe("Completed · from palette");
    expect(parts.join(" · ")).not.toMatch(/·\s*·/);
  });

  it("keeps every part that has something to say, in order", () => {
    expect(presentRowParts(["Completed", "today 01:17", "by hotkey"], text)).toEqual([
      "Completed",
      "today 01:17",
      "by hotkey",
    ]);
  });

  it("says how every run started, so no row lacks its trigger", () => {
    expect(automationRunTrigger({ origin: "manual" })).toBe("by you");
    expect(automationRunTrigger({ origin: "palette" })).toBe("from palette");
    expect(automationRunTrigger({ origin: "hotkey" })).toBe("by hotkey");
    expect(automationRunTrigger({ origin: "on-connect" })).toBe("on connect");
    expect(automationRunTrigger({ origin: "on-disconnect" })).toBe("on disconnect");
    expect(automationRunTrigger({ origin: "on-output-match" })).toBe("on output match");
    expect(automationRunTrigger({ origin: "scheduled" })).toBe("by a schedule");
    expect(automationRunTrigger({ origin: "scheduled" }, "Nightly")).toBe("by schedule “Nightly”");
    expect(automationRunTrigger({ origin: "manual" }, "Nightly")).toBe(
      "by you, from schedule “Nightly”"
    );
    expect(automationRunTrigger({ origin: "run-by-automation" })).toBe("by another automation");
    expect(
      automationRunTrigger({ origin: "run-by-automation", startedByName: "History caller 3fbc" })
    ).toBe("by History caller 3fbc");
  });
});

describe("clearHistoryWords (#6318)", () => {
  it("says the same thing at every step of a filtered clear, with the count", () => {
    expect(clearHistoryWords(3, "Deploy")).toEqual({
      action: "Clear the 3 runs of “Deploy”…",
      title: "Clear 3 runs of “Deploy”?",
      message: "Other automations’ runs stay. This cannot be undone.",
      confirm: "Clear 3 runs",
    });
  });

  it("counts one run in the singular", () => {
    expect(clearHistoryWords(1, "Deploy").confirm).toBe("Clear 1 run");
    expect(clearHistoryWords(1, null).title).toBe("Clear all 1 run?");
  });

  it("says all when nothing is filtered", () => {
    expect(clearHistoryWords(5, null)).toEqual({
      action: "Clear all 5 runs…",
      title: "Clear all 5 runs?",
      message: "Every automation’s runs go. This cannot be undone.",
      confirm: "Clear all 5 runs",
    });
  });
});

describe("automationRunTriggerParts (#6326): only the name in a trigger is cut", () => {
  it("splits a caller's and a schedule's name from the words around it", () => {
    expect(
      automationRunTriggerParts(
        run({ origin: "run-by-automation", startedByName: "History caller ec8811fa" })
      )
    ).toEqual({ before: "by ", name: "History caller ec8811fa", after: "" });
    expect(automationRunTriggerParts(run({ origin: "scheduled" }), "Nightly")).toEqual({
      before: "by schedule “",
      name: "Nightly",
      after: "”",
    });
    // A schedule's Run now… (#9564): "by you, from schedule" stays, only the name is cut.
    const runNow = run({ origin: "manual" });
    expect(automationRunTriggerParts(runNow, "Nightly")).toEqual({
      before: "by you, from schedule “",
      name: "Nightly",
      after: "”",
    });
    const parts = automationRunTriggerParts(runNow, "Nightly");
    expect(parts.before + parts.name + parts.after).toBe(automationRunTrigger(runNow, "Nightly"));
  });

  it("keeps the first word of a trigger without a name, and reads as the trigger", () => {
    expect(automationRunTriggerParts(run({ origin: "palette" }))).toEqual({
      before: "from ",
      name: "palette",
      after: "",
    });
    for (const origin of ["manual", "palette", "hotkey", "on-connect", "scheduled"] as const) {
      const parts = automationRunTriggerParts(run({ origin }));
      expect(parts.before).toMatch(/^(by|from|on) $/);
      expect(parts.before + parts.name).toBe(automationRunTrigger(run({ origin })));
    }
    const nested = run({ origin: "run-by-automation", startedByName: "Caller" });
    const parts = automationRunTriggerParts(nested);
    expect(parts.before + parts.name + parts.after).toBe(automationRunTrigger(nested));
  });
});

describe("automationRunTargetParts (#7246): the row names the terminal", () => {
  it("names the one terminal a run typed into, cutting only its name", () => {
    expect(automationRunTargetParts({ targetLabel: "pr-auto-ssh" })).toEqual({
      before: "on ",
      name: "pr-auto-ssh",
      after: "",
    });
    expect(automationRunTargetText({ targetLabel: "pr-auto-ssh" })).toBe("on pr-auto-ssh");
  });

  it("names the first of a fan-out's terminals and counts the rest", () => {
    const fanOut = { targetLabels: ["web-1", "web-2", "web-3"] };
    expect(automationRunTargetParts(fanOut)).toEqual({
      before: "on ",
      name: "web-1",
      after: " +2",
    });
    expect(automationRunTargetText(fanOut)).toBe("on web-1 +2");
  });

  it("has no part for an older record that names no terminal", () => {
    expect(automationRunTargetParts({})).toBeNull();
    expect(automationRunTargetParts({ targetLabel: "  " })).toBeNull();
    expect(automationRunTargetText({ targetLabels: [] })).toBeNull();
  });
});

describe("historyRowTime (#6326): no 'today' on every row", () => {
  const now = new Date(2026, 11, 3, 12, 0, 0);
  it("a run of today by its time alone", () => {
    const ended = new Date(2026, 11, 3, 1, 56, 15).toISOString();
    expect(historyRowTime(ended, now)).toBe("01:56");
    expect(historyRowTime(ended, now, true)).toBe("01:56:15");
  });

  it("an older run with its day", () => {
    const ended = new Date(2026, 11, 2, 23, 10, 0).toISOString();
    expect(historyRowTime(ended, now)).toBe(`${formatRelativeDay(-1)} 23:10`);
  });
});

describe("runsToldApartByTarget (#7246, #8076)", () => {
  const at = "2026-10-01T12:01:14Z";
  it("names the runs of one automation in one minute on different terminals", () => {
    const ids = runsToldApartByTarget([
      { id: "a", automationId: "x", endedAt: at, origin: "manual", targetLabel: "ssh" },
      { id: "b", automationId: "x", endedAt: at, origin: "manual", targetLabel: "local" },
      // Started another way: its trigger tells it apart already.
      { id: "f", automationId: "x", endedAt: at, origin: "palette", targetLabel: "web" },
      { id: "c", automationId: "y", endedAt: at, origin: "manual", targetLabel: "ssh" },
      { id: "d", automationId: "z", endedAt: at, origin: "manual", targetLabel: "ssh" },
      { id: "e", automationId: "z", endedAt: at, origin: "manual", targetLabel: "ssh" },
    ]);
    expect([...ids.keys()].sort()).toEqual(["a", "b"]);
  });

  it("gives each twin the terminals its group shows, one list per group (#8118)", () => {
    const twins = runsToldApartByTarget([
      { id: "a", automationId: "x", endedAt: at, origin: "manual", targetLabel: "pr-auto-ssh-1" },
      { id: "b", automationId: "x", endedAt: at, origin: "manual", targetLabel: "pr-auto-local-1" },
    ]);
    expect(twins.get("a")).toEqual(["pr-auto-ssh-1", "pr-auto-local-1"]);
    expect(twins.get("b")).toBe(twins.get("a"));
  });
});

describe("automationRunLineOutcome (#9095): short on the row's line", () => {
  it("drops 'Completed' from a run whose failures were tolerated", () => {
    expect(automationRunLineOutcome({ status: "completed", continuedFailures: 1 })).toBe(
      "1 step failed"
    );
    expect(automationRunLineOutcome({ status: "completed", continuedFailures: 3 })).toBe(
      "3 steps failed"
    );
  });

  it("reads like the row's outcome for every other run", () => {
    for (const run of [
      { status: "completed" as const },
      { status: "failed" as const, continuedFailures: 1 },
      { status: "cancelled" as const },
    ]) {
      expect(automationRunLineOutcome(run)).toBe(automationRunRowOutcome(run));
    }
  });
});

describe("one decision for a failed run's ways on, toast and History (#9303)", () => {
  const failed = (failure: unknown) =>
    ({ status: "failed", failure }) as Pick<AutomationRun, "status" | "failure">;

  it("leads with Run again… only when running again helps every terminal", () => {
    const dropped = describeFailedRun({ failure: { kind: "disconnected" } });
    const broken = describeFailedRun({ failure: { kind: "invalidPattern", pattern: "(" } });
    expect(failedRunChoice([dropped])).toEqual({ again: true, fixInStep: false });
    expect(failedRunChoice([dropped, broken]).again).toBe(false);
    expect(failedRunChoice([null]).again).toBe(false);
    expect(failedRunWays(true)).toEqual(["again", "edit"]);
    expect(failedRunWays(false)).toEqual(["edit", "again"]);
  });

  it("orders a History run's ways like its toast", () => {
    expect(historyRunWays(failed({ kind: "disconnected" }))).toEqual(["again", "edit"]);
    expect(
      historyRunWays(
        failed({ kind: "outputTimeout", pattern: "$", isRegex: false, timeoutMs: 5000 })
      )
    ).toEqual(["again", "edit"]);
    expect(historyRunWays(failed({ kind: "invalidPattern", pattern: "(" }))).toEqual([
      "edit",
      "again",
    ]);
    // A record from before #7158 keeps only its text: its editor leads.
    expect(historyRunWays({ status: "failed", error: "boom" })).toEqual(["edit", "again"]);
    expect(historyRunWays({ status: "completed" })).toEqual(["edit", "again"]);
  });

  it("knows a run its terminal's dropped link failed", () => {
    expect(failedRunLinkDropped({ failure: { kind: "disconnected" } })).toBe(true);
    expect(failedRunLinkDropped({ failure: { kind: "waitGone" } })).toBe(true);
    expect(failedRunLinkDropped({ failure: { kind: "invalidPattern", pattern: "(" } })).toBe(false);
    expect(failedRunLinkDropped({})).toBe(false);
  });
});
