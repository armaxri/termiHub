import { describe, it, expect, vi } from "vitest";
import {
  activeTerminalRun,
  runningAutomationLabel,
  runningAutomationOnTab,
  stopRunningAutomation,
} from "./automationTabBadge";
import type { MacroPlaybackState, WorkflowRunState } from "@/store/appStore";

const playback = (over: Partial<MacroPlaybackState> = {}): MacroPlaybackState => ({
  macroId: "m1",
  macroName: "Deploy",
  tabId: "a",
  total: 4,
  played: 3,
  ...over,
});

const run: WorkflowRunState = {
  runId: "r1",
  workflowId: "w1",
  workflowName: "Health",
  tabId: "b",
  total: 2,
  completed: 1,
};

describe("runningAutomationOnTab (#5818 slice 5)", () => {
  it("marks a single-terminal macro on its tab", () => {
    expect(runningAutomationOnTab(playback(), [], "a")).toEqual({
      name: "Deploy",
      progress: "75 %",
      progressText: "75 % typed",
      waiting: false,
      stop: { kind: "macro" },
    });
    expect(runningAutomationOnTab(playback(), [], "b")).toBeNull();
  });

  it("uses each target's own progress on a multi-terminal macro", () => {
    const p = playback({ targetTabIds: ["a", "c"], targetProgress: { a: 1, c: 4 } });
    expect(runningAutomationOnTab(p, [], "c")?.progress).toBe("100 %");
    expect(runningAutomationOnTab(p, [], "a")?.progress).toBe("25 %");
    // A target whose run ended is no longer in targetTabIds.
    expect(runningAutomationOnTab(playback({ targetTabIds: ["c"] }), [], "a")).toBeNull();
  });

  it("marks a running workflow with a stop for that run", () => {
    expect(runningAutomationOnTab(null, [run], "b")).toEqual({
      name: "Health",
      // The step it is at, not the steps that are done.
      progress: "2/2",
      progressText: "step 2 of 2",
      waiting: false,
      stop: { kind: "workflow", runId: "r1" },
    });
  });

  it("says that it waits for the user there (#6025)", () => {
    const info = runningAutomationOnTab(null, [run], "b", [{ runId: "r1" }])!;
    expect(info.waiting).toBe(true);
    expect(runningAutomationLabel(info)).toBe("Automation “Health” waits for you");
    expect(runningAutomationOnTab(null, [run], "b", [{ runId: "other" }])!.waiting).toBe(false);
  });

  it("labels the badge with the name and progress", () => {
    expect(
      runningAutomationLabel({
        name: "Deploy",
        progress: "3/5",
        progressText: "step 3 of 5",
        waiting: false,
        stop: { kind: "macro" },
      })
    ).toBe("Running automation “Deploy” (step 3 of 5)");
  });
});

describe("activeTerminalRun (#8581)", () => {
  it("names a step-by-step run in the active terminal for the chip and the row", () => {
    expect(activeTerminalRun(null, [run], "b")).toEqual({
      chipLabel: "Stop “Health” (step 2 of 2)",
      menuLabel: "Stop automation (step 2 of 2)",
      stop: { kind: "workflow", runId: "r1" },
    });
  });

  it("ignores a step-by-step run in another terminal", () => {
    expect(activeTerminalRun(null, [run], "a")).toBeNull();
    expect(activeTerminalRun(null, [run], null)).toBeNull();
  });

  it("names a playback that types keys wherever it types, stopping all of it", () => {
    expect(activeTerminalRun(playback(), [run], "b")).toEqual({
      chipLabel: "Stop “Deploy” (75 % typed)",
      menuLabel: "Stop automation (75 % typed)",
      stop: { kind: "macro" },
    });
    expect(activeTerminalRun(playback({ targetTabIds: ["a", "c"] }), [], "a")?.chipLabel).toBe(
      "Stop “Deploy” in 2 terminals"
    );
  });
});

describe("stopRunningAutomation (#8581)", () => {
  const actions = () => ({
    cancelWorkflowRun: vi.fn(),
    cancelMacroPlayback: vi.fn(),
    cancelMacroPlaybackOnTab: vi.fn(),
  });

  it("stops a step-by-step run by its id", () => {
    const a = actions();
    stopRunningAutomation(a, { kind: "workflow", runId: "r1" }, "b");
    expect(a.cancelWorkflowRun).toHaveBeenCalledWith("r1");
    expect(a.cancelMacroPlayback).not.toHaveBeenCalled();
  });

  it("stops a playback on one terminal, or on all of them when none is named", () => {
    const a = actions();
    stopRunningAutomation(a, { kind: "macro" }, "a");
    expect(a.cancelMacroPlaybackOnTab).toHaveBeenCalledWith("a");
    stopRunningAutomation(a, { kind: "macro" });
    expect(a.cancelMacroPlayback).toHaveBeenCalledTimes(1);
    expect(a.cancelWorkflowRun).not.toHaveBeenCalled();
  });
});
