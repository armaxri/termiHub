/**
 * The one failed-run toast (#8583): a run on several terminals that failed at
 * one step names it and offers Edit step N as a single run does, its Run
 * again… picks only the terminals that failed, and a typed-keys failure reads
 * like a step-by-step one.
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

import { toastFanoutSummary } from "./workflowFanout";
import { toastFailedRun } from "./failedRunToast";
import { resetWorkflowRunToasts } from "./workflowRunToasts";
import {
  RUN_AUTOMATION_AGAIN_EVENT,
  SHOW_AUTOMATION_RUNS_EVENT,
  type AutomationEventDetail,
} from "./automationRunActions";
import type { RunFailure } from "@/services/runFailure";
import type { WorkflowRunResult } from "@/services/workflowRunner";
import type { AutomationStep } from "@/types/generated/AutomationStep";

const STEPS: AutomationStep[] = [
  { kind: "send-command", command: "make deploy" },
  { kind: "wait-for-output", pattern: "deployed", timeoutMs: 60_000 },
];
const AUTOMATION = { id: "verify", steps: STEPS };
const TIMEOUT: RunFailure = {
  kind: "outputTimeout",
  pattern: "deployed",
  isRegex: false,
  timeoutMs: 60_000,
};
const OK: WorkflowRunResult = { status: "completed", stepsCompleted: 2 };

function failAt(index: number, failure: RunFailure = TIMEOUT): WorkflowRunResult {
  return {
    status: "failed",
    stepsCompleted: index,
    failedStepIndex: index,
    error: "raw",
    failure,
  };
}

function shown() {
  expect(mocks.toast.failure).toHaveBeenCalledTimes(1);
  return mocks.toast.failure.mock.calls[0][0];
}

/** The detail of the Run again event `press` dispatches. */
function againDetail(press: () => void): AutomationEventDetail {
  let detail: AutomationEventDetail | undefined;
  const on = (e: Event) => (detail = (e as CustomEvent<AutomationEventDetail>).detail);
  window.addEventListener(RUN_AUTOMATION_AGAIN_EVENT, on);
  press();
  window.removeEventListener(RUN_AUTOMATION_AGAIN_EVENT, on);
  expect(detail).toBeDefined();
  return detail as AutomationEventDetail;
}

