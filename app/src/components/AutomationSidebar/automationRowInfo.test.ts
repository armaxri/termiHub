import { describe, expect, it, vi } from "vitest";
import type { Automation } from "@/types/generated/Automation";
import type { ScheduleView } from "@/types/schedule";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import {
  automaticTriggers,
  automationHotkeyTexts,
  automationRowTooltip,
  nextScheduledRun,
  summarizeRuns,
  triggerState,
  triggerSummary,
  triggersArmed,
} from "./automationRowInfo";

function automation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: "a1",
    name: "Deploy",
    tags: [],
    steps: [],
    triggers: [],
    createdAt: "",
    updatedAt: "",
    ...overrides,
  };
}

function run(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: "r1",
    automationId: "a1",
    automationName: "Deploy",
    startedAt: "2026-11-24T10:00:00Z",
    endedAt: "2026-11-24T10:00:01Z",
    status: "completed",
    stepsCompleted: 1,
    total: 1,
    origin: "manual",
    ...overrides,
  };
}

const names: Record<string, string> = { c1: "prod", c2: "db", c3: "web" };
const nameOf = (id: string) => names[id];
const context = { connectionName: nameOf, resolve: () => undefined };

describe("triggers", () => {
  it("counts only connection-bound automatic triggers, never a hotkey", () => {
    const a = automation({
      triggers: [
        { kind: "hotkey", binding: "Ctrl+Alt+D" },
        { kind: "on-connect", connectionIds: [] },
        { kind: "on-disconnect", connectionIds: ["c1"] },
      ],
    });
    expect(automaticTriggers(a).map((x) => x.kind)).toEqual(["on-disconnect"]);
  });

  it("is armed unless it was switched off", () => {
    expect(triggersArmed(automation())).toBe(true);
    expect(triggersArmed(automation({ triggersEnabled: false }))).toBe(false);
  });

  it("summarizes how it is launched, with the first connections and a count", () => {
    expect(triggerSummary(automation(), nameOf)).toBe("Manual");
    const a = automation({
      triggers: [
        { kind: "on-connect", connectionIds: ["c1", "c2", "c3"] },
        { kind: "hotkey", binding: "Ctrl+Alt+D" },
        { kind: "on-disconnect", connectionIds: ["gone"] },
      ],
    });
    expect(triggerSummary(a, nameOf)).toBe(
      "On connect · prod, db +1; Hotkey Ctrl+Alt+D; On disconnect · a deleted connection"
    );
  });

  it("writes a hotkey as every key is shown, never as stored (#9776)", () => {
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15";
    const win = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";
    const hot = automation({ triggers: [{ kind: "hotkey", binding: "Shift+Alt+Cmd+K" }] });
    const ua = vi.spyOn(navigator, "userAgent", "get");
    try {
      ua.mockReturnValue(mac);
      expect(triggerSummary(hot, nameOf)).toBe("Hotkey Option+Shift+Cmd+K");
      expect(triggerState(hot, { connectionName: nameOf, resolve: () => undefined })!.text).toBe(
        "Triggers on · Hotkey Option+Shift+Cmd+K"
      );
      expect(automationHotkeyTexts(hot)).toEqual(["Option+Shift+Cmd+K"]);
      ua.mockReturnValue(win);
      expect(triggerSummary(hot, nameOf)).toBe("Hotkey Shift+Alt+Win+K");
      expect(automationHotkeyTexts(hot)).toEqual(["Shift+Alt+Win+K"]);
    } finally {
      ua.mockRestore();
    }
  });

  it("lists the hotkeys that can start it, none while its triggers are off (#9776)", () => {
    const hot = automation({
      triggers: [
        { kind: "hotkey", binding: "Ctrl+Alt+D" },
        { kind: "hotkey", binding: "" },
        { kind: "on-connect", connectionIds: ["c1"] },
      ],
    });
    expect(automationHotkeyTexts(hot)).toEqual(["Ctrl+Alt+D"]);
    expect(automationHotkeyTexts({ ...hot, triggersEnabled: false })).toEqual([]);
    expect(automationHotkeyTexts(automation())).toEqual([]);
  });

  describe("what starts it, in the row's words", () => {
    const a = automation({
      triggers: [
        { kind: "hotkey", binding: "Ctrl+Alt+D" },
        { kind: "on-output-match", connectionIds: ["c1"], pattern: "x" },
        { kind: "on-connect", connectionIds: ["c2"] },
        { kind: "on-disconnect", connectionIds: ["c1", "c2", "c3"] },
      ],
    });

    it("names every hotkey and trigger while they are on", () => {
      expect(triggerState(a, context)).toEqual({
        on: true,
        effective: true,
        text:
          "Triggers on · Hotkey Ctrl+Alt+D, matching output in prod, connecting to db, " +
          "disconnecting from prod, db +1",
        triggersLength: 92,
      });
    });

    it("says how much of its one line names the triggers (#6249)", () => {
      const hot = automation({
        triggers: [{ kind: "hotkey", binding: "Ctrl+Alt+Shift+F9" }],
        triggersEnabled: false,
      });
      const off = triggerState(hot, context)!;
      // Shown as every key is shown (#9776), not as stored.
      expect(off.text).toBe("Triggers off · Hotkey Ctrl+Shift+Alt+F9");
      expect(off.text.slice(-off.triggersLength!)).toBe("Hotkey Ctrl+Shift+Alt+F9");
    });

    it("says what does not start it while they are off, and that it still runs", () => {
      const off = triggerState({ ...a, triggersEnabled: false }, context)!;
      expect(off.on).toBe(false);
      expect(off.text).toMatch(
        /^Triggers off · Hotkey Ctrl\+Alt\+D, matching output in prod, .+ and disconnecting/
      );
      // One short line (#6183, files-3): "You can still run it" is the switch's tooltip.
      expect(off.text).not.toMatch(/still run it/);
    });

    describe("what can never start it is not among them", () => {
      const waits = { steps: [{ kind: "wait-for-user" as const }] };
      const output = { kind: "on-output-match" as const, connectionIds: ["c1"], pattern: "x" };

      it("says the others, and why that one will not", () => {
        const some = automation({
          ...waits,
          triggers: [{ kind: "hotkey", binding: "F9" }, output],
        });
        expect(triggerState(some, context)).toEqual({
          on: true,
          effective: true,
          text: "Triggers on · Hotkey F9. On output match will not start it: step 1 waits for you.",
        });
      });

      it("never says that triggers are on when none can start it", () => {
        expect(triggerState(automation({ ...waits, triggers: [output] }), context)).toEqual({
          on: true,
          effective: false,
          text: "No trigger can start it: step 1 waits for you.",
        });
        const gone = automation({ triggers: [{ kind: "on-connect", connectionIds: ["x"] }] });
        expect(triggerState(gone, context)?.text).toBe(
          "No trigger can start it: its connection was deleted."
        );
      });
    });

    describe("of one that cannot run (#6448)", () => {
      const hotkey = automation({ triggers: [{ kind: "hotkey", binding: "F9" }] });

      it("names its triggers once, not why it cannot run again", () => {
        expect(triggerState(hotkey, { ...context, blocked: true })).toEqual({
          on: true,
          effective: false,
          blocked: true,
          text: "Triggers are on but cannot start it · Hotkey F9",
          triggersLength: "Hotkey F9".length,
        });
      });

      it("says off as off", () => {
        const off = automation({ triggers: hotkey.triggers, triggersEnabled: false });
        expect(triggerState(off, { ...context, blocked: true })).toMatchObject({
          on: false,
          effective: false,
          blocked: true,
          text: "Triggers off · Hotkey F9",
        });
      });
    });

    it.each([
      ["without a trigger", []],
      ["with a hotkey without keys", [{ kind: "hotkey" as const, binding: "" }]],
      ["without a connection", [{ kind: "on-connect" as const, connectionIds: [] }]],
    ])("says nothing %s", (_what, triggers) => {
      expect(triggerState(automation({ triggers }), context)).toBeNull();
    });
  });

  it("says when a schedule runs it next", () => {
    const now = new Date(2026, 9, 1, 18, 0);
    const at = (day: number, hour: number) => new Date(2026, 9, day, hour).toISOString();
    const schedule = (over: Partial<ScheduleView>) =>
      ({
        action: { kind: "automation", automationId: "a1" },
        enabled: true,
        nextRunAt: at(2, 2),
        ...over,
      }) as ScheduleView;
    const next = (
      schedules: ScheduleView[],
      paused = false,
      blocked: (s: ScheduleView) => string | null = () => null,
      triggersOff = false
    ) => nextScheduledRun("a1", schedules, paused, blocked, triggersOff, now);
    expect(next([])).toBeNull();
    expect(next([schedule({ enabled: false })])).toBeNull();
    expect(next([schedule({ action: { kind: "automation", automationId: "a2" } })])).toBeNull();
    expect(next([schedule({})])).toBe("Next run tomorrow 02:00");
    expect(next([schedule({}), schedule({ nextRunAt: at(1, 20) })])).toBe(
      "Next run today 20:00 (2 schedules)"
    );
    expect(next([schedule({})], true)).toBe("Schedules paused");
    expect(next([schedule({ nextRunAt: undefined })])).toBe("Schedule on");
    // The triggers' switch is not the schedule's.
    expect(next([schedule({})], false, () => null, true)).toBe(
      "Schedule still on: next run tomorrow 02:00"
    );
    // One that cannot run promises nothing, and does not count.
    const gone = schedule({ nextRunAt: at(1, 19), id: "gone" });
    const blocked = (s: ScheduleView) => (s.id === "gone" ? "its connections were deleted" : null);
    expect(next([gone], false, blocked)).toBe("Schedule blocked · its connections were deleted");
    expect(next([gone, schedule({})], false, blocked)).toBe("Next run tomorrow 02:00");
  });
});

