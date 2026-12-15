import { Unplug, Zap } from "lucide-react";
import type { AgentSessionInfo } from "@/services/api";
import type { TabStatus } from "@/utils/tabStatus";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";
import { connectionStateWord } from "@/utils/connectionStateCopy";
import type { AgentSessionGroups as SessionGroups } from "../splitAgentSessions";
import { AgentSessionRow, type AgentSessionEnd } from "./AgentSessionRow";

/** Props of {@link AgentSessionGroups}. */
export interface AgentSessionGroupsProps {
  agentId: string;
  /** The agent's sessions, split into live and ended ones (#7484, #7495). */
  groups: SessionGroups;
  /** One label per listed session, by session id (#5953). */
  sessionLabels: ReadonlyMap<string, string>;
  /** Every listed label, for each label's cut (#6461). */
  sessionNames: readonly string[];
  /** The open tab each listed session is shown in (#5960). */
  openSessionTabs: ReadonlyMap<string, string>;
  /** The status mark of each open session's tab, by session id (#7498). */
  openSessionStatuses: ReadonlyMap<string, TabStatus>;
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
 * Reconnect on its row; so does a session whose process exited (#7495).
 */
export function AgentSessionGroups({
  agentId,
  groups,
  sessionLabels,
  sessionNames,
  openSessionTabs,
  openSessionStatuses,
  activeIndex,
  getNodeIndex,
  getRowRef,
  onTreeKeyDown,
  onRowFocus,
  onAttach,
  onReconnect,
  onStop,
}: AgentSessionGroupsProps) {
  const renderRow = (session: AgentSessionInfo, ended: AgentSessionEnd | null) => {
    const rowIndex = getNodeIndex(session.sessionId);
    return (
      <AgentSessionRow
        key={session.sessionId}
        session={session}
        ended={ended}
        label={sessionLabels.get(session.sessionId) ?? session.title}
        isOpen={openSessionTabs.has(session.sessionId)}
        tabStatus={openSessionStatuses.get(session.sessionId)}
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
          {groups.live.map((session) => renderRow(session, null))}
        </>
      )}

      {/* Sessions whose tab ended (#7484) or whose process exited (#7495):
          not active, so not under "Active sessions". A disconnected row
          offers Reconnect; an exited one says "Process exited". */}
      {(groups.disconnected.length > 0 || groups.exited.length > 0) && (
        <>
          <div
            className="agent-node__section-label"
            style={{ paddingLeft: 24 }}
            data-testid={`agent-sessions-disconnected-label-${agentId}`}
          >
            <Unplug size={ICON_SIZE.xs} />
            {connectionStateWord("ended")}
          </div>
          {groups.disconnected.map((session) => renderRow(session, "disconnected"))}
          {groups.exited.map((session) => renderRow(session, "exited"))}
        </>
      )}
    </>
  );
}
