/**
 * Structured, locale-independent decoding of backend (Tauri command) error
 * messages.
 *
 * Connect/auth errors cross the IPC boundary as plain strings. To let the
 * frontend classify an **authentication rejection** without parsing
 * human-readable (English, and one localization away from breaking) message
 * text, the backend prefixes a genuine auth failure with a stable machine
 * marker: `[thub-code:<code>] <human message>`. See the Rust
 * `TerminalError::AuthFailed` variant in `app/src-tauri/src/utils/errors.rs`.
 *
 * This module extracts that code and strips the marker so the human message can
 * still be displayed cleanly. It is deliberately the ONLY place that knows the
 * wire format, so the destructive stored-credential discard gates on
 * a typed signal rather than on `raw.includes("auth failed")`.
 */

import type { IpcErrorCode } from "@/types/generated/IpcErrorCode";
import type { JumpHostFailure } from "@/types/generated/JumpHostFailure";
import type { RefusedHostKey } from "@/types/generated/RefusedHostKey";
import type { SshAuthFailure } from "@/types/generated/SshAuthFailure";
import type { SshAuthFailureReason } from "@/types/generated/SshAuthFailureReason";

import { errorMessage } from "./errorMessage";

/**
 * Stable code emitted when SSH/agent authentication is genuinely rejected
 * (wrong password/passphrase or a refused key). Mirrors the Rust
 * `AUTH_FAILED_CODE` / `TerminalError::AuthFailed` marker. Typed against the
 * ts-rs-generated {@link IpcErrorCode} so a slug rename on the Rust side is a
 * compile error here.
 */
export const AUTH_FAILED_CODE: IpcErrorCode = "auth_failed";

/**
 * Stable code emitted when a later SSH authentication factor the user typed (a
 * keyboard-interactive one-time code) is rejected **after** the saved password
 * or key was accepted (#3376). Deliberately distinct from
 * {@link AUTH_FAILED_CODE}: the saved credential is not known to be wrong, so it
 * must never be discarded — the user just needs a fresh code.
 */
export const SECOND_FACTOR_FAILED_CODE: IpcErrorCode = "second_factor_failed";

/**
 * Stable code emitted when an agent request failed because the agent's
 * **transport closed** under it (link drop / EOF) before any reply — as opposed
 * to an error the agent itself reported (`remote_error`). Mirrors the Rust
 * `TerminalError::AgentTransportClosed` (#2840).
 */
const AGENT_TRANSPORT_CLOSED_CODE: IpcErrorCode = "agent_transport_closed";

/**
 * Stable code for an error the agent itself reported (it answered the request
 * with a JSON-RPC error), and for other generic agent-command failures raised
 * before the request was sent. Since #3959 it no longer covers timeouts, and
 * since #2840 not transport closes.
 */
const AGENT_REPORTED_ERROR_CODE: IpcErrorCode = "remote_error";

/** User-facing text for a rejected one-time code (#3376). */
export const SECOND_FACTOR_FAILED_MESSAGE = "Verification code rejected — try again.";

/**
 * Matches the backend error-code marker `[thub-code:<code>] ` anywhere in the
 * message. The code alphabet is restricted to lowercase/digits/underscore so
 * the token is unambiguous and never collides with prose. The trailing space is
 * optional and consumed when present so the stripped message reads naturally.
 */
const CODE_MARKER_RE = /\[thub-code:([a-z0-9_]+)\]\s?/;

/** A backend error split into its machine code (if any) and human message. */
export interface ParsedBackendError {
  /** The machine-stable code, when the marker was present (e.g. `auth_failed`). */
  code?: string;
  /** The human-readable message with any code marker stripped. */
  message: string;
  /**
   * The host key a connect refused because known_hosts marks it revoked, from
   * the envelope's `details` (#7859). Absent for every other error.
   */
  refusedHostKey?: RefusedHostKey;
  /**
   * Why an SSH sign-in failed and what the server accepts, from the
   * envelope's `details` (#8841, #8842). Absent for every other error and
   * for a rejection whose cause is unknown.
   */
  authFailure?: SshAuthFailure;
  /**
   * The jump host of the chain the connect failed at, from the envelope's
   * `details` (#8889). Absent for a failure at the target and every other
   * error.
   */
  jumpHost?: JumpHostFailure;
}

