import { StateCreator } from "zustand";

import { toast } from "@/components/ui";
import { toastInputSlip } from "@/utils/inputSlip";
import { claimWorkflowRunToast } from "./workflowRunToasts";
import type { WorkflowParamValues } from "@/services/workflowRunner";
import type { AutomationRunOrigin } from "@/types/generated/AutomationRunOrigin";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import type { Workflow, WorkflowParameter } from "@/types/workflow";

import { clearWorkflowOutputContent, dispatchWorkflowDismissOutput } from "../workflowRunBridge";
import { localProcessRefusal, localProcessRefusalToastId } from "../localProcessRefusal";
import { frontendLog } from "@/utils/frontendLog";
import { runProgressToast } from "./runProgressToast";
import type { AppState } from "../appStore";
import { getActiveTab } from "../layoutHelpers";
import { automationForRun } from "./automationStoreState";
import { automationToWorkflow, isMacroShaped } from "./automationViews";
import {
  clampFanoutConcurrency,
  describeFanoutProgress,
  resolveConnectedTargets,
  toastFanoutSummary,
  type FanoutOutcome,
  type FanoutTargetStatus,
} from "./workflowFanout";
import { refuseRun, terminalReconnecting } from "./runRefusal";
import { filterConnectedTerminalTabIds } from "../tabQueries";
import {
  runWorkflowOnTarget,
  workflowTarget,
  type LocalProcessDecision,
} from "./workflowRunOnTarget";
import {
  cancelAllWorkflowRuns,
  activeWorkflowRunCount,
  cancelWorkflowRunById,
  holdWorkflowFanout,
  stopWorkflowRunsOn,
} from "./workflowRunRegistry";
import { runAutomationOnTargets } from "@/services/automationRunner";
import { watchingRun } from "./runFinishedNotice";
import { tf } from "@/i18n/catalog";

/** UI-facing metadata describing an in-flight workflow run (#1852). */
export interface WorkflowRunState {
  /** The run's id (#3418: several runs may be in flight at once). */
  runId: string;
  /** The workflow being run. */
  workflowId: string;
  /** The workflow's name, for the progress indicator. */
  workflowName: string;
  /** The terminal tab the workflow is running against. */
  tabId: string;
  /** A human-readable name for the target terminal, when known. */
  label?: string | null;
  /** Total number of steps in the workflow. */
  total: number;
  /** Steps completed so far. */
  completed: number;
}

/** A single streamed line of a local process's output, tagged by its stream. */
export interface WorkflowRunOutputLine {
  /** Monotonic id within the current process, so React can key incremental appends. */
  id: number;
  /** Which stream produced the line. */
  stream: "stdout" | "stderr";
  /** The line of text (no trailing newline). */
  text: string;
}

/** Live status of the inline run-output surface (#1865). */
export type WorkflowRunOutputStatus = "running" | "completed" | "cancelled" | "failed";

/**
 * The inline run-output surface for a `run-local-process` step (#1865).
 *
 * Unlike {@link WorkflowRunState}, which is cleared the instant a run ends, this
 * persists after the run finishes so the streamed stdout/stderr and the final
 * exit outcome stay visible in the workflow panel until the user dismisses it or
 * starts another run. It is created lazily — only when a run actually spawns a
 * local process — so terminal-native workflows never surface an empty panel. It
 * reuses the exact `subscribeLocalProcessOutput` stream #1857 already emits; no
 * new backend channel is added.
 */
export interface WorkflowRunOutputState {
  /** The run whose program printed this output, so the panel's Stop stops only it (#8617). */
  runId?: string;
  /** The workflow whose local process produced this output. */
  workflowId: string;
  /** The workflow's name, for the panel header. */
  workflowName: string;
  /** The step that started the program, counted from 1, for the panel header (#8584). */
  step?: number;
  /** The program the (most recent) `run-local-process` step spawned. */
  program: string;
  /** The discrete arguments it was spawned with. */
  args: string[];
  /** Streamed stdout/stderr lines, in arrival order. */
  lines: WorkflowRunOutputLine[];
  /** Live status: `running` until the run reaches a terminal state. */
  status: WorkflowRunOutputStatus;
  /** The process exit code once known (`null` when killed before it reported one). */
  exitCode: number | null;
  /** `true` when the process was killed for exceeding its timeout. */
  timedOut: boolean;
  /** A human-readable failure reason when `status` is `failed`. */
  error?: string;
}

