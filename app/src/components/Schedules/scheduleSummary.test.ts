import { describe, expect, it } from "vitest";
import type { ScheduleInput } from "@/types/schedule";
import {
  needsNewConfirmation,
  scheduleStillNeeded,
  scheduleSummary,
  STILL_NEEDED_KEY,
  type ScheduleSummaryInput,
} from "./scheduleSummary";
import { stillNeededLine } from "@/components/ui/stillNeeded";
import { freezeDate } from "@/test/frozenDate";

freezeDate();

const tomorrow = new Date();
tomorrow.setDate(tomorrow.getDate() + 1);
tomorrow.setHours(2, 0, 0, 0);

const summary = (over: Partial<ScheduleSummaryInput> = {}) =>
  scheduleSummary({
    next: tomorrow.toISOString(),
    rule: { kind: "daily", time: "02:00" },
    targets: { label: "Build Box", hosts: ["Build Box"], gone: null },
    cannotRun: false,
    incomplete: false,
    ifClosed: "connect",
    isOn: true,
    switchesOff: false,
    paused: false,
    ...over,
  });

describe("scheduleSummary: what will happen, before saving", () => {
  it("names the next run and where", () => {
    expect(summary()).toEqual(["On. Next run: tomorrow 02:00 on Build Box."]);
  });

  it("promises no run of one that is off, only what happens when it is switched on", () => {
    expect(summary({ isOn: false })).toEqual([
      "When switched on: next run tomorrow 02:00 on Build Box.",
    ]);
    expect(summary({ isOn: false, next: null })).toEqual([
      "Off until you switch it on in the list.",
    ]);
  });

  it("says nothing about a run while it cannot be saved: the still-needed line says why", () => {
    expect(summary({ isOn: false, incomplete: true })).toEqual([]);
    expect(summary({ incomplete: true, cannotRun: true })).toEqual([
      "Blocked · it does not run on a schedule.",
    ]);
  });

  it("an interval counts from the moment it is switched on", () => {
    const rule = { kind: "interval" as const, everyMinutes: 15 };
    expect(summary({ rule, isOn: false })[0]).toBe(
      "Next run: 15 minutes after you switch it on, on Build Box."
    );
    expect(summary({ rule: { ...rule, everyMinutes: 1 }, isOn: false })[0]).toContain(
      "1 minute after"
    );
    expect(summary({ rule })[0]).toBe("On. Next run: tomorrow 02:00 on Build Box.");
  });

  it("says what keeps it from running", () => {
    expect(summary({ targets: { label: "x", hosts: ["x"], gone: "it is gone" } })[0]).toBe(
      "Blocked · it is gone. Choose a connection, or remove the schedule."
    );
    expect(summary({ cannotRun: true })).toEqual(["Blocked · it does not run on a schedule."]);
    expect(summary({ paused: true })).toContain("All schedules are paused.");
  });

  it("says that a closed connection is skipped", () => {
    expect(summary({ ifClosed: "skip" })).toContain("Skipped where the connection is closed.");
    expect(summary({ ifClosed: "" })).toEqual(summary());
  });

  it("says that saving switches it off", () => {
    expect(summary({ switchesOff: true })[1]).toMatch(/^Saving switches it off/);
  });

  it("promises no time while none is known", () => {
    expect(summary({ next: null })).toEqual([]);
  });
});

describe("needsNewConfirmation mirrors the backend", () => {
  const stored: ScheduleInput = {
    id: "s1",
    name: "Nightly",
    action: { kind: "automation", automationId: "a" },
    targets: { kind: "connections", connectionIds: ["c1"] },
    rule: { kind: "daily", time: "02:00" },
    missedRuns: "skip",
  };
  const changed = (over: Partial<ScheduleInput>) =>
    needsNewConfirmation(stored, { ...stored, ...over });

  it("for another automation, other targets, or newly connecting", () => {
    expect(changed({ action: { kind: "automation", automationId: "b" } })).toBe(true);
    expect(changed({ targets: { kind: "connections", connectionIds: ["c1", "c2"] } })).toBe(true);
    expect(changed({ targets: { kind: "broadcast-group", groupId: "g" } })).toBe(true);
    expect(changed({ connectIfNeeded: true })).toBe(true);
  });

  it("not for a name, a time, or no longer connecting", () => {
    expect(changed({ name: "x", rule: { kind: "daily", time: "03:00" } })).toBe(false);
    expect(changed({ targets: { kind: "connections", connectionIds: ["c1", "c1", " "] } })).toBe(
      false
    );
    const connects = { ...stored, connectIfNeeded: true };
    expect(needsNewConfirmation(connects, stored)).toBe(false);
  });
});

describe("scheduleStillNeeded: the shared still-needed line (#8085)", () => {
  const none = { errors: {}, pickRefused: false, targetsRefused: false };

  it("needs nothing of a complete schedule", () => {
    expect(scheduleStillNeeded(none)).toEqual([]);
  });

  it("names each missing field in form order, keyed by where its link goes", () => {
    const fields = scheduleStillNeeded({
      ...none,
      errors: {
        description: "Too long",
        days: "Pick a day",
        time: "Enter a time",
        ifClosed: "Choose",
        connectionIds: "Pick one",
        automationId: "Pick one",
        name: "Required",
      },
    });
    expect(fields.map((f) => f.key)).toEqual([
      "name",
      "automationId",
      "connectionIds",
      "ifClosed",
      STILL_NEEDED_KEY.when,
      "days",
      "description",
    ]);
    expect(stillNeededLine(fields)).toBe(
      "Still needed: a name, an automation, a connection, what happens if a connection is " +
        "closed, when it runs, a day, a shorter description"
    );
  });

  it("names a refused automation and deleted connections beside their fields", () => {
    const fields = scheduleStillNeeded({
      errors: { name: "Required", groupId: "Pick one" },
      pickRefused: true,
      targetsRefused: true,
    });
    expect(fields.map((f) => f.key)).toEqual([
      "name",
      STILL_NEEDED_KEY.pick,
      STILL_NEEDED_KEY.targets,
      "groupId",
    ]);
    expect(stillNeededLine(fields)).toBe(
      "Still needed: a name, an automation that may run here, a connection that still exists, " +
        "a broadcast group"
    );
  });

  it("names when it runs once, for the minutes or the time", () => {
    const keys = (errors: object) =>
      scheduleStillNeeded({ ...none, errors }).map((field) => field.key);
    expect(keys({ everyMinutes: "Too many" })).toEqual([STILL_NEEDED_KEY.when]);
    expect(keys({ everyMinutes: "x", time: "y" })).toEqual([STILL_NEEDED_KEY.when]);
  });
});
