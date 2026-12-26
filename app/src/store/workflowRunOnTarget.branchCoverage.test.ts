/**
 * Direct tests for the per-target workflow run (`runWorkflowOnTarget`, #2979):
 * the `wait-for-output` seam — matching, ANSI stripping, the bounded
 * match buffer, timeout, cancel and a failed subscription — plus sessionless
 * (on-disconnect) runs, the outcome toasts, the shared fan-out authorization and
 * the history-record guards. The bridge dispatches, terminal-output events, the
 * input injector and the backend history are mocked; the real step runner runs.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toast: {
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    // As the real one: an error toast with the reason and next step (#7158).
    failure: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
  outputListeners: [] as Array<(sessionId: string, data: Uint8Array) => void>,
  onTerminalOutput: vi.fn(),
  injector: vi.fn((_tabId: string, _data: string) => true),
  getTerminalInputInjector: vi.fn(),
  recordAutomationRun: vi.fn(),
  ensureWorkflowSubscribed: vi.fn(),
  settings: {
    experimentalFeaturesEnabled: true as boolean | undefined,
    workflowLocalProcessEnabled: true,
    workflowLocalProcessAllowlist: undefined as string[] | undefined,
  },
  frontendLog: vi.fn(),
}));

vi.mock("@/components/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui")>()),
  toast: mocks.toast,
}));

vi.mock("@/services/events", () => ({
  onTerminalOutput: (cb: (sessionId: string, data: Uint8Array) => void) =>
    mocks.onTerminalOutput(cb),
}));

vi.mock("@/services/macroPlayback", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/macroPlayback")>()),
  getTerminalInputInjector: () => mocks.getTerminalInputInjector(),
}));

vi.mock("@/services/automationApi", () => ({
  recordAutomationRun: (run: unknown) => mocks.recordAutomationRun(run),
}));

vi.mock("@/utils/frontendLog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/frontendLog")>()),
  frontendLog: (...args: unknown[]) => mocks.frontendLog(...args),
}));

vi.mock("@/services/localProcessApi", () => ({
  checkLocalProcess: async (program: string) =>
    mocks.settings.workflowLocalProcessAllowlist?.includes(program)
      ? { status: "allowed", path: `/bin/${program}` }
      : {
          status: "ask",
          path: `/bin/${program}`,
          reason: `"${program}" (/bin/${program}) is not an allowed program.`,
          remember: "program",
          imported: [],
          interpreter: false,
        },
  invokeRunLocalProcess: vi.fn(),
  cancelLocalProcess: vi.fn(),
  subscribeLocalProcessOutput: vi.fn(),
}));

vi.mock("./settingsBridge", () => ({
  currentSettingsView: () => mocks.settings,
}));

vi.mock("./workflowRunBridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./workflowRunBridge")>()),
  ensureWorkflowSubscribed: () => mocks.ensureWorkflowSubscribed(),
  dispatchWorkflowRunStarted: vi.fn(() => Promise.resolve()),
  dispatchWorkflowStepAdvanced: vi.fn(() => Promise.resolve()),
  dispatchWorkflowOutputOpened: vi.fn(() => Promise.resolve()),
  dispatchWorkflowRunSettled: vi.fn(() => Promise.resolve()),
}));

import { dispatchWorkflowRunStarted } from "./workflowRunBridge";

/** The id of the run that was shown as started last. */
const startedRunId = (): string => {
  const calls = vi.mocked(dispatchWorkflowRunStarted).mock.calls;
  return calls[calls.length - 1][0].runId;
};
import { useAppStore, type AppState } from "./appStore";
import type { Macro } from "@/types/macro";
import type { Workflow, WorkflowStep } from "@/types/workflow";
import { LOCAL_PROCESS_REASON } from "@/utils/localProcessGate";
import { t } from "@/i18n/catalog";
import type { Automation } from "@/types/generated/Automation";
import type { WorkflowRunResult } from "@/services/workflowRunner";
import { EDIT_AUTOMATION_EVENT, SHOW_AUTOMATION_RUNS_EVENT } from "./slices/automationRunActions";
import { subscribeAutomationTyping } from "@/services/automationTypingMarks";
import {
  activeWorkflowRunCount,
  cancelWorkflowRunById,
  runWorkflowOnTarget,
  toastRunOutcome,
  type WorkflowFanoutHooks,
} from "./slices/workflowRunOnTarget";

