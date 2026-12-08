import { backendErrorMessage } from "@/utils/backendErrorCode";

/** Longest description a failure toast shows; longer reasons are cut. */
export const FAILURE_REASON_MAX = 200;

/**
 * The description line for a failure's `reason`: its human message, first line
 * only, cut to {@link FAILURE_REASON_MAX}. `undefined` when there is none.
 * The second value is the full text when it had to be shortened.
 */
export function failureReason(reason: unknown): {
  description: string | undefined;
  full: string | undefined;
} {
  if (reason === undefined || reason === null) return { description: undefined, full: undefined };
  const text = backendErrorMessage(reason).trim();
  if (text === "") return { description: undefined, full: undefined };
  const first = text.split(/\r?\n/, 1)[0].trim();
  const cut =
    first.length > FAILURE_REASON_MAX ? `${first.slice(0, FAILURE_REASON_MAX - 1)}…` : first;
  return { description: cut, full: cut === text ? undefined : text };
}
