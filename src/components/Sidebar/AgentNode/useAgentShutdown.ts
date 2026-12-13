import { useState, useCallback } from "react";
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { RemoteAgentDefinition } from "@/types/connection";
import { type PendingAgentShutdown } from "../ConfirmAgentShutdownDialog";
import { readAgentShutdownImpact, toastAgentShutdown } from "../agentShutdown";
import { tf } from "@/i18n/catalog";

/**
 * Shut down agent (#7123): the pending confirm, and what happens once the user
 * confirms it.
 */
export function useAgentShutdown(
  agent: RemoteAgentDefinition,
  markUserEnded: () => void,
  clearUserEnded: () => void
) {
  const shutdownRemoteAgent = useAppStore((s) => s.shutdownRemoteAgent);
  const [pendingShutdown, setPendingShutdown] = useState<PendingAgentShutdown | null>(null);
  // Shut down agent (#7123): ask first, with the counts of what really happens
  // (open tabs end, tunnels and services stop, background sessions keep
  // running), then report what kept running. Same confirm as Open connections.
  const requestShutdown = useCallback(() => {
    setPendingShutdown({ agentName: agent.name, impact: readAgentShutdownImpact(agent.id) });
  }, [agent.id, agent.name]);

  const confirmShutdown = useCallback(() => {
    const pending = pendingShutdown;
    setPendingShutdown(null);
    if (!pending) return;
    markUserEnded();
    shutdownRemoteAgent(agent.id).then(
      () => toastAgentShutdown(pending),
      (err: unknown) => {
        clearUserEnded();
        toast.failure({
          title: tf("agent.shutdown.failed", { agent: pending.agentName }),
          reason: err,
        });
      }
    );
  }, [agent.id, pendingShutdown, shutdownRemoteAgent, markUserEnded, clearUserEnded]);
  const cancelShutdown = useCallback(() => setPendingShutdown(null), []);

  return { pendingShutdown, requestShutdown, confirmShutdown, cancelShutdown };
}

/** What {@link useAgentShutdown} returns. */
export type AgentShutdown = ReturnType<typeof useAgentShutdown>;