const encoder = new TextEncoder();

/** Push a terminal-output chunk to every attached listener. */
function emitOutput(sessionId: string, text: string): void {
  for (const listener of [...mocks.outputListeners]) listener(sessionId, encoder.encode(text));
}

/** Resolves once the wait-for-output listener has attached. */
async function listenerAttached(): Promise<void> {
  await vi.waitFor(() => expect(mocks.outputListeners.length).toBeGreaterThan(0));
}

function workflow(steps: WorkflowStep[], name = "wf"): Workflow {
  return { id: `wf-${name}`, name, steps, tags: [], triggers: [] } as unknown as Workflow;
}

let state: Partial<AppState>;
const set = vi.fn((partial: Partial<AppState>) => {
  state = { ...state, ...partial };
});
const get = () => state as AppState;

function run(
  wf: Workflow,
  extra: Partial<Parameters<typeof runWorkflowOnTarget>[0]> = {}
): ReturnType<typeof runWorkflowOnTarget> {
  return runWorkflowOnTarget({
    set,
    get,
    workflow: wf,
    targetTabId: "tab-1",
    targetSessionId: "sess-1",
    paramValues: {},
    triggeredBy: "manual",
    ...extra,
  });
}

beforeEach(() => {
  for (const fn of Object.values(mocks.toast)) fn.mockReset();
  mocks.toast.failure.mockImplementation(
    (f: {
      title: string;
      reason?: string;
      next?: string;
      id?: string;
      action?: unknown;
      cancel?: unknown;
      link?: unknown;
    }) =>
      mocks.toast.error(f.title, {
        id: f.id,
        description: [f.reason, f.next].filter(Boolean).join(" ") || undefined,
        ...(f.action ? { action: f.action } : {}),
        ...(f.cancel ? { cancel: f.cancel } : {}),
        ...(f.link ? { link: f.link } : {}),
      })
  );
  mocks.outputListeners.length = 0;
  mocks.onTerminalOutput.mockReset().mockImplementation((cb) => {
    mocks.outputListeners.push(cb);
    return Promise.resolve(() => {
      const i = mocks.outputListeners.indexOf(cb);
      if (i >= 0) mocks.outputListeners.splice(i, 1);
    });
  });
  mocks.injector.mockReset().mockReturnValue(true);
  mocks.getTerminalInputInjector.mockReset().mockReturnValue(mocks.injector);
  mocks.recordAutomationRun.mockReset().mockResolvedValue([]);
  mocks.ensureWorkflowSubscribed.mockReset().mockResolvedValue(undefined);
  vi.mocked(dispatchWorkflowRunStarted).mockClear();
  mocks.settings.experimentalFeaturesEnabled = true;
  mocks.settings.workflowLocalProcessEnabled = true;
  mocks.settings.workflowLocalProcessAllowlist = undefined;
  mocks.frontendLog.mockReset();
  set.mockClear();
  // The real initial state (an empty layout), so tab lookups resolve nothing.
  state = { ...useAppStore.getInitialState(), macros: [], automationRuns: [] };
});

