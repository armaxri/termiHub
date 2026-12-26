/**
 * The toast that shows a running automation's progress (#8581), one for every
 * kind: a step-by-step run, a run that types keys, on one terminal or several.
 */
import { toast, type ToastOptions } from "@/components/ui";
import { t } from "@/i18n/catalog";

/** What a run's progress toast says and how it stops the run. */
export interface RunProgressToastSpec {
  /** The toast id; the run's outcome replaces it under the same id. */
  id: string;
  /** "Running automation “Deploy”…". */
  title: string;
  /** Stop the run, the one way every Stop does (`stopRunningAutomation`). */
  onStop: () => void;
  /**
   * The link under the description, asked again at every update: "Show
   * output" while the run's program output is held (#8584).
   */
  link?: () => ToastLink | undefined;
}

/** A toast's link (`ToastOptions.link`). */
type ToastLink = NonNullable<ToastOptions["link"]>;

/**
 * Show a run's progress toast, and return the function that updates it.
 *
 * A loading toast has no close button, so a long run, or two side by side,
 * would keep it over the terminal. It offers Stop, which stops the run (the
 * outcome toast then says how far it got), and Hide, which takes the toast off
 * screen while the run goes on: no later step brings it back, and the outcome
 * still toasts. Both take it down by id first, so the outcome toast that
 * follows under the same id is not caught by the closing one.
 */
export function runProgressToast(spec: RunProgressToastSpec): (description?: string) => void {
  let hidden = false;
  return (description) => {
    if (hidden) return;
    const link = spec.link?.();
    toast.loading(spec.title, {
      id: spec.id,
      description,
      ...(link ? { link } : {}),
      action: {
        label: t("automation.toast.stop"),
        onClick: () => {
          toast.dismiss(spec.id);
          spec.onStop();
        },
        testId: "automation-progress-stop",
      },
      // toast-decline: hide — takes the toast away; the run goes on
      cancel: {
        label: t("automation.toast.hide"),
        onClick: () => {
          hidden = true;
          toast.dismiss(spec.id);
        },
        testId: "automation-progress-hide",
      },
    });
  };
}
