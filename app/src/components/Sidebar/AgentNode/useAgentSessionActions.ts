import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import { RemoteAgentDefinition } from "@/types/connection";
import { AgentSessionInfo, AgentDefinitionInfo } from "@/services/api";
import { focusTabAnywhere } from "@/store/focusTab";
import { markTerminalRefocusPending } from "@/components/Terminal/terminalRefocus";
import { openAgentShellSession } from "./openAgentShellSession";
import { collectLiveTabs } from "@/store/layoutHelpers";
import { agentSerialTabTitle, numberedTabTitle } from "@/utils/defaultTabTitle";
import { sessionBoundDefinition, type OpenableAgentSession } from "@/utils/sessionBoundDefinition";

/**
 * What an agent's session rows and its menu's New session items do: open a
 * new shell or serial session, bring a session's tab forward or attach it, and
 * reconnect a session whose tab ended (#5960, #7484).
 */
export function useAgentSessionActions(
  agent: RemoteAgentDefinition,
  agentDefinitions: AgentDefinitionInfo[],
  openSessionTabs: ReadonlyMap<string, string>
) {
  const addTab = useAppStore((s) => s.addTab);
  const refreshAgentSessions = useAppStore((s) => s.refreshAgentSessions);
  const handleNewShellSession = useCallback(() => openAgentShellSession(agent), [agent]);

  // A serial tab names the agent and the port (`pi · ttyUSB0`, #9469), like
  // a shell tab, numbered when taken; the session on the agent takes the same
  // title, so its sidebar entry names the agent too.
  const handleNewSerialSession = useCallback(
    (port: string) => {
      const title = numberedTabTitle(
        agentSerialTabTitle(agent.name, port),
        collectLiveTabs(useAppStore.getState()).map((t) => t.title)
      );
      addTab(title, "remote-session", {
        type: "remote-session",
        config: {
          agentId: agent.id,
          sessionType: "serial",
          // The agent's serial backend reads `port` (#6970).
          port,
          persistent: false,
          title,
        },
      });
    },
    [agent.id, agent.name, addTab]
  );

  const handleAttachSession = useCallback(
    (session: OpenableAgentSession) => {
      // A session an open tab shows: bring that tab forward, never a second
      // tab on the same session (#5960).
      const openTab = openSessionTabs.get(session.sessionId);
      if (openTab && focusTabAnywhere(openTab)) return;
      // Always bind the new tab to the agent's existing session (with scrollback
      // replay) through the adopt+attach path — never spawn a fresh one. When the
      // agent reported the saved-connection definition the session came from,
      // use it; otherwise (an ad-hoc session) adopt it under a session-scoped
      // synthetic definition (#3369).
      const def =
        (session.definitionId
          ? agentDefinitions.find((d) => d.id === session.definitionId)
          : undefined) ?? sessionBoundDefinition(session);
      void useAppStore
        .getState()
        .adoptAndAttachAgentPersistentSession(agent.id, def, session.sessionId);
    },
    [agent.id, agentDefinitions, openSessionTabs]
  );

  const handleRefresh = useCallback(() => {
    refreshAgentSessions(agent.id);
  }, [agent.id, refreshAgentSessions]);

  // Reconnect a session listed under "Session ended" (#7484): bring its tab
  // forward and reconnect it, as the tab's own Reconnect does.
  const handleReconnectSessionTab = useCallback(
    (session: AgentSessionInfo) => {
      const tabId = openSessionTabs.get(session.sessionId);
      if (!tabId) return;
      focusTabAnywhere(tabId);
      markTerminalRefocusPending(tabId);
      useAppStore.getState().reconnectTerminal(tabId);
    },
    [openSessionTabs]
  );

  return {
    handleNewShellSession,
    handleNewSerialSession,
    handleAttachSession,
    handleRefresh,
    handleReconnectSessionTab,
  };
}

/** What {@link useAgentSessionActions} returns. */
export type AgentSessionActions = ReturnType<typeof useAgentSessionActions>;
