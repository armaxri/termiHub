import { AppWindow, CircleStop, RefreshCw, Square } from "lucide-react";
import {
  StatusDot,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  MenuItem,
  MenuSeparator,
} from "@/components/ui";
import type { AgentSessionInfo } from "@/services/api";
import type { TabStatus } from "@/utils/tabStatus";
import { ConnectionTypeIcon } from "@/utils/connectionIcons";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";
import {
  connectionStateWord,
  connectionVerb,
  processExitedWord,
} from "@/utils/connectionStateCopy";
import { OpenSessionMarker } from "../OpenSessionMarker";
import { TreeItemRow, TreeLabel } from "../TreeRow";
import { agentSessionStatusLabel } from "./agentRowPresentation";

/**
 * How a listed session ended: its tab is disconnected (#7484), or its process
 * exited (#7495).
 */
export type AgentSessionEnd = "disconnected" | "exited";

/** Props of {@link AgentSessionRow}. */
export interface AgentSessionRowProps {
  session: AgentSessionInfo;
  /** How the session ended, or `null` while it runs. */
  ended: AgentSessionEnd | null;
  /** The row's label, numbered apart when titles repeat (#5953). */
  label: string;
  /** An open tab shows the session (#5960). */
  isOpen: boolean;
  /** The status mark of the tab that shows the session (#7498). */
  tabStatus?: TabStatus;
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
 * One row of an agent's session lists. A `disconnected` row (its tab is
 * disconnected, #7484) shows a status dot and the word instead of the
 * open-tab marker, and its menu offers Reconnect. An `exited` row (its process
 * exited, #7495) shows the tab's stop mark and "Process exited"; Open brings
 * its tab forward, where Restart is.
 */
export function AgentSessionRow({
  session,
  ended,
  label,
  isOpen,
  tabStatus = "connected",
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
  const stateWord = disconnected
    ? connectionStateWord("ended")
    : exited
      ? processExitedWord()
      : session.status !== "running"
        ? agentSessionStatusLabel(session.status)
        : null;
  return (
    <ContextMenuRoot>
      <ContextMenuTrigger asChild>
        <TreeItemRow
          testId={`agent-session-${session.sessionId}`}
          buttonRef={getRowRef(rowIndex)}
          indentPx={32}
          ariaLevel={1}
          tabIndex={tabStop ? 0 : -1}
          title={stateWord && ended ? `${label} (${stateWord})` : `${label} (${session.status})`}
          onClick={isOpen ? () => onAttach(session) : undefined}
          onDoubleClick={() => onAttach(session)}
          onKeyDown={(e) => onTreeKeyDown(e, session.sessionId)}
          onFocus={() => onRowFocus(rowIndex)}
        >
          <SessionTypeIcon type={session.type} />
          <TreeLabel testId={`agent-session-label-${session.sessionId}`} siblings={siblingNames}>
            {label}
          </TreeLabel>
          {/* The session an open tab shows (#5960): the tab's status mark
              (#7498), so the row keeps its name only. */}
          {isOpen && !ended && (
            <OpenSessionMarker sessionId={session.sessionId} status={tabStatus} />
          )}
          {disconnected && (
            <StatusDot
              tone="disconnected"
              size="sm"
              ariaHidden
              className="agent-node__session-dot"
              testId={`agent-session-dot-${session.sessionId}`}
            />
          )}
          {/* The tab's own "Process exited" mark (#5955, #7495). */}
          {exited && (
            <CircleStop
              size={ICON_SIZE.xs}
              aria-hidden="true"
              className="agent-node__session-dot"
              data-testid={`agent-session-exited-${session.sessionId}`}
            />
          )}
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
          {t("agent.session.open")}
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          danger
          onSelect={() => onStop(session, label)}
          icon={<Square size={ICON_SIZE.sm} />}
          data-testid={`context-agent-session-stop-${session.sessionId}`}
        >
          {t("agent.session.stop")}
        </MenuItem>
      </ContextMenuContent>
    </ContextMenuRoot>
  );
}
