import { AppWindow, RefreshCw } from "lucide-react";
import {
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  MenuItem,
  MenuSeparator,
  StopIcon,
} from "@/components/ui";
import type { AgentSessionInfo } from "@/services/api";
import type { TabMark } from "@/utils/tabStatus";
import { ConnectionTypeIcon } from "@/utils/connectionIcons";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";
import { connectionVerb } from "@/utils/connectionStateCopy";
import { TabStatusMark } from "@/components/Terminal/TabStatusMark";
import { OpenSessionMarker } from "../OpenSessionMarker";
import { TreeItemRow, TreeLabel } from "../TreeRow";
import {
  agentSessionRowTitle,
  agentSessionStateWord,
  type AgentSessionEnd,
} from "./agentRowTooltip";
import { sessionOpenVerb } from "./SessionHolderMark";

export type { AgentSessionEnd };

/** Props of {@link AgentSessionRow}. */
export interface AgentSessionRowProps {
  session: AgentSessionInfo;
  /** How the session ended, or `null` while it runs. */
  ended: AgentSessionEnd | null;
  /** The row's label, numbered apart when titles repeat (#5953). */
  label: string;
  /** An open tab shows the session (#5960). */
  isOpen: boolean;
  /**
   * The status mark of the tab that shows the session (#7498), with how an
   * ended one ended (#8279).
   */
  tabMark?: TabMark;
  /** The labels listed side by side, for the label's cut (#6461). */
  siblingNames: readonly string[];
  /** The row's index in the flattened visible node list. */
  rowIndex: number;
  /** Whether the row is the roving-tabindex stop (`tabIndex` 0). */
  tabStop: boolean;
  getRowRef: (index: number) => (el: HTMLButtonElement | null) => void;
  onTreeKeyDown: (event: React.KeyboardEvent, nodeId: string) => void;
  onRowFocus: (index: number) => void;
  /** Bring the session's tab forward, or attach a new one. */
  onAttach: (session: AgentSessionInfo) => void;
  /** Reconnect the session's disconnected tab. */
  onReconnect: (session: AgentSessionInfo) => void;
  /** Ask to stop the session. */
  onStop: (session: AgentSessionInfo, name: string) => void;
}

/** Icon for a session/connection type string — the shared type glyph (#5622). */
function SessionTypeIcon({ type, size = ICON_SIZE.sm }: { type: string; size?: number }) {
  return <ConnectionTypeIcon type={type} size={size} />;
}

/**
 * One row of an agent's session lists. Its status mark sits before the name,
 * as on the tab (#8057). A `disconnected` row (its tab is disconnected, #7484)
 * shows the tab's disconnected mark and the word, and its menu offers
 * Reconnect. An `exited` row (its process exited, #7495) shows the tab's stop
 * mark and "Process exited"; Open brings its tab forward, where Restart is.
 */
export function AgentSessionRow({
  session,
  ended,
  label,
  isOpen,
  tabMark,
  siblingNames,
  rowIndex,
  tabStop,
  getRowRef,
  onTreeKeyDown,
  onRowFocus,
  onAttach,
  onReconnect,
  onStop,
}: AgentSessionRowProps) {
  const disconnected = ended === "disconnected";
  const exited = ended === "exited";
  // A running session is routine: only another state gets a word on the row.
  const stateWord =
    ended || session.status !== "running" ? agentSessionStateWord(session.status, ended) : null;
  return (
    <ContextMenuRoot>
      <ContextMenuTrigger asChild>
        <TreeItemRow
          testId={`agent-session-${session.sessionId}`}
          buttonRef={getRowRef(rowIndex)}
          indentPx={32}
          ariaLevel={2}
          tabIndex={tabStop ? 0 : -1}
          title={agentSessionRowTitle(session, label, ended)}
          onClick={isOpen ? () => onAttach(session) : undefined}
          onDoubleClick={() => onAttach(session)}
          onKeyDown={(e) => onTreeKeyDown(e, session.sessionId)}
          onFocus={() => onRowFocus(rowIndex)}
        >
          <SessionTypeIcon type={session.type} />
          {/* One status mark, before the name as on the tab (#8057): the open
              tab's mark (#5960, #7498), or the ended tab's (#7484, #7495),
              whose state the word after the name also says. */}
          {isOpen && !ended && (
            <OpenSessionMarker
              sessionId={session.sessionId}
              status={tabMark?.status ?? "connected"}
              label={tabMark?.label}
            />
          )}
          {ended && (
            <TabStatusMark
              status={ended}
              // The tab's kind of end (#8279): the row draws the tab's icon.
              endKind={tabMark?.endKind ?? (exited ? "exited" : undefined)}
              label={stateWord ?? ""}
              decorative
              className="agent-node__session-mark"
              testId={
                disconnected
                  ? `agent-session-dot-${session.sessionId}`
                  : `agent-session-exited-${session.sessionId}`
              }
            />
          )}
          <TreeLabel testId={`agent-session-label-${session.sessionId}`} siblings={siblingNames}>
            {label}
          </TreeLabel>
          {/* Names, not settings (#5770): a running session is routine;
              only an exited or disconnected one gets a word. */}
          {stateWord && (
            <span
              className="connection-tree__type"
              data-testid={`agent-session-status-${session.sessionId}`}
            >
              {stateWord}
            </span>
          )}
        </TreeItemRow>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {disconnected && (
          <MenuItem
            onSelect={() => onReconnect(session)}
            icon={<RefreshCw size={ICON_SIZE.sm} />}
            data-testid={`context-agent-session-reconnect-${session.sessionId}`}
          >
            {connectionVerb("reconnect")}
          </MenuItem>
        )}
        <MenuItem
          onSelect={() => onAttach(session)}
          icon={<AppWindow size={ICON_SIZE.sm} />}
          data-testid={`context-agent-session-open-${session.sessionId}`}
        >
          {/* The Running sessions dialog's verb for the same session (#9172):
              a tab here shows it (open, or ended in its tab) → Show tab. */}
          {sessionOpenVerb(isOpen || ended ? "self" : "none")}
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          danger
          onSelect={() => onStop(session, label)}
          icon={<StopIcon size={ICON_SIZE.sm} />}
          data-testid={`context-agent-session-stop-${session.sessionId}`}
        >
          {t("agent.session.stop")}
        </MenuItem>
      </ContextMenuContent>
    </ContextMenuRoot>
  );
}
