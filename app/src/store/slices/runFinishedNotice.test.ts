/**
 * One rule for how every automation run says it ended (#8582): a clean finish
 * the user watched (its terminal on screen, the window focused) says nothing;
 * one in a hidden terminal or a background window toasts with Show <terminal>;
 * a failure in a background window asks the OS for attention like the bell.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toast: {
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    failure: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
  rootPanel: { type: "leaf", id: "p1", tabs: [], activeTabId: null } as unknown,
}));

vi.mock("@/components/ui", () => ({ toast: mocks.toast }));
vi.mock("../layoutHelpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../layoutHelpers")>()),
  getComposedLayout: () => ({ rootPanel: mocks.rootPanel }),
}));

import { isTerminalOnScreen, setRunWindowForTest, watchingRun } from "./runFinishedNotice";
import { toastRunOutcome } from "./workflowRunOnTarget";
import { toastFanoutSummary } from "./workflowFanout";
import { resetWorkflowRunToasts } from "./workflowRunToasts";
import { resetTerminalBellForTest } from "@/components/Terminal/terminalBell";
import type { AppState } from "../appStore";

const STATE = {} as AppState;
const OK = { status: "completed", stepsCompleted: 3 } as const;
const FAILED = { status: "failed", stepsCompleted: 1, error: "nope" } as const;

/** One panel holding `tabs`, `active` in front. */
function layout(tabs: string[], active: string | null): void {
  mocks.rootPanel = {
    type: "leaf",
    id: "p1",
    tabs: tabs.map((id) => ({ id, isActive: id === active })),
    activeTabId: active,
  };
}

/** The window seam: focused or not, and the attention requests it saw. */
function windowFocused(focused: boolean) {
  const request = vi.fn(() => Promise.resolve());
  setRunWindowForTest({ isFocused: () => focused, request });
  return request;
}

describe("run finished notice (#8582)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWorkflowRunToasts();
    resetTerminalBellForTest();
    layout(["t1", "t2"], "t1");
  });
  afterEach(() => setRunWindowForTest(null));

  it("watches a run only when every terminal is in front and the window is focused", () => {
    windowFocused(true);
    expect(isTerminalOnScreen(STATE, "t1")).toBe(true);
    expect(isTerminalOnScreen(STATE, "t2")).toBe(false);
    expect(isTerminalOnScreen(STATE, "gone")).toBe(false);
    expect(watchingRun(STATE, ["t1"])).toBe(true);
    expect(watchingRun(STATE, ["t1", "t2"])).toBe(false);
    windowFocused(false);
    expect(watchingRun(STATE, ["t1"])).toBe(false);
  });

  it("stays quiet when the user watched the run's terminal", () => {
    windowFocused(true);
    toastRunOutcome(
      "Deploy",
      OK,
      3,
      "run-1",
      undefined,
      "bash",
      vi.fn(),
      watchingRun(STATE, ["t1"])
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.toast.dismiss).toHaveBeenCalledWith("run-1");
  });

  it("toasts a finish in a hidden terminal, with Show <terminal>", () => {
    windowFocused(true);
    const show = vi.fn();
    toastRunOutcome(
      "Deploy",
      OK,
      3,
      "run-1",
      undefined,
      "Bash 2",
      show,
      watchingRun(STATE, ["t2"])
    );
    expect(mocks.toast.dismiss).not.toHaveBeenCalled();
    expect(mocks.toast.success).toHaveBeenCalledTimes(1);
    const [title, opts] = mocks.toast.success.mock.calls[0];
    expect(title).toBe("Ran “Deploy” in Bash 2");
    expect(opts.id).toBe("run-1");
    expect(opts.action.label).toBe("Show Bash 2");
    opts.action.onClick();
    expect(show).toHaveBeenCalled();
  });

  it("toasts a finish in a terminal that is shown while the window is in the background", () => {
    windowFocused(false);
    toastRunOutcome(
      "Deploy",
      OK,
      3,
      "run-1",
      undefined,
      "bash",
      vi.fn(),
      watchingRun(STATE, ["t1"])
    );
    expect(mocks.toast.success).toHaveBeenCalledTimes(1);
  });

  it("follows the same rule for a run on several terminals", () => {
    windowFocused(true);
    const outcomes = [
      { title: "a", result: OK },
      { title: "b", result: OK },
    ];
    mocks.rootPanel = {
      type: "split",
      id: "s",
      direction: "horizontal",
      children: [
        { type: "leaf", id: "p1", tabs: [{ id: "t1" }], activeTabId: "t1" },
        { type: "leaf", id: "p2", tabs: [{ id: "t2" }], activeTabId: "t2" },
      ],
    };
    toastFanoutSummary("Deploy", outcomes, 2, 0, "fan", "a1", watchingRun(STATE, ["t1", "t2"]));
    expect(mocks.toast.success).not.toHaveBeenCalled();
    windowFocused(false);
    toastFanoutSummary("Deploy", outcomes, 2, 0, "fan", "a1", watchingRun(STATE, ["t1", "t2"]));
    expect(mocks.toast.success.mock.calls[0][0]).toBe("Ran automation “Deploy” on 2 terminals");
  });

  it("asks for attention when a run fails while the window is in the background", () => {
    const request = windowFocused(false);
    toastRunOutcome("Deploy", FAILED, 3, "run-1", undefined, "bash");
    expect(mocks.toast.failure).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("asks for attention when a fan-out fails while the window is in the background", () => {
    const request = windowFocused(false);
    toastFanoutSummary("Deploy", [{ title: "a", result: FAILED }], 1, 0, "fan");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("asks nothing of a focused window when a run fails", () => {
    const request = windowFocused(true);
    toastRunOutcome("Deploy", FAILED, 3, "run-1", undefined, "bash");
    expect(request).not.toHaveBeenCalled();
  });
});
