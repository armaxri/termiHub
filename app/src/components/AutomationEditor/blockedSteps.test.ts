/** Tests for the editor footer's "Blocked" summary (#6925, #9092). */
import { describe, expect, it } from "vitest";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import { toStepDraft } from "./automationDraft";
import type { LocalProcessSwitches } from "@/utils/localProcessGate";
import { runBlockedReason } from "@/utils/runBlocked";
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

const blocked = (
  steps: AutomationStep[],
  library: Automation[] = [],
  switches: boolean | LocalProcessSwitches = true
) => blockedSummary(steps.map(toStepDraft), (id) => library.find((a) => a.id === id), switches);
const summary = (steps: AutomationStep[], library: Automation[] = []) =>
  blocked(steps, library)?.text ?? null;
const local: AutomationStep = { kind: "run-local-process", program: "make", args: [] };

describe("blockedSummary: a deleted automation (#6925)", () => {
  it("says the run cannot start when the step would stop it", () => {
    expect(summary([wait, calls("gone")])).toBe(
      "Blocked · Step 2 runs an automation that was deleted, so the run would stop there. Choose another one in the step."
    );
  });

  it("names the automation that holds it when it is one the draft runs", () => {
    expect(summary([calls("b")], [automation("b", [calls("gone")])])).toBe(
      "Blocked · Step 1 runs “Automation b”, which runs an automation that was deleted, so the run would stop there. Choose another one in that step."
    );
  });

  it("stays quiet when the step is tolerated or every automation is there", () => {
    expect(summary([wait, calls("gone", true)])).toBeNull();
    expect(summary([calls("b")], [automation("b", [wait])])).toBeNull();
  });
});

describe("blockedSummary: names the switch that is off (#9092)", () => {
  it("experimental features off: names them and opens General", () => {
    const result = blocked([wait, local], [], { experimental: false, localPrograms: true });
    expect(result).toEqual({
      text: "Blocked · It starts a program on this computer, which is experimental. Turn on Settings ▸ General ▸ Allow experimental features.",
      settings: "general",
    });
    expect(result?.text).not.toContain("Local programs");
  });

  it("experimental off and local programs off: experimental first, as the step says", () => {
    expect(blocked([local], [], { experimental: false, localPrograms: false })?.settings).toBe(
      "general"
    );
  });

  it("experimental on, local programs off: names Local programs and opens it", () => {
    expect(blocked([local], [], { experimental: true, localPrograms: false })).toEqual({
      text: "Blocked · It starts a program on this computer, and Settings ▸ Local programs ▸ Allow automations to run local programs is off.",
      settings: "local-programs",
    });
  });

  it("a local program in an automation it runs counts too", () => {
    expect(blocked([calls("b")], [automation("b", [local])], false)?.settings).toBe("general");
  });

  it("a step of an unknown kind: the shared words, no switch to open", () => {
    const steps = [{ kind: "take-snapshot" } as unknown as AutomationStep];
    expect(blocked(steps)).toEqual({
      text: "Blocked · Step 1 (take-snapshot) is from a newer termiHub. Update termiHub or delete the step.",
      settings: null,
    });
  });

  it("a deleted automation: no switch to open", () => {
    expect(blocked([calls("gone")])?.settings).toBeNull();
  });

  it("says what the row, the picker and the palette say", () => {
    const steps = [wait, local];
    const probe = automation("", steps);
    for (const switches of [false, { experimental: true, localPrograms: false }]) {
      const reason = runBlockedReason({ ...probe, name: "" }, () => undefined, switches)!;
      expect(reason.startsWith(blocked(steps, [], switches)!.text.replace("Blocked · ", ""))).toBe(
        true
      );
    }
  });

  it("stays quiet when both switches are on", () => {
    expect(blocked([local], [], { experimental: true, localPrograms: true })).toBeNull();
  });
});
