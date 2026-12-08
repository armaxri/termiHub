/** Tests for the editor footer's "Cannot run" summary (A-032, #6925). */
import { describe, expect, it } from "vitest";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import { toStepDraft } from "./automationDraft";
import { blockedSummary } from "./blockedSteps";

const automation = (id: string, steps: AutomationStep[]): Automation => ({
  id,
  name: `Automation ${id}`,
  tags: [],
  steps,
  triggers: [],
  createdAt: "",
  updatedAt: "",
});
const wait: AutomationStep = { kind: "wait", delayMs: 1 };
const calls = (automationId: string, continueOnError?: boolean): AutomationStep =>
  continueOnError
    ? { kind: "run-automation", automationId, continueOnError }
    : { kind: "run-automation", automationId };

const summary = (steps: AutomationStep[], library: Automation[] = []) =>
  blockedSummary(steps.map(toStepDraft), (id) => library.find((a) => a.id === id), true);

describe("blockedSummary: a deleted automation (#6925)", () => {
  it("says the run cannot start when the step would stop it", () => {
    expect(summary([wait, calls("gone")])).toBe(
      "Cannot run: step 2 runs an automation that was deleted."
    );
  });

  it("names the automation that holds it when it is one the draft runs", () => {
    expect(summary([calls("b")], [automation("b", [calls("gone")])])).toBe(
      "Cannot run: step 1 runs “Automation b”, which runs an automation that was deleted."
    );
  });

  it("stays quiet when the step is tolerated or every automation is there", () => {
    expect(summary([wait, calls("gone", true)])).toBeNull();
    expect(summary([calls("b")], [automation("b", [wait])])).toBeNull();
  });
});
