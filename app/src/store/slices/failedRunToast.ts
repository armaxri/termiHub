/**
 * The one failed-run toast (#8583). Every run failure says it the same way: a
 * step-by-step run on one terminal or many, and a typed-keys run on one or
 * many. The title names the step it failed at when there is one, the reason
 * and the next step come from {@link describeFailedRun}, and the buttons from
 * {@link failedRunActions}.
 */
import { toast, type ToastOptions } from "@/components/ui";
import { stepFullLabel, stepLabel } from "@/components/AutomationEditor/stepText";
import { describeFailedRun } from "@/components/AutomationSidebar/runFailureText";
import type { WorkflowRunResult } from "@/services/workflowRunner";
import type { AutomationStep } from "@/types/generated/AutomationStep";

import {
  automationStepAt,
  failedRunActions,
  failedStepPath,
  stepPathNumber,
} from "./automationRunActions";
import { noticeRunFailed } from "./runFinishedNotice";
import { keepWorkflowRunFailure } from "./workflowRunToasts";

/** What a failed run's toast reads of its result. */
export type FailedRunResult = Pick<
  WorkflowRunResult,
  | "stepsCompleted"
  | "failedStepIndex"
  | "failedStepPath"
  | "error"
  | "failure"
  | "notStarted"
  | "historyRunId"
>;

/**
 * The automation a run failed in: its id, with its steps when its toast can
 * name them. A typed-keys run passes only its id: it types parts, not steps.
 */
export type FailedRunAutomation = string | { id: string; steps?: readonly AutomationStep[] };

/** One terminal a run failed in. */
export interface FailedTarget {
  /** How it ended there. */
  result: FailedRunResult;
  /** The terminal's title. */
  title?: string;
  /** The terminal's tab, so Run again… can pick it (#8583). */
  tabId?: string;
  /** It is reconnecting on its own: a dropped link says a reconnect is in progress (#9030). */
  reconnecting?: boolean;
}

/** A failed run, for {@link toastFailedRun}. */
export interface FailedRunToast {
  /** The automation's name. */
  name: string;
  /** The toast to replace (the run's progress toast). */
  id: string;
  /** The automation, for the buttons; none without it. */
  automation?: FailedRunAutomation;
  /** The terminals it failed in: one for a single run. */
  failed: readonly FailedTarget[];
  /**
   * A run on several terminals: how they all ended ("1 of 2 completed, 1
   * failed"). Its toast names the terminals that failed.
   */
  summary?: string;
  /** A link under the description, such as **Show output** to its program's output (#8584). */
  link?: ToastOptions["link"];
}

/**
 * " (Run command: make)": what a step is, so the user need not count in the
 * editor. Short (#8082): a local process by its program, a long summary cut.
 */
export function stepWhat(step: AutomationStep): string {
  return ` (${stepLabel(step)})`;
}

/** The whole step for a toast's details, when {@link stepWhat} had to shorten it (#8082). */
function stepDetails(step: AutomationStep | undefined): string[] | undefined {
  if (!step) return undefined;
  const full = stepFullLabel(step);
  return full === stepLabel(step) ? undefined : [full];
}

/** "Step 1 was run." / "Steps 1 to 3 were run.": what a failed run did before. */
export function ranBefore(failedIndex: number | undefined, result: FailedRunResult): string {
  if (result.notStarted || failedIndex === undefined || failedIndex === 0) return "";
  return failedIndex === 1 ? "Step 1 was run." : `Steps 1 to ${failedIndex} were run.`;
}

/** "1 terminal" / "2 terminals" — never the lazy "terminal(s)" (#5635). */
function terminalCount(n: number): string {
  return `${n} terminal${n === 1 ? "" : "s"}`;
}

/** Where a run failed: its step, when the run counts steps. */
interface FailedAt {
  /** The 0-based top-level step, when known. */
  index?: number;
  /** Its editor path (`2`, `2-then-1`), when the automation's steps are known. */
  path?: string;
  /** That step. */
  step?: AutomationStep;
  /** "2", "2.1": the step as the user counts, when known. */
  number?: string;
}

