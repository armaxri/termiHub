/**
 * The one formatter of a failed automation run (#7158): its failure kind as a
 * reason in product words, the next step, and whether running it again can
 * help. The run's toast, the History's Why / What to do and the schedule
 * failure lines all use it, so they say the same thing.
 */
import { formatSeconds, stepKindLabel } from "@/components/AutomationEditor/stepText";
import { t, tf, type MessageId } from "@/i18n/catalog";
import { parseRunFailure, type RunFailure } from "@/services/runFailure";
import type { AutomationStepKind } from "@/components/AutomationEditor/stepText";

/** A failure, worded. */
export interface RunFailureText {
  /** Why it failed, as a sentence. */
  reason: string;
  /** What to do about it, or `null` when the reason says it already. */
  next: string | null;
  /**
   * Running it again can help (a timeout, a lost terminal, a program that
   * failed): nothing in the automation needs changing. Otherwise the
   * automation itself is wrong and its editor is the way on.
   */
  retryable: boolean;
  /**
   * Running it again can help, but so can changing the step that failed (the
   * text it waits for, or how long): its editor is offered too (#8295).
   */
  fixInStep?: boolean;
}

/** A reason as a sentence: starts with a capital. */
function sentence(reason: string): string {
  return reason ? reason[0].toUpperCase() + reason.slice(1) : reason;
}

/** The words of one kind, before the attempt count. */
function describeKind(failure: RunFailure): RunFailureText {
  switch (failure.kind) {
    case "outputTimeout":
      return {
        reason: tf(failure.isRegex ? "runFailure.outputTimeoutRegex" : "runFailure.outputTimeout", {
          time: formatSeconds(failure.timeoutMs),
          pattern: failure.pattern,
        }),
        next: t("automationHistory.next.pattern"),
        retryable: true,
        fixInStep: true,
      };
    case "outputEnded":
      return {
        reason: tf("runFailure.outputEnded", { pattern: failure.pattern }),
        next: t("runFailure.outputEnded.next"),
        retryable: true,
      };
    case "invalidPattern":
      return {
        reason: tf("runFailure.invalidPattern", { pattern: failure.pattern }),
        next: t("runFailure.invalidPattern.next"),
        retryable: false,
      };
    case "disconnected":
      return {
        reason:
          failure.typed !== undefined && failure.total !== undefined
            ? tf("runFailure.disconnectedTyped", { typed: failure.typed, total: failure.total })
            : t("runFailure.disconnected"),
        next: t("automationHistory.next.reconnect"),
        retryable: true,
      };
    case "waitTimedOut":
      return {
        reason: tf("runFailure.waitTimedOut", { minutes: failure.minutes }),
        next: t("automationHistory.next.continue"),
        retryable: true,
      };
    case "waitGone":
      return {
        reason: t("runFailure.waitGone"),
        next: t("automationHistory.next.reconnect"),
        retryable: true,
      };
    case "unattended":
      return {
        reason: t("automation.wait.unattended"),
        next: t("automationHistory.next.attended"),
        retryable: true,
      };
    case "programRefused":
      return {
        reason: failure.reason ?? tf("runFailure.programRefused", { program: failure.program }),
        next: t("automationHistory.next.allow"),
        // Nothing is wrong with the automation when its program was refused.
        retryable: true,
      };
    case "programExit":
      return {
        reason:
          failure.exitCode === null
            ? tf("runFailure.programExitUnknown", { program: failure.program })
            : tf("runFailure.programExit", { program: failure.program, code: failure.exitCode }),
        next: t("automationHistory.next.program"),
        retryable: true,
      };
    case "programTimeout":
      return {
        reason: tf("runFailure.programTimeout", { program: failure.program }),
        next: t("runFailure.programTimeout.next"),
        retryable: true,
      };
    case "programError":
      return {
        reason: tf("runFailure.programError", { program: failure.program, detail: failure.detail }),
        next: t("runFailure.programError.next"),
        retryable: true,
      };
    case "scriptUnconfirmed":
      return {
        reason: tf("runFailure.scriptUnconfirmed", { path: failure.path }),
        next: t("runFailure.scriptUnconfirmed.next"),
        retryable: false,
      };
    case "scriptUnreadable":
      return {
        reason: tf("runFailure.scriptUnreadable", { path: failure.path }),
        next: t("runFailure.scriptUnreadable.next"),
        retryable: false,
      };
    case "missingAutomation":
      return definition("runFailure.missingAutomation", "runFailure.missingAutomation.next", {});
    case "automationCycle":
      return definition("runFailure.automationCycle", "runFailure.automationCycle.next", {
        chain: failure.chain,
      });
    case "tooDeep":
      return definition("runFailure.tooDeep", "runFailure.tooDeep.next", { limit: failure.limit });
    case "loopLimit":
      return definition("runFailure.loopLimit", "runFailure.loopLimit.next", {
        limit: failure.limit,
      });
    case "nestingLimit":
      return definition("runFailure.nestingLimit", "runFailure.nestingLimit.next", {
        limit: failure.limit,
      });
    case "unknownStep":
      return definition("runFailure.unknownStep", "runFailure.unknownStep.next", {
        kind: failure.stepKind,
      });
    case "unsupported":
      return definition("runFailure.unsupported", "runFailure.unsupported.next", {
        step: stepKindLabel(failure.step as AutomationStepKind),
      });
    case "blocked":
      // Refused before step 1: its reason already says what to do.
      return { reason: failure.reason, next: null, retryable: false };
    case "nested": {
      const inner = describeKind(failure.inner);
      return {
        ...inner,
        reason: tf("runFailure.nested", {
          automation: failure.automation,
          step: failure.step,
          reason: inner.reason,
        }),
      };
    }
    case "other":
      return { reason: sentence(failure.detail), next: null, retryable: false };
  }
}

