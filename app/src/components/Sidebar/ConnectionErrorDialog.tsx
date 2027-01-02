/**
 * Dialog that shows categorized connection error feedback for a remote agent.
 *
 * Displays a user-friendly message based on the error category. For
 * "agent-missing" errors, offers a "Set up agent" button to open the
 * AgentSetupDialog; for "agent-outdated" the same dialog opens as "Update
 * agent" (#7127).
 *
 * An SSH connect failure (unreachable, refused, host not found, timed out,
 * rejected sign-in, ssh-agent not ready, rejected host key) offers the next
 * steps its row offers (#6591): Edit connection and Review key, and shows the
 * ssh-agent start command with a copy button, in a terminal tab's words. A
 * local ssh-agent that is not ready leads with Set up SSH agent (#9467). A
 * host that is unreachable or not found offers Ping host / Look up host (#6833).
 *
 * A host without the agent yet is an expected first-run step, not a failure
 * (#5851): that dialog names the host, shows a neutral info icon
 * instead of the red warning triangle, and starts focused on "Set up agent".
 */

import { useRef } from "react";
import { Info } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Modal, Button, Disclosure } from "@/components/ui";
import { ClassifiedAgentError } from "@/utils/classifyAgentError";
import { CommandBlock } from "@/components/Terminal/ConnectFailure";
import { RefusedHostKeyFacts } from "@/components/Terminal/RefusedHostKeyFacts";
import { AGENT_AUTH_TEXT, agentFailureStepLabel, agentFailureSteps } from "./agentFailureReason";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./ConnectionErrorDialog.css";

interface ConnectionErrorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  error: ClassifiedAgentError | null;
  onSetupAgent?: () => void;
  onForceReconnect?: () => void;
  /** Open the agent's connection settings (#6591). */
  onEditConnection?: () => void;
  /** Connect again, which asks about the host key again (#6591). */
  onReviewKey?: () => void;
  /** The agent's host, named in the "not installed" dialog (#5851). */
  host?: string;
  /** Ping or look up the host that is not there (#6833); omitted hides it. */
  onNetworkStep?: (tool: "ping" | "dns-lookup") => void;
  /** Open the shell tab that sets up this computer's ssh-agent (#9467). */
  onSshAgentSetup?: () => void;
  /** Ask for the password or passphrase again and connect (#10131). */
  onSignInAgain?: () => void;
}

/**
 * Title and message of the dialog for a local ssh-agent that is not ready
 * (#9467): the row's words, then the two ways out its buttons and command
 * block offer, instead of pointing at the connection editor.
 */
export function agentAuthCopy(error: ClassifiedAgentError): { title: string; message: string } {
  const setUp = `Use “${agentFailureStepLabel("ssh-agent-setup")}”`;
  const run = error.hint?.command ? ", or run this in a terminal:" : ".";
  return { title: error.title, message: `${AGENT_AUTH_TEXT} ${setUp}${run}` };
}

/** Title and message of the "agent not installed" dialog for `host` (#5851). */
export function agentMissingCopy(host: string): { title: string; message: string } {
  return {
    title: `Agent not installed on ${host}`,
    message:
      `SSH reached ${host}, but the termiHub agent is not installed there yet. ` +
      "Set it up to connect: termiHub uploads it over SSH.",
  };
}

