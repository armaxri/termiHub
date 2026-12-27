/**
 * The toast that shows a running automation's progress (#8581), one for every
 * kind: a step-by-step run, a run that types keys, on one terminal or several.
 * It is the shared progress toast (`toast.progress`, #9497) with Stop.
 */
import { toast, type ToastOptions } from "@/components/ui";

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
 * Show a run's progress toast, and return the function that updates it with
 * the current step. Its Stop stops the run (the outcome toast then says how
 * far it got); its Hide takes it off screen while the run goes on, and no
 * later step brings it back (`toast.progress`).
 */
export function runProgressToast(spec: RunProgressToastSpec): (description?: string) => void {
  return (description) => {
    toast.progress({
      id: spec.id,
      title: spec.title,
      description,
      link: spec.link?.(),
      onStop: spec.onStop,
      stopTestId: "automation-progress-stop",
      hideTestId: "automation-progress-hide",
    });
  };
}
