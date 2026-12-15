import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureReason } from "@/components/ui/Toast/failureReason";

/**
 * The one line a `toast.failure` call reads as on screen (#6903): its title,
 * then " — " and the description the reason maps to, when there is one.
 *
 * Tests that mock the toast hub route `failure` through their `toast.error`
 * spy with it (`failure: (f) => toastError(failureLine(f))`), so they assert
 * both the title and the reason in one string, and an error-free path still
 * shows no error toast at all.
 */
export function failureLine(failure: ToastFailure): string {
  const { description } = failureReason(failure.reason);
  return description ? `${failure.title} — ${description}` : failure.title;
}

/**
 * Report `failure` to a test's `toast.error` spy as one line (see
 * {@link failureLine}), with `{ id }` as the options when it replaces a toast
 * in place. A toast mock adds `failure: (f) => failureTo(toastError, f)`.
 */
export function failureTo(
  error: (message: string, opts?: { id: string | number }) => unknown,
  failure: ToastFailure
): unknown {
  const line = failureLine(failure);
  return failure.id === undefined ? error(line) : error(line, { id: failure.id });
}