function failedAt(steps: readonly AutomationStep[] | undefined, result: FailedRunResult): FailedAt {
  if (result.notStarted) return {};
  // A typed-keys run counts typed parts, not steps: it names none.
  if (!steps && result.failedStepIndex === undefined) return {};
  const index = result.failedStepIndex ?? result.stepsCompleted;
  // Inside a conditional or loop, the step in it (#8326).
  const path = steps ? failedStepPath(steps, index, result.failedStepPath) : undefined;
  const step = steps && path ? automationStepAt(steps, path) : undefined;
  return { index, path, step, number: path ? stepPathNumber(path) : String(index + 1) };
}

/**
 * Show the toast of a failed run (#8583). One terminal: "“Deploy” failed at
 * step 2 (Wait for output: deployed)". Several: the same, "on web-1, web-2",
 * when every one failed at that step, with **Edit step 2** as a single run
 * offers it; **Run again…** then picks only the terminals that failed. The
 * failure stays until dismissed, and asks for attention in a background window.
 */
export function toastFailedRun({
  name,
  id,
  automation,
  failed,
  summary,
  link,
}: FailedRunToast): void {
  const automationId = typeof automation === "string" ? automation : automation?.id;
  const steps = typeof automation === "string" ? undefined : automation?.steps;
  const at = failed.map((f) => failedAt(steps, f.result));
  // One wording of why and what next per terminal, shared with the History (#7158).
  const words = failed.map((f) =>
    describeFailedRun(f.result, f.reconnecting ? { reconnecting: true } : {})
  );
  const reasons = words.map((w) => w?.reason ?? "Failed.");
  const notStarted = failed.length > 0 && failed.every((f) => f.result.notStarted);
  // The step every terminal failed at, if they all failed at one.
  const shared =
    at[0]?.number !== undefined && at.every((a) => a.number === at[0].number) ? at[0] : undefined;
  const titles = failed.map((f) => f.title ?? "the terminal");
  const fanout = summary !== undefined;
  const who = !fanout
    ? ""
    : ` on ${titles.length <= 3 ? titles.join(", ") : terminalCount(titles.length)}`;

  const title = notStarted
    ? `“${name}” was not run${who}`
    : shared
      ? `“${name}” failed at step ${shared.number}${shared.step ? stepWhat(shared.step) : ""}${who}`
      : `“${name}” failed${fanout ? who : failed[0]?.title ? ` in ${failed[0].title}` : ""}`;

  // Terminals that failed for the same reason are named together, so the
  // reason, which a failure toast cuts when long, says the most it can. A
  // title that names them all already leaves a single reason bare.
  const byReason = new Map<string, string[]>();
  reasons.forEach((reason, i) =>
    byReason.set(reason, [...(byReason.get(reason) ?? []), titles[i]])
  );
  const bare = !fanout || (byReason.size === 1 && titles.length <= 3);
  const why = [...byReason].map(([reason, names]) =>
    bare ? reason : `${names.join(", ")}: ${reason}`
  );
  const reason = [
    fanout ? `${summary}.` : "",
    shared ? ranBefore(shared.index, failed[0].result) : "",
    ...(fanout || words[0] ? why : []),
  ]
    .filter(Boolean)
    .join(" ");
  // What to do, each step once: terminals that failed alike say it once.
  const next = [...new Set(words.flatMap((w) => (w?.next ? [w.next] : [])))].join(" ");

  // Run again… when nothing in the automation needs changing for any of them;
  // else its editor, opened at the step they failed at (#8295).
  const tabIds = failed.flatMap((f) => (f.tabId ? [f.tabId] : []));
  const runId = failed.find((f) => f.result.historyRunId)?.result.historyRunId;
  const actions = automationId
    ? failedRunActions(automationId, {
        again: words.every((w) => w?.retryable === true),
        fixInStep: words.every((w) => w?.fixInStep === true),
        step:
          shared?.step && shared.path
            ? {
                path: shared.path,
                ...(byReason.size === 1 && words[0]?.reason ? { note: words[0].reason } : {}),
              }
            : undefined,
        // Run again on the terminals that failed, not the last choice (#8583).
        ...(fanout && tabIds.length === failed.length ? { targets: tabIds } : {}),
        // History opens at its record: the first terminal it failed in (#9162).
        ...(runId ? { runId } : {}),
      })
    : {};
  toast.failure({
    title,
    reason: reason || undefined,
    next: next || undefined,
    // The whole command line, which the title names by its program only.
    details: stepDetails(shared?.step),
    id,
    ...actions,
    ...(link ? { link } : {}),
  });
  keepWorkflowRunFailure(id);
  noticeRunFailed();
}
