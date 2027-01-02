/**
 * Why an agent's last connect failed, as its row says it (#6160): one short
 * sentence and the next steps, like a Services row's reason line. The one
 * place for this wording, so the connection-state copy (#6159) can reuse it.
 */
import { t } from "@/i18n/catalog";
import { connectionVerb } from "@/utils/connectionStateCopy";
import { LOOK_UP_HOST_LABEL, PING_HOST_LABEL } from "@/utils/networkToolActions";
import { SSH_AGENT_SETUP_LABEL } from "@/utils/sshAgentSetup";
import { offersRetry } from "./rowReasonRetry";
import { setupFailureReasonText, setupFailureView } from "./agentSetupProgress";
import type { AgentSetupFailure } from "@/store/agentSetupStatus";
import {
  classifyAgentError,
  type AgentErrorCategory,
  type ClassifiedAgentError,
} from "@/utils/classifyAgentError";

/** A next step the reason row offers. */
export type AgentFailureStepId =
  | "reconnect"
  | "sign-in-again"
  | "edit"
  | "review-key"
  | "ssh-agent-setup"
  | "copy-command"
  | "setup"
  | "update"
  | "force-reconnect"
  | "ping"
  | "dns-lookup"
  | "details";

/** A next step and its label. */
export interface AgentFailureStep {
  id: AgentFailureStepId;
  label: string;
}

/** What the row says about a failed connect. */
export interface AgentFailureReason {
  /** One sentence, readable without hovering. */
  text: string;
  /**
   * The host as it appears in `text`, when the sentence names it: the row
   * keeps it on one line instead of breaking it at a hyphen (#6392).
   */
  host?: string;
  /**
   * What helps, in the order shown; Show error (the full error) is last, for
   * every failure that is one.
   */
  steps: AgentFailureStep[];
  /**
   * `error`: something went wrong, shown red. `info`: the expected first-run
   * state of a host without the agent (#6692), shown as a neutral next step.
   */
  tone: "error" | "info";
}

/** The categories that are no failure but a next step (#5851, #6692). */
const NEUTRAL_CATEGORIES: ReadonlySet<AgentErrorCategory> = new Set(["agent-missing"]);

const STEP_LABELS: Record<AgentFailureStepId, string> = {
  // The header's own Reconnect, by the shared verb (#9167).
  reconnect: connectionVerb("reconnect"),
  // Asks for the password or passphrase again and connects (#10131): a secret
  // typed into the prompt is in no setting Edit remote agent could fix.
  "sign-in-again": "Sign in again…",
  // The agent's own settings, named as its editor names them (#8517).
  edit: t("agent.action.edit"),
  // Reconnecting asks about the host key again, as on a terminal tab (#6591).
  "review-key": t("connection.action.reviewKey"),
  // Opens the shell tab that starts this computer's ssh-agent and adds the
  // keys, as the connection editor's button does (#9467).
  "ssh-agent-setup": SSH_AGENT_SETUP_LABEL,
  // The ssh-agent start command a terminal tab shows (#6591), named for what
  // it copies (#9467).
  "copy-command": "Copy ssh-agent command",
  setup: "Set up agent",
  update: "Update agent",
  "force-reconnect": "Force reconnect",
  // The network tool that helps with a host that is not there (#6833).
  ping: PING_HOST_LABEL,
  "dns-lookup": LOOK_UP_HOST_LABEL,
  // Says what it opens: the full error, not a log or the settings (#6526).
  details: "Show error",
};

/**
 * What a remote agent's row says when this computer's ssh-agent is not running
 * or holds no keys (#9467): the local side, so it never reads as the termiHub
 * agent on the host failing.
 */
export const AGENT_AUTH_TEXT = "Your SSH key agent isn't running or has no keys on this computer.";

/** What an agent too old for this termiHub says, on a failed connect or a connected row. */
function outdatedAgentText(host: string): string {
  return `The agent on ${host} does not work with this termiHub.`;
}

/**
 * The sentence and the steps that help, per kind of failure; `null`: its own
 * message. The SSH failures a terminal tab shows too use its heading's words
 * (#6591): "Connection refused", "Host not found", "Timed out", …
 *
 * `fixes`: the first step fixes the failure, so the row offers no Reconnect
 * before it ({@link offersRetry}, the rule a service row's Retry follows,
 * #9167). Without one, Reconnect leads: a drop or a timeout usually passes.
 */
const BY_CATEGORY: Record<
  AgentErrorCategory,
  {
    text: (host: string, error: ClassifiedAgentError) => string;
    steps: AgentFailureStepId[];
    fixes?: true;
  } | null