describe("runWorkflowOnTarget — wait-for-output", () => {
  it("matches the target session's ANSI-stripped output across chunks", async () => {
    const done = run(workflow([{ kind: "wait-for-output", pattern: "ready>", timeoutMs: 5_000 }]));
    await listenerAttached();

    emitOutput("other-session", "ready>"); // a different session never matches
    emitOutput("sess-1", "\u001b[32mrea");
    emitOutput("sess-1", "dy\u001b[0m>");

    const result = await done;
    expect(result.status).toBe("completed");
    // The listener is detached once the wait settles.
    expect(mocks.outputListeners).toHaveLength(0);
    // Its tab is in no layout here, so nobody watched it finish: a toast says
    // so (#8582); a watched run stays quiet (runFinishedNotice.test.ts).
    expect(mocks.toast.success).toHaveBeenCalledWith("Ran “wf” in Terminal", {
      id: "workflow-run-wf-wf-tab-1",
    });
  });

  it("strips OSC 133 marks split across chunks before a $-anchored match (#4355)", async () => {
    const done = run(
      workflow([{ kind: "wait-for-output", pattern: "\\$ $", isRegex: true, timeoutMs: 50 }])
    );
    await listenerAttached();
    emitOutput("sess-1", "\u001b]0;arne@box: ~\u0007arne@box:~$ \u001b]13");
    emitOutput("sess-1", "3;B\u0007");
    expect((await done).status).toBe("completed");
  });

  it("matches a regular-expression pattern", async () => {
    const done = run(
      workflow([{ kind: "wait-for-output", pattern: "build \\d+ ok", isRegex: true }])
    );
    await listenerAttached();
    emitOutput("sess-1", "build 42 ok\r\n");
    expect((await done).status).toBe("completed");
  });

  it("bounds the match buffer, dropping the oldest output", async () => {
    // `^START` is only true while the very first chunk is still at the head of
    // the buffer; a chunk longer than the 64 KiB cap trims it before matching.
    const done = run(
      workflow([{ kind: "wait-for-output", pattern: "^START", isRegex: true, timeoutMs: 50 }])
    );
    await listenerAttached();
    emitOutput("sess-1", "START" + "x".repeat(70_000));

    const result = await done;
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/timed out after 50 ms/);
  });

  it("fails the step when the output never matches within the timeout", async () => {
    const result = await run(
      workflow([{ kind: "wait-for-output", pattern: "never", timeoutMs: 20 }], "slow")
    );
    expect(result.status).toBe("failed");
    expect(mocks.toast.error).toHaveBeenCalledWith(
      expect.stringMatching(/^“slow” failed at step 1 \(/),
      expect.objectContaining({ description: expect.stringMatching(/never appeared/) })
    );
  });

  it("ends the wait as cancelled when the run is cancelled", async () => {
    const fanout: WorkflowFanoutHooks = {};
    const done = run(workflow([{ kind: "wait-for-output", pattern: "never" }]), { fanout });
    await listenerAttached();
    const runId = startedRunId();

    expect(cancelWorkflowRunById(runId)).toBe(true);

    const result = await done;
    expect(result.status).toBe("cancelled");
    expect(activeWorkflowRunCount()).toBe(0);
    // A fan-out target raises no toast of its own.
    expect(mocks.toast.info).not.toHaveBeenCalled();
  });

  it("ends the wait on the cancel event itself, without a polling timer (#4381)", async () => {
    vi.useFakeTimers();
    try {
      const fanout: WorkflowFanoutHooks = {};
      let settled = false;
      const done = run(workflow([{ kind: "wait-for-output", pattern: "never" }]), { fanout });
      void done.then(() => (settled = true));
      await listenerAttached();
      const runId = startedRunId();
      // Only the step's own timeout is pending — no cancel-poll interval.
      expect(vi.getTimerCount()).toBe(1);

      expect(cancelWorkflowRunById(runId)).toBe(true);
      // No clock advance: the cancel signal alone settles the wait.
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(true);
      expect((await done).status).toBe("cancelled");
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats a failed output subscription as a timeout", async () => {
    mocks.onTerminalOutput.mockRejectedValueOnce(new Error("no event bus"));

    const result = await run(workflow([{ kind: "wait-for-output", pattern: "x" }]));

    expect(result.status).toBe("failed");
    expect(mocks.frontendLog).toHaveBeenCalledWith(
      "workflow",
      expect.stringContaining("wait-for-output could not subscribe: no event bus")
    );
  });

  it("detaches a listener that attaches only after the wait settled", async () => {
    let attach: (un: () => void) => void = () => {};
    mocks.onTerminalOutput.mockImplementationOnce(
      () => new Promise<() => void>((resolve) => (attach = resolve))
    );
    const unlisten = vi.fn();

    const result = await run(workflow([{ kind: "wait-for-output", pattern: "x", timeoutMs: 0 }]));
    expect(result.status).toBe("failed");

    attach(unlisten);
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalledTimes(1));
  });
});

