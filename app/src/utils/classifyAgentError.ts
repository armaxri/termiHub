/**
 * Classifies a remote agent connection error into a user-friendly category.
 */

import type { IpcErrorCode } from "@/types/generated/IpcErrorCode";
import type { RefusedHostKey } from "@/types/generated/RefusedHostKey";
import {
  SECOND_FACTOR_FAILED_CODE,
  SECOND_FACTOR_FAILED_MESSAGE,
  parseBackendError,
} from "@/utils/backendErrorCode";
import { connectionStateHeading } from "@/utils/connectionStateCopy";
import {
  connectionErrorHeading,
  connectionErrorHint,
  connectionErrorKindFromCode,
  type ConnectionErrorHint,
  type ConnectionErrorKind,
} from "@/utils/connectionErrorHints";
import { getPlatform } from "@/utils/platform";

/**
 * The specific error categories plus a generic fallback. The first group are
 * SSH connect failures a terminal tab shows too, worded from the shared
 * catalog (#6591); the second group exists only for agents.
 */
export type AgentErrorCategory =
  | "unreachable"
  | "refused"
  | "dns"
  | "timeout"
  | "auth-failure"
  | "agent-auth"
  | "host-key-rejected"
  /** A host key revoked in known_hosts (#7818): nothing to review. */
  | "host-key-revoked"
  /** Another SSH connect failure with a curated heading (an unusable key, …). */
  | "connect-failure"
  | "second-factor-failure"
  | "agent-missing"
  | "agent-outdated"
  | "already-connected"
  | "unknown";

export interface ClassifiedAgentError {
  category: AgentErrorCategory;
  title: string;
  message: string;
  rawError: string;
  /**
   * The shared connection-failure kind of the backend code (#6591): what the
   * editor focuses for Edit connection. `other` for an agent-only failure.
   */
  kind: ConnectionErrorKind;
  /**
   * The terminal tab's hint for the same failure, with its fix command (the
   * ssh-agent start command), or `null`.
   */
  hint: ConnectionErrorHint | null;
  /**
   * The host key refused because known_hosts marks it revoked (#7859), from
   * the backend's structured details; the error dialog shows and copies it.
   */
  refusedHostKey?: RefusedHostKey;
  /**
   * How the agent signs in (`password`, `key`, …), when the caller said
   * (#10131): a rejected sign-in's next step depends on it.
   */
  authMethod?: string;
}

/**
 * How the agent signs in, so a rejected sign-in is worded as a terminal on the
 * same host words it (#10131): the heading and hint by method, and the key a
 * wrong passphrase does not unlock. An agent's `config` has both fields.
 */
export interface AgentSignIn {
  authMethod?: string;
  keyPath?: string;
}

/**
 * Agent-only backend error-code slugs mapped to their frontend category.
 * The keys are typed against the ts-rs-generated {@link IpcErrorCode} (the Rust
 * single source of truth in `app/src-tauri/src/utils/errors.rs`), so a slug rename
 * or removal on the backend is a compile error here rather than silent drift.
 * Classifying by these codes (rather than by matching English message text) is
 * what makes the outcome correct under any locale or rewording.
 */
const AGENT_CODE_TO_CATEGORY: Partial<
  Record<
    IpcErrorCode,
    "second-factor-failure" | "agent-missing" | "agent-outdated" | "already-connected"
  >
> = {
  [SECOND_FACTOR_FAILED_CODE]: "second-factor-failure",
  agent_missing: "agent-missing",
  agent_outdated: "agent-outdated",
  already_connected: "already-connected",
};

/**
 * The shared connection-failure kinds an agent's SSH connect raises, mapped to
 * their category (#6591). The kind comes from the same
 * {@link connectionErrorKindFromCode} a terminal tab uses, so both read one
 * code the same way.
 */
const KIND_TO_CATEGORY: Partial<Record<ConnectionErrorKind, AgentErrorCategory>> = {
  unreachable: "unreachable",
  refused: "refused",
  dns: "dns",
  timeout: "timeout",
  auth: "auth-failure",
  // A wrong key passphrase and a method the server does not accept (#8841,
  // #8842) are rejected sign-ins too.
  "auth-passphrase": "auth-failure",
  "auth-method": "auth-failure",
  "agent-auth": "agent-auth",
  "host-key-rejected": "host-key-rejected",
  "host-key-revoked": "host-key-revoked",
  "key-unusable": "connect-failure",
  "key-missing": "connect-failure",
  "no-common-algorithm": "connect-failure",
  "proxy-failed": "connect-failure",
  "shell-refused": "connect-failure",
};