export function ConnectionErrorDialog({
  open,
  onOpenChange,
  error,
  onSetupAgent,
  onForceReconnect,
  onEditConnection,
  onReviewKey,
  host,
  onNetworkStep,
  onSshAgentSetup,
  onSignInAgain,
}: ConnectionErrorDialogProps) {
  const setupRef = useRef<HTMLButtonElement>(null);
  const signInRef = useRef<HTMLButtonElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  if (!error) return null;

  const notInstalled = error.category === "agent-missing";
  const copy =
    notInstalled && host
      ? agentMissingCopy(host)
      : error.category === "agent-auth"
        ? agentAuthCopy(error)
        : error;
  const Icon = notInstalled ? Info : MEANING_ICONS.failure;

  // An agent too old to connect is updated, not set up (#7127).
  const outdated = error.category === "agent-outdated";
  const showSetupAgent = (notInstalled || outdated) && Boolean(onSetupAgent);
  const showForceReconnect = error.category === "already-connected" && Boolean(onForceReconnect);
  // The same next steps as the agent's row (#6591).
  const steps = agentFailureSteps(error);
  const showReviewKey = steps.includes("review-key") && Boolean(onReviewKey);
  const showEdit = steps.includes("edit") && Boolean(onEditConnection);
  // A secret typed wrong is typed again first, as on the row (#10131).
  const showSignInAgain = steps.includes("sign-in-again") && Boolean(onSignInAgain);
  // This computer's ssh-agent is set up first, as on the row (#9467).
  const showSshAgentSetup = steps.includes("ssh-agent-setup") && Boolean(onSshAgentSetup);
  // A host that is not there is pinged or looked up next (#6833).
  const networkStep = onNetworkStep
    ? steps.find((id): id is "ping" | "dns-lookup" => id === "ping" || id === "dns-lookup")
    : undefined;
  // A revoked host key (#7859): its fingerprint, to copy for the server's
  // administrator, is the next step, so Edit connection is not emphasised.
  const refusedKey = error.category === "host-key-revoked" ? error.refusedHostKey : undefined;
  const hostKeyRevoked = error.category === "host-key-revoked";
  // Edit connection is the primary action unless another one is.
  const editPrimary =
    showEdit &&
    !showSetupAgent &&
    !showForceReconnect &&
    !showReviewKey &&
    !showSshAgentSetup &&
    !showSignInAgain &&
    !hostKeyRevoked;
  // A hint's command (the ssh-agent start command) shows to copy, as on a tab.
  const command = error.hint?.command;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      dismissTransientToasts
      initialFocusRef={
        showSetupAgent || showSshAgentSetup
          ? setupRef
          : showSignInAgain
            ? signInRef
            : editPrimary
              ? editRef
              : undefined
      }
      title={
        <span className="connection-error-dialog__title-row">
          <Icon
            size={ICON_SIZE.lg}
            className={`connection-error-dialog__icon${notInstalled ? " connection-error-dialog__icon--info" : ""}`}
            aria-hidden="true"
            data-testid="connection-error-icon"
            data-icon={notInstalled ? "info" : "alert"}
          />
          <span data-testid="connection-error-title">{copy.title}</span>
        </span>
      }
      footer={
        <>
          <Button
            variant="secondary"
            onClick={() => onOpenChange(false)}
            data-testid="connection-error-close"
          >
            Close
          </Button>
          {showEdit && (
            <Button
              ref={editRef}
              variant={editPrimary ? "primary" : "secondary"}
              onClick={() => {
                onOpenChange(false);
                onEditConnection?.();
              }}
              data-testid="connection-error-edit"
            >
              {agentFailureStepLabel("edit")}
            </Button>
          )}
          {networkStep && (
            <Button
              variant="secondary"
              onClick={() => {
                onOpenChange(false);
                onNetworkStep?.(networkStep);
              }}
              data-testid={`connection-error-${networkStep}`}
            >
              {agentFailureStepLabel(networkStep)}
            </Button>
          )}
          {/* At most one primary action: the categories never coincide. */}
          {showReviewKey ? (
            <Button
              variant="primary"
              onClick={() => {
                onOpenChange(false);
                onReviewKey?.();
              }}
              data-testid="connection-error-review-key"
            >
              {agentFailureStepLabel("review-key")}
            </Button>
          ) : showSetupAgent ? (
            <Button
              ref={setupRef}
              variant="primary"
              onClick={() => {
                onOpenChange(false);
                onSetupAgent?.();
              }}
              data-testid="connection-error-setup-agent"
            >
              {agentFailureStepLabel(outdated ? "update" : "setup")}
            </Button>
          ) : showSshAgentSetup ? (
            <Button
              ref={setupRef}
              variant="primary"
              onClick={() => {
                onOpenChange(false);
                onSshAgentSetup?.();
              }}
              data-testid="connection-error-ssh-agent-setup"
            >
              {agentFailureStepLabel("ssh-agent-setup")}
            </Button>
          ) : showSignInAgain ? (
            <Button
              ref={signInRef}
              variant="primary"
              onClick={() => {
                onOpenChange(false);
                onSignInAgain?.();
              }}
              data-testid="connection-error-sign-in-again"
            >
              {agentFailureStepLabel("sign-in-again")}
            </Button>
          ) : showForceReconnect ? (
            <Button
              variant="primary"
              onClick={() => {
                onOpenChange(false);
                onForceReconnect?.();
              }}
              data-testid="connection-error-force-reconnect"
            >
              Force reconnect
            </Button>
          ) : null}
        </>
      }
    >
      <p className="connection-error-dialog__message" data-testid="connection-error-message">
        {copy.message}
      </p>
      {command && <CommandBlock command={command} testId="connection-error-copy-command" />}
      {refusedKey && (
        <RefusedHostKeyFacts refusedKey={refusedKey} testIdPrefix="connection-error" />
      )}
      {error.rawError !== copy.message && (
        <Disclosure
          className="connection-error-dialog__details"
          data-testid="connection-error-details"
          summary="Technical details"
        >
          <code className="connection-error-dialog__raw">{error.rawError}</code>
        </Disclosure>
      )}
    </Modal>
  );
}
