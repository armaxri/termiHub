import { useEffect, useRef } from "react";
import { useAppStore } from "@/store/appStore";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { toast } from "@/components/ui";
import { reportAgentUpdateFailure } from "@/components/AgentUpdateBanner/agentUpdateError";
import { currentAgentsView } from "@/store/agentsBridge";
import { clock, type TimerHandle } from "@/utils/clock";

/** How long a restarting agent may stay away before the progress toast gives up. */
export const AGENT_UPDATE_APPLY_TIMEOUT_MS = 120_000;

/** The toast id of an agent's own update progress (#7126). */
export function agentUpdateProgressToastId(agentId: string): string {
  return `agent-update-progress-${agentId}`;
}

/**
 * Resolve the updates this desktop asked for once they run (#7126).
 *
 * The agent restarts into the new version and reconnects; when it comes back
 * on the version it was asked for, the "Updating…" toast resolves in place to
 * "Updated the agent on x to v0.4.0", and the waiting strip and row marker go
 * away. An agent that restarted but came back on its old version did not
 * update: that is reported as a failure. A restart that never comes back gives
 * up after {@link AGENT_UPDATE_APPLY_TIMEOUT_MS} with a note.
 */
export function useAgentUpdateOutcome(): void {
  const waiting = useAppStore((s) => s.agentUpdatesWaiting);
  const clearWaiting = useAppStore((s) => s.clearAgentUpdateWaiting);
  const dismissAgentUpdate = useAppStore((s) => s.dismissAgentUpdate);
  const setRefused = useAppStore((s) => s.setAgentUpdateRefused);
  const { remoteAgents } = useProjectedAgents();
  // Agents seen away (not connected) since their update began to apply.
  const dropped = useRef(new Set<string>());
  const timers = useRef(new Map<string, TimerHandle>());

  useEffect(() => {
    for (const [agentId, w] of Object.entries(waiting)) {
      const agent = remoteAgents.find((a) => a.id === agentId);
      if (!agent) continue;
      if (agent.connectionState !== "connected") {
        if (w.phase === "applying") dropped.current.add(agentId);
        continue;
      }
      const version = agent.capabilities?.agentVersion;
      if (version === w.version) {
        finish(agentId);
        // toast-policy: background — the agent restarted on its own, possibly much later
        toast.success(`Updated the agent on ${agent.name} to v${version}.`, {
          id: agentUpdateProgressToastId(agentId),
        });
        dismissAgentUpdate(agentId);
      } else if (w.phase === "applying" && dropped.current.has(agentId)) {
        finish(agentId);
        // The strip stops offering the version that did not start (#7882).
        setRefused(agentId, { version: w.version, kind: "rolledBack" });
        reportAgentUpdateFailure(
          "rolledBack",
          { agentName: agent.name, restoredVersion: version ?? w.fromVersion },
          {
            testId: `agent-update-error-${agentId}`,
            id: agentUpdateProgressToastId(agentId),
            // The strip under the row says it, when it shows (#9169).
            agentId,
          }
        );
      }
    }

    function finish(agentId: string): void {
      dropped.current.delete(agentId);
      clock.clearTimeout(timers.current.get(agentId));
      timers.current.delete(agentId);
      clearWaiting(agentId);
    }
  }, [waiting, remoteAgents, clearWaiting, dismissAgentUpdate, setRefused]);

  // Give up on a restart that never comes back.
  useEffect(() => {
    const map = timers.current;
    for (const [agentId, w] of Object.entries(waiting)) {
      if (w.phase !== "applying" || map.has(agentId)) continue;
      map.set(
        agentId,
        clock.setTimeout(() => {
          map.delete(agentId);
          const still = useAppStore.getState().agentUpdatesWaiting[agentId];
          if (still?.phase !== "applying") return;
          dropped.current.delete(agentId);
          useAppStore.getState().clearAgentUpdateWaiting(agentId);
          // toast-policy: explains-outcome — the restart did not finish in time
          toast.info(`The agent on ${agentName(agentId)} has not come back yet.`, {
            id: agentUpdateProgressToastId(agentId),
            description: "It reconnects on its own once it is back.",
          });
        }, AGENT_UPDATE_APPLY_TIMEOUT_MS)
      );
    }
    for (const [agentId, handle] of map) {
      if (waiting[agentId]?.phase !== "applying") {
        clock.clearTimeout(handle);
        map.delete(agentId);
      }
    }
  }, [waiting]);

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const handle of map.values()) clock.clearTimeout(handle);
      map.clear();
    };
  }, []);
}

/** The agent's display name, read when the timeout fires. */
function agentName(agentId: string): string {
  return currentAgentsView()?.remoteAgents.find((a) => a.id === agentId)?.name ?? "the agent";
}
