/**
 * A saved select value this computer no longer offers (#6991): a WSL
 * distribution that was unregistered or renamed, a shell that was
 * uninstalled. Such a value is shown as "<value> (not found)" rather than as
 * a blank select, the select stays editable, and validation flags it, so the
 * user sees what was saved and picks the replacement.
 */

import { quoteName } from "@/utils/joinWords";

/** Whether `value` is a saved choice missing from `options`. An empty value is never stale. */
export function isStaleSelectValue(
  value: unknown,
  options: readonly { value: string }[]
): value is string {
  return typeof value === "string" && value !== "" && !options.some((o) => o.value === value);
}

/** The label a stale value shows in its select. */
export function staleSelectLabel(value: string): string {
  return `${value} (not found)`;
}

/** The line under a select whose saved value is stale, and its validation message. */
export function staleSelectMessage(value: string): string {
  return `${staleSelectGoneMessage(value)} Choose another.`;
}

/**
 * That a saved value is gone, without "Choose another.": for a list with
 * nothing else to choose, where what to do comes next (#10268).
 */
export function staleSelectGoneMessage(value: string): string {
  return `${quoteName(value)} is not available on this computer any more.`;
}