describe("runWorkflowOnTarget — sessionless runs (#3791)", () => {
  it("fails a send step instead of touching the dead tab", async () => {
    const result = await run(workflow([{ kind: "send-command", command: "echo hi" }]), {
      sessionless: true,
    });
    expect(result.status).toBe("failed");
    expect(mocks.injector).not.toHaveBeenCalled();
  });

  it("fails a run-macro step instead of touching the dead tab", async () => {
    state.macros = [
      { id: "m1", name: "M", tags: [], steps: [{ data: "x", delayMs: 0 }] } as unknown as Macro,
    ];
    const result = await run(workflow([{ kind: "run-macro", macroId: "m1" }]), {
      sessionless: true,
    });
    expect(result.status).toBe("failed");
    expect(mocks.injector).not.toHaveBeenCalled();
  });

  it("fails a wait-for-output step loudly — there is no output to wait for", async () => {
    const result = await run(workflow([{ kind: "wait-for-output", pattern: "x" }]), {
      sessionless: true,
    });
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/requires a terminal-output seam/);
    expect(mocks.onTerminalOutput).not.toHaveBeenCalled();
  });

  it("still runs a plain wait step", async () => {
    const result = await run(workflow([{ kind: "wait", delayMs: 0 }]), { sessionless: true });
    expect(result.status).toBe("completed");
  });
});

describe("runWorkflowOnTarget — run-macro and history", () => {
  it("types a run-macro step inline and records the callee and the workflow (#5818)", async () => {
    state.macros = [
      { id: "m1", name: "M", tags: [], steps: [{ data: "x", delayMs: 0 }] } as unknown as Macro,
    ];

    const result = await run(workflow([{ kind: "run-macro", macroId: "m1" }]));

    expect(result.status).toBe("completed");
    expect(mocks.injector).toHaveBeenCalledWith("tab-1", "x");
    expect(mocks.recordAutomationRun).toHaveBeenCalledTimes(2);
    expect(mocks.recordAutomationRun).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ automationId: "m1", origin: "run-by-automation", tabId: "tab-1" })
    );
    expect(mocks.recordAutomationRun).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ automationId: "wf-wf", origin: "manual", tabId: "tab-1" })
    );
    // The callee's record names and links its caller's run (#6183, history-2).
    const callee = mocks.recordAutomationRun.mock.calls[0][0];
    const caller = mocks.recordAutomationRun.mock.calls[1][0];
    expect(callee.startedByRunId).toBe(caller.id);
    expect(callee.startedByName).toBe(caller.automationName);
  });

  it("stores an empty history when the workflow record reply is not an array", async () => {
    state.automationRuns = [{ id: "stale" }] as AppState["automationRuns"];
    mocks.recordAutomationRun.mockResolvedValueOnce(undefined);

    await run(workflow([{ kind: "wait", delayMs: 0 }]));

    await vi.waitFor(() => expect(state.automationRuns).toEqual([]));
  });

  it("never lets a synchronously-throwing history write fail the run", async () => {
    mocks.recordAutomationRun.mockImplementationOnce(() => {
      throw new Error("no tauri");
    });

    const result = await run(workflow([{ kind: "wait", delayMs: 0 }]));

    expect(result.status).toBe("completed");
    expect(mocks.frontendLog).toHaveBeenCalledWith("workflow", "Failed to record run: no tauri");
  });

  it("still runs when warming the region subscription throws synchronously", async () => {
    mocks.ensureWorkflowSubscribed.mockImplementationOnce(() => {
      throw new Error("no socket");
    });
    const result = await run(workflow([{ kind: "wait", delayMs: 0 }]));
    expect(result.status).toBe("completed");
  });
});

