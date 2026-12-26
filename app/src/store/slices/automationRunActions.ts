/**
 * What a failed run offers (#6026): its automation's editor and its runs. The
 * stores that raise the toast must not import the views, so they ask for them.
 */
import type { ToastOptions } from "@/components/ui";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import type { RunFailureText } from "@/components/AutomationSidebar/runFailureText";

/** Open the editor of an automation. `AutomationEditorHost` does it. */
export const EDIT_AUTOMATION_EVENT = "termihub:edit-automation";
/** Show an automation's runs in the History. `AutomationEditorHost` does it. */
export const SHOW_AUTOMATION_RUNS_EVENT = "termihub:show-automation-runs";

/** Ask where to run an automation again. `AutomationEditorHost` does it. */
export const RUN_AUTOMATION_AGAIN_EVENT = "termihub:run-automation-again";

/** A toast's button or link. */
type ToastAction = NonNullable<ToastOptions["action"]>;

/** Show a run's program output in the Automations view. `AutomationEditorHost` does it. */
export const SHOW_RUN_OUTPUT_EVENT = "termihub:show-run-output";

/**
 * The "Show output" link of a run's toast (#8584): it brings the Automations
 * view to the front with the output of the program the run started. Offer it
 * only while that output is still held ({@link import("@/store/workflowRunBridge").runOutputHeld}).
 */
export function showRunOutputLink(): ToastAction {
  return {
    label: "Show output",
    testId: "automation-show-output",
    onClick: () => window.dispatchEvent(new CustomEvent(SHOW_RUN_OUTPUT_EVENT)),
  };
}

/** The step a failed run stopped at, for its editor to open on (#8295). */
export interface FailedStep {
  /** Its path, as the editor's rows name it (`2`, `2-then-1`). */
  path: string;
  /** Why it failed there, shown at the top of the step. */
  note?: string;
}

/** The detail all of them carry. */
export interface AutomationEventDetail {
  automationId: string;
  /** For the editor: the step to open on. */
  step?: FailedStep;
  /** For Run again…: the terminals to pick, the ones a run failed in (#8583). */
  targetTabIds?: string[];
  /** For the History: the run to open and focus there (#9162). */
  runId?: string;
}

function ask(
  event: string,
  automationId: string,
  extra: Omit<AutomationEventDetail, "automationId"> = {}
): void {
  const detail: AutomationEventDetail = { automationId, ...extra };
  window.dispatchEvent(new CustomEvent(event, { detail }));
}

/**
 * A step path's number as the user counts: `3` for the third step, `3.2` for
 * the second step inside it, whichever of its lists ("Then", "Else", "Do")
 * that sits in (#8326).
 */
export function stepPathNumber(path: string): string {
  return path
    .split("-")
    .filter((_, i) => i % 2 === 0)
    .map((part) => Number(part) + 1)
    .join(".");
}

/** "Edit step 3", "Edit step 3.2" inside a conditional or loop; "Edit" without one. */
export function editStepLabel(step?: FailedStep): string {
  return step ? `Edit step ${stepPathNumber(step.path)}` : "Edit";
}

/** The step at an editor row path (`2`, `2-then-1`) in `steps`, if there is one. */
export function automationStepAt(
  steps: readonly AutomationStep[],
  path: string
): AutomationStep | undefined {
  const parts = path.split("-");
  let list: readonly AutomationStep[] | undefined = steps;
  for (let i = 0; i < parts.length; i += 2) {
    if (!list || !/^\d+$/.test(parts[i])) return undefined;
    const step: AutomationStep | undefined = list[Number(parts[i])];
    if (!step || i + 1 >= parts.length) return step;
    const name = parts[i + 1];
    list =
      step.kind === "conditional" && (name === "then" || name === "else")
        ? step[name]
        : step.kind === "loop" && name === "body"
          ? step.body
          : undefined;
  }
  return undefined;
}

/**
 * The path of the step a run failed at, as the editor opens it: the recorded
 * path while it still names a step under the top-level step `index`, else that
 * top-level step (a record from before #8326 keeps only the index); `undefined`
 * when not even that exists.
 */