> = {
  // A host that is not there is pinged or looked up next (#6833).
  unreachable: { text: (host) => `Host unreachable: ${host}.`, steps: ["edit", "ping"] },
  refused: { text: (host) => `Connection refused by ${host}.`, steps: ["edit"] },
  // A name that does not resolve is fixed in the settings; trying again does not help.
  dns: { text: (host) => `Host not found: ${host}.`, steps: ["edit", "dns-lookup"], fixes: true },
  timeout: { text: (host) => `Timed out connecting to ${host}.`, steps: ["edit", "ping"] },
  // Worded by cause and method from the shared catalog, as a terminal on the
  // host words it (#10131): a rejected password or key, a passphrase that does
  // not unlock the key (the server never saw it, so no host), or a method the
  // server does not accept. Sign in again… leads when a new secret can help
  // ({@link signInAgainHelps}).
  "auth-failure": {
    text: (host, error) =>
      error.kind === "auth-passphrase"
        ? `${error.title}. ${error.message}`
        : `${error.title}: ${host}. ${error.message}`,
    steps: ["edit"],
    fixes: true,
  },
  // The SSH key agent on this computer, not the termiHub agent on the host
  // (#9467): Set up SSH agent leads, as in the connection editor.
  "agent-auth": {
    text: () => AGENT_AUTH_TEXT,
    steps: ["ssh-agent-setup", "copy-command", "edit"],
    fixes: true,
  },
  // Review host key connects again itself (#6591).
  "host-key-rejected": {
    text: (host) => `You rejected the host key of ${host}.`,
    steps: ["review-key", "edit"],
    fixes: true,
  },
  // Refused without a prompt (#7818): no key to review, and no retry changes
  // it; Edit connection only for a wrong host or port. The row names the key
  // type; Show error has the fingerprint to copy (#7859).
  "host-key-revoked": {
    text: (host, error) =>
      error.refusedHostKey
        ? `The ${error.refusedHostKey.keyType} host key of ${host} is revoked in known_hosts.`
        : `The host key of ${host} is revoked in known_hosts.`,
    steps: ["edit"],
    fixes: true,
  },
  // An unusable or missing key or a refusing proxy is fixed in the connection; no
  // shared algorithm or a refused shell is the server's side.
  "connect-failure": {
    text: (_host, error) => `${error.title}.`,
    steps: [],
  },
  "second-factor-failure": {
    text: () => "The verification code was not accepted.",
    steps: [],
  },
  "agent-missing": {
    text: (host) => `The termiHub agent is not installed on ${host}.`,
    steps: ["setup"],
    fixes: true,
  },
  "agent-outdated": {
    text: (host) => outdatedAgentText(host),
    steps: ["update"],
    fixes: true,
  },
  "already-connected": {
    text: () => "Another termiHub is connected to this agent.",
    steps: ["force-reconnect"],
    fixes: true,
  },
  unknown: null,
};

/** The failure kinds of `connect-failure` whose fix is in the connection's settings. */
const EDITABLE_KINDS: ReadonlySet<string> = new Set([
  "key-unusable",
  "key-missing",
  "proxy-failed",
]);

/**
 * Whether typing the secret again can fix a rejected sign-in (#10131): a
 * password the server rejected, or a passphrase that does not unlock the key.
 * Not a key the server refuses nor a method it does not accept: those are
 * fixed in the agent's settings or on the server.
 */
function signInAgainHelps(error: ClassifiedAgentError): boolean {
  if (error.kind === "auth-passphrase") return true;
  return error.kind === "auth" && error.authMethod === "password";
}

/** The steps for `error` before Reconnect, each marked whether it fixes the failure. */
function fixableSteps(error: ClassifiedAgentError): { id: AgentFailureStepId; fix: boolean }[] {
  const known = BY_CATEGORY[error.category];
  if (!known) return [];
  // Sign in again… leads, Edit remote agent follows for the user name or key
  // path (#10131).
  if (error.category === "auth-failure" && signInAgainHelps(error)) {
    return [
      { id: "sign-in-again", fix: true },
      { id: "edit", fix: false },
    ];
  }
  // An unusable or missing key or a refusing proxy is fixed in the settings.
  if (error.category === "connect-failure") {
    return EDITABLE_KINDS.has(error.kind) ? [{ id: "edit", fix: true }] : [];
  }
  return known.steps
    .filter((id) => id !== "copy-command" || Boolean(error.hint?.command))
    .map((id, index) => ({ id, fix: known.fixes === true && index === 0 }));
}

/**
 * The next steps for `error`, without Show error (#6591): the row and the
 * error dialog offer the same ones. Copy ssh-agent command only while there is a
 * command to copy. Reconnect leads when no step fixes the failure (#9167).
 */
export function agentFailureSteps(error: ClassifiedAgentError): AgentFailureStepId[] {
  const steps = fixableSteps(error);
  const ids = steps.map((step) => step.id);
  return offersRetry(steps) ? ["reconnect", ...ids] : ids;
}