describe("row tooltip", () => {
  it("lists trigger, typed lines, last run and tags, never 'macro' or 'workflow'", () => {
    const a = automation({
      tags: ["ops", "release"],
      steps: [
        {
          kind: "type-keys",
          chunks: [{ data: "git pull\r", delayMs: 0 }],
          timing: "recorded",
          recorded: true,
        },
      ],
    });
    const lines = automationRowTooltip(a, nameOf, {
      lastRun: run({ targetLabels: ["web-1"], targetCount: 1 }),
    });
    expect(lines[0]).toBe("Tags: ops, release");
    expect(lines[1]).toBe("Manual");
    expect(lines[2]).toMatch(/^Types: .*git pull/);
    expect(lines[3]).toMatch(/^Last run: .* on web-1$/);
    expect(lines).toHaveLength(4);
    expect(lines.join(" ")).not.toMatch(/macro|workflow/i);
  });

  it("previews the first step and counts the rest", () => {
    const a = automation({
      steps: [
        { kind: "send-command", command: "make build" },
        { kind: "wait", delayMs: 500 },
        { kind: "wait", delayMs: 500 },
      ],
    });
    expect(automationRowTooltip(a, nameOf)[1]).toBe("Run command: make build (+2 more)");
    expect(automationRowTooltip(automation({ steps: a.steps.slice(0, 1) }), nameOf)[1]).toBe(
      "Run command: make build"
    );
  });

  it("counts the terminals of a multi-terminal run and copes with none recorded", () => {
    const many = automationRowTooltip(automation(), nameOf, {
      lastRun: run({ targetLabels: ["a", "b"], targetCount: 2 }),
    });
    expect(many[1]).toMatch(/on 2 terminals$/);
    const none = automationRowTooltip(automation(), nameOf, { lastRun: run() });
    expect(none[1]).toMatch(/^Last run: /);
    expect(none[1]).not.toContain("terminal");
  });

  it("previews a few typed lines on one line (#8199)", () => {
    const a = automation({
      steps: [
        {
          kind: "type-keys",
          chunks: ["one\r", "two\r", "three\r", "four\r"].map((data) => ({ data, delayMs: 0 })),
          timing: "recorded",
          recorded: true,
        },
      ],
    });
    const [, types] = automationRowTooltip(a, nameOf);
    expect(types).toMatch(/^Types: one · two · three …$/);
  });

  it("says its state once, first, with its description and tags on one line (#8199)", () => {
    const a = automation({ description: "Deploys", tags: ["ops"] });
    expect(
      automationRowTooltip(a, nameOf, {
        state: "Triggers off · On connect to prod. They do not start it.",
        triggers: "Triggers off · On connect to prod",
        progress: null,
      })
    ).toEqual(["Triggers off · On connect to prod. They do not start it.", "Deploys · Tags: ops"]);
  });

  it("says nothing about a nested automation it cannot name", () => {
    const a = automation({ steps: [{ kind: "run-automation", automationId: "a2" }] });
    expect(automationRowTooltip(a, nameOf)).toEqual(["Manual"]);
  });
});

