import type { AgentSessionInfo } from "@/services/api";
import type { TabMark } from "@/utils/tabStatus";
import type { SessionEndKind } from "@/components/Terminal/dropCopy";
import { t } from "@/i18n/catalog";
import { connectionStateWord } from "@/utils/connectionStateCopy";
import type { AgentSessionGroups as SessionGroups } from "../splitAgentSessions";
import { AgentSessionRow, type AgentSessionEnd } from "./AgentSessionRow";
import { AgentSectionLabel } from "./AgentSectionLabel";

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
  /**
   * The status mark of each open session's tab, by session id (#7498), with
   * how an ended one ended (#8279).
   */
  openSessionStatuses: ReadonlyMap<string, TabMark>;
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
 * How an ended row's session ended (#8279): its tab's kind of end, else a
 * process exit for an exited row and, as its tab's notice reads an unknown
 * cause, a dropped link for a disconnected one.
 */
function rowEndKind(mark: TabMark | undefined, ended: AgentSessionEnd): SessionEndKind {
  return mark?.endKind ?? (ended === "exited" ? "exited" : "link");
}

/**
 * The one kind of end every ended row shares (#8279), or `undefined` when
 * they ended for different reasons: the group header then draws no icon.
 */
function sharedEndKind(kinds: readonly SessionEndKind[]): SessionEndKind | undefined {
  const [first] = kinds;
  return kinds.every((k) => k === first) ? first : undefined;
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
        tabMark={openSessionStatuses.get(session.sessionId)}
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

  const endedKinds = [
    ...groups.disconnected.map((s) =>
      rowEndKind(openSessionStatuses.get(s.sessionId), "disconnected")
    ),
    ...groups.exited.map((s) => rowEndKind(openSessionStatuses.get(s.sessionId), "exited")),
  ];

  return (
    <>
      {/* Active sessions section */}
      {groups.live.length > 0 && (
        <>
          {/* No icon, like "Saved connections": the lightning is the
              automations' mark (#8057). */}
          <AgentSectionLabel testId={`agent-sessions-active-label-${agentId}`}>
            {t("agent.sessions.active")}
          </AgentSectionLabel>
          {groups.live.map((session) => renderRow(session, null))}
        </>
      )}

      {/* Sessions whose tab ended (#7484) or whose process exited (#7495):
          not active, so not under "Active sessions". A disconnected row
          offers Reconnect; an exited one says "Process exited". */}
      {(groups.disconnected.length > 0 || groups.exited.length > 0) && (
        <>
          {/* The rows' shared kind of end draws the header's icon (#8279);
              rows that ended for different reasons leave it bare. */}
          <AgentSectionLabel
            endKind={sharedEndKind(endedKinds)}
            testId={`agent-sessions-disconnected-label-${agentId}`}
          >
            {connectionStateWord("ended")}
          </AgentSectionLabel>
          {groups.disconnected.map((session) => renderRow(session, "disconnected"))}
          {groups.exited.map((session) => renderRow(session, "exited"))}
        </>
      )}
    </>
  );
}