/** Static per-category presentation of the agent-only failures (title + message). */
const AGENT_PRESENTATION: Record<
  "second-factor-failure" | "agent-missing" | "agent-outdated" | "already-connected",
  { title: string; message: string }
> = {
  "second-factor-failure": {
    title: "Verification failed",
    message: `${SECOND_FACTOR_FAILED_MESSAGE} Your saved password was kept.`,
  },
  "agent-missing": {
    title: "Agent not installed",
    message:
      "SSH connected successfully, but the termihub-agent binary could not be started on the remote host.",
  },
  "agent-outdated": {
    title: "Agent update required",
    message:
      "The agent on this machine does not work with this termiHub. Update the agent to connect.",
  },
  "already-connected": {
    title: "Already connected",
    message:
      "This agent is already connected. You can force a reconnect to drop the existing connection and establish a new one.",
  },
};

/**
 * The title a terminal tab gives a failure of `kind` (#6591): its curated
 * heading, "Timed out", the hint panel's title ("SSH agent not ready"), or the
 * generic "Connection failed".
 */
function sharedTitle(
  kind: ConnectionErrorKind,
  hint: ConnectionErrorHint | null,
  authMethod: string | undefined
): string {
  if (kind === "timeout") return "Timed out";
  return (
    connectionErrorHeading(kind, "ssh", false, undefined, undefined, authMethod) ??
    hint?.title ??
    connectionStateHeading("failed")
  );
}

/**
 * Classify a backend agent-connect error into a user-facing error.
 *
 * Classification is purely code-driven.
 * An SSH connect failure (unreachable, refused, DNS, timeout, auth, ssh-agent,
 * host key, …) is worded from the shared connection-failure catalog with the
 * SSH family, the same words a terminal tab shows for it (#6591); only the
 * agent's own failures (missing, outdated, already connected, second factor)
 * keep local copy. An error carrying no recognized code (an older agent's or
 * a future slug) falls through to a generic "unknown" that surfaces the raw
 * message rather than guessing. `signIn` is how the agent signs in: a rejected
 * sign-in is then worded by method, as a terminal tab words it (#10131).
 */
export function classifyAgentError(error: unknown, signIn: AgentSignIn = {}): ClassifiedAgentError {
  const parsed = parseBackendError(error);
  // Display the human message with any machine code marker stripped so a token
  // never leaks into the error dialog.
  const raw = parsed.message;

  if (parsed.code) {
    // `parsed.code` is an arbitrary backend slug; only recognized ones
    // resolve, others fall through to "unknown".
    const agentCategory = AGENT_CODE_TO_CATEGORY[parsed.code as IpcErrorCode];
    if (agentCategory) {
      return {
        category: agentCategory,
        ...AGENT_PRESENTATION[agentCategory],
        rawError: raw,
        kind: "other",
        hint: null,
      };
    }
    const kind = connectionErrorKindFromCode(parsed.code, parsed.authFailure);
    const category = KIND_TO_CATEGORY[kind];
    if (category) {
      const { authMethod, keyPath } = signIn;
      const hint = connectionErrorHint("ssh", kind, getPlatform(), {
        ...(parsed.authFailure && { acceptedAuthMethods: parsed.authFailure.acceptedMethods }),
        ...(authMethod && { authMethod }),
        ...(keyPath && { keyPath }),
      });
      return {
        category,
        title: sharedTitle(kind, hint, authMethod),
        message: hint?.text ?? raw,
        rawError: raw,
        kind,
        hint,
        ...(parsed.refusedHostKey && { refusedHostKey: parsed.refusedHostKey }),
        ...(authMethod && { authMethod }),
      };
    }
  }

  return {
    category: "unknown",
    title: connectionStateHeading("failed"),
    message: raw,
    rawError: raw,
    kind: "other",
    hint: null,
  };
}