describe("summarizeRuns", () => {
  const at = (minute: number) => `2026-11-24T10:${String(minute).padStart(2, "0")}:00Z`;

  it("picks the newest run whatever the order", () => {
    const runs = [run({ id: "old", endedAt: at(1) }), run({ id: "new", endedAt: at(5) })];
    expect(summarizeRuns(runs).get("a1")?.last.id).toBe("new");
    expect(summarizeRuns([...runs].reverse()).get("a1")?.last.id).toBe("new");
  });

  it.each(["scheduled", "on-connect", "on-disconnect", "on-output-match"] as const)(
    "marks a failed %s run until something completes after it",
    (origin) => {
      const failed = run({ id: "f", origin, status: "failed", endedAt: at(2) });
      expect(summarizeRuns([failed]).get("a1")?.failed).toBe(true);
      const ok = run({ id: "ok", endedAt: at(3) });
      expect(summarizeRuns([ok, failed]).get("a1")?.failed).toBe(false);
      const earlier = run({ id: "before", endedAt: at(1) });
      expect(summarizeRuns([failed, earlier]).get("a1")?.failed).toBe(true);
    }
  );

  it("keeps the mark when a later run by hand also failed or was canceled", () => {
    const failed = run({ id: "f", origin: "scheduled", status: "failed", endedAt: at(2) });
    for (const status of ["failed", "cancelled"] as const) {
      const later = run({ id: "l", status, endedAt: at(4) });
      expect(summarizeRuns([later, failed]).get("a1")?.failed).toBe(true);
    }
  });

  it("marks a failed run the user started too, until one completes", () => {
    for (const origin of ["manual", "palette", "hotkey", "run-by-automation"] as const) {
      const failed = run({ origin, status: "failed", endedAt: at(2) });
      expect(summarizeRuns([failed]).get("a1")?.failed).toBe(true);
      const ok = run({ id: "ok", endedAt: at(3) });
      expect(summarizeRuns([ok, failed]).get("a1")?.failed).toBe(false);
    }
  });

  it("keeps automations apart", () => {
    const map = summarizeRuns([run(), run({ id: "r2", automationId: "a2" })]);
    expect([...map.keys()].sort()).toEqual(["a1", "a2"]);
  });
});
