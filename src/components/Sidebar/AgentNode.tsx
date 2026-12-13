/**
 * Agent folder node in the sidebar.
 *
 * Renders a remote agent as an expandable section with connection state,
 * active sessions, and a folder tree of saved connections (mirroring the
 * local connections experience).
 */

import { memo, useState, useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { useDraggable, useDroppable, useDndMonitor } from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import {
  ChevronDown,
  ChevronRight,
  Server,
  Plus,
  Pencil,
  Trash2,
  Play,
  Square,
  RefreshCw,
  Terminal,
  Upload,
  FolderPlus,
  Zap,
  Copy,
  Link,
  XCircle,
  Unplug,
  Plug,
  Power,
  ArrowUpCircle,
  ArrowUp,
  ArrowDown,
  Folder,
  FolderInput,
  AppWindow,
  Activity,
  Star,
} from "lucide-react";
import {
  CONNECTION_NETWORK_TOOLS,
  agentConnectionToolOpen,
  connectionNetworkTarget,
} from "@/utils/networkToolActions";
import type { NetworkTool } from "@/types/terminal";
import {
  folderMoveTargets,
  moveShortcutDelta,
  moveShortcutHint,
  type FolderMoveTarget,
} from "@/utils/connectionKeyboardMove";
import { ConnectionIcon, ConnectionTypeIcon } from "@/utils/connectionIcons";
import {
  Button,
  StatusDot,
  Tooltip,
  TooltipLines,
  toast,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "@/components/ui";
import type { StatusTone } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useAgentSetupStatus, type AgentSetupPhase } from "@/store/agentSetupStatus";
import { useAgentListLoad } from "@/store/agentListLoad";
import { frontendLog } from "@/utils/frontendLog";
import { RemoteAgentDefinition } from "@/types/connection";
import {
  AgentSessionInfo,
  AgentDefinitionInfo,
  AgentFolderInfo,
  cancelConnectAgent,
  listAgentHosts,
  type ConnectedHost,
} from "@/services/api";
import type { RemoteAgentConfig } from "@/types/terminal";
import { classifyAgentError, ClassifiedAgentError } from "@/utils/classifyAgentError";
import { agentFailureReason, type AgentFailureStepId } from "./agentFailureReason";
import { AgentSetupStallLine } from "./AgentSetupStallLine";
import { useAgentSetupElapsed } from "@/hooks/useAgentSetupElapsed";
import { AgentReasonLine } from "./AgentReasonLine";
import { AgentListEmptyHint } from "./AgentListEmptyHint";
import { copyCommand } from "@/components/Terminal/ConnectFailure";
import { focusRequestForFailure } from "@/utils/connectFailureActions";
import "@/components/ServiceListItem/ServiceListItem.css";
import { connectionStateLabel } from "@/utils/statusLabel";
import { resolveAgentUpdateState } from "@/utils/agentVersion";
import { useDesktopVersion } from "@/hooks/useDesktopVersion";
import { AgentVersionBadge } from "@/components/AgentVersionBadge/AgentVersionBadge";
import { AgentUpdateBanner, AgentUpdateMarker } from "@/components/AgentUpdateBanner";
import { collectLiveTabs } from "@/store/layoutHelpers";
import { agentSessionLabels } from "./agentSessionLabels";
import { focusTabAnywhere, useAgentSessionTabs } from "./openAgentSessionTabs";
import { OpenSessionMarker } from "./OpenSessionMarker";
import { splitAgentSessions } from "./splitAgentSessions";
import { markTerminalRefocusPending } from "@/components/Terminal/terminalRefocus";
import { agentShellTabTitle, numberedTabTitle } from "@/utils/defaultTabTitle";
import { resolveConnectionCredential } from "@/utils/resolveConnectionCredential";
import { ensureCredentialStoreUnlocked } from "@/utils/ensureCredentialStoreUnlocked";
import { connectAgentWithCredentials } from "@/utils/connectAgent";
import { useTreeSelection } from "@/hooks/useTreeSelection";
import { useRovingListNav } from "@/hooks/useRovingListNav";
import { AgentTreeFilter, filterAgentTree } from "@/utils/agentTreeSearch";
import { computeAgentTreeNodes, type AgentVisibleNode } from "@/utils/computeAgentTreeNodes";
import { AgentSetupDialog } from "./AgentSetupDialog";
import { UpdateAgentDialog } from "./UpdateAgentDialog";
import { AgentRunningSessionsDialog } from "./AgentRunningSessionsDialog";
import { sessionBoundDefinition, type OpenableAgentSession } from "@/utils/sessionBoundDefinition";
import { ConnectionErrorDialog } from "./ConnectionErrorDialog";
import { AgentMoreMenu } from "./AgentMoreMenu";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import { AgentDefFileMenuItems } from "./AgentDefFileMenuItems";
import {
  AgentChangesBlockedContext,
  AgentReconnectingMenuNote,
  useAgentChangesBlocked,
} from "./AgentReconnectingMenuNote";
import { refuseAgentChangeWhileReconnecting } from "@/utils/agentReconnectingGate";
import { ConfirmStopSessionDialog } from "./ConfirmStopSessionDialog";
import {
  ConfirmAgentShutdownDialog,
  type PendingAgentShutdown,
} from "./ConfirmAgentShutdownDialog";
import { readAgentShutdownImpact, toastAgentShutdown } from "./agentShutdown";
import {
  agentTreeScope,
  captureNeighborFocus,
  handleTreeRowActionKey,
  rescueFocusAfterRemoval,
  treeRowKeyShortcuts,
  type FocusTarget,
} from "@/utils/treeRowKeys";
import { localKeyShortcut } from "@/services/localKeys";
import { agentFolderDeleteMessage } from "./agentDeleteMessages";
import { ConfirmAgentDeleteDialog } from "./ConfirmAgentDeleteDialog";
import { stopAgentSession } from "./agentSessionStop";
import { InlineFolderInput, type InlineFolderCancelReason } from "./InlineFolderInput";
import { useOpenAfterMenuClose } from "./useOpenAfterMenuClose";
import { folderRenameError } from "@/utils/folderRename";
import { PersistentStateDot } from "./PersistentStateDot";
import { AgentNewSerialSessionItem } from "./AgentNewSerialSessionItem";
import {
  TreeFolderRow,
  TreeItemRow,
  TreeLabel,
  treeItemPaddingLeft,
  treeRowPaddingLeft,
} from "./TreeRow";
import { TwoLineName } from "@/components/ui/TwoLineName";
import { findMatchRange } from "@/utils/connectionSearch";
import type { MatchRange } from "@/utils/textHighlight";
import { rowTooltipDescription } from "@/components/SidebarListItem/rowTooltip";
import { errorMessage } from "@/utils/errorMessage";
import { openAgentDefinition } from "@/utils/openAgentDefinition";
import { FavoriteToggleButton } from "./FavoriteToggleButton";
import { favoriteToggleLabel, toggleAgentDefinitionFavorite } from "@/utils/connectionFavorites";
import { useAgentDefinitionStarred } from "@/hooks/useAgentDefinitionStarred";
import { t, tf } from "@/i18n/catalog";
import { connectionStateWord, connectionVerb } from "@/utils/connectionStateCopy";
import { useAgentReconnectCause } from "@/store/agentReconnectCause";
import { agentReconnectingLine } from "./agentReconnectingLine";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import { useTreeDragSource } from "./treeDragSource";
import { useStableCallback } from "@/hooks/useStableCallback";

const EMPTY_SESSIONS: AgentSessionInfo[] = [];
const EMPTY_DEFINITIONS: AgentDefinitionInfo[] = [];
const EMPTY_FOLDERS: AgentFolderInfo[] = [];
const NO_SERIAL_PORTS: string[] = [];

/**
 * The agent header's hover help (#5770): the name, then the address and the
 * agent version. The header itself shows only the name, the state dot and a
 * version badge when an update needs attention. Shown in the shared tooltip,
 * leading with the full name (#6466).
 */
export function agentHeaderTooltipLines(
  agent: Pick<RemoteAgentDefinition, "name" | "config">,
  version?: string
): string[] {
  const lines = [
    agent.name,
    tf("agent.tooltip.address", {
      user: agent.config.username,
      host: agent.config.host,
      port: agent.config.port,
    }),
  ];
  if (version) lines.push(tf("agent.tooltip.version", { version }));
  return lines;
}

/** {@link agentHeaderTooltipLines} as one text, a line each. */
export function agentHeaderTooltip(
  agent: Pick<RemoteAgentDefinition, "name" | "config">,
  version?: string
): string {
  return agentHeaderTooltipLines(agent, version).join("\n");
}

/** Gap in px between the agent header's end and its tooltip. */
const AGENT_TOOLTIP_GAP = 6;

/**
 * How far the agent header's tooltip sits from its name: beside the header's
 * end, so it never covers the header's actions or the rows below (#6063).
 */
function distanceToHeaderEnd(name: HTMLElement | null): number {
  const header = name?.closest(".connection-list__group-header");
  if (!name || !header) return AGENT_TOOLTIP_GAP;
  const rest = header.getBoundingClientRect().right - name.getBoundingClientRect().right;
  return Math.max(0, rest) + AGENT_TOOLTIP_GAP;
}

/** A live agent session's status as a marker word (`exited` → `Exited`). */
export function agentSessionStatusLabel(status: string): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

/** How an agent row presents its connection state (#5621). */
export interface AgentRowPresentation {
  /** Dot tone from the shared `--state-*` palette. */
  tone: StatusTone;
  /** Non-colour state word for the dot's accessible name and tooltip. */
  label: string;
  /**
   * The inline header action a not-connected agent offers, if any.
   * `installing` is no action but the "Installing…" marker (#5906).
   */
  action: "connect" | "reconnect" | "setup" | "installing" | null;
}

/**
 * Presentation of an agent row's connection state. A connected / (re)connecting
 * agent uses its live tone. A not-connected agent is **neutral** ("Not
 * connected", grey dot, "Connect") unless something actually went wrong —
 * `failed` (a stored `lastError`, a failed connect attempt, or an unexpected
 * drop) — and only then reads as the red "Connection failed" with "Reconnect"
 * (the one connection-state wording, #6159).
 * An agent whose host has no termiHub agent yet (`notInstalled`) is an
 * expected first-run state, not a failure (#5851): neutral, "Agent not
 * installed", with "Set up agent" as its action.
 * While a setup installs the agent (`setupPhase`), the row reads "Installing…";
 * once it succeeded, the neutral "Not connected" + "Connect", whatever the
 * connect that offered the setup left behind (#5906). A setup whose outcome
 * could not be checked (#5992) reads as neither installed nor failed: neutral,
 * "Setup outcome unknown", with the action the row offered before the setup.
 * Any unknown state is treated as not connected.
 */
export function agentRowPresentation(
  connectionState: string,
  failed: boolean,
  notInstalled = false,
  setupPhase?: AgentSetupPhase
): AgentRowPresentation {
  if (connectionState === "connected") {
    return { tone: "connected", label: connectionStateLabel("connected"), action: null };
  }
  if (connectionState === "connecting" || connectionState === "reconnecting") {
    return { tone: "connecting", label: connectionStateLabel(connectionState), action: null };
  }
  if (setupPhase === "installing") {
    return { tone: "connecting", label: "Installing…", action: "installing" };
  }
  if (setupPhase === "installed") {
    return { tone: "disabled", label: connectionStateWord("notConnected"), action: "connect" };
  }
  if (setupPhase === "unknown") {
    const action = notInstalled ? "setup" : failed ? "reconnect" : "connect";
    return { tone: "disabled", label: "Setup outcome unknown", action };
  }
  if (notInstalled) {
    return { tone: "disabled", label: "Agent not installed", action: "setup" };
  }
  return failed
    ? { tone: "disconnected", label: connectionStateLabel("disconnected"), action: "reconnect" }
    : { tone: "disabled", label: connectionStateWord("notConnected"), action: "connect" };
}

/**
 * Local failure tracking for an agent row (#5621): `prev` is the last seen
 * `connectionState`, `failed` marks a failed connect attempt or an unexpected
 * drop, and `userEnded` marks a disconnect / shutdown / cancel the user asked
 * for, so the `disconnected` that follows is not mistaken for a drop.
 */
interface AgentRowFailureState {
  prev: string;
  failed: boolean;
  userEnded: boolean;
  /** The last connect found no agent on the host (#5851). */
  notInstalled: boolean;
}

/** The next {@link AgentRowFailureState} once `connectionState` changes. */
function nextAgentRowFailureState(
  state: AgentRowFailureState,
  connectionState: string
): AgentRowFailureState {
  if (connectionState === "connected") {
    return { prev: connectionState, failed: false, userEnded: false, notInstalled: false };
  }
  const dropped =
    connectionState === "disconnected" &&
    (state.prev === "connected" || state.prev === "reconnecting") &&
    !state.userEnded;
  return {
    ...state,
    prev: connectionState,
    failed: state.failed || dropped,
    // The user's intent covers exactly the transition it caused.
    userEnded: connectionState === "disconnected" ? false : state.userEnded,
  };
}

/**
 * Shared roving-tabindex / filter plumbing threaded through the agent tree so
 * every row participates in keyboard navigation and search filtering (#1379),
 * mirroring the Connections tree. Roving focus + type-ahead are driven by the
 * shared {@link useRovingListNav} hook over the flattened visible node list.
 */
interface AgentTreeNavProps {
  /** Active search filter, or `null` when no query is entered. */
  filter: AgentTreeFilter | null;
  /**
   * The normalized query whose match each row highlights (#6848); empty for
   * none. Set even when `filter` is not (a name-matched agent shows its whole
   * tree), so matching rows inside it still show why they match.
   */
  highlightQuery: string;
  /** Roving-tabindex active index into the flattened visible node list. */
  activeIndex: number;
  /** Flattened-list index of a node by id (`-1` when not currently visible). */
  getNodeIndex: (id: string) => number;
  /** Stable per-index ref callback wiring a row into the roving-nav hook. */
  getRowRef: (index: number) => (el: HTMLButtonElement | null) => void;
  /** Keyboard handler for a tree row, keyed by its node id. */
  onTreeKeyDown: (event: React.KeyboardEvent, nodeId: string) => void;
  /** Sync the roving active index when a row gains DOM focus. */
  onRowFocus: (index: number) => void;
  /** Toggle a folder's expansion (suppressed while a filter is active). */
  onToggleFolder: (folderId: string) => void;
}

/** Roving-nav props needed by a leaf (definition) row. */
interface AgentItemNavProps extends Pick<
  AgentTreeNavProps,
  "getRowRef" | "onTreeKeyDown" | "onRowFocus"
> {
  /** The row's index in the flattened visible node list. */
  rowIndex: number;
  /** Whether the row is the roving-tabindex stop (`tabIndex` 0). */
  tabStop: boolean;
}

/**
 * An agent's folders and definitions bucketed by parent folder (#6623), built
 * once per change of the lists, so a folder finds its children by lookup
 * instead of filtering all of the agent's items on every render. Key `null` =
 * the agent's root.
 */
interface AgentTreeBuckets {
  foldersByParent: ReadonlyMap<string | null, AgentFolderInfo[]>;
  definitionsByFolder: ReadonlyMap<string | null, AgentDefinitionInfo[]>;
}

const NO_AGENT_FOLDERS: AgentFolderInfo[] = [];
const NO_AGENT_DEFINITIONS: AgentDefinitionInfo[] = [];

function pushToBucket<T>(map: Map<string | null, T[]>, key: string | null, item: T): void {
  const bucket = map.get(key);
  if (bucket) bucket.push(item);
  else map.set(key, [item]);
}

/** Buckets an agent's folders and definitions by their parent folder (#6623). */
export function bucketAgentTree(
  folders: AgentFolderInfo[],
  definitions: AgentDefinitionInfo[]
): AgentTreeBuckets {
  const foldersByParent = new Map<string | null, AgentFolderInfo[]>();
  for (const folder of folders) pushToBucket(foldersByParent, folder.parentId ?? null, folder);
  const definitionsByFolder = new Map<string | null, AgentDefinitionInfo[]>();
  for (const def of definitions) pushToBucket(definitionsByFolder, def.folderId ?? null, def);
  return { foldersByParent, definitionsByFolder };
}

/** Icon for a session/connection type string — the shared type glyph (#5622). */
function SessionTypeIcon({ type, size = ICON_SIZE.sm }: { type: string; size?: number }) {
  return <ConnectionTypeIcon type={type} size={size} />;
}

/** Class of an agent header's expand/collapse toggle (its focusable control). */
const AGENT_TOGGLE_CLASS = "connection-list__group-toggle";
/** Every agent header in the Remote Agents section. */
const AGENT_HEADER_SELECTOR = ".connection-list__group-header--agent";
/** Every agent header's toggle, in section order. */
const AGENT_TOGGLE_SELECTOR = `${AGENT_HEADER_SELECTOR} .${AGENT_TOGGLE_CLASS}`;

/**
 * The list holding every agent header — the focus-rescue scope of an agent
 * delete (#5248): the Remote Agents list (`data-agent-list`), or the element
 * the agent node is rendered into when it stands alone. Never the document, or
 * the rescue would land on an unrelated header.
 */
function agentListScope(header: HTMLElement): Element | undefined {
  return (
    header.closest("[data-agent-list]") ??
    header.closest('[data-testid^="agent-node-"]')?.parentElement ??
    undefined
  );
}

// ── Agent connection item ────────────────────────────────────────────

/**
 * `text` with its `match` wrapped in a `<mark>` (#6848), the way a saved row's
 * description shows its match (#6840); the plain text without one.
 */
function MarkedText({ text, match }: { text: string; match: MatchRange | null }) {
  if (!match) return <>{text}</>;
  return (
    <>
      {text.slice(0, match.start)}
      <mark className="connection-tree__match">{text.slice(match.start, match.end)}</mark>
      {text.slice(match.end)}
    </>
  );
}

/**
 * What a filter matched in an agent definition's row (#6848): its name, or
 * else its description, like a saved row (#6840). Empty query: nothing.
 */
export function agentDefinitionHighlight(
  definition: AgentDefinitionInfo,
  query: string
): { name: MatchRange | null; description: MatchRange | null } {
  const name = query ? findMatchRange(definition.name, query) : null;
  const description =
    !name && query && definition.description ? findMatchRange(definition.description, query) : null;
  return { name, description };
}

interface AgentConnectionItemProps extends AgentItemNavProps {
  agentId: string;
  definition: AgentDefinitionInfo;
  depth: number;
  /** The names shown at this row's level, for its name's cut (#6461). */
  siblingNames?: readonly string[];
  /** The filter's normalized query: highlights why the row matched (#6848). */
  highlightQuery?: string;
  isSelected: boolean;
  /**
   * The definitions a drag of this row carries: the whole selection when the
   * row is part of a multi-selection, else the row alone. Read when the drag
   * reads its data, so a selection change does not re-render every row (#6623).
   */
  dragSelection: (defId: string) => string[];
  /** Open the definition; `onOpened` gets the new tab (#7099). */
  onOpen: (def: AgentDefinitionInfo, onOpened?: (tabId: string) => void) => void;
  onEdit: (def: AgentDefinitionInfo) => void;
  onDuplicate: (def: AgentDefinitionInfo) => void;
  /** Open a network tool on the connection's host, run on this agent (#6878). */
  onNetworkTool: (def: AgentDefinitionInfo, tool: NetworkTool) => void;
  onConnectionClick: (defId: string, event: React.MouseEvent) => void;
  onStartPersistent: (agentId: string, def: AgentDefinitionInfo) => void;
  onAttachPersistent: (agentId: string, def: AgentDefinitionInfo) => void;
  onStopPersistent: (agentId: string, def: AgentDefinitionInfo) => void;
  /** This agent's folders, in tree order, for the Move to Folder submenu (#4641). */
  folderTargets: FolderMoveTarget[];
  /** Move the definition (or the selection holding it) into a folder; `null` = agent root. */
  onMoveToFolder: (defId: string, folderId: string | null) => void;
}

/**
 * A saved connection's row on an agent. Memoised (#6623): its parent passes
 * only values and stable callbacks, so a row re-renders only when its own
 * definition, selection, tab stop or name cut changes.
 */
const AgentConnectionItem = memo(function AgentConnectionItem({
  agentId,
  definition,
  depth,
  siblingNames,
  highlightQuery = "",
  isSelected,
  dragSelection,
  onOpen,
  onEdit,
  onDuplicate,
  onNetworkTool,
  onConnectionClick,
  onStartPersistent,
  onAttachPersistent,
  onStopPersistent,
  folderTargets,
  onMoveToFolder,
  rowIndex,
  tabStop,
  getRowRef,
  onTreeKeyDown,
  onRowFocus,
}: AgentConnectionItemProps) {
  const deleteAgentDef = useAppStore((s) => s.deleteAgentDef);
  // Starred in this agent's favorites (#7230): a boolean, so other rows don't re-render.
  const starred = useAgentDefinitionStarred(agentId, definition.id);
  // Why the row matched the filter (#6848).
  const hit = useMemo(
    () => agentDefinitionHighlight(definition, highlightQuery),
    [definition, highlightQuery]
  );
  // Every agent-side delete confirms first (#5158).
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // Where focus goes once a keyboard-started delete removes this row (#5181).
  const deleteFocusRef = useRef<FocusTarget | null>(null);
  const persistentEntry = useAppStore((s) => s.persistentSessions[`${agentId}:${definition.id}`]);
  // Where the connection connects to, for its "Network tools" submenu (#6878).
  const hasNetworkTarget = useMemo(
    () => connectionNetworkTarget(definition.sessionType, definition.config) !== null,
    [definition.sessionType, definition.config]
  );
  const runState = persistentEntry?.state ?? null;

  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: `agent-def:${agentId}:${definition.id}`,
    data: {
      type: "agent-connection",
      definition,
      agentId,
      // Getters: the selection is read when the drag reads its data, not
      // passed to every row as a prop (#6623).
      get selectedDefIds() {
        return dragSelection(definition.id);
      },
      get selectionCount() {
        return dragSelection(definition.id).length;
      },
    },
  });

  // The agent is reconnecting (#7346): it refuses changes to its saved
  // connections, so Edit, Duplicate, Move and Delete are disabled and say why.
  const changesBlocked = useAgentChangesBlocked();

  const rowRef = getRowRef(rowIndex);
  // Merge the draggable ref with the roving-nav row ref so the definition button
  // is both draggable and a focusable roving-tabindex row.
  const setRowNode = useCallback(
    (el: HTMLButtonElement | null) => {
      setDragRef(el);
      rowRef(el);
    },
    [setDragRef, rowRef]
  );

  const isRunning = runState === "running" || runState === "attached";

  return (
    <ContextMenuRoot>
      <ContextMenuTrigger asChild>
        <div className="connection-tree__item-row" role="none">
          <TreeItemRow
            buttonRef={setRowNode}
            indentPx={treeItemPaddingLeft(depth)}
            ariaLevel={depth}
            tabIndex={tabStop ? 0 : -1}
            ariaSelected={isSelected}
            dragging={isDragging}
            selected={isSelected}
            persistent={definition.persistent}
            described={!!definition.description}
            testId={`agent-definition-${definition.id}`}
            title={`${definition.name} (${definition.sessionType}${definition.persistent ? ", background session" : ""})`}
            dragAttributes={attributes}
            dragListeners={listeners}
            onClick={(e) => onConnectionClick(definition.id, e)}
            onDoubleClick={() => {
              if (definition.persistent) {
                // Persistent shells must always go through the persistent-session
                // machinery so the sidebar state dot reflects the real state.
                // Routing a stopped shell through onOpen would create an unmanaged
                // tab via createTerminal and leave the dot grey.
                onAttachPersistent(agentId, definition);
              } else {
                onOpen(definition);
              }
            }}
            onKeyDown={(e) => {
              // Row-action keys (#5181): Shift+F10 menu, F2 edit, Delete confirm.
              const handled = handleTreeRowActionKey(e, {
                onRename: () => {
                  if (!refuseAgentChangeWhileReconnecting(changesBlocked)) onEdit(definition);
                },
                onDelete: (row) => {
                  if (refuseAgentChangeWhileReconnecting(changesBlocked)) return;
                  deleteFocusRef.current = captureNeighborFocus(
                    row,
                    undefined,
                    agentTreeScope(agentId)
                  );
                  setConfirmingDelete(true);
                },
              });
              if (!handled) onTreeKeyDown(e, definition.id);
            }}
            onFocus={() => onRowFocus(rowIndex)}
            aria-keyshortcuts={treeRowKeyShortcuts({ rename: true, delete: true })}
          >
            <ConnectionIcon
              config={{
                type: "remote-session",
                config: {
                  sessionType: definition.sessionType,
                  shell: (definition.config as Record<string, unknown>).shell as string | undefined,
                },
              }}
              customIcon={definition.icon}
              iconColor={definition.iconColor}
              iconEmoji={definition.iconEmoji}
              size={ICON_SIZE.sm}
            />
            {definition.persistent && (
              <PersistentStateDot
                runState={runState}
                connectionId={`${agentId}:${definition.id}`}
                dotTestId={`persistent-state-dot-${definition.id}`}
              />
            )}
            {/* The user's description (#5769), muted under the name — the same
              two-line row a local saved connection uses (#5757). */}
            {definition.description ? (
              <span className="connection-tree__text">
                <TreeLabel siblings={siblingNames} highlight={hit.name}>
                  {definition.name}
                </TreeLabel>
                <span
                  className="connection-tree__description"
                  data-testid={`agent-definition-description-${definition.id}`}
                >
                  <MarkedText text={definition.description} match={hit.description} />
                </span>
              </span>
            ) : (
              <TreeLabel siblings={siblingNames} highlight={hit.name}>
                {definition.name}
              </TreeLabel>
            )}
            {/* Agent-backed persistence (#2086): the ∞ is reserved for sessions
              that live on the remote agent and survive closing termiHub AND
              powering off / restarting this machine. The tooltip states exactly
              that so the strong claim is never confused with the desktop-local
              (app-open-only) tier. */}
            {definition.persistent && (
              <span
                className="connection-tree__persistent-badge"
                title="Background session — lives on the agent and survives closing termiHub and restarting this machine."
                data-testid={`persistent-badge-${definition.id}`}
              >
                ∞
              </span>
            )}
          </TreeItemRow>
          {/* Beside the row button, not in it (#7270): a button holds no other.
                Left of the star, in the row's flow; Tab reaches each one. */}
          {definition.persistent ? (
            <span className="connection-tree__persistent-actions">
              {!runState || runState === "stopped" || runState === "error" ? (
                <Tooltip content="Start session" side="top">
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    icon={<Play size={ICON_SIZE.xs} />}
                    aria-label="Start session"
                    data-testid={`persistent-start-${definition.id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onStartPersistent(agentId, definition);
                    }}
                  />
                </Tooltip>
              ) : isRunning ? (
                <>
                  <Tooltip content="Attach new tab" side="top">
                    <Button
                      variant="ghost"
                      size="xs"
                      iconOnly
                      icon={<Link size={ICON_SIZE.xs} />}
                      aria-label="Attach new tab"
                      data-testid={`persistent-attach-${definition.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onAttachPersistent(agentId, definition);
                      }}
                    />
                  </Tooltip>
                  <Tooltip content="Stop session" side="top">
                    <Button
                      variant="ghost"
                      size="xs"
                      iconOnly
                      icon={<Square size={ICON_SIZE.xs} />}
                      aria-label="Stop session"
                      data-testid={`persistent-stop-${definition.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onStopPersistent(agentId, definition);
                      }}
                    />
                  </Tooltip>
                </>
              ) : null}
            </span>
          ) : null}
          {/* Beside the row button, not in it: a button holds no other. */}
          <FavoriteToggleButton
            starred={starred}
            onToggle={() => toggleAgentDefinitionFavorite(agentId, definition.id)}
            testId={`agent-definition-favorite-${definition.id}`}
          />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <AgentReconnectingMenuNote blocked={changesBlocked} />
        {definition.persistent && (!runState || runState === "stopped" || runState === "error") && (
          <>
            <MenuItem
              onSelect={() => onStartPersistent(agentId, definition)}
              data-testid="context-agent-def-start-persistent"
            >
              <Play size={ICON_SIZE.sm} />
              Start session
            </MenuItem>
            <MenuSeparator />
          </>
        )}
        {definition.persistent && isRunning && (
          <>
            <MenuItem
              onSelect={() => onAttachPersistent(agentId, definition)}
              data-testid="context-agent-def-attach-persistent"
            >
              <Link size={ICON_SIZE.sm} />
              Attach new tab
            </MenuItem>
            <MenuItem
              danger
              onSelect={() => onStopPersistent(agentId, definition)}
              data-testid="context-agent-def-stop-persistent"
            >
              <Square size={ICON_SIZE.sm} />
              Stop session
            </MenuItem>
            <MenuSeparator />
          </>
        )}
        {!definition.persistent && (
          <MenuItem
            onSelect={() => onOpen(definition)}
            shortcut={localKeyShortcut("treeRow", "activate")}
          >
            <Play size={ICON_SIZE.sm} />
            Connect
          </MenuItem>
        )}
        {/* The tools run on this agent, where the connection connects from (#6878). */}
        {hasNetworkTarget && (
          <MenuSub>
            <MenuSubTrigger data-testid="context-agent-def-network-tools">
              <Activity size={ICON_SIZE.sm} /> Network tools
            </MenuSubTrigger>
            <MenuSubContent data-testid="context-agent-def-network-tools-submenu">
              {CONNECTION_NETWORK_TOOLS.map(({ tool, label, testId }) => (
                <MenuItem
                  key={tool}
                  onSelect={() => onNetworkTool(definition, tool)}
                  data-testid={`context-agent-def-${testId}`}
                >
                  {label}
                </MenuItem>
              ))}
            </MenuSubContent>
          </MenuSub>
        )}
        <AgentDefFileMenuItems agentId={agentId} definition={definition} onOpen={onOpen} />
        <MenuItem
          disabled={changesBlocked}
          onSelect={() => onEdit(definition)}
          shortcut={localKeyShortcut("treeRow", "rename")}
          data-testid="context-agent-def-edit"
        >
          <Pencil size={ICON_SIZE.sm} />
          Edit
        </MenuItem>
        <MenuItem
          onSelect={() => toggleAgentDefinitionFavorite(agentId, definition.id)}
          data-testid="context-agent-def-favorite"
        >
          <Star size={ICON_SIZE.sm} />
          {favoriteToggleLabel(starred)}
        </MenuItem>
        <MenuItem
          disabled={changesBlocked}
          onSelect={() => onDuplicate(definition)}
          data-testid="context-agent-def-duplicate"
        >
          <Copy size={ICON_SIZE.sm} />
          Duplicate
        </MenuItem>
        <MenuSeparator />
        <AgentDefMoveToFolder
          definition={definition}
          folderTargets={folderTargets}
          onMoveToFolder={onMoveToFolder}
          disabled={changesBlocked}
        />
        <MenuSeparator />
        <MenuItem
          danger
          disabled={changesBlocked}
          onSelect={() => setConfirmingDelete(true)}
          shortcut={localKeyShortcut("treeRow", "delete")}
          data-testid="context-agent-def-delete"
        >
          <Trash2 size={ICON_SIZE.sm} />
          Delete
        </MenuItem>
      </ContextMenuContent>
      {confirmingDelete && (
        <ConfirmDeleteDialog
          open
          message={`Delete connection “${definition.name}” from this agent? This cannot be undone.`}
          onConfirm={() => {
            setConfirmingDelete(false);
            const settled = deleteAgentDef(agentId, definition.id);
            if (deleteFocusRef.current)
              rescueFocusAfterRemoval(deleteFocusRef.current, { settled });
            deleteFocusRef.current = null;
          }}
          onCancel={() => {
            deleteFocusRef.current = null;
            setConfirmingDelete(false);
          }}
        />
      )}
    </ContextMenuRoot>
  );
});

/**
 * Move to Folder submenu for an agent's saved connection: the keyboard / menu
 * alternative to dragging it onto another folder of the same agent (#4641).
 */
function AgentDefMoveToFolder({
  definition,
  folderTargets,
  onMoveToFolder,
  disabled = false,
}: {
  definition: AgentDefinitionInfo;
  folderTargets: FolderMoveTarget[];
  onMoveToFolder: (defId: string, folderId: string | null) => void;
  /** The agent is reconnecting and refuses the move (#7346). */
  disabled?: boolean;
}) {
  const currentFolderId = definition.folderId ?? null;
  const atRoot = currentFolderId === null;
  return (
    <MenuSub>
      <MenuSubTrigger disabled={disabled} data-testid="context-agent-def-move-folder">
        <FolderInput size={ICON_SIZE.sm} /> Move to folder
      </MenuSubTrigger>
      <MenuSubContent data-testid="context-agent-def-move-folder-submenu">
        <MenuItem
          disabled={atRoot}
          onSelect={() => onMoveToFolder(definition.id, null)}
          data-testid="context-agent-def-move-folder-root"
        >
          <Folder size={ICON_SIZE.sm} /> Top level
          {atRoot && <span className="ui-menu__hint">current</span>}
        </MenuItem>
        {folderTargets.length > 0 && <MenuSeparator />}
        {folderTargets.map((target) => {
          const isCurrent = currentFolderId === target.id;
          return (
            <MenuItem
              key={target.id}
              disabled={isCurrent}
              onSelect={() => onMoveToFolder(definition.id, target.id)}
              data-testid={`context-agent-def-move-folder-${target.id}`}
            >
              <Folder size={ICON_SIZE.sm} /> {target.label}
              {isCurrent && <span className="ui-menu__hint">current</span>}
            </MenuItem>
          );
        })}
      </MenuSubContent>
    </MenuSub>
  );
}

// ── Agent folder node (recursive) ───────────────────────────────────

interface AgentFolderNodeProps extends AgentTreeNavProps {
  agentId: string;
  folder: AgentFolderInfo;
  buckets: AgentTreeBuckets;
  /** The names shown at this folder's level, for its label's cut (#6461). */
  siblingNames?: readonly string[];
  depth: number;
  selectedDefIds: Set<string>;
  dragSelection: (defId: string) => string[];
  onOpenDefinition: (def: AgentDefinitionInfo, onOpened?: (tabId: string) => void) => void;
  onNewConnection: (folderId: string | null) => void;
  onEditDefinition: (def: AgentDefinitionInfo) => void;
  onDuplicateDefinition: (def: AgentDefinitionInfo) => void;
  onNetworkTool: (def: AgentDefinitionInfo, tool: NetworkTool) => void;
  onDefinitionClick: (defId: string, event: React.MouseEvent) => void;
  onStartPersistent: (agentId: string, def: AgentDefinitionInfo) => void;
  onAttachPersistent: (agentId: string, def: AgentDefinitionInfo) => void;
  onStopPersistent: (agentId: string, def: AgentDefinitionInfo) => void;
  folderTargets: FolderMoveTarget[];
  onMoveDefinitionToFolder: (defId: string, folderId: string | null) => void;
}

/**
 * An agent folder and its subtree. Memoised (#6623) with its children looked
 * up in the agent's buckets, so a change elsewhere in the tree skips it.
 */
const AgentFolderNode = memo(function AgentFolderNode({
  agentId,
  folder,
  buckets,
  siblingNames,
  depth,
  selectedDefIds,
  dragSelection,
  onOpenDefinition,
  onNewConnection,
  onEditDefinition,
  onDuplicateDefinition,
  onNetworkTool,
  onDefinitionClick,
  onStartPersistent,
  onAttachPersistent,
  onStopPersistent,
  folderTargets,
  onMoveDefinitionToFolder,
  filter,
  highlightQuery,
  activeIndex,
  getNodeIndex,
  getRowRef,
  onTreeKeyDown,
  onRowFocus,
  onToggleFolder,
}: AgentFolderNodeProps) {
  const createAgentFolder = useAppStore((s) => s.createAgentFolder);
  const deleteAgentFolder = useAppStore((s) => s.deleteAgentFolder);
  const updateAgentFolder = useAppStore((s) => s.updateAgentFolder);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // Inline rename (#5233): started by the menu's Rename item or F2 on the row.
  const [renaming, setRenaming] = useState(false);
  // Mirrors `renaming` synchronously, so a blur racing a commit is ignored.
  const renamingRef = useRef(false);
  // Whether the row takes focus back once the rename input is gone.
  const refocusRowRef = useRef(false);
  const rowElRef = useRef<HTMLButtonElement | null>(null);
  // Where focus goes once a keyboard-started delete removes this row (#5181).
  const deleteFocusRef = useRef<FocusTarget | null>(null);

  const [creatingSubfolder, setCreatingSubfolder] = useState(false);
  // The New Subfolder input opens only once the menu has closed: opened
  // earlier, the menu's focus return blurs (and so cancels) it (#5322).
  const subfolderMenu = useOpenAfterMenuClose(() => setCreatingSubfolder(true));

  // Under an active filter, matched folders are force-expanded regardless of
  // their stored state (auto-expand matches).
  const expanded = filter ? filter.visibleFolderIds.has(folder.id) : folder.isExpanded;
  // The part of the folder's name the filter matched (#6848).
  const folderHighlight = useMemo(
    () => (highlightQuery ? findMatchRange(folder.name, highlightQuery) : null),
    [folder.name, highlightQuery]
  );

  const childFolders = buckets.foldersByParent.get(folder.id) ?? NO_AGENT_FOLDERS;
  const childDefinitions = buckets.definitionsByFolder.get(folder.id) ?? NO_AGENT_DEFINITIONS;
  const visibleChildFolders = useMemo(
    () => (filter ? childFolders.filter((f) => filter.visibleFolderIds.has(f.id)) : childFolders),
    [filter, childFolders]
  );
  const visibleChildDefinitions = useMemo(
    () =>
      filter
        ? childDefinitions.filter((d) => filter.matchingDefinitionIds.has(d.id))
        : childDefinitions,
    [filter, childDefinitions]
  );
  // The names its children show side by side: each is cut against them (#6461).
  const childNames = useSiblingNames(
    visibleChildFolders.map((f) => f.name),
    visibleChildDefinitions.map((d) => d.name)
  );

  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `agent-folder:${agentId}:${folder.id}`,
    data: { type: "agent-folder", agentId, folderId: folder.id },
  });
  const rowIndex = getNodeIndex(folder.id);
  const rowRef = getRowRef(rowIndex);
  // Merge the droppable ref with the roving-nav row ref so the folder button is
  // both a drop target and a focusable roving-tabindex row.
  const setRowNode = useCallback(
    (el: HTMLButtonElement | null) => {
      setDropRef(el);
      rowRef(el);
      rowElRef.current = el;
    },
    [setDropRef, rowRef]
  );
  // Plain drag values, not dnd-kit's per-pointer-move context (#6585).
  const drag = useTreeDragSource();

  // The agent is reconnecting (#7346): it refuses changes to its folders and
  // saved connections, so the folder's change actions are disabled and say why.
  const changesBlocked = useAgentChangesBlocked();
  const startRename = useCallback(() => {
    if (refuseAgentChangeWhileReconnecting(changesBlocked)) return;
    renamingRef.current = true;
    setRenaming(true);
  }, [changesBlocked]);
  const endRename = useCallback((refocusRow: boolean) => {
    if (!renamingRef.current) return false;
    renamingRef.current = false;
    refocusRowRef.current = refocusRow;
    setRenaming(false);
    return true;
  }, []);
  const validateRename = useCallback(
    (name: string) =>
      folderRenameError(
        name,
        (buckets.foldersByParent.get(folder.parentId ?? null) ?? NO_AGENT_FOLDERS)
          .filter((f) => f.id !== folder.id)
          .map((f) => f.name)
      ),
    [buckets, folder.parentId, folder.id]
  );
  const commitRename = useCallback(
    (name: string) => {
      if (!endRename(true)) return;
      if (name !== folder.name) void updateAgentFolder(agentId, { id: folder.id, name });
    },
    [endRename, updateAgentFolder, agentId, folder.id, folder.name]
  );
  // Put focus back on the row once it is rendered again (agent folder ids are
  // stable, so the same row comes back).
  useEffect(() => {
    if (renaming || !refocusRowRef.current) return;
    refocusRowRef.current = false;
    rowElRef.current?.focus();
  }, [renaming]);

  const isAgentConnectionOver =
    isOver && drag.type === "agent-connection" && drag.agentId === agentId;

  return (
    <div>
      {renaming ? (
        <InlineFolderInput
          depth={depth}
          initialName={folder.name}
          ariaLabel={`Rename folder ${folder.name}`}
          validate={validateRename}
          onConfirm={commitRename}
          onCancel={(reason: InlineFolderCancelReason) => endRename(reason !== "blur")}
        />
      ) : (
        <ContextMenuRoot>
          <ContextMenuTrigger asChild>
            <TreeFolderRow
              buttonRef={setRowNode}
              label={folder.name}
              labelSiblings={siblingNames}
              labelHighlight={folderHighlight}
              testId={`agent-folder-toggle-${folder.id}`}
              expanded={expanded}
              indentPx={treeRowPaddingLeft(depth)}
              ariaLevel={depth}
              tabIndex={rowIndex === activeIndex ? 0 : -1}
              dropOver={isAgentConnectionOver}
              onClick={() => onToggleFolder(folder.id)}
              onKeyDown={(e) => {
                // Row-action keys (#5181): Shift+F10 menu, F2 rename (#5233),
                // Delete confirm.
                const handled = handleTreeRowActionKey(e, {
                  onRename: startRename,
                  onDelete: (row) => {
                    if (refuseAgentChangeWhileReconnecting(changesBlocked)) return;
                    deleteFocusRef.current = captureNeighborFocus(
                      row,
                      undefined,
                      agentTreeScope(agentId)
                    );
                    setConfirmingDelete(true);
                  },
                });
                if (!handled) onTreeKeyDown(e, folder.id);
              }}
              onFocus={() => onRowFocus(rowIndex)}
              aria-keyshortcuts={treeRowKeyShortcuts({ rename: true, delete: true })}
            />
          </ContextMenuTrigger>
          <ContextMenuContent onCloseAutoFocus={subfolderMenu.onCloseAutoFocus}>
            <AgentReconnectingMenuNote blocked={changesBlocked} />
            <MenuItem
              disabled={changesBlocked}
              onSelect={() => onNewConnection(folder.id)}
              data-testid="context-agent-folder-new-connection"
            >
              <Plus size={ICON_SIZE.sm} />
              New connection
            </MenuItem>
            <MenuItem
              disabled={changesBlocked}
              data-testid="context-agent-folder-new-subfolder"
              onSelect={() => {
                subfolderMenu.request();
                // The input renders inside the children, so open the folder.
                if (!expanded) onToggleFolder(folder.id);
              }}
            >
              <FolderPlus size={ICON_SIZE.sm} />
              New subfolder
            </MenuItem>
            <MenuItem
              disabled={changesBlocked}
              onSelect={startRename}
              shortcut={localKeyShortcut("treeRow", "rename")}
              data-testid="context-agent-folder-rename"
            >
              <Pencil size={ICON_SIZE.sm} />
              Rename
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              danger
              disabled={changesBlocked}
              onSelect={() => setConfirmingDelete(true)}
              shortcut={localKeyShortcut("treeRow", "delete")}
              data-testid="context-agent-folder-delete"
            >
              <Trash2 size={ICON_SIZE.sm} />
              Delete folder
            </MenuItem>
          </ContextMenuContent>
        </ContextMenuRoot>
      )}
      {confirmingDelete && (
        <ConfirmDeleteDialog
          open
          message={agentFolderDeleteMessage(folder.name, childDefinitions.length)}
          onConfirm={() => {
            setConfirmingDelete(false);
            const settled = deleteAgentFolder(agentId, folder.id);
            if (deleteFocusRef.current)
              rescueFocusAfterRemoval(deleteFocusRef.current, { settled });
            deleteFocusRef.current = null;
          }}
          onCancel={() => {
            deleteFocusRef.current = null;
            setConfirmingDelete(false);
          }}
        />
      )}

      {expanded && (
        <div className="connection-tree__children" role="group">
          {creatingSubfolder && (
            <InlineFolderInput
              depth={depth + 1}
              onConfirm={(name) => {
                createAgentFolder(agentId, name, folder.id);
                setCreatingSubfolder(false);
              }}
              onCancel={() => setCreatingSubfolder(false)}
            />
          )}
          {visibleChildFolders.map((f) => (
            <AgentFolderNode
              key={f.id}
              agentId={agentId}
              folder={f}
              buckets={buckets}
              siblingNames={childNames}
              depth={depth + 1}
              selectedDefIds={selectedDefIds}
              dragSelection={dragSelection}
              onOpenDefinition={onOpenDefinition}
              onNewConnection={onNewConnection}
              onEditDefinition={onEditDefinition}
              onDuplicateDefinition={onDuplicateDefinition}
              onNetworkTool={onNetworkTool}
              onDefinitionClick={onDefinitionClick}
              onStartPersistent={onStartPersistent}
              onAttachPersistent={onAttachPersistent}
              onStopPersistent={onStopPersistent}
              folderTargets={folderTargets}
              onMoveDefinitionToFolder={onMoveDefinitionToFolder}
              filter={filter}
              highlightQuery={highlightQuery}
              activeIndex={activeIndex}
              getNodeIndex={getNodeIndex}
              getRowRef={getRowRef}
              onTreeKeyDown={onTreeKeyDown}
              onRowFocus={onRowFocus}
              onToggleFolder={onToggleFolder}
            />
          ))}
          {visibleChildDefinitions.map((def) => {
            const defIndex = getNodeIndex(def.id);
            return (
              <AgentConnectionItem
                key={def.id}
                agentId={agentId}
                definition={def}
                depth={depth + 1}
                siblingNames={childNames}
                highlightQuery={highlightQuery}
                isSelected={selectedDefIds.has(def.id)}
                dragSelection={dragSelection}
                onOpen={onOpenDefinition}
                onEdit={onEditDefinition}
                onDuplicate={onDuplicateDefinition}
                onNetworkTool={onNetworkTool}
                onConnectionClick={onDefinitionClick}
                onStartPersistent={onStartPersistent}
                onAttachPersistent={onAttachPersistent}
                onStopPersistent={onStopPersistent}
                folderTargets={folderTargets}
                onMoveToFolder={onMoveDefinitionToFolder}
                rowIndex={defIndex}
                tabStop={defIndex === activeIndex}
                getRowRef={getRowRef}
                onTreeKeyDown={onTreeKeyDown}
                onRowFocus={onRowFocus}
              />
            );
          })}
        </div>
      )}
    </div>
  );
});

// ── Agent root drop zone ────────────────────────────────────────────

interface AgentRootDropZoneProps {
  agentId: string;
  children: ReactNode;
  onAreaClick?: (event: React.MouseEvent) => void;
  /** Accessible label for the tree (the agent name). */
  ariaLabel: string;
  /** Roving-nav keyboard handler is per-row, but the tree owns the ARIA role. */
  onKeyDown?: (event: React.KeyboardEvent) => void;
}

function AgentRootDropZone({
  agentId,
  children,
  onAreaClick,
  ariaLabel,
  onKeyDown,
}: AgentRootDropZoneProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: `agent-root:${agentId}`,
    data: { type: "agent-root", agentId },
  });
  // Plain drag values, not dnd-kit's per-pointer-move context (#6585).
  const drag = useTreeDragSource();
  const isAgentConnectionOver =
    isOver && drag.type === "agent-connection" && drag.agentId === agentId;

  return (
    // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys; a click on empty space clears the selection, as Escape on a row does
    <div
      ref={setNodeRef}
      className={`connection-list__tree connection-list__tree--agent${isAgentConnectionOver ? " connection-tree__root-drop--over" : ""}`}
      onClick={onAreaClick}
      onKeyDown={onKeyDown}
      role="tree"
      aria-label={ariaLabel}
      data-agent-tree={agentId}
    >
      {children}
    </div>
  );
}

// ── Main agent node ─────────────────────────────────────────────────

interface AgentNodeProps {
  agent: RemoteAgentDefinition;
  style?: React.CSSProperties;
  sectionRef?: (el: HTMLDivElement | null) => void;
  /** Active search query for the Remote Agents section (empty = no filter). */
  filterQuery?: string;
  /**
   * The normalized query whose match the agent's name and rows highlight
   * (#6848). Unlike `filterQuery`, it stays set for a name-matched agent,
   * whose whole tree shows. Defaults to `filterQuery`.
   */
  highlightQuery?: string;
  /**
   * Whether this agent can move one place up (`-1`) or down (`1`) in the list —
   * the keyboard / menu alternative to dragging it (#4641). Omitted = no reorder.
   */
  canMoveBy?: (agentId: string, delta: -1 | 1) => boolean;
  /** Move this agent one place up or down in the list. */
  onMoveBy?: (agentId: string, delta: -1 | 1) => void;
}

export function AgentNode({
  agent,
  style,
  sectionRef,
  filterQuery = "",
  highlightQuery: highlightQueryProp,
  canMoveBy,
  onMoveBy,
}: AgentNodeProps) {
  const highlightQuery = (highlightQueryProp ?? filterQuery).trim().toLowerCase();
  const {
    attributes,
    listeners,
    setNodeRef: setSortableRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: agent.id,
    data: { type: "agent" },
  });

  const sortableStyle: React.CSSProperties = {
    ...style,
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const toggleRemoteAgent = useAppStore((s) => s.toggleRemoteAgent);
  const connectRemoteAgent = useAppStore((s) => s.connectRemoteAgent);
  const disconnectRemoteAgent = useAppStore((s) => s.disconnectRemoteAgent);
  const shutdownRemoteAgent = useAppStore((s) => s.shutdownRemoteAgent);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [pendingShutdown, setPendingShutdown] = useState<PendingAgentShutdown | null>(null);
  // Where focus goes once a keyboard-started delete removes this agent (#5181).
  const deleteFocusRef = useRef<FocusTarget | null>(null);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const openNetworkDiagnosticTab = useAppStore((s) => s.openNetworkDiagnosticTab);
  const requestPassword = useAppStore((s) => s.requestPassword);
  const addTab = useAppStore((s) => s.addTab);
  // This agent's live sessions, saved definitions and folders, sourced from the
  // authoritative `agents` region (#2226).
  const {
    agentSessions: projectedSessions,
    agentDefinitions: projectedDefinitions,
    agentFolders: projectedFolders,
  } = useProjectedAgents();
  const agentSessions = projectedSessions[agent.id] ?? EMPTY_SESSIONS;
  // One label per listed session, numbered apart when titles repeat (#5953).
  // The update strip names the same sessions the list shows.
  const sessionLabels = useMemo(() => agentSessionLabels(agentSessions), [agentSessions]);
  const sessionNames = useMemo(() => [...sessionLabels.values()], [sessionLabels]);
  // The open tab each listed session is shown in (#5960).
  const { open: openSessionTabs, disconnected: disconnectedSessionTabs } = useAgentSessionTabs(
    agent.id,
    agentSessions
  );
  // A session whose tab is disconnected is not active (#7484): it lists under
  // its own "Disconnected" group, after the live ones.
  const sessionGroups = useMemo(
    () => splitAgentSessions(agentSessions, disconnectedSessionTabs),
    [agentSessions, disconnectedSessionTabs]
  );
  const agentDefinitions = projectedDefinitions[agent.id] ?? EMPTY_DEFINITIONS;
  const agentFolders = projectedFolders[agent.id] ?? EMPTY_FOLDERS;
  const refreshAgentSessions = useAppStore((s) => s.refreshAgentSessions);
  // Whether the saved connections have loaded since the latest connect (#7453).
  const listLoad = useAgentListLoad(agent.id);
  const createAgentFolder = useAppStore((s) => s.createAgentFolder);
  const openAgentDefinitionEditorTab = useAppStore((s) => s.openAgentDefinitionEditorTab);

  const [connecting, setConnecting] = useState(false);
  const [setupDialogOpen, setSetupDialogOpen] = useState(false);
  // An agent too old to connect opens the same dialog as "Update agent" (#7127).
  const [setupDialogMode, setSetupDialogMode] = useState<"setup" | "update">("setup");
  const openSetupDialog = useCallback((mode: "setup" | "update" = "setup") => {
    setSetupDialogMode(mode);
    setSetupDialogOpen(true);
  }, []);
  // Update dialog payload (#4038): the SSH config with its password resolved and
  // the other hosts attached to the agent, captured when "Update agent…" runs.
  const [updateDialog, setUpdateDialog] = useState<{
    config: RemoteAgentConfig;
    otherHosts: ConnectedHost[];
  } | null>(null);
  const [runningSessionsOpen, setRunningSessionsOpen] = useState(false);
  const [connectionError, setConnectionError] = useState<ClassifiedAgentError | null>(null);
  const [errorDialogOpen, setErrorDialogOpen] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  // The menu's New Folder input opens only once the menu has closed, or the
  // menu's focus return blurs (and so cancels) it (#5337).
  const newFolderMenu = useOpenAfterMenuClose(() => setCreatingFolder(true));
  const isConnected = agent.connectionState === "connected";
  const isReconnecting = agent.connectionState === "reconnecting";
  const isConnecting = agent.connectionState === "connecting";
  const isDisconnected = agent.connectionState === "disconnected";
  // Why the link dropped, while the agent reconnects (#7125).
  const reconnectCause = useAgentReconnectCause(agent.id);
  // Never-connected vs failed (#5621): adjust the local failure state while
  // rendering when the connection state changes (React's "adjusting state on a
  // prop change" pattern), so a drop is caught on the render that shows it.
  const [rowFailure, setRowFailure] = useState<AgentRowFailureState>(() => ({
    prev: agent.connectionState,
    failed: false,
    userEnded: false,
    notInstalled: false,
  }));
  if (rowFailure.prev !== agent.connectionState) {
    setRowFailure(nextAgentRowFailureState(rowFailure, agent.connectionState));
  }
  // A connect the user canceled ends in a rejected attempt, not a failure.
  const connectCanceledRef = useRef(false);
  const markUserEnded = useCallback(
    () => setRowFailure((s) => ({ ...s, userEnded: true, failed: false })),
    []
  );
  // A disconnect request that failed leaves the agent up: forget the intent so
  // a later real drop is not mistaken for it.
  const clearUserEnded = useCallback(() => setRowFailure((s) => ({ ...s, userEnded: false })), []);
  // A stored "no agent on the host" error keeps the row neutral across a
  // remount, like the local flag does right after the failed connect (#5851).
  const lastErrorNotInstalled = useMemo(
    () => !!agent.lastError && classifyAgentError(agent.lastError).category === "agent-missing",
    [agent.lastError]
  );
  // A setup running on (or just finished on) this agent's host (#5906).
  const setupPhase = useAgentSetupStatus((s) => s.phases[agent.id]);
  const clearSetupPhase = useAgentSetupStatus((s) => s.clear);
  // Once the agent connects, the finished setup has served its purpose: a
  // later drop must read as a failure again.
  useEffect(() => {
    if (isConnected && (setupPhase === "installed" || setupPhase === "unknown")) {
      clearSetupPhase(agent.id);
    }
  }, [isConnected, setupPhase, clearSetupPhase, agent.id]);
  // The running setup's clock (#6692): elapsed time beside "Installing…",
  // and a way out once it has gone quiet.
  const setupElapsed = useAgentSetupElapsed(agent.id);
  const rowPresentation = agentRowPresentation(
    agent.connectionState,
    rowFailure.failed || !!agent.lastError,
    rowFailure.notInstalled || lastErrorNotInstalled,
    setupPhase
  );
  const Chevron = agent.isExpanded ? ChevronDown : ChevronRight;
  // The part of the agent's name, or else its description, the filter
  // matched (#6848), the way a saved row shows it (#6840).
  const agentNameHighlight = useMemo(
    () => (highlightQuery ? findMatchRange(agent.name, highlightQuery) : null),
    [agent.name, highlightQuery]
  );
  const agentDescriptionHighlight = useMemo(
    () =>
      highlightQuery && !agentNameHighlight && agent.description
        ? findMatchRange(agent.description, highlightQuery)
        : null,
    [agent.description, highlightQuery, agentNameHighlight]
  );

  // Agent version + derived update state (#1347). An outdated or incompatible
  // agent offers "Update Agent..." in its context menu (#4038).
  // The desktop version is the expected version the agent is checked against,
  // mirroring the Rust `check_version` rule. While the desktop version is still
  // loading, the badge stays hidden ("unknown") rather than flashing incompatible.
  const desktopVersion = useDesktopVersion();
  const agentVersion = agent.capabilities?.agentVersion;
  const headerTooltipLines = agentHeaderTooltipLines(agent, agentVersion);
  const headerTextRef = useRef<HTMLSpanElement | null>(null);
  const [headerTooltipOffset, setHeaderTooltipOffset] = useState(AGENT_TOOLTIP_GAP);
  const agentUpdateState = isConnected
    ? resolveAgentUpdateState(agentVersion, desktopVersion)
    : "unknown";
  const canUpdateAgent =
    !!desktopVersion &&
    (agentUpdateState === "update-available" || agentUpdateState === "incompatible");

  // Derived: root-level folders and definitions (no parent/folder)
  // Folders and definitions by parent, once per change of the lists (#6623).
  const treeBuckets = useMemo(
    () => bucketAgentTree(agentFolders, agentDefinitions),
    [agentFolders, agentDefinitions]
  );
  const rootFolders = treeBuckets.foldersByParent.get(null) ?? NO_AGENT_FOLDERS;
  const rootDefinitions = treeBuckets.definitionsByFolder.get(null) ?? NO_AGENT_DEFINITIONS;

  const toggleAgentFolder = useAppStore((s) => s.toggleAgentFolder);

  // Live search filter over this agent's saved definitions (auto-expands
  // matching folders). `null` when the query is empty. Sessions are live, not
  // saved entries, so they are never filtered out.
  const filter = useMemo(
    () => filterAgentTree(filterQuery, agentFolders, agentDefinitions),
    [filterQuery, agentFolders, agentDefinitions]
  );

  // Only a connected/reconnecting agent renders its tree, so the roving-nav
  // node list is empty otherwise (keeps activeIndex clamped to nothing).
  const treeActive = isConnected || isReconnecting;

  // Flattened, in-order list of the interactive rows actually rendered — drives
  // both roving-tabindex keyboard navigation and Shift+Click range selection.
  const visibleNodes = useMemo(
    () =>
      treeActive
        ? computeAgentTreeNodes(sessionGroups.ordered, agentFolders, agentDefinitions, filter)
        : [],
    [treeActive, sessionGroups, agentFolders, agentDefinitions, filter]
  );

  const flatVisibleDefIds = useMemo(
    () => visibleNodes.filter((n) => n.kind === "definition").map((n) => n.id),
    [visibleNodes]
  );

  const {
    selectedIds: selectedDefIds,
    handleItemClick: handleDefClick,
    handleAreaClick: handleTreeAreaClick,
    clearSelection: clearDefSelection,
  } = useTreeSelection(flatVisibleDefIds);

  // What a drag of a definition row carries: the whole selection when the row
  // is part of a multi-selection, else the row alone. Stable, so a selection
  // change does not hand every memoised row a new prop (#6623).
  const dragSelection = useStableCallback((defId: string): string[] =>
    selectedDefIds.size > 1 && selectedDefIds.has(defId) ? [...selectedDefIds] : [defId]
  );

  // Flat-list index lookup by node id so each row can resolve its position in
  // the roving-nav item array (`visibleNodes`) for tabindex and ref wiring.
  const nodeIndexById = useMemo(() => {
    const map = new Map<string, number>();
    visibleNodes.forEach((node, index) => map.set(node.id, index));
    return map;
  }, [visibleNodes]);
  const getNodeIndex = useCallback((id: string) => nodeIndexById.get(id) ?? -1, [nodeIndexById]);

  // Type-ahead label for a node: a session's title, a definition's name, or a
  // folder's name.
  const folderNameById = useMemo(
    () => new Map(agentFolders.map((f) => [f.id, f.name])),
    [agentFolders]
  );
  const getNodeLabel = useCallback(
    (node: AgentVisibleNode) => {
      if (node.kind === "session") return node.session?.title ?? "";
      if (node.kind === "definition") return node.definition?.name ?? "";
      return folderNameById.get(node.id) ?? "";
    },
    [folderNameById]
  );

  const { activeIndex, setActiveIndex, getRowRef, focusRow, makeKeyDownHandler } = useRovingListNav<
    AgentVisibleNode,
    HTMLButtonElement
  >(visibleNodes, getNodeLabel);

  // While a search filter is active, folders are force-expanded by the render
  // logic; suppress toggles so clearing the filter restores the prior state.
  const handleToggleFolder = useCallback(
    (folderId: string) => {
      if (filter) return;
      toggleAgentFolder(agent.id, folderId);
    },
    [filter, toggleAgentFolder, agent.id]
  );

  // Keyboard / menu alternative to dragging a saved connection onto another
  // folder of this agent (#4641). Like a drop: a definition that is part of a
  // multi-selection moves the whole selection, and those already in the target
  // are skipped. Same store actions as the drag path in ConnectionList.
  const moveAgentDefToFolder = useAppStore((s) => s.moveAgentDefToFolder);
  const bulkMoveAgentDefsToFolder = useAppStore((s) => s.bulkMoveAgentDefsToFolder);
  const agentFolderTargets = useMemo(() => folderMoveTargets(agentFolders), [agentFolders]);
  const handleMoveDefinitionToFolder = useCallback(
    (defId: string, folderId: string | null) => {
      const bulk = selectedDefIds.size > 1 && selectedDefIds.has(defId);
      const candidates = bulk ? [...selectedDefIds] : [defId];
      const ids = candidates.filter(
        (id) => (agentDefinitions.find((d) => d.id === id)?.folderId ?? null) !== folderId
      );
      if (ids.length === 1) void moveAgentDefToFolder(agent.id, ids[0], folderId);
      else if (ids.length > 1) void bulkMoveAgentDefsToFolder(agent.id, ids, folderId);
      if (bulk) clearDefSelection();
    },
    [
      selectedDefIds,
      agentDefinitions,
      moveAgentDefToFolder,
      bulkMoveAgentDefsToFolder,
      agent.id,
      clearDefSelection,
    ]
  );

  // Ctrl/Cmd+Shift+ArrowUp/Down on the focused agent header reorders the agent
  // (#4641), mirroring the shortcut on connection rows (#4528).
  const canMoveUp = canMoveBy?.(agent.id, -1) ?? false;
  const canMoveDown = canMoveBy?.(agent.id, 1) ?? false;
  const handleHeaderKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      // Row-action keys on the header or its toggle (#5181): Shift+F10 menu,
      // F2 edit, Delete confirm. Not on the header's action buttons.
      const target = event.target as HTMLElement;
      const isToggle = target.classList.contains(AGENT_TOGGLE_CLASS);
      if (target === event.currentTarget || isToggle) {
        const handled = handleTreeRowActionKey(
          event,
          {
            onRename: () => openConnectionEditorTab(agent.id),
            onDelete: (row) => {
              deleteFocusRef.current = captureNeighborFocus(
                row,
                isToggle ? AGENT_TOGGLE_SELECTOR : AGENT_HEADER_SELECTOR,
                agentListScope(row)
              );
              setConfirmingDelete(true);
            },
          },
          target
        );
        if (handled) return;
      }
      const delta = moveShortcutDelta(event);
      if (delta === null || !onMoveBy) return;
      event.preventDefault();
      event.stopPropagation();
      onMoveBy(agent.id, delta);
    },
    [onMoveBy, agent.id, openConnectionEditorTab]
  );

  useDndMonitor({
    onDragEnd(event) {
      if (
        event.active.data.current?.type === "agent-connection" &&
        event.active.data.current?.agentId === agent.id
      ) {
        clearDefSelection();
      }
    },
  });

  const handleConnect = useCallback(async () => {
    // Nor while a setup installs it (a double-click): the row says "Installing…" (#5518).
    if (connecting || setupPhase === "installing") return;
    connectCanceledRef.current = false;

    try {
      await connectAgentWithCredentials(agent, {
        requestPassword,
        connectRemoteAgent,
        onAttempt: () => {
          // A new attempt decides the row's state from here on, not the setup
          // that preceded it (#5906).
          useAgentSetupStatus.getState().clear(agent.id);
          setConnecting(true);
        },
      });
    } catch (err) {
      const classified = classifyAgentError(err);
      setConnectionError(classified);
      // A failed attempt (not one the user canceled) turns the row red (#5621);
      // a host without the agent yet is a next step, not a failure (#5851).
      if (!connectCanceledRef.current) {
        const notInstalled = classified.category === "agent-missing";
        setRowFailure((s) => ({ ...s, failed: !notInstalled, notInstalled }));
        // No dialog opens by itself (#6184): the row says why with the next
        // step, and a failure also toasts, naming the agent, with Show error
        // for the full error (#6526). A host without the agent is no failure:
        // its row offers Set up agent.
        if (!notInstalled) {
          toast.failure({
            title: `Couldn't connect to ${agent.name}`,
            reason: agentFailureReason(classified, agent.config.host).text,
            action: {
              label: "Show error",
              onClick: () => {
                setConnectionError(classified);
                setErrorDialogOpen(true);
              },
            },
          });
        }
      }
    } finally {
      setConnecting(false);
    }
  }, [agent, connectRemoteAgent, requestPassword, connecting, setupPhase]);

  const handleSetupFromError = useCallback(() => {
    setErrorDialogOpen(false);
    openSetupDialog(connectionError?.category === "agent-outdated" ? "update" : "setup");
  }, [connectionError, openSetupDialog]);

  const handleForceReconnect = useCallback(async () => {
    // A reconnect follows at once, so the hosted tabs wait to resume their
    // sessions instead of ending (#4309).
    markUserEnded();
    try {
      await disconnectRemoteAgent(agent.id, { endHostedSessions: false });
    } catch (err) {
      // The store action rejects and leaves the feedback to us (#5278). The
      // reconnect still runs: it is what the user asked for, and it reports its
      // own outcome. The store action has already logged the failure.
      toast.failure({ title: `Couldn't disconnect agent`, reason: err });
    }
    void handleConnect();
  }, [agent.id, disconnectRemoteAgent, handleConnect, markUserEnded]);

  // Why the last connect failed, in its row with the next step (#6160): the
  // latest attempt's error, or the stored one. Only while the row reads as a
  // failure or as "not installed" — never while it connects, installs or runs.
  const failedError = useMemo(
    () => connectionError ?? (agent.lastError ? classifyAgentError(agent.lastError) : null),
    [connectionError, agent.lastError]
  );
  const failureReason =
    failedError && (rowPresentation.action === "reconnect" || rowPresentation.action === "setup")
      ? agentFailureReason(failedError, agent.config.host)
      : null;
  // The reason line's "Set up agent" is the row's one Set up action; the icon
  // stands in only when no reason line offers it (#6721).
  const reasonOffersSetup = !!failureReason?.steps.some((step) => step.id === "setup");
  // Edit connection opens the agent's settings on the field the failure
  // points at: the port for a refused connect, the user name for a rejected
  // sign-in, the key path for an unusable key, else the host (#6591).
  const handleEditForFailure = useCallback(() => {
    openConnectionEditorTab(
      agent.id,
      undefined,
      failedError ? focusRequestForFailure(failedError.kind, "ssh") : undefined
    );
  }, [agent.id, openConnectionEditorTab, failedError]);
  // The agent's host is reached over SSH from this computer, so the tool
  // runs here too, prefilled with the host (#6833).
  const handleNetworkStep = useCallback(
    (tool: "ping" | "dns-lookup") => openNetworkDiagnosticTab(tool, agent.config.host),
    [agent.config.host, openNetworkDiagnosticTab]
  );
  const handleFailureStep = useCallback(
    (step: AgentFailureStepId) => {
      switch (step) {
        case "edit":
          handleEditForFailure();
          return;
        // Connecting again asks about the host key again (#6591).
        case "review-key":
          void handleConnect();
          return;
        case "copy-command":
          if (failedError?.hint?.command) void copyCommand(failedError.hint.command);
          return;
        case "setup":
        case "update":
          openSetupDialog(step);
          return;
        case "force-reconnect":
          void handleForceReconnect();
          return;
        // A host that is not there is pinged or looked up from here (#6833).
        case "ping":
        case "dns-lookup":
          handleNetworkStep(step);
          return;
        case "details":
          setConnectionError(failedError);
          setErrorDialogOpen(true);
      }
    },
    [
      handleEditForFailure,
      handleConnect,
      handleForceReconnect,
      handleNetworkStep,
      failedError,
      openSetupDialog,
    ]
  );

  // Disconnect — drop the transport but leave persistent daemon-backed
  // remote sessions running so they re-list on the next connect (G9, #1237).
  // The store action rejects on failure without toasting (#5278): report it
  // once here and re-throw, so the header Button (`errorToast={false}`) lands
  // in its error state.
  const handleDisconnect = useCallback(async () => {
    markUserEnded();
    try {
      await disconnectRemoteAgent(agent.id);
    } catch (err) {
      clearUserEnded();
      // The store action has already logged the failure.
      toast.failure({ title: `Couldn't disconnect agent`, reason: err });
      throw err;
    }
  }, [agent.id, disconnectRemoteAgent, markUserEnded, clearUserEnded]);

  // The context menu has no error state, so the re-throw (already toasted) ends here.
  const handleDisconnectFromMenu = useCallback(() => {
    handleDisconnect().catch((err: unknown) => {
      frontendLog("agent_node", `Disconnect from the menu failed: ${errorMessage(err)}`);
    });
  }, [handleDisconnect]);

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

  // Open the Update dialog (#4038). The update re-uses the SSH config, so a
  // password agent resolves its password first (stored credential, else a
  // prompt), exactly like a connect. Then `agent.list_connections` (minus this
  // desktop) tells the dialog whether to warn about other connected termiHubs.
  const handleOpenUpdate = useCallback(async () => {
    const proceed = await ensureCredentialStoreUnlocked({
      authMethod: agent.config.authMethod,
      savePassword: agent.config.savePassword === true,
      credentialRef: agent.config.credentialRef,
    });
    if (!proceed) return;
    try {
      const config: RemoteAgentConfig = { ...agent.config };
      if (config.authMethod === "password" && !config.password) {
        const resolution = await resolveConnectionCredential(
          agent.id,
          config.authMethod,
          config.savePassword === true,
          config.credentialRef
        );
        if (resolution.usedStoredCredential && resolution.password) {
          config.password = resolution.password;
        } else {
          const answer = await requestPassword(config.host, config.username, "", "password", {
            label: agent.name,
          });
          if (!answer || !answer.password) return;
          config.password = answer.password;
        }
      }
      const otherHosts = await listAgentHosts(agent.id);
      setUpdateDialog({ config, otherHosts });
    } catch (err) {
      frontendLog("agent_node", `Failed to prepare agent update: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't check who is connected to ${agent.name}`, reason: err });
    }
  }, [agent.id, agent.name, agent.config, requestPassword]);

  // Cancel an in-flight connect (G1, #1235). Fires cancel_connect_agent, which
  // aborts the blocking SSH + initialize handshake; the backend then emits
  // `disconnected` (single writer), so the state dot returns on its own — no
  // optimistic write here. The prompt-driven `connecting` local state (set by
  // handleConnect) also clears when connectRemoteAgent's promise rejects.
  const handleCancelConnect = useCallback(async () => {
    connectCanceledRef.current = true;
    markUserEnded();
    try {
      await cancelConnectAgent(agent.id);
    } catch (err) {
      frontendLog("agent_node", `Failed to abort agent connect: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't abort the connect to ${agent.name}`, reason: err });
    }
  }, [agent.id, agent.name, markUserEnded]);

  // Stop a running reconnect (#7125): a Disconnect, which the backend lets
  // supersede the reconnect loop. The row then reads Not connected, as after
  // any Disconnect, and the agent's open tabs end.
  const handleStopReconnecting = useCallback(async () => {
    markUserEnded();
    try {
      await disconnectRemoteAgent(agent.id);
    } catch (err) {
      clearUserEnded();
      toast.failure({ title: `Couldn't stop reconnecting to ${agent.name}`, reason: err });
    }
  }, [agent.id, agent.name, disconnectRemoteAgent, markUserEnded, clearUserEnded]);

  const handleNewShellSession = useCallback(() => {
    const defaultShell = agent.capabilities?.availableShells?.[0];
    // `<agent> · bash`, numbered when taken (#5829). The session on the agent
    // takes the same title, so its sidebar entry names the agent too.
    const title = numberedTabTitle(
      agentShellTabTitle(agent.name, defaultShell),
      collectLiveTabs(useAppStore.getState()).map((t) => t.title)
    );
    addTab(title, "remote-session", {
      type: "remote-session",
      config: {
        agentId: agent.id,
        sessionType: "shell",
        shell: defaultShell,
        persistent: false,
        title,
      },
    });
  }, [agent, addTab]);

  const handleNewSerialSession = useCallback(
    (port: string) => {
      addTab(`Serial: ${port}`, "remote-session", {
        type: "remote-session",
        config: {
          agentId: agent.id,
          sessionType: "serial",
          // The agent's serial backend reads `port` (#6970).
          port,
          persistent: false,
        },
      });
    },
    [agent.id, addTab]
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

  const handleOpenDefinition = useCallback(
    (def: AgentDefinitionInfo, onOpened?: (tabId: string) => void) =>
      openAgentDefinition(agent.id, def, onOpened),
    [agent.id]
  );

  const handleRefresh = useCallback(() => {
    refreshAgentSessions(agent.id);
  }, [agent.id, refreshAgentSessions]);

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
  // Reconnect a session listed under "Disconnected" (#7484): bring its tab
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
  const confirmStopPersistent = useCallback(() => {
    const pending = pendingStop;
    setPendingStop(null);
    pending?.stop();
  }, [pendingStop]);

  // Activate a row: folders toggle, sessions attach, definitions open — shared
  // by Enter (via the roving-nav handler) and Space (tree-specific handler).
  const activateNode = useCallback(
    (node: AgentVisibleNode) => {
      if (node.kind === "folder") {
        handleToggleFolder(node.id);
      } else if (node.kind === "session" && node.session) {
        handleAttachSession(node.session);
      } else if (node.kind === "definition" && node.definition) {
        // Persistent shells go through the persistent-session machinery so the
        // sidebar dot reflects real state (matching the double-click path).
        if (node.definition.persistent) handleAttachPersistent(agent.id, node.definition);
        else handleOpenDefinition(node.definition);
      }
    },
    [
      handleToggleFolder,
      handleAttachSession,
      handleAttachPersistent,
      handleOpenDefinition,
      agent.id,
    ]
  );

  // Shared roving-nav keydown handler (Up/Down, Home/End, Enter, type-ahead,
  // Escape). Focus navigation does not mutate the multi-selection, so the
  // selection callbacks are intentionally inert (mouse drives selection).
  const rovingKeyDown = useMemo(
    () =>
      makeKeyDownHandler({
        onActivate: activateNode,
        onNavigateUp: () => {},
        onRename: () => {},
        onSelectAll: () => {},
        onClearSelection: clearDefSelection,
        getAnchorIndex: () => -1,
        onSelectRange: () => {},
        onSelectSingle: () => {},
      }),
    [makeKeyDownHandler, activateNode, clearDefSelection]
  );

  // Per-row keydown: tree-specific keys (expand/collapse, move to parent/child,
  // Space to activate) are handled here; everything else delegates to the
  // shared roving-nav handler.
  const handleTreeKeyDown = useCallback(
    (event: React.KeyboardEvent, nodeId: string) => {
      const index = getNodeIndex(nodeId);
      const node = visibleNodes[index];
      if (!node) return;
      switch (event.key) {
        case "ArrowRight": {
          if (node.kind !== "folder") return;
          event.preventDefault();
          if (!node.isExpanded && node.hasChildren) {
            handleToggleFolder(node.id);
          } else if (node.isExpanded) {
            const child = visibleNodes[index + 1];
            if (child && child.depth > node.depth) focusRow(index + 1);
          }
          return;
        }
        case "ArrowLeft": {
          event.preventDefault();
          if (node.kind === "folder" && node.isExpanded) {
            handleToggleFolder(node.id);
          } else if (node.parentId) {
            const parentIndex = getNodeIndex(node.parentId);
            if (parentIndex >= 0) focusRow(parentIndex);
          }
          return;
        }
        case " ": {
          event.preventDefault();
          activateNode(node);
          return;
        }
        default:
          rovingKeyDown(event);
      }
    },
    [visibleNodes, getNodeIndex, focusRow, activateNode, rovingKeyDown, handleToggleFolder]
  );

  // Sync the roving active index when a row gains DOM focus (Tab, click).
  const handleRowFocus = useCallback((index: number) => setActiveIndex(index), [setActiveIndex]);

  // Root-level rows filtered to the active search (folders auto-expand matches).
  const visibleRootFolders = filter
    ? rootFolders.filter((f) => filter.visibleFolderIds.has(f.id))
    : rootFolders;
  const visibleRootDefinitions = filter
    ? rootDefinitions.filter((d) => filter.matchingDefinitionIds.has(d.id))
    : rootDefinitions;
  const hasFilterMatches = visibleRootFolders.length + visibleRootDefinitions.length > 0;
  // The names the agent's root level shows side by side (#6461).
  const rootNames = useSiblingNames(
    visibleRootFolders.map((f) => f.name),
    visibleRootDefinitions.map((d) => d.name)
  );

  // Row handlers with stable identities: they close over the selection, the
  // visible rows and the filter, which change often, and would otherwise
  // re-render every memoised row each time (#6623).
  const stableOpenDefinition = useStableCallback(handleOpenDefinition);
  const stableNewConnection = useStableCallback(handleNewConnection);
  const stableEditDefinition = useStableCallback(handleEditDefinition);
  const stableDuplicateDefinition = useStableCallback(handleDuplicateDefinition);
  const stableNetworkTool = useStableCallback(handleNetworkTool);
  const stableDefClick = useStableCallback(handleDefClick);
  const stableStartPersistent = useStableCallback(handleStartPersistent);
  const stableAttachPersistent = useStableCallback(handleAttachPersistent);
  const stableStopPersistent = useStableCallback(handleStopPersistent);
  const stableMoveDefinitionToFolder = useStableCallback(handleMoveDefinitionToFolder);
  const stableTreeKeyDown = useStableCallback(handleTreeKeyDown);
  const stableToggleFolder = useStableCallback(handleToggleFolder);

  const treeNav: AgentTreeNavProps = {
    filter,
    highlightQuery,
    activeIndex,
    getNodeIndex,
    getRowRef,
    onTreeKeyDown: stableTreeKeyDown,
    onRowFocus: handleRowFocus,
    onToggleFolder: stableToggleFolder,
  };

  const hasContent =
    agentSessions.length > 0 || agentDefinitions.length > 0 || agentFolders.length > 0;

  const combinedRef = useCallback(
    (el: HTMLDivElement | null) => {
      setSortableRef(el);
      sectionRef?.(el);
    },
    [setSortableRef, sectionRef]
  );

  // One row of an agent's session lists. A `disconnected` row (its tab is
  // disconnected, #7484) shows a status dot and the word instead of the
  // open-tab marker, and its menu offers Reconnect.
  const renderSessionRow = (session: AgentSessionInfo, disconnected: boolean) => {
    const rowIndex = getNodeIndex(session.sessionId);
    const label = sessionLabels.get(session.sessionId) ?? session.title;
    const isOpen = openSessionTabs.has(session.sessionId);
    const stateWord = disconnected
      ? t("agent.session.disconnected")
      : session.status !== "running"
        ? agentSessionStatusLabel(session.status)
        : null;
    return (
      <ContextMenuRoot key={session.sessionId}>
        <ContextMenuTrigger asChild>
          <TreeItemRow
            testId={`agent-session-${session.sessionId}`}
            buttonRef={getRowRef(rowIndex)}
            indentPx={32}
            ariaLevel={1}
            tabIndex={rowIndex === activeIndex ? 0 : -1}
            title={
              disconnected
                ? `${label} (${t("agent.session.inDisconnectedTab")})`
                : `${label} (${session.status})`
            }
            onClick={isOpen ? () => handleAttachSession(session) : undefined}
            onDoubleClick={() => handleAttachSession(session)}
            onKeyDown={(e) => handleTreeKeyDown(e, session.sessionId)}
            onFocus={() => handleRowFocus(rowIndex)}
          >
            <SessionTypeIcon type={session.type} />
            <TreeLabel testId={`agent-session-label-${session.sessionId}`} siblings={sessionNames}>
              {label}
            </TreeLabel>
            {/* The session an open tab shows (#5960): an icon, so the row
                keeps its name only. */}
            {isOpen && !disconnected && <OpenSessionMarker sessionId={session.sessionId} />}
            {disconnected && (
              <StatusDot
                tone="disconnected"
                size="sm"
                ariaHidden
                className="agent-node__session-dot"
                testId={`agent-session-dot-${session.sessionId}`}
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
              onSelect={() => handleReconnectSessionTab(session)}
              icon={<RefreshCw size={ICON_SIZE.sm} />}
              data-testid={`context-agent-session-reconnect-${session.sessionId}`}
            >
              {t("agent.session.reconnect")}
            </MenuItem>
          )}
          <MenuItem
            onSelect={() => handleAttachSession(session)}
            icon={<AppWindow size={ICON_SIZE.sm} />}
            data-testid={`context-agent-session-open-${session.sessionId}`}
          >
            {t("agent.session.open")}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            danger
            onSelect={() => handleStopActiveSession(session, label)}
            icon={<Square size={ICON_SIZE.sm} />}
            data-testid={`context-agent-session-stop-${session.sessionId}`}
          >
            {t("agent.session.stop")}
          </MenuItem>
        </ContextMenuContent>
      </ContextMenuRoot>
    );
  };

  return (
    <div
      ref={combinedRef}
      className={`connection-list__group${agent.isExpanded ? " connection-list__group--expanded" : ""}`}
      style={sortableStyle}
      data-testid={`agent-node-${agent.id}`}
    >
      <ContextMenuRoot>
        <ContextMenuTrigger asChild>
          {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- dnd-kit's spread attributes make this a focusable role="button" drag handle; the handler serves it and its toggle */}
          <div
            className="connection-list__group-header connection-list__group-header--agent"
            data-testid={`agent-header-${agent.id}`}
            // The tooltip's details for keyboard and screen-reader users; the
            // name is the header's own text (#6466).
            aria-description={rowTooltipDescription(headerTooltipLines.slice(1))}
            {...attributes}
            {...listeners}
            onKeyDown={handleHeaderKeyDown}
          >
            {/* One row: the toggle (state, name, description, compact markers)
                plus the agent's actions as icons at its end — Connect,
                Reconnect, Set up agent or Cancel; "+" and "…" once connected
                (R-010 #5702, R-013/R-015 #5851). The name takes the free width. */}
            <div
              className={`connection-list__group-row${agent.description ? " connection-list__group-row--described" : ""}`}
            >
              <button
                className={AGENT_TOGGLE_CLASS}
                onClick={() => toggleRemoteAgent(agent.id)}
                aria-keyshortcuts={treeRowKeyShortcuts({ rename: true, delete: true })}
              >
                <Chevron size={ICON_SIZE.md} className="connection-tree__chevron" />
                <StatusDot
                  tone={rowPresentation.tone}
                  size="sm"
                  label={rowPresentation.label}
                  title={rowPresentation.label}
                  testId={`agent-state-${agent.id}`}
                />
                <Server size={ICON_SIZE.sm} />
                {/* The name and the user's description (#5770) share one text
                    column, so the description starts exactly under the name,
                    like a connection row's (R-047, #5851). */}
                <Tooltip
                  side="right"
                  align="start"
                  sideOffset={headerTooltipOffset}
                  onOpenChange={(open) => {
                    if (open) setHeaderTooltipOffset(distanceToHeaderEnd(headerTextRef.current));
                  }}
                  data-testid={`agent-header-tooltip-${agent.id}`}
                  content={<TooltipLines lines={headerTooltipLines} />}
                >
                  <span
                    ref={headerTextRef}
                    className="connection-list__group-text"
                    // Its tooltip starts with the full name (#6413, #6466).
                    data-full-text-tooltip=""
                  >
                    {/* Whole words on the first line, only the second cut, in
                        its middle (#6413, #6439); the tooltip names it. */}
                    <TwoLineName
                      className="connection-list__group-title"
                      data-testid={`agent-name-${agent.id}`}
                      text={agent.name}
                      highlight={agentNameHighlight}
                    />
                    {agent.description && (
                      <span
                        className="connection-list__group-description"
                        data-testid={`agent-description-${agent.id}`}
                      >
                        <MarkedText text={agent.description} match={agentDescriptionHighlight} />
                      </span>
                    )}
                  </span>
                </Tooltip>
                {/* The version is in the tooltip; the badge shows only when
                    the agent needs attention (#5770). */}
                {agentUpdateState !== "up-to-date" && (
                  <AgentVersionBadge
                    version={agentVersion}
                    state={agentUpdateState}
                    data-testid={`agent-version-badge-${agent.id}`}
                  />
                )}
                {/* A staged self-update: only a marker on the row; the words and
                    the action are in the strip under it (#5821). */}
                {isConnected && <AgentUpdateMarker agentId={agent.id} />}
              </button>
              {isConnecting && (
                // Inline Abort so a stuck connect is abortable without opening the
                // context menu (G1, #1235).
                <div className="connection-list__group-actions connection-list__group-actions--inline">
                  <Tooltip content={connectionVerb("abort")} side="top">
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      icon={<XCircle size={ICON_SIZE.md} />}
                      onClick={() => void handleCancelConnect()}
                      aria-label={connectionVerb("abort")}
                      data-testid={`agent-cancel-connect-${agent.id}`}
                    />
                  </Tooltip>
                </div>
              )}
              {isReconnecting && (
                // Inline Stop reconnecting (#7125): the verb the map gives a
                // running reconnect, as terminal and remote-desktop tabs offer.
                <div className="connection-list__group-actions connection-list__group-actions--inline">
                  <Tooltip content={connectionVerb("stopReconnecting")} side="top">
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      icon={<XCircle size={ICON_SIZE.md} />}
                      onClick={() => void handleStopReconnecting()}
                      aria-label={connectionVerb("stopReconnecting")}
                      data-testid={`agent-stop-reconnecting-${agent.id}`}
                    />
                  </Tooltip>
                </div>
              )}
              {isDisconnected && rowPresentation.action === "reconnect" && (
                // First-class Reconnect after a failure, a drop or auto-reconnect
                // exhaustion (G3, #1236). Its tooltip carries the stored last
                // error so the user learns *why* the agent went down; clicking re-runs the
                // normal connect path (disconnected → connecting). The async Button
                // gives pending/success feedback and a toast on failure. An icon,
                // so the agent's name keeps the row's width (R-015, #5851).
                // The tooltip shows on keyboard focus as on hover (#6526).
                <div className="connection-list__group-actions connection-list__group-actions--inline">
                  <Tooltip
                    content={agent.lastError ? `Reconnect — ${agent.lastError}` : "Reconnect"}
                    side="top"
                  >
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      icon={<RefreshCw size={ICON_SIZE.sm} />}
                      onClick={handleConnect}
                      aria-label="Reconnect"
                      data-testid={`agent-reconnect-${agent.id}`}
                    />
                  </Tooltip>
                </div>
              )}
              {isDisconnected && rowPresentation.action === "connect" && (
                // Nothing has failed yet (never connected, or the user ended the
                // last connection): a plain Connect, not a Reconnect (#5621). An
                // icon with a tooltip, so it never cuts the name short (#5851).
                // A plug, as Connect is elsewhere: a triangle reads as Run (R-034).
                <div className="connection-list__group-actions connection-list__group-actions--inline">
                  <Tooltip content="Connect" side="top">
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      icon={<Plug size={ICON_SIZE.sm} />}
                      onClick={handleConnect}
                      aria-label="Connect"
                      data-testid={`agent-connect-${agent.id}`}
                    />
                  </Tooltip>
                </div>
              )}
              {isDisconnected && rowPresentation.action === "installing" && (
                // A setup is installing the agent (#5906): say so in words, not
                // only with the busy dot, and offer no action meanwhile.
                <span className="connection-list__group-status">
                  <span data-testid={`agent-installing-${agent.id}`}>Installing…</span>
                  {setupElapsed && (
                    <span
                      className="connection-list__group-status-elapsed"
                      data-testid={`agent-installing-elapsed-${agent.id}`}
                    >
                      {` ${setupElapsed.elapsed}`}
                    </span>
                  )}
                </span>
              )}
              {isDisconnected && rowPresentation.action === "setup" && !reasonOffersSetup && (
                // The host has no agent yet (#5851): the next step, not a retry.
                // Only without a reason line saying the same (#6721).
                <div className="connection-list__group-actions connection-list__group-actions--inline">
                  <Tooltip content={`Set up the agent on ${agent.config.host}`} side="top">
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      icon={<Upload size={ICON_SIZE.sm} />}
                      onClick={() => openSetupDialog()}
                      aria-label="Set up agent"
                      data-testid={`agent-setup-${agent.id}`}
                    />
                  </Tooltip>
                </div>
              )}
              {isConnected && (
                // A connected agent's actions: "+" and one "…" menu, on the
                // name row, so four bare icons no longer take a row of their
                // own (R-013, #5851). They show on hover and focus, over the
                // row's end, so at rest the name has the whole row (R-033).
                <div className="connection-list__group-actions connection-list__group-actions--inline connection-list__group-actions--reveal">
                  <Tooltip content="New connection" side="top">
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      icon={<Plus size={ICON_SIZE.md} />}
                      onClick={() => handleNewConnection(null)}
                      aria-label="New connection"
                      data-testid={`agent-new-connection-${agent.id}`}
                    />
                  </Tooltip>
                  <AgentMoreMenu
                    agentId={agent.id}
                    agentName={agent.name}
                    canUpdate={canUpdateAgent}
                    onNewFolder={() => {
                      newFolderMenu.request();
                      if (!agent.isExpanded) toggleRemoteAgent(agent.id);
                    }}
                    onRefresh={handleRefresh}
                    onRunningSessions={() => setRunningSessionsOpen(true)}
                    onUpdate={() => void handleOpenUpdate()}
                    onDisconnect={handleDisconnectFromMenu}
                    onShutdown={requestShutdown}
                    onCloseAutoFocus={newFolderMenu.onCloseAutoFocus}
                  />
                </div>
              )}
            </div>
          </div>
        </ContextMenuTrigger>

        <ContextMenuContent onCloseAutoFocus={newFolderMenu.onCloseAutoFocus}>
          {isConnecting ? (
            // A connecting agent is no longer a dead-end: offer Abort, which
            // aborts the in-flight handshake (G1, #1235; one verb, #7125).
            <MenuItem
              onSelect={() => void handleCancelConnect()}
              data-testid="context-agent-cancel-connect"
            >
              <XCircle size={ICON_SIZE.sm} />
              {connectionVerb("abort")}
            </MenuItem>
          ) : isReconnecting ? (
            // A reconnecting agent refuses Shut down and Running sessions…, and
            // its sessions cannot do anything until the link is back: offer only
            // Stop reconnecting, besides Edit and Delete below (#7125).
            <MenuItem
              onSelect={() => void handleStopReconnecting()}
              data-testid="context-agent-stop-reconnecting"
            >
              <XCircle size={ICON_SIZE.sm} />
              {connectionVerb("stopReconnecting")}
            </MenuItem>
          ) : !isConnected ? (
            <>
              <MenuItem
                onSelect={handleConnect}
                // A setup still installs it: its path is stored when it is done (#5518).
                disabled={setupPhase === "installing"}
                data-testid="context-agent-connect"
              >
                <Plug size={ICON_SIZE.sm} />
                Connect
              </MenuItem>
              <MenuItem onSelect={() => openSetupDialog()} data-testid="context-agent-setup">
                <Upload size={ICON_SIZE.sm} />
                Set up agent…
              </MenuItem>
            </>
          ) : (
            <>
              <MenuItem
                onSelect={handleDisconnectFromMenu}
                icon={<Unplug size={ICON_SIZE.sm} />}
                description={t("agent.disconnect.description")}
                data-testid="context-agent-disconnect"
              >
                {t("agent.disconnect.label")}
              </MenuItem>
              <MenuItem
                onSelect={requestShutdown}
                icon={<Power size={ICON_SIZE.sm} />}
                data-testid="context-agent-shutdown"
              >
                {t("agent.shutdown.label")}
              </MenuItem>
              <MenuItem onSelect={handleRefresh} data-testid="context-agent-refresh">
                <RefreshCw size={ICON_SIZE.sm} />
                Refresh sessions
              </MenuItem>
              <MenuItem
                onSelect={() => setRunningSessionsOpen(true)}
                data-testid="context-agent-running-sessions"
              >
                <Terminal size={ICON_SIZE.sm} />
                Running sessions…
              </MenuItem>
              {canUpdateAgent && (
                <MenuItem
                  onSelect={() => void handleOpenUpdate()}
                  data-testid="context-agent-update"
                >
                  <ArrowUpCircle size={ICON_SIZE.sm} />
                  Update agent…
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem onSelect={handleNewShellSession} data-testid="context-agent-new-shell">
                <Terminal size={ICON_SIZE.sm} />
                New shell session
              </MenuItem>
              <AgentNewSerialSessionItem
                agentId={agent.id}
                snapshot={agent.capabilities?.availableSerialPorts ?? NO_SERIAL_PORTS}
                canRescan={agent.capabilities?.serialPortRescan === true}
                onSelectPort={handleNewSerialSession}
              />
              <MenuSeparator />
              <MenuItem
                onSelect={() => handleNewConnection(null)}
                data-testid="context-agent-new-connection"
              >
                <Plus size={ICON_SIZE.sm} />
                New connection
              </MenuItem>
              <MenuItem
                onSelect={() => {
                  newFolderMenu.request();
                  // The input renders inside the agent's children, so open it.
                  if (!agent.isExpanded) toggleRemoteAgent(agent.id);
                }}
                data-testid="context-agent-new-folder"
              >
                <FolderPlus size={ICON_SIZE.sm} />
                New folder
              </MenuItem>
            </>
          )}
          {onMoveBy && (
            <>
              <MenuSeparator />
              <MenuItem
                disabled={!canMoveUp}
                onSelect={() => onMoveBy(agent.id, -1)}
                data-testid="context-agent-move-up"
              >
                <ArrowUp size={ICON_SIZE.sm} />
                Move up
                <span className="ui-menu__hint">{moveShortcutHint("Up")}</span>
              </MenuItem>
              <MenuItem
                disabled={!canMoveDown}
                onSelect={() => onMoveBy(agent.id, 1)}
                data-testid="context-agent-move-down"
              >
                <ArrowDown size={ICON_SIZE.sm} />
                Move down
                <span className="ui-menu__hint">{moveShortcutHint("Down")}</span>
              </MenuItem>
            </>
          )}
          <MenuSeparator />
          <MenuItem
            onSelect={() => openConnectionEditorTab(agent.id)}
            shortcut={localKeyShortcut("treeRow", "rename")}
            data-testid="context-agent-edit"
          >
            <Pencil size={ICON_SIZE.sm} />
            Edit
          </MenuItem>
          <MenuItem
            danger
            onSelect={() => setConfirmingDelete(true)}
            shortcut={localKeyShortcut("treeRow", "delete")}
            data-testid="context-agent-delete"
          >
            <Trash2 size={ICON_SIZE.sm} />
            Delete
          </MenuItem>
        </ContextMenuContent>
      </ContextMenuRoot>

      {failureReason && (
        <AgentReasonLine agentId={agent.id} reason={failureReason} onStep={handleFailureStep} />
      )}

      {isDisconnected && rowPresentation.action === "installing" && setupElapsed?.stalled && (
        <AgentSetupStallLine
          agentId={agent.id}
          host={agent.config.host}
          quietFor={setupElapsed.quietFor}
        />
      )}

      {/* Deferred-update strip: only for a connected agent with a staged update
          (it self-gates on the store's staged/dismissed state, #1352). Full width
          under the row, never inside it (#5821). */}
      {isConnected && (
        <AgentUpdateBanner agentId={agent.id} agentName={agent.name} sessionNames={sessionNames} />
      )}

      {confirmingDelete && (
        <ConfirmAgentDeleteDialog
          agent={agent}
          onDeleted={() => {
            setConfirmingDelete(false);
            if (deleteFocusRef.current) rescueFocusAfterRemoval(deleteFocusRef.current);
            deleteFocusRef.current = null;
          }}
          onCancel={() => {
            deleteFocusRef.current = null;
            setConfirmingDelete(false);
          }}
        />
      )}
      <ConfirmAgentShutdownDialog
        pending={pendingShutdown}
        onConfirm={confirmShutdown}
        onCancel={() => setPendingShutdown(null)}
      />
      <ConfirmStopSessionDialog
        name={pendingStop?.name ?? null}
        onConfirm={confirmStopPersistent}
        onCancel={() => setPendingStop(null)}
      />
      <AgentSetupDialog
        open={setupDialogOpen}
        onOpenChange={setSetupDialogOpen}
        agent={agent}
        mode={setupDialogMode}
        installedVersion={agentVersion ?? null}
        availableVersion={desktopVersion ?? null}
      />
      {updateDialog && desktopVersion && (
        <UpdateAgentDialog
          open
          onOpenChange={(open) => {
            if (!open) setUpdateDialog(null);
          }}
          agentId={agent.id}
          agentName={agent.name}
          config={updateDialog.config}
          installedVersion={agentVersion ?? null}
          availableVersion={desktopVersion}
          otherHosts={updateDialog.otherHosts}
          onUpdated={(result) => {
            // A host connected after the dialog opened: the guard refused the
            // plain update. Show the hosts so the next confirm forces it.
            if (result.kind === "otherHostsConnected") {
              setUpdateDialog((prev) => (prev ? { ...prev, otherHosts: result.hosts } : prev));
            }
          }}
        />
      )}
      {runningSessionsOpen && (
        <AgentRunningSessionsDialog
          open={runningSessionsOpen}
          onOpenChange={setRunningSessionsOpen}
          agentId={agent.id}
          agentName={agent.name}
          onOpenSession={handleAttachSession}
        />
      )}
      <ConnectionErrorDialog
        open={errorDialogOpen}
        onOpenChange={setErrorDialogOpen}
        error={connectionError}
        host={agent.config.host}
        onSetupAgent={handleSetupFromError}
        onForceReconnect={handleForceReconnect}
        onEditConnection={handleEditForFailure}
        onReviewKey={() => void handleConnect()}
        onNetworkStep={handleNetworkStep}
      />

      {agent.isExpanded && (
        // The rows read whether the agent refuses changes right now (#7346).
        <AgentChangesBlockedContext.Provider value={isReconnecting}>
          <AgentRootDropZone
            agentId={agent.id}
            onAreaClick={handleTreeAreaClick}
            ariaLabel={`${agent.name} connections`}
          >
            {isConnected || isReconnecting ? (
              <>
                {/* Reconnecting banner */}
                {isReconnecting && (
                  <div
                    className="agent-node__hint agent-node__hint--reconnecting"
                    style={{ paddingLeft: 24 }}
                  >
                    <RefreshCw size={ICON_SIZE.xs} />
                    <span data-testid={`agent-reconnecting-line-${agent.id}`}>
                      {agentReconnectingLine(reconnectCause)}
                    </span>
                  </div>
                )}

                {/* Active sessions section */}
                {sessionGroups.live.length > 0 && (
                  <>
                    <div
                      className="agent-node__section-label"
                      style={{ paddingLeft: 24 }}
                      data-testid={`agent-sessions-active-label-${agent.id}`}
                    >
                      <Zap size={ICON_SIZE.xs} />
                      {t("agent.sessions.active")}
                    </div>
                    {sessionGroups.live.map((session) => renderSessionRow(session, false))}
                  </>
                )}

                {/* Sessions whose tab is disconnected (#7484): not active, so
                    not under "Active sessions"; Reconnect is on the row. */}
                {sessionGroups.disconnected.length > 0 && (
                  <>
                    <div
                      className="agent-node__section-label"
                      style={{ paddingLeft: 24 }}
                      data-testid={`agent-sessions-disconnected-label-${agent.id}`}
                    >
                      <Unplug size={ICON_SIZE.xs} />
                      {t("agent.sessions.disconnected")}
                    </div>
                    {sessionGroups.disconnected.map((session) => renderSessionRow(session, true))}
                  </>
                )}

                {/* Saved connections section label (only when sessions also exist) */}
                {agentSessions.length > 0 &&
                  (agentDefinitions.length > 0 || agentFolders.length > 0) && (
                    <div className="agent-node__section-label" style={{ paddingLeft: 24 }}>
                      Saved connections
                    </div>
                  )}

                {/* Inline folder creation at root */}
                {creatingFolder && (
                  <InlineFolderInput
                    depth={1}
                    onConfirm={(name) => {
                      createAgentFolder(agent.id, name, null);
                      setCreatingFolder(false);
                    }}
                    onCancel={() => setCreatingFolder(false)}
                  />
                )}

                {/* Root folders */}
                {visibleRootFolders.map((folder) => (
                  <AgentFolderNode
                    key={folder.id}
                    agentId={agent.id}
                    folder={folder}
                    buckets={treeBuckets}
                    siblingNames={rootNames}
                    depth={1}
                    selectedDefIds={selectedDefIds}
                    dragSelection={dragSelection}
                    onOpenDefinition={stableOpenDefinition}
                    onNewConnection={stableNewConnection}
                    onEditDefinition={stableEditDefinition}
                    onDuplicateDefinition={stableDuplicateDefinition}
                    onNetworkTool={stableNetworkTool}
                    onDefinitionClick={stableDefClick}
                    onStartPersistent={stableStartPersistent}
                    onAttachPersistent={stableAttachPersistent}
                    onStopPersistent={stableStopPersistent}
                    folderTargets={agentFolderTargets}
                    onMoveDefinitionToFolder={stableMoveDefinitionToFolder}
                    {...treeNav}
                  />
                ))}

                {/* Root connections (no folder) */}
                {visibleRootDefinitions.map((def) => {
                  const defIndex = getNodeIndex(def.id);
                  return (
                    <AgentConnectionItem
                      key={def.id}
                      agentId={agent.id}
                      definition={def}
                      depth={1}
                      siblingNames={rootNames}
                      highlightQuery={highlightQuery}
                      isSelected={selectedDefIds.has(def.id)}
                      dragSelection={dragSelection}
                      onOpen={stableOpenDefinition}
                      onEdit={stableEditDefinition}
                      onDuplicate={stableDuplicateDefinition}
                      onNetworkTool={stableNetworkTool}
                      onConnectionClick={stableDefClick}
                      onStartPersistent={stableStartPersistent}
                      onAttachPersistent={stableAttachPersistent}
                      onStopPersistent={stableStopPersistent}
                      folderTargets={agentFolderTargets}
                      onMoveToFolder={stableMoveDefinitionToFolder}
                      rowIndex={defIndex}
                      tabStop={defIndex === activeIndex}
                      getRowRef={getRowRef}
                      onTreeKeyDown={stableTreeKeyDown}
                      onRowFocus={handleRowFocus}
                    />
                  );
                })}

                {/* No-match state while filtering */}
                {filter && !hasFilterMatches && agentSessions.length === 0 && (
                  <p className="agent-node__hint" role="status" style={{ paddingLeft: 32 }}>
                    No connections match “{filter.query}”.
                  </p>
                )}

                {/* Empty state, said only once a load came back empty (#7453). */}
                {!hasContent && !filter && (
                  <AgentListEmptyHint
                    agentId={agent.id}
                    load={listLoad}
                    isReconnecting={isReconnecting}
                    onNewConnection={() => handleNewConnection(null)}
                    onRetry={() => void refreshAgentSessions(agent.id)}
                  />
                )}
              </>
            ) : rowPresentation.action === "installing" ? (
              <p
                className="agent-node__hint"
                style={{ paddingLeft: 32 }}
                data-testid={`agent-empty-${agent.id}`}
              >
                Installing the agent on {agent.config.host}…
              </p>
            ) : rowPresentation.action === "setup" ? (
              // No agent on the host yet (#5851): name the host and the next step.
              // The reason line above already says it with its own Set up agent
              // (#6721), so say it once: this line only stands in without one
              // (#7262).
              reasonOffersSetup ? null : (
                <p
                  className="agent-node__hint"
                  style={{ paddingLeft: 32 }}
                  data-testid={`agent-empty-${agent.id}`}
                >
                  The agent is not installed on {agent.config.host} yet.{" "}
                  <button
                    type="button"
                    className="agent-node__link"
                    onClick={() => openSetupDialog()}
                    data-testid={`agent-empty-setup-${agent.id}`}
                  >
                    Set up agent
                  </button>
                </p>
              )
            ) : (
              // One connect affordance (#5980): the row's own Connect action.
              // A second "Connect" link here made the expanded row differ from
              // the collapsed one for the same state.
              <p
                className="agent-node__hint"
                style={{ paddingLeft: 32 }}
                data-testid={`agent-empty-${agent.id}`}
              >
                {`${connectionStateWord("notConnected")}.`}
              </p>
            )}
          </AgentRootDropZone>
        </AgentChangesBlockedContext.Provider>
      )}
    </div>
  );
}
