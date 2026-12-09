/**
 * A failed run's toast (#7158): the reason in product words, the next step
 * History shows too, and **Run again…** when a retry can help, **Edit** when
 * the automation itself is wrong. History is the second button either way.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toast: {
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    failure: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("@/components/ui", () => ({ toast: mocks.toast }));

import { toastRunOutcome } from "./workflowRunOnTarget";
import { resetWorkflowRunToasts } from "./workflowRunToasts";
import type { RunFailure } from "@/services/runFailure";
import type { WorkflowRunResult } from "@/services/workflowRunner";
import type { AutomationStep } from "@/types/generated/AutomationStep";

const STEPS: AutomationStep[] = [
  { kind: "send-command", command: "make deploy" },
  { kind: "wait-for-output", pattern: "deployed", timeoutMs: 60_000 },
];
const AUTOMATION = { id: "verify", steps: STEPS };

function failAt(failure: RunFailure | undefined, error = "raw runner text"): WorkflowRunResult {
  return {
    status: "failed",
    stepsCompleted: 1,
    failedStepIndex: 1,
    error,
    ...(failure ? { failure } : {}),
  };
}

/** The one toast.failure call's argument. */
function shown() {
  expect(mocks.toast.failure).toHaveBeenCalledTimes(1);
  return mocks.toast.failure.mock.calls[0][0];
}

describe("a failed run's toast (#7158)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWorkflowRunToasts();
  });

  it("says why in product words, the next step, and offers Run again… after a timeout", () => {
    const failure: RunFailure = {
      kind: "outputTimeout",
      pattern: "deployed",
      isRegex: false,
      timeoutMs: 60_000,
    };
    toastRunOutcome("Deploy and verify", failAt(failure), 2, "t1", AUTOMATION);
    const toast = shown();
    expect(toast.title).toBe(
      "“Deploy and verify” failed at step 2 (Wait for output: deployed · 60 s)"
    );
    expect(toast.reason).toBe("Step 1 was run. Waited 60 s for “deployed”, but it never appeared.");
    expect(toast.next).toMatch(/If it was only slow, run it again/);
    expect(toast.action.testId).toBe("automation-failed-again");
    expect(toast.action.label).toBe("Run again…");
    expect(toast.cancel.testId).toBe("automation-failed-history");
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it.each<[RunFailure, string]>([
    [{ kind: "disconnected" }, "automation-failed-again"],
    [{ kind: "programExit", program: "make", exitCode: 1 }, "automation-failed-again"],
    [{ kind: "programRefused", program: "rm" }, "automation-failed-again"],
    [{ kind: "waitTimedOut", minutes: 5 }, "automation-failed-again"],
    [{ kind: "missingAutomation" }, "automation-failed-edit"],
    [{ kind: "scriptUnconfirmed", path: "/a.sh" }, "automation-failed-edit"],
    [{ kind: "invalidPattern", pattern: "(" }, "automation-failed-edit"],
    [{ kind: "unknownStep", stepKind: "teleport" }, "automation-failed-edit"],
    [
      {
        kind: "nested",
        automation: "Build",
        step: 1,
        inner: { kind: "disconnected" },
      },
      "automation-failed-again",
    ],
  ])("offers the right way on for %o", (failure, testId) => {
    toastRunOutcome("Deploy", failAt(failure), 2, "t1", AUTOMATION);
    const toast = shown();
    expect(toast.action.testId).toBe(testId);
    expect(toast.cancel.testId).toBe("automation-failed-history");
  });

  it("shows a run without a kind by its text, with Edit", () => {
    toastRunOutcome("Deploy", failAt(undefined, "something broke"), 2, "t1", AUTOMATION);
    const toast = shown();
    expect(toast.reason).toBe("Step 1 was run. Something broke");
    expect(toast.next).toBeUndefined();
    expect(toast.action.testId).toBe("automation-failed-edit");
  });

  it("words a tolerated failure the same way", () => {
    toastRunOutcome(
      "Deploy",
      {
        status: "completed",
        stepsCompleted: 2,
        continuedFailures: [
          {
            stepIndex: 1,
            error: "raw",
            failure: { kind: "outputTimeout", pattern: "ok", isRegex: false, timeoutMs: 2000 },
            attempts: 1,
          },
        ],
      },
      2,
      "t1",
      AUTOMATION
    );
    expect(mocks.toast.info.mock.calls[0][1].description).toBe(
      "Step 2: Waited 2 s for “ok”, but it never appeared."
    );
  });
});
