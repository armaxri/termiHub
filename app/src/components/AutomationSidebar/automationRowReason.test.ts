import { describe, expect, it } from "vitest";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { automationRowReason, type AutomationRowReasonInput } from "./automationRowReason";

const automation: Automation = {
  id: "a1",
  name: "Deploy",
  tags: [],
  triggers: [],
  createdAt: "",
  updatedAt: "2026-11-24T09:00:00Z",
  steps: [
    { kind: "send-command", command: "make deploy" },
    { kind: "wait-for-output", pattern: "done", isRegex: false, timeoutMs: 5000 },
  ] as Automation["steps"],
};

function run(over: Partial<AutomationRun>): AutomationRun {
  return {
    id: "r1",
    automationId: "a1",
    automationName: "Deploy",
    startedAt: "2026-11-24T10:00:00Z",
    endedAt: "2026-11-24T10:00:05Z",
    status: "failed",
    stepsCompleted: 1,
    total: 2,
    origin: "scheduled",
    ...over,
  };
}

const input = (over: Partial<AutomationRowReasonInput>): AutomationRowReasonInput => ({
  automation,
  running: false,
  blocked: null,
  blockingSetting: null,
  attention: "",
  calleeStep: null,
  ...over,
});

const LOCAL_OFF =
  "It starts a program on this computer, and Settings ▸ Local programs ▸ Allow automations to run local programs is off. Turn it on.";

describe("automationRowReason (#9304)", () => {
  it("says nothing for a healthy row, and nothing while it runs", () => {
    expect(automationRowReason(input({}))).toBeNull();
    expect(
      automationRowReason(input({ running: true, blocked: LOCAL_OFF, failedRun: run({}) }))
    ).toBeNull();
  });

  it("a row a switch blocks: why, without the inline action, and Open settings", () => {
    const reason = automationRowReason(
      input({ blocked: LOCAL_OFF, blockingSetting: "local-programs" })
    );
    expect(reason).toMatchObject({
      kind: "blocked",
      tone: "warning",
      steps: [{ id: "openSettings", label: "Open settings" }],
    });
    expect(reason!.text).toContain("Allow automations to run local programs is off.");
    expect(reason!.text).not.toContain("Turn it on");
  });

  it("a row a step blocks (a deleted automation) is fixed in its editor", () => {
    const reason = automationRowReason(
      input({ blocked: "Step 2 runs an automation that was deleted.", blockingSetting: null })
    );
    expect(reason).toMatchObject({
      kind: "blocked",
      text: "Step 2 runs an automation that was deleted.",
      steps: [{ id: "edit", label: "Edit" }],
    });
  });

  it("blocked wins over a failed last run: running again cannot help yet", () => {
    const reason = automationRowReason(
      input({ blocked: LOCAL_OFF, blockingSetting: "local-programs", failedRun: run({}) })
    );
    expect(reason?.kind).toBe("blocked");
  });

  it("a failed run that running again can fix: Run again… then History", () => {
    const reason = automationRowReason(
      input({ failedRun: run({ failure: { kind: "disconnected" } }) })
    );
    expect(reason).toMatchObject({ kind: "failed", tone: "error" });
    expect(reason!.text).toMatch(/^Last run failed\. /);
    expect(reason!.steps.map((s) => s.label)).toEqual(["Run again…", "History"]);
  });

  it("a timeout the step can fix too: Run again…, Edit step N, History, as the toast", () => {
    const reason = automationRowReason(
      input({
        failedRun: run({
          failedStepIndex: 1,
          failure: { kind: "outputTimeout", pattern: "done", isRegex: false, timeoutMs: 5000 },
        }),
      })
    );
    expect(reason!.steps.map((s) => s.label)).toEqual(["Run again…", "Edit step 2", "History"]);
    expect(reason!.editStep?.path).toBe("1");
  });

  it("a failed run nothing but a change fixes leads with its editor at the step", () => {
    const reason = automationRowReason(
      input({
        failedRun: run({
          failedStepIndex: 1,
          failure: { kind: "invalidPattern", pattern: "(" },
        }),
      })
    );
    expect(reason!.steps.map((s) => s.id)).toEqual(["edit", "history"]);
    expect(reason!.steps[0].label).toBe("Edit step 2");
  });

  it("a failed run with neither failure nor text says so plainly", () => {
    const reason = automationRowReason(input({ failedRun: run({}) }));
    expect(reason!.text).toBe("Last run failed.");
    expect(reason!.steps.map((s) => s.id)).toEqual(["edit", "history"]);
  });

  it("imported in part or a deleted callee: what needs a look, and Edit", () => {
    expect(
      automationRowReason(input({ attention: "Imported in part: left out triggers." }))
    ).toMatchObject({
      kind: "attention",
      tone: "warning",
      steps: [{ id: "edit", label: "Edit" }],
    });
    const callee = automationRowReason(
      input({
        attention: "Step 2 runs an automation that is not in your library.",
        calleeStep: 2,
      })
    );
    expect(callee!.steps).toEqual([{ id: "edit", label: "Edit step 2" }]);
    expect(callee!.editStep).toEqual({ path: "1" });
  });
});
