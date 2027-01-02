import { ConfirmDialog, toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { listAgentHostSessions, type AgentSessionInfo } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import type { RemoteAgentDefinition } from "@/types/connection";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { stopAgentSessions, type StoppableAgentSession } from "./agentSessionStop";
import {
  remoteAgentDeleteMessage,
  remoteAgentDeleteTitle,
  type AgentDeleteImpact,
} from "./agentDeleteMessages";

/** Props for {@link ConfirmAgentDeleteDialog}. */
export interface ConfirmAgentDeleteDialogProps {
  agent: Pick<RemoteAgentDefinition, "id" | "name" | "connectionState" | "config">;
  /** What the agent runs on its host, counted when the delete was asked for. */
  impact: AgentDeleteImpact;
  /** How many connections are saved on the agent (#10132). */
  savedConnections: number | null;
  /**
   * Delete the agent: the one undoable delete takes over (#10132). `stopped`
   * is true after Stop and delete, whose stopping cannot be undone.
   */
  onDelete: (stopped: boolean) => void;
  onCancel: () => void;
}

/**
 * The sessions this computer can stop on the agent before it goes: every one
 * running on its host that no other desktop holds (another desktop still
 * reaches its own). An agent too old to list its host falls back to the
 * sessions it reported to this computer.
 */
async function sessionsToStop(agentId: string): Promise<StoppableAgentSession[]> {
  const listed = await listAgentHostSessions(agentId);
  if (listed.supported) return listed.sessions.filter((s) => s.holder !== "other");
  const reported: AgentSessionInfo[] = currentAgentsView().agentSessions[agentId] ?? [];
  return reported;
}

/**
 * Stop what the agent runs on its host, then shut it down so its services and
 * tunnels stop too (#7124). Resolves to whether everything stopped; on a
 * failure it says so and the agent is kept, so nothing is left out of reach.
 */
async function stopEverything(agentId: string, agentName: string): Promise<boolean> {
  try {
    const failed = await stopAgentSessions(agentId, await sessionsToStop(agentId));
    if (failed.length > 0) {
      toast.failure({
        title: tf("agent.delete.stopFailed", { agent: agentName }),
        reason: tf(
          failed.length === 1 ? "agent.sessions.stopFailed.one" : "agent.sessions.stopFailed.other",
          { count: failed.length, agent: agentName }
        ),
      });
      return false;
    }
    await useAppStore.getState().shutdownRemoteAgent(agentId);
    return true;
  } catch (err) {
    frontendLog("agent_delete", `stop before delete failed for ${agentId}: ${errorMessage(err)}`);
    toast.failure({ title: tf("agent.delete.stopFailed", { agent: agentName }), reason: err });
    return false;
  }
}

/**
 * The confirm of deleting a saved remote agent that still runs something on
 * its host (#5158, #7124): background sessions and services keep running
 * there, out of termiHub's reach. "Stop and delete" is the primary: it stops
 * the sessions and shuts the agent down, which cannot be undone, then deletes
 * it; "Delete" alone leaves them running. Either way the delete itself goes
 * through the one undoable delete (#10132), so the agent comes back on Undo.
 * An agent that runs nothing asks through that flow's shared confirm instead.
 */
export function ConfirmAgentDeleteDialog({
  agent,
  impact,
  savedConnections,
  onDelete,
  onCancel,
}: ConfirmAgentDeleteDialogProps) {
  const stopAndDelete = async (): Promise<void> => {
    if (await stopEverything(agent.id, agent.name)) onDelete(true);
  };

  return (
    <ConfirmDialog
      open
      title={remoteAgentDeleteTitle(agent)}
      variant="danger"
      message={remoteAgentDeleteMessage(agent, impact, savedConnections)}
      confirmLabel={t("agent.delete.stopAndDelete")}
      confirmVariant="danger"
      confirmErrorToast={false}
      alternateAction={{
        label: t("agent.delete.confirm"),
        onClick: () => onDelete(false),
        variant: "secondary",
      }}
      testIdBase="confirm-delete"
      data-testid="confirm-delete-dialog"
      onConfirm={stopAndDelete}
      onCancel={onCancel}
    />
  );
}