export function failedStepPath(
  steps: readonly AutomationStep[],
  index: number,
  path?: string
): string | undefined {
  if (path && path.split("-")[0] === String(index) && automationStepAt(steps, path)) return path;
  return index < steps.length ? String(index) : undefined;
}

/** What a failed run's toast offers besides how it failed (#6026, #8295). */
export interface FailedRunOffer {
  /** Running it again can help: nothing in the automation needs changing. */
  again?: boolean;
  /** The step it failed at, when known: its editor opens there. */
  step?: FailedStep;
  /**
   * Running it again can help, but so can changing that step: "Edit step N"
   * takes the place of History as the toast's link, and the sidebar still
   * shows the History.
   */
  fixInStep?: boolean;
  /**
   * The terminals it failed in, of a run on several: Run again… picks only
   * them (#8583).
   */
  targets?: readonly string[];
  /** Its record in the History, which the History link opens (#9162). */
  runId?: string;
}

/** One of the two ways on from a failed run: another run, or its editor. */
export type FailedRunWay = "again" | "edit";

/**
 * Whether running a failed run again can help, from the words of each
 * terminal it failed in ({@link import("@/components/AutomationSidebar/runFailureText").describeFailedRun}):
 * only when nothing in the automation needs changing for any of them. Whether
 * changing the step can help too, when it can for all of them (#8295). The
 * one decision the failure toast and the History both act on (#9303).
 */
export function failedRunChoice(
  words: readonly (RunFailureText | null | undefined)[]
): Required<Pick<FailedRunOffer, "again" | "fixInStep">> {
  return {
    again: words.every((w) => w?.retryable === true),
    fixInStep: words.every((w) => w?.fixInStep === true),
  };
}

/**
 * The two ways on from a failed run, the one to lead with first (#6026,
 * #9303): **Run again…** when running it again can help, else its editor. The
 * toast's action is the first; the History's run details and row menu show
 * both in this order.
 */
export function failedRunWays(again: boolean): readonly [FailedRunWay, FailedRunWay] {
  return again ? ["again", "edit"] : ["edit", "again"];
}

/**
 * The **History** link of a run's toast (#6026): the Automations view with the
 * automation's runs, where each run offers its editor at the failed step, Run
 * again… and Show output. With the run's record, `runId`, the History scrolls
 * to that run, opens it and focuses its row (#9162).
 */
export function automationHistoryLink(automationId: string, runId?: string): ToastAction {
  return {
    label: "History",
    testId: "automation-failed-history",
    onClick: () => ask(SHOW_AUTOMATION_RUNS_EVENT, automationId, runId ? { runId } : {}),
  };
}

/**
 * The two ways on from a failed run (#6026, #9123): the toast's action is its
 * editor at the failed step or another run, and its link leads to its runs. A
 * failure that changing the step can fix offers "Run again…" with "Edit step
 * N" as the link. Neither is a decline, so neither sits in `cancel` (#9110). A
 * run that holds its program's output gives the toast **Show output** as the
 * link instead ({@link showRunOutputLink}); its History row still offers the
 * editor and the History.
 */
export function failedRunActions(
  automationId: string,
  offer: boolean | FailedRunOffer = false
): Pick<ToastOptions, "action" | "link"> {
  const {
    again = false,
    step,
    fixInStep = false,
    targets,
    runId,
  } = typeof offer === "boolean" ? { again: offer } : offer;
  const edit = {
    label: editStepLabel(step),
    testId: "automation-failed-edit",
    onClick: () => ask(EDIT_AUTOMATION_EVENT, automationId, step ? { step } : {}),
  };
  return {
    action:
      failedRunWays(again)[0] === "again"
        ? {
            label: "Run again…",
            testId: "automation-failed-again",
            onClick: () =>
              ask(
                RUN_AUTOMATION_AGAIN_EVENT,
                automationId,
                targets?.length ? { targetTabIds: [...targets] } : {}
              ),
          }
        : edit,
    link:
      again && fixInStep && step
        ? { ...edit, testId: "automation-failed-edit-step" }
        : automationHistoryLink(automationId, runId),
  };
}
