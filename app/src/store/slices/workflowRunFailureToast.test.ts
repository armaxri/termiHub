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
import { toastFanoutSummary } from "./workflowFanout";
import { t } from "@/i18n/catalog";
import {
  EDIT_AUTOMATION_EVENT,
  RUN_AUTOMATION_AGAIN_EVENT,
  SHOW_AUTOMATION_RUNS_EVENT,
} from "./automationRunActions";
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
    // Changing the step can fix it too: its editor, at that step, instead of History (#8295).
    expect(toast.cancel.testId).toBe("automation-failed-edit-step");
    expect(toast.cancel.label).toBe("Edit step 2");
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it("opens the editor at the failed step, with why as its note (#8295)", () => {
    const failure: RunFailure = {
      kind: "outputTimeout",
      pattern: "deployed",
      isRegex: false,
      timeoutMs: 60_000,
    };
    toastRunOutcome("Deploy and verify", failAt(failure), 2, "t1", AUTOMATION);
    const seen: unknown[] = [];
    const listen = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(EDIT_AUTOMATION_EVENT, listen);
    shown().cancel.onClick();
    window.removeEventListener(EDIT_AUTOMATION_EVENT, listen);
    expect(seen).toEqual([
      {
        automationId: "verify",
        step: { path: "1", note: "Waited 60 s for “deployed”, but it never appeared." },
      },
    ]);
  });

  it("names and opens the step inside a conditional that failed (#8326)", () => {
    const steps: AutomationStep[] = [
      { kind: "send-command", command: "make deploy" },
      {
        kind: "conditional",
        condition: { left: "a", op: "eq", right: "a" },
        then: [
          { kind: "send-command", command: "echo hi" },
          { kind: "wait-for-output", pattern: "deployed", timeoutMs: 60_000 },
        ],
      },
    ];
    const result: WorkflowRunResult = {
      ...failAt({ kind: "invalidPattern", pattern: "(" }),
      failedStepPath: "1-then-1",
    };
    toastRunOutcome("Deploy", result, 2, "t1", { id: "verify", steps });
    const toast = shown();
    expect(toast.title).toBe("“Deploy” failed at step 2.2 (Wait for output: deployed · 60 s)");
    expect(toast.action.label).toBe("Edit step 2.2");
    const seen: unknown[] = [];
    const listen = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(EDIT_AUTOMATION_EVENT, listen);
    toast.action.onClick();
    window.removeEventListener(EDIT_AUTOMATION_EVENT, listen);
    expect(seen).toMatchObject([{ automationId: "verify", step: { path: "1-then-1" } }]);
  });

  it("names the failed step on Edit when the automation is wrong (#8295)", () => {
    toastRunOutcome(
      "Deploy",
      failAt({ kind: "invalidPattern", pattern: "(" }),
      2,
      "t1",
      AUTOMATION
    );
    const toast = shown();
    expect(toast.action.testId).toBe("automation-failed-edit");
    expect(toast.action.label).toBe("Edit step 2");
    expect(toast.cancel.testId).toBe("automation-failed-history");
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

  it("names a failed local process by its program; the command is in the details (#8082)", () => {
    const command =
      "/usr/bin/touch /var/folders/b0/5k7z8ghx265gvbt_xph1trvh0000gn/T/termihub-app-config-yg25yrgn/pr-local 1b896656 one";
    const [program, ...args] = command.split(" ");
    toastRunOutcome(
      "Imported helper 1b896656",
      { status: "failed", stepsCompleted: 0, failedStepIndex: 0, error: "exit 1" },
      1,
      "t1",
      { id: "imported", steps: [{ kind: "run-local-process", program, args }] }
    );
    const toast = shown();
    expect(toast.title).toBe(
      "“Imported helper 1b896656” failed at step 1 (Run local process: touch)"
    );
    expect(toast.details).toEqual([`Run local process: ${command}`]);
  });

  it("keeps a step that is named whole out of the details", () => {
    toastRunOutcome("Deploy", failAt(undefined, "x"), 2, "t1", AUTOMATION);
    expect(shown().details).toBeUndefined();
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

describe("a failed fan-out's summary toast (#7164)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWorkflowRunToasts();
  });

  const OK: WorkflowRunResult = { status: "completed", stepsCompleted: 2 };
  const TIMEOUT: RunFailure = {
    kind: "outputTimeout",
    pattern: "deployed",
    isRegex: false,
    timeoutMs: 60_000,
  };

  it("names the step the terminals failed at, says what to do, and offers Run again…", () => {
    toastFanoutSummary(
      "Deploy",
      [
        { title: "web-1", result: failAt(TIMEOUT) },
        { title: "web-2", result: OK },
        { title: "web-3", result: failAt(TIMEOUT) },
      ],
      3,
      0,
      "fan",
      "verify"
    );
    const toast = shown();
    // The step they all failed at, as a single run says it (#8583).
    expect(toast.title).toBe("“Deploy” failed at step 2 on web-1, web-3");
    expect(toast.reason).toBe(
      "1 of 3 completed, 2 failed. Step 1 was run. Waited 60 s for “deployed”, but it never appeared."
    );
    // Said once, though two terminals failed alike.
    expect(toast.next).toBe(t("automationHistory.next.pattern"));
    expect(toast.id).toBe("fan");
    expect(toast.action.testId).toBe("automation-failed-again");
    expect(toast.cancel.testId).toBe("automation-failed-history");
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it.each<[string, RunFailure[], string]>([
    [
      "a retry helps every terminal",
      [{ kind: "disconnected" }, TIMEOUT],
      "automation-failed-again",
    ],
    [
      "one terminal needs the automation changed",
      [{ kind: "disconnected" }, { kind: "missingAutomation" }],
      "automation-failed-edit",
    ],
    [
      "the automation is wrong",
      [{ kind: "invalidPattern", pattern: "(" }],
      "automation-failed-edit",
    ],
    [
      "a program failed",
      [{ kind: "programExit", program: "make", exitCode: 2 }],
      "automation-failed-again",
    ],
  ])("offers the way on a single run would when %s", (_what, failures, testId) => {
    toastFanoutSummary(
      "Deploy",
      failures.map((failure, i) => ({ title: `web-${i + 1}`, result: failAt(failure) })),
      failures.length,
      0,
      "fan",
      "verify"
    );
    const toast = shown();
    expect(toast.action.testId).toBe(testId);
    expect(toast.cancel.testId).toBe("automation-failed-history");
  });

  it("offers Edit for a terminal that failed without a kind", () => {
    toastFanoutSummary(
      "Deploy",
      [{ title: "web-1", result: failAt(undefined, "something broke") }],
      1,
      0,
      "fan",
      "verify"
    );
    const toast = shown();
    expect(toast.reason).toBe("0 of 1 completed, 1 failed. Step 1 was run. Something broke");
    expect(toast.next).toBeUndefined();
    expect(toast.action.testId).toBe("automation-failed-edit");
  });

  it("opens that automation's editor, runs and run-again dialog", () => {
    const seen: string[] = [];
    const listen = (event: string) => {
      const handler = (e: Event) =>
        seen.push(`${event}:${(e as CustomEvent<{ automationId: string }>).detail.automationId}`);
      window.addEventListener(event, handler);
      return () => window.removeEventListener(event, handler);
    };
    const stops = [
      listen(RUN_AUTOMATION_AGAIN_EVENT),
      listen(EDIT_AUTOMATION_EVENT),
      listen(SHOW_AUTOMATION_RUNS_EVENT),
    ];
    toastFanoutSummary("Deploy", [{ title: "a", result: failAt(TIMEOUT) }], 1, 0, "f1", "verify");
    toastFanoutSummary(
      "Deploy",
      [{ title: "a", result: failAt({ kind: "missingAutomation" }) }],
      1,
      0,
      "f2",
      "verify"
    );
    const [again, edit] = mocks.toast.failure.mock.calls.map(([f]) => f);
    again.action.onClick();
    edit.action.onClick();
    edit.cancel.onClick();
    stops.forEach((stop) => stop());
    expect(seen).toEqual([
      `${RUN_AUTOMATION_AGAIN_EVENT}:verify`,
      `${EDIT_AUTOMATION_EVENT}:verify`,
      `${SHOW_AUTOMATION_RUNS_EVENT}:verify`,
    ]);
  });

  it("offers no button without the automation it ran", () => {
    toastFanoutSummary("Deploy", [{ title: "a", result: failAt(TIMEOUT) }], 1, 0, "fan");
    const toast = shown();
    expect(toast.action).toBeUndefined();
    expect(toast.cancel).toBeUndefined();
  });
});
