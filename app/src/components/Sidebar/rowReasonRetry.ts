/**
 * The sidebar's one rule for "try again" on a failed row's reason line
 * (#8415, #9167): Retry (a service) or Reconnect (an agent) is offered only
 * when no step fixes the failure. Trying again before a fix fails again; with
 * nothing to fix, trying again is what usually helps (a drop, a timeout).
 */

/** A next step, and whether it fixes the failure. */
export interface RowReasonFixable {
  fix?: boolean;
}

/** Whether a reason line with `steps` offers trying again: none of them is a fix. */
export function offersRetry(steps: readonly RowReasonFixable[]): boolean {
  return !steps.some((step) => step.fix);
}