/** Options for {@link AppState.runWorkflow}. */
export interface RunWorkflowOptions {
  /** Tab to run against; defaults to the active terminal tab. */
  targetTabId?: string;
  /**
   * Run against this set of tabs instead. Takes precedence over
   * {@link targetTabId}. The targets run concurrently, at most
   * {@link concurrency} at a time (#3418). Tabs that are not connected are
   * skipped and reported; each target gets its own run-history record.
   */
  targetTabIds?: string[];
  /**
   * How many targets of a multi-target run execute at the same time (#3418),
   * clamped to `1..WORKFLOW_FANOUT_CONCURRENCY`. Defaults to the cap; `1` runs
   * them one after another.
   */
  concurrency?: number;
  /**
   * What launched the run, recorded in the persisted run history.
   * Defaults to `"manual"` (sidebar / toolbar); the palette, hotkeys and triggers
   * pass their own value.
   */
  triggeredBy?: AutomationRunOrigin;
}

/**
 * The user's choice at a local-process authorization prompt (#1857):
 * `"once"` allows this single run, `"always"` allows it and remembers what the
 * prompt said it would ({@link LocalProcessPromptState.remember}), `"cancel"` refuses (the step does not run).
 */
export type LocalProcessAuthDecision = "once" | "always" | "cancel";

/**
 * State backing the open workflow-parameter prompt, or `null` when
 * none is open. Set when a run reaches a workflow that declares parameters; the
 * prompt collects a value per parameter (pre-filled from each `default`) and
 * resolves the pending promise with the collected values, or `null` when the
 * user cancels (the run then does not start).
 */
export interface WorkflowParamPromptState {
  /** The name of the workflow requesting values, for the prompt copy. */
  workflowName: string;
  /** The parameters to collect, in declaration order. */
  parameters: WorkflowParameter[];
  /** The titles of the terminals it will run in. */
  targets: string[];
  /** The automation's steps, to say where a value is used. */
  steps: readonly AutomationStep[];
  /** Resolver wired to the pending prompt promise (`null` = cancelled). */
  resolve: (values: WorkflowParamValues | null) => void;
}

/** State backing the open local-process authorization dialog (#1857). */
export interface LocalProcessPromptState {
  /** The program the step wants to spawn, as written. */
  program: string;
  /** Refusing it does not end the run: the step continues on error. */
  goesOn?: boolean;
  /** The file that would start (#5994); the approval is for this file. */
  path: string;
  /** The discrete arguments it would be spawned with. */
  args: string[];
  /** The name of the workflow requesting it, for the prompt copy. */
  workflowName: string;
  /** The terminals of the run that asks, by title; several share one answer (#6132). */
  terminals?: string[];
  /**
   * What "always" remembers (#6019): the file with any arguments, this very
   * command of the automations in `imported`, or nothing.
   */
  remember: "program" | "command" | "nothing";
  /** The automations behind the command that are not the user's own. */
  imported: string[];
  /** The program runs whatever it is told to. */
  interpreter: boolean;
  /** Resolver wired to the pending authorization promise. */
  resolve: (decision: LocalProcessAuthDecision) => void;
}

/** A workflow the local library does not hold yet (made in another window). */
async function fetchWorkflow(
  get: () => AppState,
  workflowId: string
): Promise<Workflow | undefined> {
  const automation = await get().fetchAutomationForRun(workflowId);
  return automation && !isMacroShaped(automation) ? automationToWorkflow(automation) : undefined;
}

