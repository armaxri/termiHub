import { describe, expect, it } from "vitest";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import { blockedReasonParts, missingCalleeStep, runBlockedReason } from "./runBlocked";

const automation = (id: string, steps: AutomationStep[]): Automation => ({
  id,
  name: `Automation ${id}`,
  tags: [],
  steps,
  triggers: [],
  createdAt: "",
  updatedAt: "",
});
const program: AutomationStep = { kind: "run-local-process", program: "make", args: [] };
const future = { kind: "future-step" } as unknown as AutomationStep;
const calls = (automationId: string): AutomationStep => ({ kind: "run-automation", automationId });

describe("runBlockedReason (A-016)", () => {
  const reason = (steps: AutomationStep[], experimental = true, others: Automation[] = []) =>
    runBlockedReason(
      automation("a", steps),
      (id) => others.find((other) => other.id === id),
      experimental
    );

  it("is null for what can run", () => {
    expect(reason([{ kind: "wait", delayMs: 1 }])).toBeNull();
    expect(reason([{ kind: "wait", delayMs: 1 }], false)).toBeNull();
    expect(reason([program])).toBeNull();
    expect(reason([calls("gone")])).toBeNull();
  });

  it("says which switch a local program needs, also through a call", () => {
    expect(reason([program], false)).toContain("Allow experimental features");
    expect(reason([calls("b")], false, [automation("b", [program])])).toContain(
      "Allow experimental features"
    );
  });

  it("names the step of a newer version, also through a call, before anything else", () => {
    expect(reason([program, future], false)).toMatch(/^Step 2 \(future-step\)/);
    expect(reason([calls("b")], true, [automation("b", [future])])).toContain("“Automation b”");
  });
});

describe("blockedReasonParts (#6492)", () => {
  const securityOff = runBlockedReason(automation("a", [program]), () => undefined, {
    experimental: true,
    localPrograms: false,
  })!;

  it("ends the local-programs reason with a full stop, then its action", () => {
    expect(securityOff).toBe(
      "It starts a program on this computer, and Settings ▸ Local programs ▸ Allow automations " +
        "to run local programs is off. Turn it on."
    );
  });

  it("splits off the action, keeping the reason's own full stop", () => {
    expect(blockedReasonParts(securityOff)).toEqual({
      text:
        "It starts a program on this computer, and Settings ▸ Local programs ▸ Allow automations " +
        "to run local programs is off.",
      action: "Turn it on.",
    });
  });

  it("leaves any other reason whole, without an action", () => {
    const other = runBlockedReason(automation("a", [program]), () => undefined, false)!;
    expect(blockedReasonParts(other)).toEqual({ text: other, action: null });
  });
});

describe("missingCalleeStep (files-2)", () => {
  const step = (steps: AutomationStep[], others: Automation[] = []) =>
    missingCalleeStep(automation("a", steps), (id) => others.find((other) => other.id === id));

  it("is the step that runs an automation the library does not hold, or chooses none", () => {
    const wait: AutomationStep = { kind: "wait", delayMs: 1 };
    expect(step([wait, calls("gone")])).toBe(2);
    expect(step([calls("")])).toBe(1);
    expect(
      step([wait, { kind: "loop", loop: { kind: "count", count: 2 }, body: [calls("gone")] }])
    ).toBe(2);
  });

  it("is null when every called automation is there", () => {
    expect(step([calls("b")], [automation("b", [])])).toBeNull();
    expect(step([{ kind: "wait", delayMs: 1 }])).toBeNull();
  });
});