/** The label of a next step. */
export function agentFailureStepLabel(id: AgentFailureStepId): string {
  return STEP_LABELS[id];
}

/** Why the connect to the agent on `host` failed, as its row says it. */
export function agentFailureReason(error: ClassifiedAgentError, host: string): AgentFailureReason {
  const known = BY_CATEGORY[error.category];
  // A host without the agent is a next step, not an error to show (#6692).
  const tone = NEUTRAL_CATEGORIES.has(error.category) ? "info" : "error";
  const ids: AgentFailureStepId[] =
    tone === "info" ? agentFailureSteps(error) : [...agentFailureSteps(error), "details"];
  const text = known ? known.text(host, error) : error.rawError || error.message;
  const steps = ids.map((id) => ({ id, label: STEP_LABELS[id] }));
  return known && host !== "" && text.includes(host)
    ? { text, host, steps, tone }
    : { text, steps, tone };
}

/**
 * What the row of an agent that dropped without an error says (#7128, #9167):
 * the connection was lost, and Reconnect, the step that usually helps. There
 * is no error to show.
 */
export function agentDropReason(host: string): AgentFailureReason {
  const steps = [{ id: "reconnect" as const, label: STEP_LABELS.reconnect }];
  if (host === "") return { text: "Lost the connection.", steps, tone: "error" };
  return { text: `Lost the connection to ${host}.`, host, steps, tone: "error" };
}

/**
 * What the row of a connected agent that needs an update before it works says
 * (#8268): the outdated agent's sentence and its one next step, Update agent.
 * Red as a failed connect's line: the agent does not work until it is updated.
 */
export function agentUpdateRequiredReason(host: string): AgentFailureReason {
  const text = outdatedAgentText(host);
  const steps = [{ id: "update" as const, label: STEP_LABELS.update }];
  return host !== "" ? { text, host, steps, tone: "error" } : { text, steps, tone: "error" };
}

/** The label of the setup step on a failed setup's line (#9168). */
const SET_UP_AGAIN_LABEL = "Set up again";

/**
 * What the row of an agent whose setup failed says (#9168): "Setup failed:"
 * and what went wrong, in the setup toast's words, and Set up again leading,
 * the step that fixes it, so no Reconnect comes first ({@link offersRetry}).
 * Set up again opens the setup on the local file after a failed download
 * (#7881). Show error has the setup's full error.
 */
export function agentSetupFailedReason(failure: AgentSetupFailure): AgentFailureReason {
  const what = setupFailureReasonText(failure.failureKind, failure.message).trim();
  const text = what === "" ? "The agent setup failed." : `Setup failed: ${withStop(what)}`;
  const steps: AgentFailureStep[] = [
    { id: "setup", label: SET_UP_AGAIN_LABEL },
    { id: "details", label: STEP_LABELS.details },
  ];
  return { text, steps, tone: "error" };
}

/** `text` ending in a full stop, unless it already ends in punctuation. */
function withStop(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/**
 * A failed setup as the error the agent's Show error dialog shows (#9168): the
 * plain kind as its title, the one next step as its message, and the backend's
 * text as its technical details, as the setup tab's strip says it.
 */
export function agentSetupFailureError(failure: AgentSetupFailure): ClassifiedAgentError {
  const view = setupFailureView(failure.failureKind, failure.message);
  return {
    category: "unknown",
    title: view.title,
    message: view.nextStep,
    rawError: failure.message,
    kind: "other",
    hint: null,
  };
}

/**
 * Whether an agent's stored `lastError` says its host has no termiHub agent yet
 * (#5851): an expected first-run state, not a failure. The agent's row reads it
 * as the neutral "Agent not installed" and the status-bar chip does not count
 * it as failed, so the two never disagree (#8524).
 */
export function isAgentNotInstalledError(lastError: string | null | undefined): boolean {
  return !!lastError && classifyAgentError(lastError).category === "agent-missing";
}

/**
 * The steps a failed agent's row menu already takes another way (#9338):
 * Reconnect and Review key are its Reconnect, Set up is its Set up agent…,
 * Edit its Edit….
 */
const MENU_TAKES: ReadonlySet<AgentFailureStepId> = new Set<AgentFailureStepId>([
  "reconnect",
  "review-key",
  "setup",
  "edit",
]);

/**
 * The steps of an agent's reason line its row menu lists too (#9338): every
 * step no other item of the menu takes, so the keyboard reaches each one while
 * the line's own buttons are pointer-only in the Remote agents tree.
 */
export function agentReasonMenuSteps(reason: AgentFailureReason | null): AgentFailureStep[] {
  return reason ? reason.steps.filter((step) => !MENU_TAKES.has(step.id)) : [];
}
