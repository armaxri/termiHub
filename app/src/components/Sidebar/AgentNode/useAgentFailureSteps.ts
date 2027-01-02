import { useCallback, useMemo } from "react";
import { useAppStore } from "@/store/appStore";
import { RemoteAgentDefinition } from "@/types/connection";
import { classifyAgentError } from "@/utils/classifyAgentError";
import {
  agentDropReason,
  agentFailureReason,
  agentSetupFailedReason,
  agentSetupFailureError,
  type AgentFailureStepId,
} from "../agentFailureReason";
import { copyCommand } from "@/components/Terminal/ConnectFailure";
import { focusRequestForFailure } from "@/utils/connectFailureActions";
import { fireAndForget } from "@/utils/frontendLog";
import { openSshAgentSetupTab } from "@/utils/sshAgentSetup";
import { type AgentConnection } from "./useAgentConnection";

/**
 * Why an agent's last connect failed and the next steps its reason line and
 * error dialog offer (#6160, #6591, #6833).
 */
export function useAgentFailureSteps(agent: RemoteAgentDefinition, connection: AgentConnection) {
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const openNetworkDiagnosticTab = useAppStore((s) => s.openNetworkDiagnosticTab);
  const addTab = useAppStore((s) => s.addTab);
  const {
    connectionError,
    setConnectionError,
    setErrorDialogOpen,
    rowPresentation,
    setupPhase,
    setupFailure,
    handleConnect,
    handleSignInAgain,
    handleForceReconnect,
    openSetupDialog,
  } = connection;
  // Why the last connect failed, in its row with the next step (#6160): the
  // latest attempt's error, or the stored one. Only while the row reads as a
  // failure or as "not installed" — never while it connects, installs or runs.
  // A failed setup says so until the user acts (#9168): its own reason and error.
  const failedSetup = setupPhase === "failed" && rowPresentation.action === "setup";
  const failedError = useMemo(() => {
    if (failedSetup) return agentSetupFailureError(setupFailure ?? { message: "" });
    return (
      connectionError ??
      (agent.lastError ? classifyAgentError(agent.lastError, agent.config) : null)
    );
  }, [failedSetup, setupFailure, connectionError, agent.lastError, agent.config]);
  // A drop with no error still says it was lost, with Reconnect (#9167).
  const failureReason = failedSetup
    ? agentSetupFailedReason(setupFailure ?? { message: "" })
    : failedError
      ? rowPresentation.action === "reconnect" || rowPresentation.action === "setup"
        ? agentFailureReason(failedError, agent.config.host)
        : null
      : rowPresentation.tone === "disconnected"
        ? agentDropReason(agent.config.host)
        : null;
  // The reason line's "Set up agent" is the row's one Set up action; the icon
  // stands in only when no reason line offers it (#6721).
  const reasonOffersSetup = !!failureReason?.steps.some((step) => step.id === "setup");
  // Edit connection opens the agent's settings on the field the failure
  // points at: the port for a refused connect, the user name for a rejected
  // sign-in, the key path for an unusable key, else the host (#6591).
  const handleEditForFailure = useCallback(() => {
    openConnectionEditorTab(
      agent.id,
      undefined,
      failedError ? focusRequestForFailure(failedError.kind, "ssh") : undefined
    );
  }, [agent.id, openConnectionEditorTab, failedError]);
  // The agent's host is reached over SSH from this computer, so the tool
  // runs here too, prefilled with the host (#6833).
  const handleNetworkStep = useCallback(
    (tool: "ping" | "dns-lookup") => openNetworkDiagnosticTab(tool, agent.config.host),
    [agent.config.host, openNetworkDiagnosticTab]
  );
  // The shell tab that starts this computer's ssh-agent, the one the
  // connection editor's Set up SSH agent opens (#9467).
  const handleSshAgentSetup = useCallback(
    () => fireAndForget(openSshAgentSetupTab(addTab), "open the SSH agent setup tab"),
    [addTab]
  );
  const handleFailureStep = useCallback(
    (step: AgentFailureStepId) => {
      switch (step) {
        // The header's Reconnect, one deed (#9167).
        case "reconnect":
          void handleConnect();
          return;
        // Asks for the secret again and connects (#10131).
        case "sign-in-again":
          void handleSignInAgain();
          return;
        case "edit":
          handleEditForFailure();
          return;
        // Connecting again asks about the host key again (#6591).
        case "review-key":
          void handleConnect();
          return;
        case "ssh-agent-setup":
          handleSshAgentSetup();
          return;
        case "copy-command":
          if (failedError?.hint?.command) void copyCommand(failedError.hint.command);
          return;
        case "setup":
        case "update":
          openSetupDialog(step);
          return;
        case "force-reconnect":
          void handleForceReconnect();
          return;
        // A host that is not there is pinged or looked up from here (#6833).
        case "ping":
        case "dns-lookup":
          handleNetworkStep(step);
          return;
        case "details":
          setConnectionError(failedError);
          setErrorDialogOpen(true);
      }
    },
    [
      handleEditForFailure,
      handleConnect,
      handleSignInAgain,
      handleForceReconnect,
      handleNetworkStep,
      handleSshAgentSetup,
      failedError,
      openSetupDialog,
      setConnectionError,
      setErrorDialogOpen,
    ]
  );

  return {
    failureReason,
    reasonOffersSetup,
    handleEditForFailure,
    handleNetworkStep,
    handleSshAgentSetup,
    handleFailureStep,
  };
}

/** What {@link useAgentFailureSteps} returns. */
export type AgentFailureSteps = ReturnType<typeof useAgentFailureSteps>;
