import { useState, useCallback } from "react";
import { agentConnectionToolOpen } from "@/utils/networkToolActions";
import type { NetworkTool } from "@/types/terminal";
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { RemoteAgentDefinition } from "@/types/connection";
import { AgentSessionInfo, AgentDefinitionInfo } from "@/services/api";
import { stopAgentSession } from "../agentSessionStop";
import { openAgentDefinition } from "@/utils/openAgentDefinition";
import { tf } from "@/i18n/catalog";

/**
 * What an agent's saved-connection rows do: open, create, edit, duplicate and
 * run network tools, and start, attach or stop a background session, asking
 * before a stop (#5375, #7124).
 */
export function useAgentDefinitionActions(agent: RemoteAgentDefinition) {
  const openAgentDefinitionEditorTab = useAppStore((s) => s.openAgentDefinitionEditorTab);
  const openNetworkDiagnosticTab = useAppStore((s) => s.openNetworkDiagnosticTab);
  const handleOpenDefinition = useCallback(
    (def: AgentDefinitionInfo, onOpened?: (tabId: string) => void) =>
      openAgentDefinition(agent.id, def, onOpened),
    [agent.id]
  );

  const handleNewConnection = useCallback(
    (folderId: string | null = null) => {
      openAgentDefinitionEditorTab(agent.id, "new", folderId);
    },
    [agent.id, openAgentDefinitionEditorTab]
  );

  const handleEditDefinition = useCallback(
    (def: AgentDefinitionInfo) => {
      openAgentDefinitionEditorTab(agent.id, def.id);
    },
    [agent.id, openAgentDefinitionEditorTab]
  );

  const duplicateAgentDef = useAppStore((s) => s.duplicateAgentDef);
  const handleDuplicateDefinition = useCallback(
    (def: AgentDefinitionInfo) => {
      duplicateAgentDef(agent.id, def.id);
    },
    [agent.id, duplicateAgentDef]
  );

  // A connection saved on this agent connects from it, so its network tools
  // run here, in a tab of their own that leaves the tool's "Run on" as it is
  // (#6878). An agent that is not connected says so in the tab, with Connect.
  const handleNetworkTool = useCallback(
    (def: AgentDefinitionInfo, tool: NetworkTool) => {
      const open = agentConnectionToolOpen(
        agent.id,
        { id: def.id, sessionType: def.sessionType, config: def.config },
        tool
      );
      if (!open) return;
      openNetworkDiagnosticTab(
        open.tool,
        open.host,
        open.connectionId,
        open.ports,
        open.runLocation
      );
    },
    [agent.id, openNetworkDiagnosticTab]
  );

  const startAgentPersistentSession = useAppStore((s) => s.startAgentPersistentSession);
  const startAndAttachAgentPersistentSession = useAppStore(
    (s) => s.startAndAttachAgentPersistentSession
  );
  const stopPersistentSession = useAppStore((s) => s.stopPersistentSession);

  const handleStartPersistent = useCallback(
    (_agentId: string, def: AgentDefinitionInfo) => {
      startAgentPersistentSession(agent.id, def);
    },
    [agent.id, startAgentPersistentSession]
  );

  const handleAttachPersistent = useCallback(
    (_agentId: string, def: AgentDefinitionInfo) => {
      // Starts the persistent session first if it is not running yet, so a
      // double-click on a stopped shell turns the sidebar dot green.
      startAndAttachAgentPersistentSession(agent.id, def);
    },
    [agent.id, startAndAttachAgentPersistentSession]
  );

  // A persistent shell lives on the agent so that it survives, so Stop asks
  // first (#5375). Holds the stop awaiting confirmation, or null: a saved
  // connection's background session, or a row of "Active sessions" (#7124).
  const [pendingStop, setPendingStop] = useState<{ name: string; stop: () => void } | null>(null);
  const handleStopPersistent = useCallback(
    (_agentId: string, def: AgentDefinitionInfo) => {
      const stop = (): void => {
        // A stop that could not reach the agent is reported (#7407).
        void stopPersistentSession(`${agent.id}:${def.id}`).then((failure) => {
          if (!failure) return;
          toast.failure({
            title: tf("agent.session.stopFailed", { name: def.name }),
            reason: failure,
            retry: stop,
          });
        });
      };
      setPendingStop({ name: def.name, stop });
    },
    [agent.id, stopPersistentSession]
  );
  // Stop a session listed under "Active sessions" (#7124): ad hoc and orphaned
  // ones too, which have no saved connection to stop them from.
  const handleStopActiveSession = useCallback(
    (session: AgentSessionInfo, name: string) => {
      const stop = (): void => {
        stopAgentSession(agent.id, session).catch((err: unknown) => {
          toast.failure({
            title: tf("agent.session.stopFailed", { name }),
            reason: err,
            retry: stop,
          });
        });
      };
      setPendingStop({ name, stop });
    },
    [agent.id]
  );
  const confirmStopPersistent = useCallback(() => {
    const pending = pendingStop;
    setPendingStop(null);
    pending?.stop();
  }, [pendingStop]);
  const cancelStop = useCallback(() => setPendingStop(null), []);

  return {
    handleOpenDefinition,
    handleNewConnection,
    handleEditDefinition,
    handleDuplicateDefinition,
    handleNetworkTool,
    handleStartPersistent,
    handleAttachPersistent,
    handleStopPersistent,
    handleStopActiveSession,
    pendingStop,
    confirmStopPersistent,
    cancelStop,
  };
}

/** What {@link useAgentDefinitionActions} returns. */
export type AgentDefinitionActions = ReturnType<typeof useAgentDefinitionActions>;
