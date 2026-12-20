/**
 * What a failed run offers (#6026): its automation's editor and its runs. The
 * stores that raise the toast must not import the views, so they ask for them.
 */
import type { ToastOptions } from "@/components/ui";

/** Open the editor of an automation. `AutomationEditorHost` does it. */
export const EDIT_AUTOMATION_EVENT = "termihub:edit-automation";
/** Show an automation's runs in the History. `AutomationEditorHost` does it. */
export const SHOW_AUTOMATION_RUNS_EVENT = "termihub:show-automation-runs";

/** Ask where to run an automation again. `AutomationEditorHost` does it. */
export const RUN_AUTOMATION_AGAIN_EVENT = "termihub:run-automation-again";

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
}

function ask(event: string, automationId: string, step?: FailedStep): void {
  const detail: AutomationEventDetail = step ? { automationId, step } : { automationId };
  window.dispatchEvent(new CustomEvent(event, { detail }));
}

/** "Edit step 3" for a step path's top-level step, "Edit" without one. */
export function editStepLabel(step?: FailedStep): string {
  return step ? `Edit step ${Number(step.path.split("-")[0]) + 1}` : "Edit";
}

/** What a failed run's toast offers besides how it failed (#6026, #8295). */
export interface FailedRunOffer {
  /** Running it again can help: nothing in the automation needs changing. */
  again?: boolean;
  /** The step it failed at, when known: its editor opens there. */
  step?: FailedStep;
  /**
   * Running it again can help, but so can changing that step: "Edit step N"
   * takes the place of History, which the sidebar still shows.
   */
  fixInStep?: boolean;
}

/**
 * The two ways on from a failed run, as a toast's buttons: its editor at the
 * failed step or another run, and its runs. A failure that changing the step
 * can fix offers "Run again…" and "Edit step N".
 */
export function failedRunActions(
  automationId: string,
  offer: boolean | FailedRunOffer = false
): Pick<ToastOptions, "action" | "cancel"> {
  const {
    again = false,
    step,
    fixInStep = false,
  } = typeof offer === "boolean" ? { again: offer } : offer;
  const edit = {
    label: editStepLabel(step),
    testId: "automation-failed-edit",
    onClick: () => ask(EDIT_AUTOMATION_EVENT, automationId, step),
  };
  return {
    action: again
      ? {
          label: "Run again…",
          testId: "automation-failed-again",
          onClick: () => ask(RUN_AUTOMATION_AGAIN_EVENT, automationId),
        }
      : edit,
    cancel:
      again && fixInStep && step
        ? { ...edit, testId: "automation-failed-edit-step" }
        : {
            label: "History",
            testId: "automation-failed-history",
            onClick: () => ask(SHOW_AUTOMATION_RUNS_EVENT, automationId),
          },
  };
}