/** A problem of the automation itself: the editor is the way on. */
function definition(
  reason: MessageId,
  next: MessageId,
  params: Record<string, string | number>
): RunFailureText {
  return { reason: tf(reason, params), next: t(next), retryable: false };
}

/** What is true of a failed run's terminal now, for words said at once (a toast). */
export interface RunFailureNow {
  /**
   * Its terminal is reconnecting on its own (#9030): a run that failed because
   * the link dropped says a reconnect is in progress, not "Connect the
   * terminal again". The History, read later, keeps the plain words.
   */
  reconnecting?: boolean;
}

/** The failure kinds a dropped link causes, which a reconnect brings back. */
const LINK_DROPPED: ReadonlySet<RunFailure["kind"]> = new Set(["disconnected", "waitGone"]);

/**
 * Whether a failed run stopped because its terminal's link dropped (#9303):
 * its "What to do" says to connect the terminal again, so a History that
 * still has the terminal open offers the terminal's own Reconnect.
 */
export function failedRunLinkDropped(run: { failure?: unknown }): boolean {
  const failure = parseRunFailure(run.failure);
  return failure !== undefined && LINK_DROPPED.has(failure.kind);
}

/** Why a run failed, what to do, and whether running it again can help. */
export function describeRunFailure(failure: RunFailure, now: RunFailureNow = {}): RunFailureText {
  const kind = describeKind(failure);
  const text =
    now.reconnecting && LINK_DROPPED.has(failure.kind)
      ? { ...kind, next: t("automationHistory.next.reconnecting") }
      : kind;
  return failure.attempts !== undefined && failure.attempts > 1
    ? {
        ...text,
        reason: `${text.reason} ${tf("runFailure.attempts", { count: failure.attempts })}`,
      }
    : text;
}

/**
 * A failed run's words from what it carries: its failure kind when it has one
 * (a stored one is checked first), otherwise its free-text `error`, as it was
 * (a History record written before #7158). `null` when there is neither.
 */
export function describeFailedRun(
  run: {
    failure?: unknown;
    error?: string;
  },
  now: RunFailureNow = {}
): RunFailureText | null {
  const failure = parseRunFailure(run.failure);
  if (failure) return describeRunFailure(failure, now);
  if (!run.error) return null;
  return { reason: sentence(run.error), next: null, retryable: false };
}