describe("the one failed-run toast (#8583)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWorkflowRunToasts();
  });

  it("names the step every terminal failed at and offers Edit step N", () => {
    toastFanoutSummary(
      "Deploy and verify",
      [
        { title: "Bash", tabId: "t1", result: failAt(1) },
        { title: "Bash 2", tabId: "t2", result: failAt(1) },
      ],
      2,
      0,
      "fan",
      AUTOMATION
    );
    const toast = shown();
    expect(toast.title).toBe(
      "“Deploy and verify” failed at step 2 (Wait for output: deployed · 60 s) on Bash, Bash 2"
    );
    expect(toast.reason).toBe(
      "0 of 2 completed, 2 failed. Step 1 was run. Waited 60 s for “deployed”, but it never appeared."
    );
    expect(toast.action.label).toBe("Run again…");
    expect(toast.link.label).toBe("Edit step 2");
    expect(toast.link.testId).toBe("automation-failed-edit-step");
  });

  it("counts the terminals in the title once more than three failed (#5635)", () => {
    toastFanoutSummary(
      "Deploy and verify",
      ["web-1", "web-2", "web-3", "web-4"].map((title) => ({ title, result: failAt(1) })),
      4,
      0,
      "fan",
      AUTOMATION
    );
    const toast = shown();
    expect(toast.title).toBe(
      "“Deploy and verify” failed at step 2 (Wait for output: deployed · 60 s) on 4 terminals"
    );
    // The title no longer names them, so the reason does.
    expect(toast.reason).toContain("web-1, web-2, web-3, web-4: Waited 60 s");
  });

  it("names no step when the terminals failed at different steps", () => {
    toastFanoutSummary(
      "Deploy and verify",
      [
        { title: "Bash", result: failAt(0, { kind: "disconnected" }) },
        { title: "Bash 2", result: failAt(1) },
      ],
      2,
      0,
      "fan",
      AUTOMATION
    );
    const toast = shown();
    expect(toast.title).toBe("“Deploy and verify” failed on Bash, Bash 2");
    expect(toast.link.label).toBe("History");
  });

  it("runs again on only the terminals that failed", () => {
    toastFanoutSummary(
      "Deploy",
      [
        { title: "web-1", tabId: "t1", result: failAt(1) },
        { title: "web-2", tabId: "t2", result: OK },
        { title: "web-3", tabId: "t3", result: failAt(1) },
      ],
      3,
      0,
      "fan",
      AUTOMATION
    );
    const detail = againDetail(() => shown().action.onClick());
    expect(detail).toEqual({ automationId: "verify", targetTabIds: ["t1", "t3"] });
  });

  it("a typed-keys disconnect offers Run again… and History, like a step-by-step failure", () => {
    toastFailedRun({
      name: "Login",
      id: "m",
      automation: "m1",
      failed: [
        {
          title: "Bash",
          tabId: "t1",
          result: {
            stepsCompleted: 0,
            error: "The terminal stopped accepting input",
            failure: { kind: "disconnected", typed: 2, total: 5 },
          },
        },
      ],
    });
    const toast = shown();
    expect(toast.title).toBe("“Login” failed in Bash");
    expect(toast.reason).toBe(
      "The terminal stopped accepting input after 2 of 5 parts were typed."
    );
    expect(toast.next).toBe("Connect the terminal again, then run it again.");
    expect(toast.action.label).toBe("Run again…");
    expect(toast.link.label).toBe("History");
  });

  it("puts no navigation in the decline slot: History and Edit step N are its link (#9123)", () => {
    toastFailedRun({
      name: "Deploy",
      id: "a",
      automation: AUTOMATION,
      failed: [{ title: "Bash", result: failAt(1, { kind: "disconnected" }) }],
    });
    const history = mocks.toast.failure.mock.calls[0][0];
    expect(history).not.toHaveProperty("cancel");
    expect(history.link).toMatchObject({ label: "History", testId: "automation-failed-history" });
    const seen: string[] = [];
    const listen = (e: Event) => seen.push(e.type);
    window.addEventListener(SHOW_AUTOMATION_RUNS_EVENT, listen);
    history.link.onClick();
    window.removeEventListener(SHOW_AUTOMATION_RUNS_EVENT, listen);
    expect(seen).toEqual([SHOW_AUTOMATION_RUNS_EVENT]);
  });

  it("gives the link to Show output when the run holds its output (#8584, #9123)", () => {
    const showOutput = { label: "Show output", testId: "automation-show-output", onClick: vi.fn() };
    toastFailedRun({
      name: "Deploy",
      id: "a",
      automation: AUTOMATION,
      failed: [{ title: "Bash", result: failAt(1) }],
      link: showOutput,
    });
    const toast = shown();
    expect(toast).not.toHaveProperty("cancel");
    expect(toast.link).toBe(showOutput);
  });

  it("a drop while the terminal reconnects says a reconnect is in progress (#9030)", () => {
    toastFailedRun({
      name: "Login",
      id: "m",
      automation: "m1",
      failed: [
        {
          title: "Bash",
          tabId: "t1",
          reconnecting: true,
          result: {
            stepsCompleted: 0,
            error: "The terminal stopped accepting input",
            failure: { kind: "disconnected", typed: 2, total: 5 },
          },
        },
      ],
    });
    expect(shown().next).toBe(
      "A reconnect is in progress. Run it again once the terminal is back."
    );
  });

  it("a fan-out drop on a reconnecting terminal says so too (#9030)", () => {
    toastFanoutSummary(
      "Deploy",
      [
        {
          title: "web-1",
          tabId: "t1",
          reconnecting: true,
          result: failAt(0, { kind: "disconnected" }),
        },
      ],
      1,
      0,
      "f",
      AUTOMATION
    );
    expect(shown().next).toBe(
      "A reconnect is in progress. Run it again once the terminal is back."
    );
  });
});
