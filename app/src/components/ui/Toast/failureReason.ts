import { t } from "@/i18n/catalog";
import { backendErrorMessage, isAgentTransportClosed } from "@/utils/backendErrorCode";

/** Longest description a failure toast shows; longer reasons are cut. */
export const FAILURE_REASON_MAX = 200;

/**
 * The JavaScript error classes a programming error throws (#10070). A backend
 * error never arrives as one of them: Tauri rejects with a string or a plain
 * `{ code, message }` object.
 */
const RUNTIME_ERROR_CLASSES = [TypeError, ReferenceError, RangeError, SyntaxError, EvalError];

/**
 * The message shapes of a JavaScript runtime error, in V8 (Chromium, WebView2)
 * and JavaScriptCore (WKWebView) wording, for when one arrives as text: a
 * caught error passed on as `String(err)`, or an `Error` that wraps its
 * message (#10070). Each pattern is narrow enough that no backend sentence
 * matches it.
 */
const RUNTIME_ERROR_SHAPES: readonly RegExp[] = [
  /^(?:Type|Reference|Range|Syntax|Eval)Error\b/,
  /^Cannot (?:read|set) propert(?:y|ies) (?:of|'[^']*' of)\b/,
  /^Cannot destructure property\b/,
  /^(?:undefined|null) is not an object \(evaluating\b/,
  /^[\w$.[\]'"]+ is not (?:a function|a constructor|iterable)\b/,
  /^[\w$]+ is not defined$/,
  /^Maximum call stack size exceeded/,
  /^Unexpected end of JSON input/,
  /^JSON Parse error:/,
  /is not valid JSON$/,
];

/**
 * The raw text of `reason` when it is a JavaScript runtime error rather than a
 * reason a person can act on (#10070): an instance of one of
 * {@link RUNTIME_ERROR_CLASSES}, or a message shaped like one. `undefined`
 * otherwise.
 */
function runtimeErrorText(reason: unknown, text: string): string | undefined {
  if (RUNTIME_ERROR_CLASSES.some((cls) => reason instanceof cls)) {
    const err = reason as Error;
    return `${err.name}: ${err.message}`.trim();
  }
  const first = text.split(/\r?\n/, 1)[0].trim();
  return RUNTIME_ERROR_SHAPES.some((shape) => shape.test(first)) ? text : undefined;
}

/**
 * The description line for a failure's `reason`: its human message, first line
 * only, cut to {@link FAILURE_REASON_MAX}. `undefined` when there is none.
 * `full` is the full text when it had to be shortened.
 *
 * A reason typed `agent_transport_closed` — the agent's link was down, so the
 * request was not sent — is worded here, the same for every failure toast.
 *
 * A JavaScript runtime error ("Cannot read properties of undefined", #10070)
 * is a programming error or a reply the app could not read, not a reason: it
 * reads as one plain sentence, and `details` carries the raw text for the
 * toast's Details and the log.
 */
export function failureReason(reason: unknown): {
  description: string | undefined;
  full: string | undefined;
  details?: string | undefined;
} {
  if (reason === undefined || reason === null) return { description: undefined, full: undefined };
  // A request refused because its agent's link is down reads as one plain
  // sentence on every surface, not as the raw "Remote agent error: …" (#7346).
  if (isAgentTransportClosed(reason)) {
    return { description: t("agent.reconnecting.requestNotSent"), full: undefined };
  }
  const text = backendErrorMessage(reason).trim();
  const raw = runtimeErrorText(reason, text);
  if (raw !== undefined) {
    return { description: t("toast.failure.unexpected"), full: undefined, details: raw };
  }
  if (text === "") return { description: undefined, full: undefined };
  const first = text.split(/\r?\n/, 1)[0].trim();
  const cut =
    first.length > FAILURE_REASON_MAX ? `${first.slice(0, FAILURE_REASON_MAX - 1)}…` : first;
  return { description: cut, full: cut === text ? undefined : text };
}
