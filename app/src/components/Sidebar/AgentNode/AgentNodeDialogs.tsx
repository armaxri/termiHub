import { RemoteAgentDefinition } from "@/types/connection";
import type { useDesktopVersion } from "@/hooks/useDesktopVersion";
import { AgentSetupDialog } from "../AgentSetupDialog";
import { UpdateAgentDialog } from "../UpdateAgentDialog";
import { AgentRunningSessionsDialog } from "../AgentRunningSessionsDialog";
import type { OpenableAgentSession } from "@/utils/sessionBoundDefinition";
import { ConnectionErrorDialog } from "../ConnectionErrorDialog";
import { ConfirmStopSessionDialog } from "../ConfirmStopSessionDialog";
import { ConfirmAgentShutdownDialog } from "../ConfirmAgentShutdownDialog";
import { rescueFocusAfterRemoval, type FocusTarget } from "@/utils/treeRowKeys";
import { ConfirmAgentDeleteDialog } from "../ConfirmAgentDeleteDialog";
import type { AgentConnection } from "./useAgentConnection";
import type { AgentDefinitionActions } from "./useAgentDefinitionActions";
import type { AgentFailureSteps } from "./useAgentFailureSteps";
import type { AgentShutdown } from "./useAgentShutdown";
import type { AgentUpdate } from "./useAgentUpdate";

/** Props of {@link AgentNodeDialogs}. */
export interface AgentNodeDialogsProps {
  agent: RemoteAgentDefinition;
  agentVersion: string | undefined;
  desktopVersion: ReturnType<typeof useDesktopVersion>;
  /** Delete agent awaits its confirm. */
  confirmingDelete: boolean;
  setConfirmingDelete: (confirming: boolean) => void;
  /** Where focus goes once a keyboard-started delete removes the agent (#5181). */
  deleteFocusRef: React.MutableRefObject<FocusTarget | null>;
  /** The Running sessions dialog is open. */
  runningSessionsOpen: boolean;
  setRunningSessionsOpen: (open: boolean) => void;
  /** Open a session from the Running sessions dialog. */
  handleAttachSession: (session: OpenableAgentSession) => void;
  connection: AgentConnection;
  failure: AgentFailureSteps;
  shutdown: AgentShutdown;
  update: AgentUpdate;
  definitionActions: AgentDefinitionActions;
}

/**
 * The agent's dialogs: delete and shutdown confirms, the background-session
 * stop confirm, setup, update, running sessions and the connection error.
 */
export function AgentNodeDialogs({
  agent,
  agentVersion,
  desktopVersion,
  confirmingDelete,
  setConfirmingDelete,
  deleteFocusRef,
  runningSessionsOpen,
  setRunningSessionsOpen,
  handleAttachSession,
  connection,
  failure,
  shutdown,
  update,
  definitionActions,
}: AgentNodeDialogsProps) {
  const {
    setupDialogOpen,
    setSetupDialogOpen,
    setupDialogMode,
    setupDialogPreset,
    openSetupDialog,
    connectionError,
    errorDialogOpen,
    setErrorDialogOpen,
    handleConnect,
    handleSignInAgain,
    handleSetupFromError,
    handleForceReconnect,
  } = connection;
  const { handleEditForFailure, handleNetworkStep, handleSshAgentSetup } = failure;
  const { pendingShutdown, confirmShutdown, cancelShutdown } = shutdown;
  const { updateDialog, setUpdateDialog } = update;
  const { pendingStop, confirmStopPersistent, cancelStop } = definitionActions;
  return (
    <>
      {confirmingDelete && (
        <ConfirmAgentDeleteDialog
          agent={agent}
          onDeleted={() => {
            setConfirmingDelete(false);
            if (deleteFocusRef.current) rescueFocusAfterRemoval(deleteFocusRef.current);
            deleteFocusRef.current = null;
          }}
          onCancel={() => {
            deleteFocusRef.current = null;
            setConfirmingDelete(false);
          }}
        />
      )}
      <ConfirmAgentShutdownDialog
        pending={pendingShutdown}
        onConfirm={confirmShutdown}
        onCancel={cancelShutdown}
      />
      <ConfirmStopSessionDialog
        name={pendingStop?.name ?? null}
        onConfirm={confirmStopPersistent}
        onCancel={cancelStop}
      />
      <AgentSetupDialog
        open={setupDialogOpen}
        onOpenChange={setSetupDialogOpen}
        agent={agent}
        mode={setupDialogMode}
        presetSource={setupDialogPreset}
        installedVersion={agentVersion ?? null}
        availableVersion={desktopVersion ?? null}
      />
      {updateDialog && desktopVersion && (
        <UpdateAgentDialog
          open
          onOpenChange={(open) => {
            if (!open) setUpdateDialog(null);
          }}
          agentId={agent.id}
          agentName={agent.name}
          config={updateDialog.config}
          installedVersion={agentVersion ?? null}
          availableVersion={desktopVersion}
          otherHosts={updateDialog.otherHosts}
          onSetupAgent={() => openSetupDialog("setup")}
          onUpdated={(result) => {
            // A host connected after the dialog opened: the guard refused the
            // plain update. Show the hosts so the next confirm forces it.
            if (result.kind === "otherHostsConnected") {
              setUpdateDialog((prev) => (prev ? { ...prev, otherHosts: result.hosts } : prev));
            }
          }}
        />
      )}
      {runningSessionsOpen && (
        <AgentRunningSessionsDialog
          open={runningSessionsOpen}
          onOpenChange={setRunningSessionsOpen}
          agentId={agent.id}
          agentName={agent.name}
          onOpenSession={handleAttachSession}
        />
      )}
      <ConnectionErrorDialog
        open={errorDialogOpen}
        onOpenChange={setErrorDialogOpen}
        error={connectionError}
        host={agent.config.host}
        onSetupAgent={handleSetupFromError}
        onForceReconnect={handleForceReconnect}
        onEditConnection={handleEditForFailure}
        onReviewKey={() => void handleConnect()}
        onNetworkStep={handleNetworkStep}
        onSshAgentSetup={handleSshAgentSetup}
        onSignInAgain={() => void handleSignInAgain()}
      />
    </>
  );
}
