import { Unplug, Zap } from "lucide-react";
import type { AgentSessionInfo } from "@/services/api";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";
import { connectionStateWord } from "@/utils/connectionStateCopy";
import type { AgentSessionGroups as SessionGroups } from "../splitAgentSessions";
import { AgentSessionRow } from "./AgentSessionRow";

/** Props of {@link AgentSessionGroups}. */
export interface AgentSessionGroupsProps {
  agentId: string;
  /** The agent's sessions, split into live and ended ones (#7484). */
  groups: SessionGroups;
  /** One label per listed session, by session id (#5953). */
  sessionLabels: ReadonlyMap<string, string>;
  /** Every listed label, for each label's cut (#6461). */
  sessionNames: readonly string[];
  /** The open tab each listed session is shown in (#5960). */
  openSessionTabs: ReadonlyMap<string, string>;
  /** Roving-tabindex active index into the flattened visible node list. */
  activeIndex: number;
  getNodeIndex: (id: string) => number;
  getRowRef: (index: number) => (el: HTMLButtonElement | null) => void;
  onTreeKeyDown: (event: React.KeyboardEvent, nodeId: string) => void;
  onRowFocus: (index: number) => void;
  onAttach: (session: AgentSessionInfo) => void;
  onReconnect: (session: AgentSessionInfo) => void;
  onStop: (session: AgentSessionInfo, name: string) => void;
}

/**
 * An agent's "Active sessions" group, then its "Session ended" group (#7484):
 * a session whose tab is disconnected is not active, so it lists apart, with
 * Reconnect on its row.
 */
export function AgentSessionGroups({
  agentId,
  groups,
  sessionLabels,
  sessionNames,
  openSessionTabs,
  activeIndex,
  getNodeIndex,
  getRowRef,
  onTreeKeyDown,
  onRowFocus,
  onAttach,
  onReconnect,
  onStop,
}: AgentSessionGroupsProps) {
  const renderRow = (session: AgentSessionInfo, disconnected: boolean) => {
    const rowIndex = getNodeIndex(session.sessionId);
    return (
      <AgentSessionRow
        key={session.sessionId}
        session={session}
        disconnected={disconnected}
        label={sessionLabels.get(session.sessionId) ?? session.title}
        isOpen={openSessionTabs.has(session.sessionId)}
        siblingNames={sessionNames}
        rowIndex={rowIndex}
        tabStop={rowIndex === activeIndex}
        getRowRef={getRowRef}
        onTreeKeyDown={onTreeKeyDown}
        onRowFocus={onRowFocus}
        onAttach={onAttach}
        onReconnect={onReconnect}
        onStop={onStop}
      />
    );
  };

  return (
    <>
      {/* Active sessions section */}
      {groups.live.length > 0 && (
        <>
          <div
            className="agent-node__section-label"
            style={{ paddingLeft: 24 }}
            data-testid={`agent-sessions-active-label-${agentId}`}
          >
            <Zap size={ICON_SIZE.xs} />
            {t("agent.sessions.active")}
          </div>
          {groups.live.map((session) => renderRow(session, false))}
        </>
      )}

      {/* Sessions whose tab ended (#7484): not active, so
          not under "Active sessions"; Reconnect is on the row. */}
      {groups.disconnected.length > 0 && (
        <>
          <div
            className="agent-node__section-label"
            style={{ paddingLeft: 24 }}
            data-testid={`agent-sessions-disconnected-label-${agentId}`}
          >
            <Unplug size={ICON_SIZE.xs} />
            {connectionStateWord("ended")}
          </div>
          {groups.disconnected.map((session) => renderRow(session, true))}
        </>
      )}
    </>
  );
}