/**
 * Workflow Automation domain slice (#1852 / epic #1851, extracted under #2077
 * via #2881): the stored-workflow library plus the run/local-process
 * orchestration and the actions that drive them. Extracted verbatim from the
 * monolithic root store as a behavior-preserving Zustand slice — every action
 * still receives the shared `set`/`get` typed against the full {@link AppState},
 * so the public store shape and behavior are unchanged. Mirrors the macros slice
 * (#2114), which shares the same terminal-injector / active-tab / session-view
 * seams. The in-flight run + inline output-panel state is region-authoritative
 * (#2206) and lives in the `workflow-run@<clientId>` projection, driven here by
 * dispatching the `workflow.*` intents through {@link import("../workflowRunBridge")}.
 */
export interface WorkflowsSlice {
  // Workflows (#1852) — the foundation of the Workflow Automation epic (#1851).
  /** All stored workflows. */
  workflows: Workflow[];
  /**
   * Arm (`true`) or disarm (`false`) a workflow's automatic triggers (#5674)
   * without touching its trigger bindings, then refresh the list (which also
   * recompiles the output-match triggers). Rejects when the workflow is unknown
   * or the save fails; the store is unchanged then.
   */
  setWorkflowTriggersEnabled: (workflowId: string, enabled: boolean) => Promise<void>;
  /**
   * Run a stored workflow's steps against a target terminal, dispatching each
   * step through the shared `send_input` seam and surfacing live progress.
   * Defaults the target to the active terminal tab; `targetTabIds` fans out
   * across several terminals concurrently (#3418). A fresh call cancels any
   * in-flight run (or fan-out) first. Surfaces a recoverable
   * toast when the workflow is missing/empty, the target terminal is not
   * connected, or a step fails.
   */
  runWorkflow: (workflowId: string, opts?: RunWorkflowOptions) => Promise<void>;
  /**
   * Cancel in-flight workflow runs. With no `runId`, cancels everything — every
   * running target of a fan-out, and no queued target starts (#3418). With a
   * `runId`, cancels just that one target's run; its siblings keep going.
   * `reason` is what its History says stopped it (#6042). Idempotent.
   */
  cancelWorkflowRun: (runId?: string, reason?: string) => void;
  /** Dismiss the inline run-output surface (clears the projected panel + streamed
   * content). The panel's live state is projected — see {@link
   * import("@/store/useProjectedWorkflowRun").useProjectedWorkflowRun}. */
  dismissWorkflowRunOutput: () => void;
  /**
   * Pending authorization prompt for a guarded `run-local-process` step (#1857),
   * or `null` when none is open. Set when a workflow reaches such a step whose
   * program is not yet on the allowlist; resolved by the user via the dialog.
   */
  localProcessPrompt: LocalProcessPromptState | null;
  /** Resolve the open local-process authorization prompt with the user's choice. */
  resolveLocalProcessPrompt: (decision: LocalProcessAuthDecision) => void;
  /**
   * Pending workflow-parameter prompt, or `null` when none is open.
   * Set when a run starts a workflow that declares parameters; resolved by the
   * user via the prompt dialog with the collected values (or `null` to cancel).
   */
  workflowParamPrompt: WorkflowParamPromptState | null;
  /** Resolve the open workflow-parameter prompt with collected values (or `null` to cancel). */
  resolveWorkflowParamPrompt: (values: WorkflowParamValues | null) => void;
}

