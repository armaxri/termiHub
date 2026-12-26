/**
 * The tab-strip "running automation" badge (#5818, slice 5; replaces the
 * multi-target "receiving macro" marker of #3446).
 *
 * Every terminal an automation is typing into carries one badge, whatever
 * started it: a macro played on one or several terminals, a workflow run by
 * hand, by a trigger or by a schedule. The badge names the automation and its
 * progress on that terminal and stops the run there. Macro playback state is
 * this window's own (`macroPlayback`); workflow runs come from the
 * authoritative `workflow-run` region.
 */
import type { AutomationWait } from "@/store/slices/automationWaitSlice";
import { currentStep, stepProgress, typedPercent, typedProgress } from "@/utils/runProgress";
import { tf } from "@/i18n/catalog";
import type { MacroPlaybackState, WorkflowRunState } from "@/store/appStore";

/** How the badge's Stop reaches the run. */
export type RunningAutomationStop = { kind: "macro" } | { kind: "workflow"; runId: string };

/** What a tab's badge shows. */
export interface RunningAutomationInfo {
  /** The automation's name. */
  name: string;
  /** How far it is there, short: "2/3" is step 2 of 3, "50 %" of the keys. */
  progress: string;
  /** The same as a sentence: "step 2 of 3", "50 % typed". */
  progressText: string;
  /** It waits for the user there (#6025). */
  waiting: boolean;
  /** How to stop it on this terminal. */
  stop: RunningAutomationStop;
}

/**
 * The badge for `tabId`, or `null` when no automation is typing into it. A
 * macro wins over a workflow on the same tab (only one can type at a time in
 * practice; a workflow run is skipped while a macro plays). A **pure** helper.
 */
export function runningAutomationOnTab(
  playback: MacroPlaybackState | null,
  workflowRuns: readonly WorkflowRunState[],
  tabId: string,
  waits: readonly Pick<AutomationWait, "runId">[] = []
): RunningAutomationInfo | null {
  if (playback) {
    const targets = playback.targetTabIds;
    const onTab = targets ? targets.includes(tabId) : playback.tabId === tabId;
    if (onTab) {
      const typed = playback.targetProgress?.[tabId] ?? playback.played;
      return {
        name: playback.macroName,
        progress: `${typedPercent(typed, playback.total)} %`,
        progressText: typedProgress(typed, playback.total),
        waiting: false,
        stop: { kind: "macro" },
      };
    }
  }
  const run = workflowRuns.find((r) => r.tabId === tabId);
  if (!run) return null;
  return {
    name: run.workflowName,
    progress: `${currentStep(run.completed, run.total)}/${run.total}`,
    progressText: stepProgress(run.completed, run.total).toLowerCase(),
    waiting: waits.some((w) => w.runId === run.runId),
    stop: { kind: "workflow", runId: run.runId },
  };
}

/**
 * The automations running on `tabIds` (#9028), one per tab that has one, in
 * the order of `tabIds`: what a close of those tabs stops. A **pure** helper.
 */
export function runningAutomationsOnTabs(
  playback: MacroPlaybackState | null,
  workflowRuns: readonly WorkflowRunState[],
  tabIds: readonly string[]
): RunningAutomationInfo[] {
  return tabIds.flatMap((tabId) => {
    const info = runningAutomationOnTab(playback, workflowRuns, tabId);
    return info ? [info] : [];
  });
}

/** What a close stops, for its confirmation (#9028): `“Deploy” (step 2 of 5)`. */
export function runningAutomationPhrase(
  info: Pick<RunningAutomationInfo, "name" | "progressText">
): string {
  return `“${info.name}” (${info.progressText})`;
}

/** The badge's accessible name: `Running automation “Deploy” (step 2 of 5)`. */
export function runningAutomationLabel(info: RunningAutomationInfo): string {
  if (info.waiting) return `Automation “${info.name}” waits for you`;
  return `Running automation “${info.name}” (${info.progressText})`;
}

/** The store actions that stop a run, for {@link stopRunningAutomation}. */
export interface RunStopActions {
  cancelWorkflowRun: (runId?: string, reason?: string) => void;
  cancelMacroPlayback: () => void;
  cancelMacroPlaybackOnTab: (tabId: string, reason?: string) => void;
}

/**
 * Stop a running automation (#8581): the one path every Stop takes — the tab
 * badge and its menu, the Automations sidebar row, the terminal toolbar chip,
 * the palette's Run/Stop automation and the progress toast — whether the run
 * types keys or runs steps. A step-by-step run stops by its id. A playback that
 * types keys stops on `tabId` only, or on every terminal it types into when no
 * terminal is named (the toolbar chip says in how many).
 */
export function stopRunningAutomation(
  actions: RunStopActions,
  stop: RunningAutomationStop,
  tabId?: string
): void {
  if (stop.kind === "workflow") actions.cancelWorkflowRun(stop.runId);
  else if (tabId !== undefined) actions.cancelMacroPlaybackOnTab(tabId);
  else actions.cancelMacroPlayback();
}

/** The run the terminal toolbar's Stop chip and "…" row stop, in words. */
export interface ActiveTerminalRun {
  /**
   * The chip, the "…" row and the palette (#8735): `Stop “Deploy” (50 % typed)`,
   * `Stop “Health check” (step 2 of 3)`.
   */
  chipLabel: string;
  /** How to stop it, for {@link stopRunningAutomation} (no terminal: every one). */
  stop: RunningAutomationStop;
}

/**
 * What the toolbar's Stop chip, its "…" row and the palette's Run/Stop
 * automation stop (#8581): the playback that types keys (one per window, on as
 * many terminals as it was started on), otherwise the step-by-step run in the
 * active terminal. `null` when neither runs. A **pure** helper.
 */
export function activeTerminalRun(
  playback: MacroPlaybackState | null,
  workflowRuns: readonly WorkflowRunState[],
  activeTabId: string | null | undefined
): ActiveTerminalRun | null {
  if (playback) {
    const terminals = playback.targetTabIds?.length ?? 1;
    const percent = typedPercent(playback.played, playback.total);
    return {
      chipLabel:
        terminals > 1
          ? tf("terminalToolbar.chip.playbackSeveral", {
              name: playback.macroName,
              count: terminals,
            })
          : tf("terminalToolbar.chip.playback", { name: playback.macroName, percent }),
      stop: { kind: "macro" },
    };
  }
  const run = activeTabId ? workflowRuns.find((r) => r.tabId === activeTabId) : undefined;
  if (!run) return null;
  const progress = stepProgress(run.completed, run.total).toLowerCase();
  return {
    chipLabel: tf("terminalToolbar.chip.run", { name: run.workflowName, progress }),
    stop: { kind: "workflow", runId: run.runId },
  };
}