describe("runWorkflowOnTarget — local-process authorization", () => {
  const lp: WorkflowStep = { kind: "run-local-process", program: "make", args: ["test"] };

  it("reuses a fan-out's shared decision instead of prompting again", async () => {
    const authDecisions = new Map([
      [JSON.stringify([["wf-wf"], "make", ["test"]]), Promise.resolve({ ok: false as const })],
    ]);

    const result = await run(workflow([lp]), { fanout: { authDecisions } });

    expect(result.status).toBe("failed");
    expect(set).not.toHaveBeenCalledWith(
      expect.objectContaining({ localProcessPrompt: expect.anything() })
    );
  });

  it("refuses a whole run before its first step while experimental is off (#5988)", async () => {
    mocks.settings.workflowLocalProcessAllowlist = ["make"];
    for (const off of [undefined, false]) {
      mocks.settings.experimentalFeaturesEnabled = off;
      const result = await run(workflow([{ kind: "send-command", command: "ls" }, lp]));
      expect(result).toEqual({
        status: "failed",
        stepsCompleted: 0,
        error: LOCAL_PROCESS_REASON,
        failure: { kind: "blocked", reason: LOCAL_PROCESS_REASON },
      });
    }
    expect(mocks.injector).not.toHaveBeenCalled();
    // No history record and no projected run, so no tab badge.
    expect(mocks.recordAutomationRun).not.toHaveBeenCalled();
    expect(dispatchWorkflowRunStarted).not.toHaveBeenCalled();
  });

  it("never reuses a fan-out decision made while experimental was on (#5988)", async () => {
    const authDecisions = new Map([
      [JSON.stringify([["wf-wf"], "make", ["test"]]), Promise.resolve({ ok: true as const })],
    ]);
    mocks.injector.mockImplementation(() => {
      mocks.settings.experimentalFeaturesEnabled = false;
      return true;
    });
    const result = await run(workflow([{ kind: "send-command", command: "ls" }, lp]), {
      fanout: { authDecisions },
    });
    expect(result).toMatchObject({ status: "failed", failedStepIndex: 1 });
    expect(result.error).toContain("not allowed to run");
  });

  it("refuses an un-allowlisted program in an unattended run without prompting", async () => {
    mocks.settings.workflowLocalProcessAllowlist = ["other"];

    const result = await run(workflow([lp]), { unattended: true });

    expect(result.status).toBe("failed");
    expect(mocks.frontendLog).toHaveBeenCalledWith(
      "workflow",
      'unattended run refused local program: "make" (/bin/make) is not an allowed program.'
    );
  });
});

describe("runWorkflowOnTarget — refusal toasts (#7164)", () => {
  const lp: WorkflowStep = { kind: "run-local-process", program: "make", args: ["test"] };

  /** The first toast.failure call's argument (a refused step then fails the run too). */
  function shown() {
    expect(mocks.toast.failure).toHaveBeenCalled();
    return mocks.toast.failure.mock.calls[0][0];
  }

  it("says an unattended run that waits for the user was not run, with Run again…", async () => {
    const waits = workflow([
      { kind: "wait-for-user", message: "Type your password" } as unknown as WorkflowStep,
    ]);
    await run(waits, { unattended: true });
    const toast = shown();
    expect(toast.title).toBe("Couldn't run “wf”");
    expect(toast.reason).toMatch(/nobody is there/);
    expect(toast.next).toBe(t("automationHistory.next.attended"));
    expect(toast.id).toBe("automation-wait-refused-wf-wf");
    expect(toast.action.testId).toBe("automation-failed-again");
    expect(toast.link.testId).toBe("automation-failed-history");
  });

  it("says local programs are off in Settings, and what to turn on", async () => {
    // Turned off once the run has started: the step asks again (#5988).
    mocks.settings.workflowLocalProcessAllowlist = ["make"];
    mocks.injector.mockImplementation(() => {
      mocks.settings.workflowLocalProcessEnabled = false;
      return true;
    });
    await run(workflow([{ kind: "send-command", command: "ls" }, lp]));
    const toast = shown();
    expect(toast.title).toBe("Couldn't start “make”");
    expect(toast.reason).toBe("Local process execution is disabled.");
    expect(toast.next).toMatch(/^Enable it in Settings ▸ Local programs/);
  });

  it("says a program refused because experimental features went off, with the reason", async () => {
    mocks.settings.workflowLocalProcessAllowlist = ["make"];
    mocks.injector.mockImplementation(() => {
      mocks.settings.experimentalFeaturesEnabled = false;
      return true;
    });
    await run(workflow([{ kind: "send-command", command: "ls" }, lp]));
    const toast = shown();
    expect(toast.title).toBe("Couldn't start “make”");
    expect(toast.reason).toBe(LOCAL_PROCESS_REASON);
  });
});

describe("runWorkflowOnTarget — fan-out retry reporting", () => {
  it("reports a retry to the fan-out hook instead of raising its own toast", async () => {
    mocks.injector.mockReturnValueOnce(false).mockReturnValue(true);
    const onProgress = vi.fn();

    const result = await run(
      workflow([{ kind: "send-command", command: "ls", retry: { count: 1, delayMs: 0 } }]),
      { fanout: { onProgress } }
    );

    expect(result.status).toBe("completed");
    expect(onProgress).toHaveBeenCalledWith(0, "Retrying step 1 (attempt 2 of 2)");
    expect(mocks.toast.loading).not.toHaveBeenCalled();
  });
});