const AUTH_FAILURE_REASONS: ReadonlySet<string> = new Set<SshAuthFailureReason>([
  "passphraseWrong",
  "keyRefused",
  "methodNotOffered",
]);

/** The `details.authFailure` of a structured envelope, when well-formed. */
function authFailureOf(details: unknown): SshAuthFailure | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  const failure = (details as { authFailure?: unknown }).authFailure;
  if (typeof failure !== "object" || failure === null) return undefined;
  const { reason, acceptedMethods } = failure as Partial<Record<keyof SshAuthFailure, unknown>>;
  if (typeof reason !== "string" || !AUTH_FAILURE_REASONS.has(reason)) return undefined;
  if (!Array.isArray(acceptedMethods) || !acceptedMethods.every((m) => typeof m === "string")) {
    return undefined;
  }
  return { reason: reason as SshAuthFailureReason, acceptedMethods: acceptedMethods as string[] };
}

/** The `details.jumpHost` of a structured envelope, when well-formed. */
function jumpHostOf(details: unknown): JumpHostFailure | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  const hop = (details as { jumpHost?: unknown }).jumpHost;
  if (typeof hop !== "object" || hop === null) return undefined;
  const fields = hop as Partial<Record<keyof JumpHostFailure, unknown>>;
  const index = fields.hop;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return undefined;
  if (typeof fields.host !== "string" || typeof fields.port !== "number") return undefined;
  return {
    hop: index,
    host: fields.host,
    port: fields.port,
    authRejected: fields.authRejected === true,
  };
}

/** The `details.refusedHostKey` of a structured envelope, when well-formed. */
function refusedHostKeyOf(details: unknown): RefusedHostKey | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  const key = (details as { refusedHostKey?: unknown }).refusedHostKey;
  if (typeof key !== "object" || key === null) return undefined;
  const { keyType, fingerprint } = key as Partial<Record<keyof RefusedHostKey, unknown>>;
  return typeof keyType === "string" && typeof fingerprint === "string"
    ? { keyType, fingerprint }
    : undefined;
}

/**
 * A structured backend error envelope `{ code, message, details? }` — the object
 * shape `TerminalError` now serializes to. Distinguished
 * from a legacy `Error`/string by carrying both a string `code` and `message`.
 */
function isStructuredBackendError(
  error: unknown
): error is { code: string; message: string; details?: unknown } {
  return (
    typeof error === "object" &&
    error !== null &&
    !(error instanceof Error) &&
    typeof (error as { code?: unknown }).code === "string" &&
    typeof (error as { message?: unknown }).message === "string"
  );
}

/**
 * Parse an unknown caught value into its {@link ParsedBackendError}.
 *
 * Dual-read shim: accepts EITHER the new structured
 * envelope object `{ code, message, details? }` (its `message` already has any
 * machine marker stripped by the backend) OR the legacy flat string
 * `[thub-code:<slug>] <message>`. Also accepts a bare string, an `Error`, or any
 * value, falling back to `String(err)` for the message. When a legacy code
 * marker is present the `code` is extracted and the marker removed from
 * `message`. This is the invariant that lets {@link classifyAgentError} and
 * {@link isAuthFailure} work unchanged across both wire forms.
 */
