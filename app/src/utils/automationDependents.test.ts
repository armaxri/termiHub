import { describe, expect, it } from "vitest";

import type { AutomationTrigger } from "@/types/generated/AutomationTrigger";
import type { ScheduleTargets } from "@/types/schedule";

import {
  automationDependentsSentence,
  connectAutomationsLine,
  connectAutomations,
  findAutomationDependents,
  hasAutomationDependents,
} from "./automationDependents";

function automation(
  id: string,
  triggers: AutomationTrigger[],
  triggersEnabled?: boolean
): { id: string; name: string; triggers: AutomationTrigger[]; triggersEnabled?: boolean } {
  return { id, name: `Auto ${id}`, triggers, triggersEnabled };
}

function schedule(id: string, targets: ScheduleTargets) {
  return { id, name: `Sched ${id}`, targets };
}

describe("findAutomationDependents (#7159)", () => {
  const automations = [
    automation("connect", [{ kind: "on-connect", connectionIds: ["a"] }]),
    automation("drop", [{ kind: "on-disconnect", connectionIds: ["b", "a"] }]),
    automation("match", [{ kind: "on-output-match", connectionIds: ["a"], pattern: "x" }]),
    automation("hotkey", [{ kind: "hotkey", binding: "Ctrl+H" }]),
    automation("other", [{ kind: "on-connect", connectionIds: ["c"] }]),
  ];
  const schedules = [
    schedule("on-a", { kind: "connections", connectionIds: ["x", "a"] }),
    schedule("on-c", { kind: "connections", connectionIds: ["c"] }),
    schedule("group", { kind: "broadcast-group", groupId: "a" }),
  ];

  it("finds every trigger kind that names the connection, and the schedules on it", () => {
    const found = findAutomationDependents(automations, schedules, ["a"]);
    expect(found.automations.map((a) => a.id)).toEqual(["connect", "drop", "match"]);
    expect(found.schedules).toEqual([{ id: "on-a", name: "Sched on-a" }]);
    expect(hasAutomationDependents(found)).toBe(true);
  });

  it("covers any of several connections", () => {
    const found = findAutomationDependents(automations, schedules, ["b", "c"]);
    expect(found.automations.map((a) => a.id)).toEqual(["drop", "other"]);
    expect(found.schedules.map((s) => s.id)).toEqual(["on-c"]);
  });

  it("finds nothing for an unreferenced connection", () => {
    const found = findAutomationDependents(automations, schedules, ["zzz"]);
    expect(found).toEqual({ automations: [], schedules: [] });
    expect(hasAutomationDependents(found)).toBe(false);
  });
});

describe("automationDependentsSentence (#7159)", () => {
  const one = { id: "1", name: "Nightly cleanup" };
  const two = { id: "2", name: "Deploy" };
  const sched = { id: "s", name: "Copy to the archive" };

  it("names one automation and one schedule", () => {
    expect(automationDependentsSentence({ automations: [one], schedules: [sched] }, false)).toBe(
      "The automation “Nightly cleanup” and the schedule “Copy to the archive” run on it, and will stop doing so."
    );
  });

  it("uses the singular verb for one dependent", () => {
    expect(automationDependentsSentence({ automations: [], schedules: [sched] }, false)).toBe(
      "The schedule “Copy to the archive” runs on it, and will stop doing so."
    );
  });

  it("names several automations and says them for a bulk delete", () => {
    expect(automationDependentsSentence({ automations: [one, two], schedules: [] }, true)).toBe(
      "The automations “Nightly cleanup”, “Deploy” run on them, and will stop doing so."
    );
  });

  it("cuts a long list with +N more", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ id: `${i}`, name: `A${i}` }));
    expect(automationDependentsSentence({ automations: many, schedules: [] }, false)).toContain(
      "“A4” +2 more run on it"
    );
  });

  it("is empty when nothing runs", () => {
    expect(automationDependentsSentence({ automations: [], schedules: [] }, false)).toBe("");
  });
});

describe("connectAutomations / connectAutomationsLine (#7159)", () => {
  const automations = [
    automation("connect", [{ kind: "on-connect", connectionIds: ["a"] }]),
    automation("disarmed", [{ kind: "on-connect", connectionIds: ["a"] }], false),
    automation("drop", [{ kind: "on-disconnect", connectionIds: ["a"] }]),
    automation("armed", [{ kind: "on-connect", connectionIds: ["a", "b"] }], true),
  ];

  it("lists only armed On connect automations on the connection", () => {
    expect(connectAutomations(automations, "a").map((a) => a.id)).toEqual(["connect", "armed"]);
  });

  it("words the tooltip line", () => {
    expect(connectAutomationsLine(automations, "a")).toBe(
      "When it connects: runs “Auto connect”, “Auto armed”"
    );
    expect(connectAutomationsLine(automations, "b")).toBe("When it connects: runs “Auto armed”");
    expect(connectAutomationsLine(automations, "none")).toBeNull();
  });
});