export const createWorkflowsSlice: StateCreator<AppState, [], [], WorkflowsSlice> = (set, get) => ({
  // Workflows (#1852)
  workflows: [],

  setWorkflowTriggersEnabled: async (workflowId, enabled) => {
    // The stored automation itself, so nothing a view cannot show is lost (#6009).
    // Right after a start the library may not be loaded yet: ask the backend on a
    // miss rather than saying a stored automation is not there (#6349).
    const stored = await get().fetchAutomationForRun(workflowId);
    if (!stored) throw new Error("Automation not found");
    // Absent means armed, so re-arming drops the key rather than storing `true`.
    const { triggersEnabled: _previous, ...rest } = stored;
    await get().saveAutomationToBackend(enabled ? rest : { ...rest, triggersEnabled: false });
  },

  runWorkflow: async (workflowId, opts) => {
    const workflow =
      get().workflows.find((w) => w.id === workflowId) ?? (await fetchWorkflow(get, workflowId));
    const state = get();
    if (!workflow) {
      toast.error("Automation not found");
      return;
    }

    // Resolve the target set: an explicit multi-target selection, an
    // explicit single tab, or the active terminal tab.
    const multi = opts?.targetTabIds !== undefined;
    const requested = multi
      ? [...new Set(opts.targetTabIds)]
      : [opts?.targetTabId ?? getActiveTab(state)?.id].filter((id): id is string => !!id);
    if (requested.length === 0) {
      // A slip, not a failure: the palette and sidebar ask where instead (#9501).
      toastInputSlip(
        multi
          ? "No terminals selected to run the automation on"
          : "No active terminal to run the automation on"
      );
      return;
    }

    // Guard: only run against connected terminal sessions (#9029). A
    // multi-target run skips (and reports) the ones that are not connected.
    // The one connected-terminal filter every run uses comes first (#9029).
    const { targets } = resolveConnectedTargets(
      state,
      filterConnectedTerminalTabIds(state, requested)
    );
    const skipped = requested.length - targets.length;
    if (targets.length === 0) {
      refuseRun(get, workflow, requested);
      return;
    }

    if (workflow.steps.length === 0) {
      // toast-policy: explains-outcome — nothing runs, and this says why
      toast.info(`Automation “${workflow.name}” has no steps to run`);
      return;
    }

    // Run local process is experimental (#5988): refused before the parameter
    // prompt, before a running run is superseded and before anything is typed.
    const refusal = localProcessRefusal(state, workflow);
    if (refusal) {
      frontendLog("workflow", `run of "${workflow.name}" refused: ${refusal}`);
      toast.error(`Automation “${workflow.name}” was not run`, {
        id: localProcessRefusalToastId(workflow.id),
        description: refusal,
      });
      return;
    }

    // Collect declared parameter values before starting the run —
    // once for the whole run, shared by every target. Cancelling the prompt
    // aborts the run before any in-flight run is disturbed. A parameter-free
    // workflow skips this entirely and runs with an empty value map.
    let paramValues: WorkflowParamValues = {};
    const parameters = workflow.parameters ?? [];
    if (parameters.length > 0) {
      const collected = await new Promise<WorkflowParamValues | null>((resolve) => {
        set({
          workflowParamPrompt: {
            workflowName: workflow.name,
            parameters,
            targets: targets.map((x) => x.title),
            steps: automationForRun(get(), workflowId)?.steps ?? [],
            resolve,
          },
        });
      });
      set({ workflowParamPrompt: null });
      if (collected === null) {
        // toast-policy: explains-outcome — the parameter prompt was dismissed, nothing runs
        toast.info(`“${workflow.name}” was not run`);
        return;
      }
      paramValues = collected;
    }

    // A fresh run stops the ones in its terminals, and the History says so; runs on
    // other terminals go on side by side (#6042).
    stopWorkflowRunsOn(
      targets.map((x) => x.id),
      tf("automation.stoppedHere", { name: workflow.name })
    );

    const triggeredBy: AutomationRunOrigin = opts?.triggeredBy ?? "manual";
    const base = { set, get, workflow, paramValues, triggeredBy };

    if (!multi) {
      const [target] = targets;
      await runWorkflowOnTarget({
        ...base,
        targetTabId: target.id,
        targetSessionId: target.sessionId,
        targetLabel: target.title,
      });
      return;
    }

    // Fan-out (#3418), on the one path runs on several terminals take
    // (#5984): the targets run concurrently — at most `concurrency` at a time, the
    // rest queued — under one shared per-target status toast. Each target is an
    // ordinary run (own run id, own history record); a failure on one target never
    // stops the others. Cancel-all stops every running target and starts no queued
    // one; a single target, running or queued, can be stopped on its own.
    const toastId = `workflow-run-${workflowId}-fanout`;
    const statuses: FanoutTargetStatus[] = targets.map(() => "queued");
    const authDecisions = new Map<string, Promise<LocalProcessDecision>>();
    const title = `Running automation “${workflow.name}” on ${targets.length} terminals…`;
    // Its Stop stops every terminal of this fan-out, as Stop all on its row does (#8581).
    const showProgress = runProgressToast({ id: toastId, title, onStop: () => fan.cancelAll() });
    const renderProgress = (note?: string) => {
      const line = describeFanoutProgress(statuses);
      showProgress(note ? `${line} — ${note}` : line);
    };
    // One clean output panel for the whole fan-out; targets then preserve it. A run
    // beside it in another terminal keeps its panel (#6042).
    if (activeWorkflowRunCount() === 0) {
      clearWorkflowOutputContent();
      void dispatchWorkflowDismissOutput();
    }
    claimWorkflowRunToast(toastId);
    renderProgress();

    // A target is stopped only after the fan-out started, so `fan` is there by then.
    const parts = targets.map((target, index) =>
      workflowTarget(
        {
          ...base,
          targetTabId: target.id,
          targetSessionId: target.sessionId,
          targetLabel: target.title,
          fanout: {
            authDecisions,
            terminals: targets.map((x) => x.title),
            onProgress: (_completed, retryNote) =>
              renderProgress(retryNote ? `${target.title}: ${retryNote}` : undefined),
          },
        },
        () => fan.cancel(index)
      )
    );
    const settled = (index: number, status: FanoutTargetStatus) => {
      statuses[index] = status;
      renderProgress();
    };
    const fan = runAutomationOnTargets(
      parts[0].automation,
      targets,
      async (_target, index) => {
        settled(index, "running");
        const deps = await parts[index].start();
        if ("notRun" in deps) settled(index, deps.notRun.status);
        return deps;
      },
      {
        concurrency: clampFanoutConcurrency(opts?.concurrency),
        paramValues,
        hooksFor: (index) => parts[index].hooks,
        settle: (index, result) => parts[index].settle(result),
        onTargetEnd: (index, result) => settled(index, result.status),
      }
    );
    // What stopped a target before its turn, for its History (#6133).
    const notRunReasons = new Map<number, string>();
    const forget = holdWorkflowFanout(
      targets.map((x) => x.id),
      {
        cancel: (index, reason) => {
          if (reason !== undefined && !notRunReasons.has(index)) notRunReasons.set(index, reason);
          fan.cancel(index);
        },
        cancelAll: () => fan.cancelAll(),
      }
    );
    const results = await fan.done;
    forget();
    // A target stopped before its turn never started: it says so in the History.
    results.forEach((result, index) => {
      if (result === undefined) results[index] = parts[index].notRun(notRunReasons.get(index));
    });
    const outcomes: FanoutOutcome[] = [];
    results.forEach((result, index) => {
      if (!result) return;
      const tabId = targets[index].id;
      // A dropped link on a terminal that is coming back says so (#9030).
      const reconnecting = result.status === "failed" && terminalReconnecting(get(), tabId);
      outcomes.push({
        title: targets[index].title,
        tabId,
        result,
        ...(reconnecting ? { reconnecting } : {}),
      });
    });
    toastFanoutSummary(
      workflow.name,
      outcomes,
      targets.length,
      skipped,
      toastId,
      parts[0].automation,
      watchingRun(
        get(),
        targets.map((x) => x.id)
      )
    );
  },

  cancelWorkflowRun: (runId, reason) => {
    if (runId !== undefined) {
      cancelWorkflowRunById(runId, reason);
      return;
    }
    cancelAllWorkflowRuns();
  },

  dismissWorkflowRunOutput: () => {
    // Clear the frontend-owned streamed content and dismiss the projected panel
    // (the region is authoritative for the panel's presence + status).
    clearWorkflowOutputContent();
    void dispatchWorkflowDismissOutput();
  },

  localProcessPrompt: null,
  resolveLocalProcessPrompt: (decision) => {
    const prompt = get().localProcessPrompt;
    if (!prompt) return;
    // Clear first so a second click cannot double-resolve the promise.
    set({ localProcessPrompt: null });
    prompt.resolve(decision);
  },

  workflowParamPrompt: null,
  resolveWorkflowParamPrompt: (values) => {
    const prompt = get().workflowParamPrompt;
    if (!prompt) return;
    // Clear first so a second submit/cancel cannot double-resolve the promise.
    set({ workflowParamPrompt: null });
    prompt.resolve(values);
  },
});
