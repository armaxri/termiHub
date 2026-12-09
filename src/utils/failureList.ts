import { tf } from "@/i18n/catalog";
import { backendErrorMessage } from "@/utils/backendErrorCode";

/** One thing that failed, and why. */
export interface NamedFailure {
  name: string;
  /** Why it failed; empty when unknown. */
  reason: string;
}

/** The most failures a toast names in its description before the rest go behind Details. */
export const INLINE_FAILURES_MAX = 3;

/** The longest inline list; a longer one is named briefly and listed behind Details. */
const INLINE_LIST_MAX = 150;

/** The text a failure toast shows for a list of failures (#7197). */
export interface FailureListText {
  /** For the description line: the names and reasons, or the first names when long. */
  list: string;
  /** Each failure as "name: reason", for the toast's Details; absent when `list` says it all. */
  details?: string[];
}

/** `name (reason)`, or just the name without a reason. */
function withReason(name: string, reason: string): string {
  return reason ? `${name} (${reason})` : name;
}

/**
 * The failures as a failure toast says them (#7197). A short list is said in
 * full: "web1, web2, db (permission denied)" when they share a reason, else
 * "web1 (disk full), web2 (permission denied)". A longer one names the first
 * {@link INLINE_FAILURES_MAX} ("web1, web2, db and 4 more") and lists every
 * failure with its reason behind the toast's Details.
 */
export function failureListText(failures: readonly NamedFailure[]): FailureListText {
  const reasons = new Set(failures.map((f) => f.reason));
  const names = failures.map((f) => f.name);
  const inline =
    reasons.size === 1
      ? withReason(names.join(", "), failures[0]?.reason ?? "")
      : failures.map((f) => withReason(f.name, f.reason)).join(", ");
  if (failures.length <= INLINE_FAILURES_MAX && inline.length <= INLINE_LIST_MAX) {
    return { list: inline };
  }
  const shown = names.slice(0, INLINE_FAILURES_MAX).join(", ");
  const rest = failures.length - INLINE_FAILURES_MAX;
  return {
    list: rest > 0 ? tf("failureList.more", { names: shown, count: rest }) : shown,
    details: failures.map((f) => (f.reason ? `${f.name}: ${f.reason}` : f.name)),
  };
}

/**
 * A backend "<id>: <reason>" line (the host-key import's `skipped`) as a
 * {@link NamedFailure}. The id may hold ":" itself, never ": ".
 */
export function parseNamedFailure(line: string): NamedFailure {
  const at = line.indexOf(": ");
  return at < 0
    ? { name: line.trim(), reason: "" }
    : { name: line.slice(0, at).trim(), reason: line.slice(at + 2).trim() };
}

/** Why something failed, as one line for a {@link NamedFailure}: the error's human message. */
export function failureReasonLine(err: unknown): string {
  return backendErrorMessage(err).trim().split(/\r?\n/, 1)[0].trim();
}
