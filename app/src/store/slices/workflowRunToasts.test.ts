/**
 * Repeated workflow runs collapse into one visible outcome toast (#5675): a
 * clean outcome replaces the previous clean outcome, a failure is never
 * replaced, and a run that restarts on an id is never dismissed by another.
 * A clean single-target run raises no toast at all (#5859).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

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
import { toastFanoutSummary } from "./workflowFanout";
import { claimWorkflowRunToast, resetWorkflowRunToasts } from "./workflowRunToasts";
import type { WorkflowRunResult } from "@/services/workflowRunner";

const OK = { status: "completed", stepsCompleted: 3 } as const;
const FAILED = { status: "failed", stepsCompleted: 1, error: "nope" } as const;
const CANCELLED = { status: "cancelled", stepsCompleted: 1 } as const;

describe("workflow run outcome toasts (#5675)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWorkflowRunToasts();
  });

  it("raises no success toast for a clean single-target run the user watched (#5859, #8582)", () => {
    toastRunOutcome("deploy", OK, 3, "workflow-run-w1-t1", undefined, "bash", undefined, true);
    // The terminal output and the run history show it; its loading toast goes.
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.toast.dismiss.mock.calls).toEqual([["workflow-run-w1-t1"]]);
  });

  it("replaces the previous run's canceled toast with the next one", () => {
    toastRunOutcome("deploy", CANCELLED, 3, "workflow-run-w1-t1");
    toastRunOutcome("cleanup", CANCELLED, 3, "workflow-run-w2-t1");
    toastRunOutcome("deploy", CANCELLED, 3, "workflow-run-w1-t2");
    expect(mocks.toast.info).toHaveBeenCalledTimes(3);
    expect(mocks.toast.dismiss.mock.calls).toEqual([
      ["workflow-run-w1-t1"],
      ["workflow-run-w2-t1"],
    ]);
  });

  it("reuses the toast in place when the same workflow reruns on the same tab", () => {
    toastRunOutcome("deploy", CANCELLED, 3, "workflow-run-w1-t1");
    claimWorkflowRunToast("workflow-run-w1-t1");
    toastRunOutcome("deploy", CANCELLED, 3, "workflow-run-w1-t1");
    expect(mocks.toast.info.mock.calls.map(([, opts]) => opts.id)).toEqual([
      "workflow-run-w1-t1",
      "workflow-run-w1-t1",
    ]);
    expect(mocks.toast.dismiss).not.toHaveBeenCalled();
  });

  it("never dismisses a failure for a later outcome", () => {
    toastRunOutcome("deploy", FAILED, 3, "workflow-run-w1-t1");
    toastRunOutcome("cleanup", CANCELLED, 3, "workflow-run-w2-t1");
    toastRunOutcome("cleanup", CANCELLED, 3, "workflow-run-w2-t2");
    expect(mocks.toast.failure).toHaveBeenCalledTimes(1);
    expect(mocks.toast.dismiss.mock.calls).toEqual([["workflow-run-w2-t1"]]);
  });

  it("does not dismiss a run that restarted on the last outcome's id", () => {
    toastRunOutcome("deploy", CANCELLED, 3, "workflow-run-w1-t1");
    // The same workflow runs again on that tab: its loading toast takes the id.
    claimWorkflowRunToast("workflow-run-w1-t1");
    toastRunOutcome("cleanup", CANCELLED, 3, "workflow-run-w2-t1");
    expect(mocks.toast.dismiss).not.toHaveBeenCalled();
  });

  it("collapses a clean fan-out summary with a single run's outcome", () => {
    toastRunOutcome("deploy", CANCELLED, 3, "workflow-run-w1-t1");
    toastFanoutSummary(
      "deploy",
      [
        { title: "a", result: OK },
        { title: "b", result: OK },
      ],
      2,
      0,
      "workflow-run-w1-fanout"
    );
    expect(mocks.toast.dismiss.mock.calls).toEqual([["workflow-run-w1-t1"]]);
  });

  it("keeps a failed fan-out summary", () => {
    toastFanoutSummary("deploy", [{ title: "a", result: FAILED }], 1, 0, "workflow-run-w1-fanout");
    toastRunOutcome("cleanup", CANCELLED, 3, "workflow-run-w2-t1");
    expect(mocks.toast.dismiss).not.toHaveBeenCalled();
  });
});

describe("a fan-out stopped while it typed (#6926)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWorkflowRunToasts();
  });

  it("names the terminals whose command line may hold its keys", () => {
    toastFanoutSummary(
      "deploy",
      [
        { title: "web-1", result: { ...CANCELLED, lineLeftAt: 1 } as WorkflowRunResult },
        { title: "web-2", result: CANCELLED },
        { title: "web-3", result: { ...CANCELLED, lineLeftAt: 0 } as WorkflowRunResult },
      ],
      3,
      0,
      "workflow-run-w1-fanout"
    );
    expect(mocks.toast.info.mock.calls[0][1].description).toBe(
      "0 of 3 completed, 3 not finished. Keys from a step may still be on the command line " +
        "in web-1, web-3. Clear the line before typing there."
    );
  });

  it("is not replaced by the next run's outcome while it warns of the command line", () => {
    toastRunOutcome("deploy", { ...CANCELLED, lineLeftAt: 1 } as WorkflowRunResult, 3, "w1-t1");
    toastRunOutcome("cleanup", CANCELLED, 3, "w2-t1");
    expect(mocks.toast.dismiss).not.toHaveBeenCalled();
  });

  it("says nothing of the command line when no stopped terminal holds keys", () => {
    toastFanoutSummary("deploy", [{ title: "a", result: CANCELLED }], 1, 0, "id");
    expect(mocks.toast.info.mock.calls[0][1].description).toBe("0 of 1 completed, 1 not finished");
  });
});