export function parseBackendError(error: unknown): ParsedBackendError {
  if (isStructuredBackendError(error)) {
    const refusedHostKey = refusedHostKeyOf(error.details);
    const authFailure = error.code === AUTH_FAILED_CODE ? authFailureOf(error.details) : undefined;
    const jumpHost = jumpHostOf(error.details);
    return {
      code: error.code,
      message: error.message,
      ...(refusedHostKey && { refusedHostKey }),
      ...(authFailure && { authFailure }),
      ...(jumpHost && { jumpHost }),
    };
  }
  const raw = errorMessage(error);
  const match = raw.match(CODE_MARKER_RE);
  if (!match) return { message: raw };
  const message = (raw.slice(0, match.index) + raw.slice(match.index! + match[0].length)).trim();
  return { code: match[1], message };
}

/**
 * True when the error is a genuine authentication rejection, per the typed
 * backend signal. Never depends on the human message text, so it is correct
 * under any locale or wording.
 */
export function isAuthFailure(error: unknown): boolean {
  return parseBackendError(error).code === AUTH_FAILED_CODE;
}

/**
 * True when re-entering the same kind of secret can fix this auth failure
 * (#8841, #8842): a wrong password, a passphrase that does not unlock the
 * key, or a rejection whose cause is unknown (an older agent). False when the
 * server refused the key itself or does not accept the sign-in method — then
 * no secret can help, so nothing is asked again and nothing saved is marked
 * as rejected. Also false for any error that is not an auth failure.
 */
export function authFailureSecretCanHelp(error: unknown): boolean {
  const parsed = parseBackendError(error);
  if (parsed.code !== AUTH_FAILED_CODE) return false;
  const reason = parsed.authFailure?.reason;
  return reason !== "keyRefused" && reason !== "methodNotOffered";
}

/**
 * True when the typed backend code says the target does not exist (`not_found`):
 * a missing serial port, container or program (#6956).
 */
export function isNotFoundFailure(error: unknown): boolean {
  return parseBackendError(error).code === "not_found";
}

/**
 * True when the typed backend code says the target is in use (`busy`): a
 * serial port another program or tab holds (#7109).
 */
export function isBusyFailure(error: unknown): boolean {
  return parseBackendError(error).code === "busy";
}

/**
 * True when the server rejected a user-typed one-time code after the saved
 * credential was accepted (#3376). Never a reason to discard that credential.
 */
export function isSecondFactorFailure(error: unknown): boolean {
  return parseBackendError(error).code === SECOND_FACTOR_FAILED_CODE;
}

/**
 * True when an agent request failed because the agent transport closed before
 * a reply arrived (#2840), per the typed backend code — never the message text.
 */
export function isAgentTransportClosed(error: unknown): boolean {
  return parseBackendError(error).code === AGENT_TRANSPORT_CLOSED_CODE;
}

/**
 * True when the error carries the generic agent `remote_error` code — the agent
 * answered with an error, or the request could not be sent at all — rather than
 * a timeout or a transport close (#3959). Typed code only, never message text.
 */
export function isAgentReportedError(error: unknown): boolean {
  return parseBackendError(error).code === AGENT_REPORTED_ERROR_CODE;
}

/**
 * The human-readable message for display, with any backend code marker stripped
 * so a machine token never leaks into the UI.
 */
export function backendErrorMessage(error: unknown): string {
  return parseBackendError(error).message;
}

/**
 * Codes a session command fails with once the session it addresses is gone
 * (#5384): `session_not_found` when the backend already dropped the session,
 * and `write_failed` when its transport is dead (`session disconnected`).
 */
const SESSION_ENDED_CODES: ReadonlySet<IpcErrorCode> = new Set<IpcErrorCode>([
  "session_not_found",
  "write_failed",
]);

/**
 * True when a call on a terminal session failed because that session has
 * already ended or is closing (#5384) — a race between teardown and a late
 * keystroke, focus report or terminal query reply, not a fault of the call.
 * Typed code only, never message text.
 */
export function isSessionEndedError(error: unknown): boolean {
  const code = parseBackendError(error).code;
  return code !== undefined && SESSION_ENDED_CODES.has(code as IpcErrorCode);
}
