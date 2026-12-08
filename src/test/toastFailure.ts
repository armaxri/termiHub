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
