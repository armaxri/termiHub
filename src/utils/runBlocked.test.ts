import { describe, expect, it } from "vitest";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import {
  blockedByMissingCallee,
  blockedReasonParts,
  missingCalleeNotice,
  missingCalleeNoticeShort,
  missingCalleeNoticeText,
  missingCalleeStep,
  runBlockedReason,
  runBlockedShort,
} from "./runBlocked";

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
    // A deleted automation the run tolerates does not keep it from running (#6925).
    expect(reason([{ ...calls("gone"), continueOnError: true }])).toBeNull();
  });

  it("refuses a deleted automation the run would stop at (#6925)", () => {
    expect(reason([{ kind: "wait", delayMs: 1 }, calls("gone")])).toBe(
      "Step 2 runs an automation that was deleted, so the run would stop there. " +
        "Choose another one in the step."
    );
    expect(reason([calls("b")], true, [automation("b", [calls("gone")])])).toContain(
      "Step 1 runs “Automation b”, which runs an automation that was deleted"
    );
    // A newer step still wins: updating termiHub is the first thing to do.
    expect(reason([future, calls("gone")])).toMatch(/^Step 1 \(future-step\)/);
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

describe("runBlockedShort and blockedByMissingCallee (#6925)", () => {
  const resolve = (others: Automation[]) => (id: string) => others.find((o) => o.id === id);

  it("says a deleted automation in a few words", () => {
    expect(runBlockedShort(automation("a", [calls("gone")]), resolve([]), true)).toBe(
      "runs a deleted automation"
    );
    expect(
      runBlockedShort(
        automation("a", [{ ...calls("gone"), continueOnError: true }]),
        resolve([]),
        true
      )
    ).toBeNull();
  });

  it("lets the row's missing-step line stand in only for the step it names", () => {
    expect(blockedByMissingCallee(automation("a", [calls("gone")]), resolve([]))).toBe(true);
    // Step 1 is tolerated, step 2 stops: the row names step 1, so the reason stays.
    const mixed = automation("a", [{ ...calls("gone"), continueOnError: true }, calls("gone")]);
    expect(blockedByMissingCallee(mixed, resolve([]))).toBe(false);
    // Through a call: the row does not name it, so the reason stays.
    const b = automation("b", [calls("gone")]);
    expect(blockedByMissingCallee(automation("a", [calls("b")]), resolve([b]))).toBe(false);
    expect(blockedByMissingCallee(automation("a", [future, calls("gone")]), resolve([]))).toBe(
      false
    );
  });
});

describe("missingCalleeNotice (#6937)", () => {
  const notice = (steps: AutomationStep[], others: Automation[] = []) =>
    missingCalleeNotice(automation("a", steps), (id) => others.find((other) => other.id === id));
  const wait: AutomationStep = { kind: "wait", delayMs: 1 };

  it("says a tolerated deleted automation will be skipped", () => {
    const found = notice([wait, { ...calls("gone"), continueOnError: true }]);
    expect(found).toEqual({ step: 2, skipped: true });
    expect(missingCalleeNoticeText(found!)).toBe(
      "Step 2 runs a deleted automation and will be skipped. The other steps run."
    );
    expect(missingCalleeNoticeShort(found!)).toBe("step 2 will be skipped");
  });

  it("counts continue on error on a step around it", () => {
    const branch: AutomationStep = {
      kind: "conditional",
      condition: { left: "a", op: "eq", right: "b" },
      then: [calls("gone")],
      continueOnError: true,
    };
    expect(notice([branch])).toEqual({ step: 1, skipped: true });
  });

  it("says a deleted automation in a branch may stop the run", () => {
    const branch: AutomationStep = {
      kind: "conditional",
      condition: { left: "a", op: "eq", right: "b" },
      then: [wait],
      else: [calls("gone")],
    };
    const found = notice([branch]);
    expect(found).toEqual({ step: 1, skipped: false });
    expect(missingCalleeNoticeText(found!)).toBe(
      "Step 1 runs a deleted automation. The run stops there if it reaches that step."
    );
    expect(missingCalleeNoticeShort(found!)).toBe("step 1 may stop the run");
  });

  it("is null when nothing is missing or the run is refused for it", () => {
    expect(notice([wait, calls("b")], [automation("b", [wait])])).toBeNull();
    // Refused before step 1 (#6925): the reason says so, not a notice.
    expect(notice([calls("gone")])).toBeNull();
    expect(notice([{ ...calls("gone"), continueOnError: true }, calls("gone")])).toBeNull();
    expect(notice([future, { ...calls("gone"), continueOnError: true }])).toBeNull();
  });
});