describe("Stop before the first step", () => {
  it("is not lost: the run shows as running before it has begun", async () => {
    let begin = () => {};
    vi.mocked(dispatchWorkflowRunStarted).mockImplementationOnce(
      () => new Promise((resolve) => (begin = () => resolve(undefined)))
    );
    const done = run(workflow([{ kind: "send-command", command: "make" }]));
    await vi.waitFor(() => expect(dispatchWorkflowRunStarted).toHaveBeenCalled());
    const { runId } = vi.mocked(dispatchWorkflowRunStarted).mock.calls[0][0] as { runId: string };
    expect(cancelWorkflowRunById(runId)).toBe(true);
    begin();
    expect((await done).status).toBe("cancelled");
    expect(mocks.injector).not.toHaveBeenCalled();
    expect(activeWorkflowRunCount()).toBe(0);
  });
});

describe("toastRunOutcome", () => {
  it("pluralises several tolerated step failures", () => {
    toastRunOutcome(
      "wf",
      {
        status: "completed",
        stepsCompleted: 3,
        continuedFailures: [
          { stepIndex: 0, error: "boom", attempts: 1 },
          { stepIndex: 2, error: "bang", attempts: 1 },
        ],
      },
      3,
      "t"
    );
    expect(mocks.toast.info).toHaveBeenCalledWith(
      "Ran automation “wf” with 2 tolerated step failures",
      { id: "t", description: "Step 1: Boom" }
    );
  });

  it("falls back to the completed-step count when no failed index is known", () => {
    toastRunOutcome("wf", { status: "failed", stepsCompleted: 1, error: "nope" }, 3, "t");
    expect(mocks.toast.error).toHaveBeenCalledWith("“wf” failed at step 2", {
      id: "t",
      description: "Step 1 was run. Nope",
    });
  });

  it("names the step that failed and links to the editor and the history", () => {
    const automation = workflow([
      { kind: "wait", delayMs: 1 },
      { kind: "send-command", command: "make" },
    ]) as unknown as Automation;
    const asked: string[] = [];
    const listen = (e: Event) => asked.push(e.type, (e as CustomEvent).detail.automationId);
    window.addEventListener(EDIT_AUTOMATION_EVENT, listen);
    window.addEventListener(SHOW_AUTOMATION_RUNS_EVENT, listen);
    toastRunOutcome(
      "wf",
      { status: "failed", stepsCompleted: 1, failedStepIndex: 1, error: "nope" },
      2,
      "t",
      automation
    );
    const [message, options] = mocks.toast.error.mock.calls[0];
    expect(message).toBe("“wf” failed at step 2 (Run command: make)");
    options.action.onClick();
    options.link.onClick();
    window.removeEventListener(EDIT_AUTOMATION_EVENT, listen);
    window.removeEventListener(SHOW_AUTOMATION_RUNS_EVENT, listen);
    expect(asked).toEqual([
      EDIT_AUTOMATION_EVENT,
      automation.id,
      SHOW_AUTOMATION_RUNS_EVENT,
      automation.id,
    ]);
  });

  it.each([
    [0, "Nope"],
    [2, "Steps 1 to 2 were run. Nope"],
  ])("says what ran before step %i failed", (failedStepIndex, description) => {
    toastRunOutcome(
      "wf",
      { status: "failed", stepsCompleted: failedStepIndex, failedStepIndex, error: "nope" },
      3,
      "t"
    );
    expect(mocks.toast.error).toHaveBeenCalledWith(expect.any(String), { id: "t", description });
  });

  it("says that nothing was run when it did not start", () => {
    toastRunOutcome(
      "wf",
      {
        status: "failed",
        stepsCompleted: 0,
        error: "step 1 is from a newer build",
        notStarted: true,
      },
      2,
      "t"
    );
    expect(mocks.toast.error.mock.calls[0][0]).toBe("“wf” was not run");
  });
});

