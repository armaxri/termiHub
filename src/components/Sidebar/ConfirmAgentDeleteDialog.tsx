import { useState } from "react";
import { ConfirmDialog, toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { listAgentHostSessions, type AgentSessionInfo } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import type { RemoteAgentDefinition } from "@/types/connection";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { readAgentShutdownImpact } from "./agentShutdown";
import { stopAgentSessions, type StoppableAgentSession } from "./agentSessionStop";
import {
  agentDeleteLeavesRunning,
  remoteAgentDeleteMessage,
  remoteAgentDeleteTitle,
  type AgentDeleteImpact,
} from "./agentDeleteMessages";

/** Props for {@link ConfirmAgentDeleteDialog}. */
export interface ConfirmAgentDeleteDialogProps {
  agent: Pick<RemoteAgentDefinition, "id" | "name" | "connectionState" | "config">;
  /** Called once the agent was deleted (either way). */
  onDeleted: () => void;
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
 * Confirm before deleting a saved remote agent (#5158). It states what stays on
 * the host (#7124): background sessions and services keep running there, out of
 * termiHub's reach, and the agent stays installed — counted with #7123's
 * shutdown impact while connected. When anything runs, "Stop and delete" is
 * the primary: it stops the sessions, shuts the agent down, then deletes it;
 * "Delete" alone leaves them running.
 */
export function ConfirmAgentDeleteDialog({
  agent,
  onDeleted,
  onCancel,
}: ConfirmAgentDeleteDialogProps) {
  // Counted once, when the confirm opens; a disconnected agent cannot be asked.
  const [impact] = useState<AgentDeleteImpact | null>(() =>
    agent.connectionState === "connected" ? readAgentShutdownImpact(agent.id) : null
  );
  const stopFirst = agent.connectionState === "connected" && agentDeleteLeavesRunning(impact);

  const deleteNow = () => {
    useAppStore.getState().deleteRemoteAgent(agent.id);
    onDeleted();
  };

  const stopAndDelete = async (): Promise<void> => {
    if (await stopEverything(agent.id, agent.name)) deleteNow();
  };

  return (
    <ConfirmDialog
      open
      title={remoteAgentDeleteTitle(agent)}
      variant="danger"
      message={remoteAgentDeleteMessage(agent, impact)}
      confirmLabel={stopFirst ? t("agent.delete.stopAndDelete") : t("agent.delete.confirm")}
      confirmVariant="danger"
      confirmErrorToast={false}
      alternateAction={
        stopFirst
          ? { label: t("agent.delete.confirm"), onClick: deleteNow, variant: "secondary" }
          : undefined
      }
      testIdBase="confirm-delete"
      data-testid="confirm-delete-dialog"
      onConfirm={stopFirst ? stopAndDelete : deleteNow}
      onCancel={onCancel}
    />
  );
}
