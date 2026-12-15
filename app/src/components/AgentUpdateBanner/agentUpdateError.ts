import { toast } from "@/components/ui";
import type { IpcErrorCode } from "@/types/generated/IpcErrorCode";
import { backendErrorMessage, parseBackendError } from "@/utils/backendErrorCode";

/**
 * Why an agent update did not happen (#7126). The first three are the agent's
 * own refusals, carried as typed IPC error codes; `rolledBack`, `notStarting`
 * and `versionMismatch` (#7668) are the outcomes the Update agent dialog reads
 * from the deploy result; `failed` is everything else.
 */
export type AgentUpdateFailureKind =
  | "signature"
  | "downgrade"
  | "unauthorized"
  | "rolledBack"
  | "notStarting"
  | "versionMismatch"
  | "failed";

/** Every kind, for the copy-table tests. */
export const AGENT_UPDATE_FAILURE_KINDS: readonly AgentUpdateFailureKind[] = [
  "signature",
  "downgrade",
  "unauthorized",
  "rolledBack",
  "notStarting",
  "versionMismatch",
  "failed",
];

/** The refusal codes the backend tags an agent update failure with. */
const REFUSAL_KINDS: Partial<Record<IpcErrorCode, AgentUpdateFailureKind>> = {
  update_signature_rejected: "signature",
  update_downgrade_refused: "downgrade",
  update_unauthorized: "unauthorized",
};

/** Read a rejected update call's kind from its typed IPC error code. */
export function agentUpdateFailureKind(err: unknown): AgentUpdateFailureKind {
  const { code } = parseBackendError(err);
  return (code !== undefined && REFUSAL_KINDS[code as IpcErrorCode]) || "failed";
}

/** What the user is told about a failed agent update. */
export interface AgentUpdateFailureCopy {
  /**
   * Toast title, "Couldn't <verb> <thing>" (`docs/copy-style.md`). A refused
   * signature says "verify", so the one security failure stays distinct from
   * every other failed update.
   */
  title: string;
  /** One plain sentence: what happened. */
  summary: string;
  /** One plain sentence: what to do next. */
  nextStep: string;
  /**
   * Whether "Retry" is offered. Never after a refused signature (the binary
   * was refused, not lost) or a refusal that needs a reconnect first.
   */
  retryable: boolean;
}

/** Details some kinds name. */
export interface AgentUpdateFailureContext {
  /** The agent's display name. */
  agentName: string;
  /** The version running again after a rollback (`rolledBack`). */
  restoredVersion?: string;
  /** The underlying reason, for the generic `failed` kind. */
  reason?: string;
  /** The version the agent reports after the update (`versionMismatch`). */
  installedVersion?: string;
  /** The version the update was meant to install (`versionMismatch`). */
  expectedVersion?: string;
}

/** The copy for each kind of agent update failure (#7126). */
export function describeAgentUpdateFailure(
  kind: AgentUpdateFailureKind,
  {
    agentName,
    restoredVersion,
    reason,
    installedVersion,
    expectedVersion,
  }: AgentUpdateFailureContext
): AgentUpdateFailureCopy {
  const title = `Couldn't update the agent on ${agentName}`;
  switch (kind) {
    case "signature":
      return {
        title: "Couldn't verify the update",
        summary: `The agent on ${agentName} was not updated: the new version failed its signature check. Nothing was changed.`,
        nextStep: "Don't retry. Report this if it happens again.",
        retryable: false,
      };
    case "downgrade":
      return {
        title,
        summary: "The agent refuses to go back to an older version. Nothing was changed.",
        nextStep: "Reconnect to the agent and try again.",
        retryable: false,
      };
    case "unauthorized":
      return {
        title,
        summary: "termiHub isn't allowed to update this agent over this connection.",
        nextStep: "Reconnect to the agent and try again.",
        retryable: false,
      };
    case "rolledBack":
      return {
        title,
        summary: restoredVersion
          ? `The new version did not start; v${restoredVersion} is running again.`
          : "The new version did not start; the previous version is running again.",
        nextStep: "Try again later, or check the agent's log.",
        retryable: false,
      };
    case "notStarting":
      return {
        title,
        summary: "The new version was installed but does not start.",
        nextStep: "Check the agent's log, or set the agent up again.",
        retryable: false,
      };
    case "versionMismatch":
      return {
        title,
        summary:
          installedVersion && expectedVersion
            ? `The agent now reports v${installedVersion} instead of v${expectedVersion}.`
            : "The agent now reports a different version than the update installs.",
        nextStep: "Check the agent's log, or set the agent up again.",
        retryable: false,
      };
    case "failed": {
      const why = plainReason(reason);
      return {
        title,
        summary: why ? `${why}.` : "The update did not finish.",
        nextStep: "Try again.",
        retryable: true,
      };
    }
  }
}

/**
 * The backend's reason without the prefixes that only repeat the title
 * ("Remote agent error:", "Failed to apply update:"), as one sentence start.
 */
function plainReason(reason: string | undefined): string | undefined {
  let text = reason?.trim() ?? "";
  for (;;) {
    const next = text.replace(/^(remote agent error|failed to apply update):\s*/i, "");
    if (next === text) break;
    text = next;
  }
  text = text.replace(/[.\s]+$/, "");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : undefined;
}

/**
 * Raise a failed agent update as a {@link toast.failure} (#7126): the kind's
 * "Couldn't …" title, its sentence and next step as the reason, and "Retry"
 * (calling `onRetry`) only where the kind allows it. Never the async Button's
 * generic "Couldn't complete that action".
 */
export function reportAgentUpdateFailure(
  kind: AgentUpdateFailureKind,
  context: AgentUpdateFailureContext,
  options: { testId: string; id?: string; onRetry?: () => void }
): void {
  const copy = describeAgentUpdateFailure(kind, context);
  toast.failure({
    id: options.id,
    title: copy.title,
    reason: `${copy.summary} ${copy.nextStep}`,
    testId: `${options.testId}-${kind}`,
    retry: copy.retryable ? options.onRetry : undefined,
    retryTestId: `${options.testId}-retry`,
  });
}

/** {@link reportAgentUpdateFailure} for a rejected update call. */
export function reportAgentUpdateError(
  err: unknown,
  agentName: string,
  options: { testId: string; id?: string; onRetry?: () => void }
): void {
  reportAgentUpdateFailure(
    agentUpdateFailureKind(err),
    { agentName, reason: backendErrorMessage(err) },
    options
  );
}