describe("runWorkflowOnTarget — a step that waits for the user (#6025)", () => {
  const waits = () =>
    workflow([
      { kind: "send-command", command: "sudo -v" },
      { kind: "wait-for-user", message: "Type your password" } as unknown as WorkflowStep,
      { kind: "send-command", command: "ls" },
    ]);

  it("asks the user, in the terminal's own session, and goes on", async () => {
    let dismissed = 0;
    const waitForUser = vi.fn(async (_request: unknown) => {
      dismissed = mocks.toast.dismiss.mock.calls.length;
      return "continued" as const;
    });
    state = { ...state, waitForUser };
    const result = await run(waits(), { targetLabel: "prod-web" });
    expect(result.status).toBe("completed");
    expect(waitForUser.mock.calls[0][0]).toMatchObject({
      tabId: "tab-1",
      sessionId: "sess-1",
      tabTitle: "prod-web",
      automationName: "wf",
      message: "Type your password",
    });
    // No spinner while it waits: the bar says it, and the next step brings it back.
    const texts = mocks.toast.loading.mock.calls.map(([, options]) => options.description);
    expect(texts[0]).toBe("Step 1 of 3 in prod-web");
    expect(texts).not.toContain("Waiting for you");
    expect(dismissed).toBe(1);
    expect(texts[texts.length - 1]).toBe("Step 3 of 3 in prod-web");
    expect(mocks.injector).toHaveBeenCalledTimes(2);
  });

  it("the history says that nobody continued", async () => {
    state = { ...state, waitForUser: vi.fn(async () => "timed-out" as const) };
    const result = await run(waits());
    expect(result).toMatchObject({ status: "failed", failedStepIndex: 1 });
    expect(mocks.recordAutomationRun).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.stringContaining("nobody pressed Continue") })
    );
    expect(mocks.injector).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an unattended run", { unattended: true }],
    ["a run without a session", { sessionless: true }],
  ])("%s is not started, and the history says why", async (_what, extra) => {
    const waitForUser = vi.fn();
    state = { ...state, waitForUser };
    const result = await run(waits(), { ...extra, triggeredBy: "on-output-match" });
    expect(result.status).toBe("failed");
    expect(result.stepsCompleted).toBe(0);
    expect(mocks.injector).not.toHaveBeenCalled();
    expect(waitForUser).not.toHaveBeenCalled();
    expect(mocks.recordAutomationRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        origin: "on-output-match",
        error: expect.stringContaining("nobody is there"),
      })
    );
    expect(mocks.toast.error).toHaveBeenCalledTimes(1);
  });
});

describe("A stop while it types (#6926)", () => {
  const typing = () =>
    workflow([
      { kind: "send-command", command: "cd /srv" },
      {
        kind: "type-keys",
        chunks: ["g", "i", "t", "\r"].map((data) => ({ data, delayMs: 0 })),
        timing: "instant",
      } as unknown as WorkflowStep,
    ]);

  it("says the keys typed so far are on the command line, and sends nothing to clear them", async () => {
    let calls = 0;
    mocks.injector.mockImplementation(() => {
      // Stopped while the second key of the type-keys step is being typed.
      if (++calls === 3) cancelWorkflowRunById(startedRunId());
      return true;
    });
    const result = await run(typing());

    expect(result).toMatchObject({ status: "cancelled", stepsCompleted: 1, lineLeftAt: 1 });
    // No Enter, no Ctrl+U, no Ctrl+C: only what the steps typed.
    expect(mocks.injector.mock.calls.map((c) => c[1])).toEqual(["cd /srv\n", "g", "i"]);
    const [title, options] = mocks.toast.info.mock.calls[0];
    expect(title).toBe("“wf” stopped");
    expect(options.description).toContain(
      "Keys from step 2 may still be on the command line in Terminal. " +
        "Clear the line before typing there."
    );
    // The tab is not in the layout: nothing to show, only the History link.
    expect(options.action).toBeUndefined();
    expect(options.link.testId).toBe("automation-failed-history");
  });

  it("says nothing of the command line when stopped during a wait", async () => {
    const done = run(
      workflow([
        { kind: "send-command", command: "make" },
        { kind: "wait", delayMs: 60_000 },
      ])
    );
    await vi.waitFor(() => expect(mocks.injector).toHaveBeenCalled());
    cancelWorkflowRunById(startedRunId());
    const result = await done;

    expect(result.status).toBe("cancelled");
    expect(result).not.toHaveProperty("lineLeftAt");
    expect(mocks.toast.info.mock.calls[0][1].description).not.toContain("command line");
  });

  it("says nothing of the command line when the typing ended in Enter", async () => {
    mocks.injector.mockImplementation((_tab, data) => {
      if (data === "\r") cancelWorkflowRunById(startedRunId());
      return true;
    });
    const result = await run(
      workflow([
        {
          kind: "type-keys",
          chunks: ["l", "s", "\r", "x"].map((data) => ({ data, delayMs: 0 })),
          timing: "instant",
        } as unknown as WorkflowStep,
      ])
    );
    expect(result.status).toBe("cancelled");
    expect(result).not.toHaveProperty("lineLeftAt");
  });
});

