/**
 * Words for the agent setup dialog's progress and failures (#6647): which step
 * of how many is running, how far the binary upload got, and a plain failure
 * kind with one next step. The raw backend text stays available as Details.
 */

import type { AgentSetupFailureKind } from "@/types/generated/AgentSetupFailureKind";
import type { AgentSetupProgress } from "@/types/generated/AgentSetupProgress";
import { parseBackendError } from "@/utils/backendErrorCode";
import { connectionErrorKindFromCode } from "@/utils/connectionErrorHints";
import { formatBytes } from "@/utils/formatters";
import { quoteName } from "@/utils/joinWords";

/** What a running setup step looks like in the dialog. */
export interface SetupStepView {
  /** "Step 2 of 4 · Uploading the agent", or the label alone without a count. */
  heading: string;
  /** The step's plain label alone, without the count: "Uploading the agent". */
  label: string;
  /** Upload position as `0..1`, or `null` when the step has no byte count. */
  fraction: number | null;
  /** "3.2 MB of 8.0 MB · 40%", or `null` when the step has no byte count. */
  bytesText: string | null;
}

/** A setup failure in plain words. */
export interface SetupFailureView {
  kind: AgentSetupFailureKind;
  /** What went wrong, in a few words. */
  title: string;
  /** The one thing to try next. */
  nextStep: string;
  /** The raw backend text, shown behind Details. */
  details: string;
}

const STEP_LABELS: Record<string, string> = {
  connect: "Connecting to the host",
  download: "Getting the agent",
  upload: "Uploading the agent",
  script: "Preparing the setup script",
  install: "Starting the install",
};

/** The plain label of a backend step id; an unknown id is shown as is. */
export function setupStepLabel(step: string): string {
  return STEP_LABELS[step] ?? step;
}

/** The dialog's view of one in-flight progress event. */
export function setupStepView(
  event: Pick<AgentSetupProgress, "step" | "stepIndex" | "stepTotal" | "bytesSent" | "bytesTotal">
): SetupStepView {
  const label = setupStepLabel(event.step);
  const heading =
    event.stepIndex != null && event.stepTotal != null
      ? `Step ${event.stepIndex} of ${event.stepTotal} · ${label}`
      : label;
  const { bytesSent, bytesTotal } = event;
  if (bytesSent == null || bytesTotal == null || bytesTotal <= 0) {
    return { heading, label, fraction: null, bytesText: null };
  }
  const fraction = Math.min(Math.max(bytesSent / bytesTotal, 0), 1);
  const percent = Math.floor(fraction * 100);
  const bytesText = `${formatBytes(bytesSent)} of ${formatBytes(bytesTotal)} · ${percent}%`;
  return { heading, label, fraction, bytesText };
}

const FAILURE_COPY: Record<AgentSetupFailureKind, { title: string; nextStep: string }> = {
  unreachable: {
    title: "Cannot reach the host",
    nextStep: "Check that the host is on and on the network, then try again.",
  },
  signInRejected: {
    title: "Sign-in was rejected",
    nextStep: "Check the user name, password or key in the agent's settings.",
  },
  noWriteAccess: {
    title: "No write access on the host",
    nextStep:
      "Choose an install path in your home folder, such as ~/.local/bin/termihub-agent, or ask the host's admin for access.",
  },
  diskFull: {
    title: "The host's disk is full",
    nextStep: "Free some space on the host, then try again.",
  },
  unsupportedArchitecture: {
    title: "No agent for this host's platform",
    nextStep: "Pick the host's build under Details, or use an agent file built for its processor.",
  },
  downloadFailed: {
    title: "Could not download the agent",
    nextStep: "Check this computer's internet connection, or use a local file.",
  },
  // The server answered, but has no build for this version, channel and
  // processor (HTTP 404/410): the connection is fine (#7881).
  notPublished: {
    title: "No agent build is published for this version",
    nextStep:
      "Use a local file built for this host. On a dev build, check that its branch has a build.",
  },
  invalidInstallPath: {
    title: "The install path cannot be used",
    nextStep:
      "Use letters, digits and / . _ - only, without spaces or quotes, such as ~/.local/bin/termihub-agent.",
  },
  other: {
    title: "Setup failed",
    nextStep: "Read the details below and the setup terminal, then try again.",
  },
};

/** The plain words for a failure of `kind`, keeping `details` for Details. */
export function setupFailureView(
  kind: AgentSetupFailureKind | null | undefined,
  details: string
): SetupFailureView {
  const resolved = kind ?? "other";
  return { kind: resolved, ...FAILURE_COPY[resolved], details };
}

/**
 * The failure kind of a rejected setup or detection call, from the error's
 * locale-independent code via the connection-error kinds (never its text).
 */
export function setupFailureKindOfError(error: unknown): AgentSetupFailureKind {
  switch (connectionErrorKindFromCode(parseBackendError(error).code)) {
    case "auth":
    case "agent-auth":
      return "signInRejected";
    case "refused":
    case "unreachable":
    case "dns":
    case "timeout":
      return "unreachable";
    default:
      return "other";
  }
}

/** Whether a setup failed while getting the agent binary (#7881). */
export function isDownloadFailure(kind: AgentSetupFailureKind | null | undefined): boolean {
  return kind === "downloadFailed" || kind === "notPublished";
}

/**
 * What went wrong in a setup, in the words its toast and the agent's row both
 * use (#7881, #9168): a known failure kind's plain title, else the raw backend
 * text, the only thing that says what happened.
 */
export function setupFailureReasonText(
  kind: AgentSetupFailureKind | null | undefined,
  message: string
): string {
  if (!kind || kind === "other") return message;
  return setupFailureView(kind, message).title;
}

/** The fields of the failure toast a setup reports once its dialog closed. */
export interface SetupFailureToast {
  title: string;
  reason: string;
  next?: string;
  details?: string[];
}

/**
 * The failure toast of a setup on `agentName` (#7881): a known failure kind
 * says what went wrong and the one next step, like the dialog, with the raw
 * backend text behind Details. Without a kind (or `other`) the raw text is the
 * only thing that says what happened, so it stays the reason.
 */
export function setupFailureToast(
  agentName: string,
  kind: AgentSetupFailureKind | null | undefined,
  message: string
): SetupFailureToast {
  const title = `Couldn't set up the agent on ${quoteName(agentName)}`;
  const reason = setupFailureReasonText(kind, message);
  if (!kind || kind === "other") return { title, reason };
  const view = setupFailureView(kind, message);
  return {
    title,
    reason,
    next: view.nextStep,
    ...(message ? { details: [message] } : {}),
  };
}
