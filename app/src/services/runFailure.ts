/**
 * Why a step-by-step automation run failed, as a typed **kind** with its
 * parameters (#7158). The runner reports one beside its free-text `error`
 * (kept for the log and for History records written before this), and one
 * formatter (`describeRunFailure`) turns it into the words the toast, the
 * History and the schedules show. Nothing selects a message by matching the
 * English error text any more.
 */

/** The kinds a run can fail by. */
export type RunFailureKind =
  /** A "Wait for output" step's text never appeared within its timeout. */
  | { kind: "outputTimeout"; pattern: string; isRegex: boolean; timeoutMs: number }
  /** A "Wait for output" step stopped waiting without a match or a timeout. */
  | { kind: "outputEnded"; pattern: string; isRegex: boolean }
  /** A "Wait for output" step's regular expression is not valid. */
  | { kind: "invalidPattern"; pattern: string }
  /** The terminal stopped accepting input; `typed`/`total` for a typing step. */
  | { kind: "disconnected"; typed?: number; total?: number }
  /** Nobody pressed Continue on a "Wait for you" step in time. */
  | { kind: "waitTimedOut"; minutes: number }
  /** The terminal closed while a "Wait for you" step waited. */
  | { kind: "waitGone" }
  /** A "Wait for you" step in a run nobody watches. */
  | { kind: "unattended" }
  /** The program of a "Run program" step was not allowed to run. */
  | { kind: "programRefused"; program: string; reason?: string }
  /** The program ran and exited with a non-zero code (`null`: unknown). */
  | { kind: "programExit"; program: string; exitCode: number | null }
  /** The program ran longer than it may and was stopped. */
  | { kind: "programTimeout"; program: string }
  /** The program could not be started or run. */
  | { kind: "programError"; program: string; detail: string }
  /** A "Run script" step's file was not confirmed on this computer. */
  | { kind: "scriptUnconfirmed"; path: string }
  /** A "Run script" step's file could not be read. */
  | { kind: "scriptUnreadable"; path: string; detail?: string }
  /** A "Run automation" step's automation was deleted. */
  | { kind: "missingAutomation" }
  /** Automations call each other in a circle. */
  | { kind: "automationCycle"; chain: string }
  /** Automations call each other more than `limit` levels deep. */
  | { kind: "tooDeep"; limit: number }
  /** A "Repeat while" loop ran `limit` times and its condition still held. */
  | { kind: "loopLimit"; limit: number }
  /** Conditions or loops are nested deeper than `limit`. */
  | { kind: "nestingLimit"; limit: number }
  /** A step of a kind this termiHub does not know. */
  | { kind: "unknownStep"; stepKind: string }
  /** A step this kind of run cannot do (no terminal to type into or read). */
  | { kind: "unsupported"; step: string }
  /** It was refused before step 1; `reason` already says why and what to do. */
  | { kind: "blocked"; reason: string }
  /** A step of an automation a "Run automation" step ran failed. */
  | { kind: "nested"; automation: string; step: number; inner: RunFailure }
  /** Anything else, by its text. */
  | { kind: "other"; detail: string };

/** A failure kind, and how many attempts were made when the step was retried. */
export type RunFailure = RunFailureKind & {
  /** Attempts made before it gave up (only when more than one). */
  attempts?: number;
};

/** The kind names, to check a stored record against. */
const KINDS: ReadonlySet<string> = new Set([
  "outputTimeout",
  "outputEnded",
  "invalidPattern",
  "disconnected",
  "waitTimedOut",
  "waitGone",
  "unattended",
  "programRefused",
  "programExit",
  "programTimeout",
  "programError",
  "scriptUnconfirmed",
  "scriptUnreadable",
  "missingAutomation",
  "automationCycle",
  "tooDeep",
  "loopLimit",
  "nestingLimit",
  "unknownStep",
  "unsupported",
  "blocked",
  "nested",
  "other",
]);

const isString = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const optional = <T>(v: unknown, is: (x: unknown) => x is T): boolean => v === undefined || is(v);

/**
 * A stored failure (from a History record on disk), or `undefined` when it is
 * absent or not one this version understands. Then the record's free-text
 * `error` is shown instead.
 */
export function parseRunFailure(value: unknown): RunFailure | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (!isString(v.kind) || !KINDS.has(v.kind)) return undefined;
  if (!optional(v.attempts, isNumber)) return undefined;
  const ok = ((): boolean => {
    switch (v.kind) {
      case "outputTimeout":
        return isString(v.pattern) && typeof v.isRegex === "boolean" && isNumber(v.timeoutMs);
      case "outputEnded":
        return isString(v.pattern) && typeof v.isRegex === "boolean";
      case "invalidPattern":
        return isString(v.pattern);
      case "disconnected":
        return optional(v.typed, isNumber) && optional(v.total, isNumber);
      case "waitTimedOut":
        return isNumber(v.minutes);
      case "programRefused":
        return isString(v.program) && optional(v.reason, isString);
      case "programExit":
        return isString(v.program) && (v.exitCode === null || isNumber(v.exitCode));
      case "programTimeout":
        return isString(v.program);
      case "programError":
        return isString(v.program) && isString(v.detail);
      case "scriptUnconfirmed":
        return isString(v.path);
      case "scriptUnreadable":
        return isString(v.path) && optional(v.detail, isString);
      case "automationCycle":
        return isString(v.chain);
      case "tooDeep":
      case "loopLimit":
      case "nestingLimit":
        return isNumber(v.limit);
      case "unknownStep":
        return isString(v.stepKind);
      case "unsupported":
        return isString(v.step);
      case "blocked":
        return isString(v.reason);
      case "nested":
        return isString(v.automation) && isNumber(v.step) && parseRunFailure(v.inner) !== undefined;
      case "other":
        return isString(v.detail);
      default:
        // waitGone, unattended, missingAutomation carry nothing.
        return true;
    }
  })();
  return ok ? (v as RunFailure) : undefined;
}