describe("toastRunOutcome — keys left on the command line (#6926)", () => {
  const automation = workflow([
    { kind: "send-command", command: "cd /srv" },
    { kind: "send-command", command: "git pull" },
  ]) as unknown as Automation;

  it("offers to show the terminal, with History beside it", () => {
    const show = vi.fn();
    toastRunOutcome(
      "wf",
      { status: "cancelled", stepsCompleted: 1, lineLeftAt: 1 } as WorkflowRunResult,
      2,
      "t",
      automation,
      "bash",
      show
    );
    const [, options] = mocks.toast.info.mock.calls[0];
    expect(options.description).toBe(
      "Stopped in bash at step 2 of 2 (Run command: git pull). Step 1 was run. " +
        "Keys from step 2 may still be on the command line in bash. " +
        "Clear the line before typing there."
    );
    expect(options.action).toMatchObject({ label: "Show bash" });
    options.action.onClick();
    expect(show).toHaveBeenCalledTimes(1);
    expect(options.link.testId).toBe("automation-failed-history");
  });

  it("says nothing of the command line when nothing is left, and offers Show and History (#9030)", () => {
    toastRunOutcome(
      "wf",
      { status: "cancelled", stepsCompleted: 1 },
      2,
      "t",
      automation,
      "bash",
      vi.fn()
    );
    const [, options] = mocks.toast.info.mock.calls[0];
    expect(options.description).not.toContain("command line");
    expect(options.action.testId).toBe("automation-stopped-show");
    expect(options.link.testId).toBe("automation-failed-history");
  });
});

describe("its toast's History link opens the run's record (#9162)", () => {
  /** The run a History link asks for, once clicked. */
  function historyAsk(link: { onClick: () => void }): unknown {
    let detail: unknown;
    const listen = (e: Event) => (detail = (e as CustomEvent).detail);
    window.addEventListener(SHOW_AUTOMATION_RUNS_EVENT, listen);
    link.onClick();
    window.removeEventListener(SHOW_AUTOMATION_RUNS_EVENT, listen);
    return detail;
  }
  const recordedId = () => mocks.recordAutomationRun.mock.lastCall![0].id as string;

  it("a failed run", async () => {
    mocks.injector.mockReturnValue(false);
    const result = await run(workflow([{ kind: "send-command", command: "make" }]));
    expect(result.status).toBe("failed");
    const [, options] = mocks.toast.error.mock.calls[0];
    expect(historyAsk(options.link)).toEqual({ automationId: "wf-wf", runId: recordedId() });
    expect(result.historyRunId).toBe(recordedId());
  });

  it("a stopped run", async () => {
    mocks.injector.mockImplementation(() => {
      cancelWorkflowRunById(startedRunId());
      return true;
    });
    const result = await run(
      workflow([
        { kind: "send-command", command: "cd /srv" },
        { kind: "send-command", command: "make" },
      ])
    );
    expect(result.status).toBe("cancelled");
    const [, options] = mocks.toast.info.mock.calls[0];
    expect(historyAsk(options.link)).toEqual({ automationId: "wf-wf", runId: recordedId() });
  });

  it("an unattended run that was not run", async () => {
    await run(
      workflow([{ kind: "wait-for-user", message: "Password" } as unknown as WorkflowStep]),
      { unattended: true }
    );
    const toast = mocks.toast.failure.mock.calls[0][0];
    expect(historyAsk(toast.link)).toEqual({ automationId: "wf-wf", runId: recordedId() });
  });

  it("the lines it types mark the same record", async () => {
    const marks: string[] = [];
    const unsubscribe = subscribeAutomationTyping("tab-1", (t) => marks.push(t.runId ?? ""));
    await run(workflow([{ kind: "send-command", command: "ls" }]));
    unsubscribe();
    expect(marks).toEqual([recordedId()]);
  });
});
