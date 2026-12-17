/**
 * Agent folder node in the sidebar.
 *
 * Renders a remote agent as an expandable section with connection state,
 * active sessions, and a folder tree of saved connections (mirroring the
 * local connections experience). Its parts — header, session groups, saved
 * connections tree, dialogs and the hooks behind them — live in `AgentNode/`.
 */

import { useState, useCallback, useMemo, useRef } from "react";
import { useReorderRow } from "@/hooks/useListReorder";
import { moveShortcutDelta } from "@/utils/connectionKeyboardMove";
import { useAppStore } from "@/store/appStore";
import { useAgentListLoad } from "@/store/agentListLoad";
import { RemoteAgentDefinition } from "@/types/connection";
import { AgentSetupStallLine } from "./AgentSetupStallLine";
import { AgentReasonLine } from "./AgentReasonLine";
import "@/components/ServiceListItem/ServiceListItem.css";
import { resolveAgentUpdateState } from "@/utils/agentVersion";
import { useDesktopVersion } from "@/hooks/useDesktopVersion";
import { AgentUpdateBanner } from "@/components/AgentUpdateBanner";
import { AgentLegacyServiceStrip } from "@/components/AgentLegacyServiceStrip";
import { AgentChangesBlockedContext } from "./AgentReconnectingMenuNote";
import {
  captureNeighborFocus,
  handleTreeRowActionKey,
  type FocusTarget,
} from "@/utils/treeRowKeys";
import { useOpenAfterMenuClose } from "./useOpenAfterMenuClose";
import { findMatchRange } from "@/utils/connectionSearch";
import { useAgentReconnectCause } from "@/store/agentReconnectCause";
import {
  AGENT_HEADER_SELECTOR,
  AGENT_TOGGLE_CLASS,
  AGENT_TOGGLE_SELECTOR,
  agentHeaderTooltipLines,
  agentListScope,
} from "./AgentNode/agentHeaderHelpers";
import { AgentRootDropZone } from "./AgentNode/AgentRootDropZone";
import { useAgentConnection } from "./AgentNode/useAgentConnection";
import { useAgentFailureSteps } from "./AgentNode/useAgentFailureSteps";
import { useAgentShutdown } from "./AgentNode/useAgentShutdown";
import { useAgentUpdate } from "./AgentNode/useAgentUpdate";
import { useAgentSessionActions } from "./AgentNode/useAgentSessionActions";
import { useAgentDefinitionActions } from "./AgentNode/useAgentDefinitionActions";
import { useAgentTree } from "./AgentNode/useAgentTree";
import { AgentHeader } from "./AgentNode/AgentHeader";
import { AgentNodeDialogs } from "./AgentNode/AgentNodeDialogs";
import { AgentNodeTree } from "./AgentNode/AgentNodeTree";
import { AgentNodeIdleHint } from "./AgentNode/AgentNodeIdleHint";
import { useAgentNodeData } from "./AgentNode/useAgentNodeData";

export {
  agentRowPresentation,
  agentSessionStatusLabel,
  type AgentRowPresentation,
} from "./AgentNode/agentRowPresentation";
export { agentHeaderTooltip, agentHeaderTooltipLines } from "./AgentNode/agentHeaderHelpers";
export { agentDefinitionHighlight, bucketAgentTree } from "./AgentNode/agentTreeModel";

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
  // The shared reorder row (#7906): the agent node drags, and an agent
  // dragged onto it takes its place, like a connection on a connection.
  const reorder = useReorderRow({ id: agent.id, type: "agent" });
  const { attributes, listeners, setNodeRef: setSortableRef } = reorder;

  const toggleRemoteAgent = useAppStore((s) => s.toggleRemoteAgent);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // Where focus goes once a keyboard-started delete removes this agent (#5181).
  const deleteFocusRef = useRef<FocusTarget | null>(null);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  // This agent's live sessions, saved definitions and folders, sourced from the
  // authoritative `agents` region (#2226).
  const {
    agentSessions,
    sessionLabels,
    sessionNames,
    openSessionTabs,
    openSessionStatuses,
    sessionGroups,
    agentDefinitions,
    agentFolders,
  } = useAgentNodeData(agent.id);
  // Whether the saved connections have loaded since the latest connect (#7453).
  const listLoad = useAgentListLoad(agent.id);

  const [runningSessionsOpen, setRunningSessionsOpen] = useState(false);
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
  const connection = useAgentConnection(agent);
  const {
    openSetupDialog,
    setupPhase,
    setupElapsed,
    rowPresentation,
    markUserEnded,
    clearUserEnded,
    handleConnect,
    handleDisconnectFromMenu,
    handleCancelConnect,
    handleStopReconnecting,
  } = connection;
  const failure = useAgentFailureSteps(agent, connection);
  const { failureReason, reasonOffersSetup, handleFailureStep } = failure;
  const shutdown = useAgentShutdown(agent, markUserEnded, clearUserEnded);
  const update = useAgentUpdate(agent);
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
  const agentUpdateState = isConnected
    ? resolveAgentUpdateState(agentVersion, desktopVersion)
    : "unknown";
  const canUpdateAgent =
    !!desktopVersion &&
    (agentUpdateState === "update-available" || agentUpdateState === "incompatible");

  // Only a connected/reconnecting agent renders its tree, so the roving-nav
  // node list is empty otherwise (keeps activeIndex clamped to nothing).
  const treeActive = isConnected || isReconnecting;

  const sessionActions = useAgentSessionActions(agent, agentDefinitions, openSessionTabs);
  const { handleNewShellSession, handleNewSerialSession, handleAttachSession, handleRefresh } =
    sessionActions;
  const definitionActions = useAgentDefinitionActions(agent);
  const { handleNewConnection } = definitionActions;
  const tree = useAgentTree({
    agent,
    filterQuery,
    highlightQuery,
    treeActive,
    sessionGroups,
    agentFolders,
    agentDefinitions,
    handleAttachSession,
    definitionActions,
    changesBlocked: isReconnecting,
  });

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

  const combinedRef = useCallback(
    (el: HTMLDivElement | null) => {
      setSortableRef(el);
      sectionRef?.(el);
    },
    [setSortableRef, sectionRef]
  );

  return (
    <div
      ref={combinedRef}
      className={`connection-list__group${agent.isExpanded ? " connection-list__group--expanded" : ""}`}
      style={style}
      data-testid={`agent-node-${agent.id}`}
    >
      <AgentHeader
        agent={agent}
        dragAttributes={attributes}
        dragListeners={listeners}
        reorderClassName={reorder.className}
        onKeyDown={handleHeaderKeyDown}
        headerTooltipLines={headerTooltipLines}
        agentNameHighlight={agentNameHighlight}
        agentDescriptionHighlight={agentDescriptionHighlight}
        agentUpdateState={agentUpdateState}
        agentVersion={agentVersion}
        view={{
          isConnected,
          isConnecting,
          isReconnecting,
          isDisconnected,
          rowPresentation,
          setupPhase,
          setupElapsed,
          reasonOffersSetup,
          canUpdateAgent,
          canReplaceUnverified: agent.unverifiedInstall === true,
          canMoveUp,
          canMoveDown,
          hasFolders: agentFolders.length > 0,
        }}
        actions={{
          toggleRemoteAgent,
          handleConnect,
          handleCancelConnect,
          handleStopReconnecting,
          openSetupDialog,
          handleNewConnection,
          newFolderMenu,
          handleRefresh,
          setRunningSessionsOpen,
          handleOpenUpdate: update.handleOpenUpdate,
          handleDisconnectFromMenu,
          requestShutdown: shutdown.requestShutdown,
          handleNewShellSession,
          handleNewSerialSession,
          onMoveBy,
          openConnectionEditorTab,
          setConfirmingDelete,
          setAllFoldersExpanded: tree.setAllFoldersExpanded,
        }}
      />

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
        <AgentUpdateBanner
          agentId={agent.id}
          agentName={agent.name}
          sessionNames={sessionNames}
          onSetupAgent={() => openSetupDialog("setup")}
          onShowRunningSessions={() => setRunningSessionsOpen(true)}
        />
      )}

      {/* A root service an earlier setup left on the host (#7858): an agent
          state the backend keeps, so it shows whatever the connection state
          until a setup or update finds the service gone. */}
      {agent.legacyServiceCommand && (
        <AgentLegacyServiceStrip
          agentId={agent.id}
          agentName={agent.name}
          command={agent.legacyServiceCommand}
          onSetupAgent={() => openSetupDialog("setup")}
          setupRunning={setupPhase === "installing"}
        />
      )}

      <AgentNodeDialogs
        agent={agent}
        agentVersion={agentVersion}
        desktopVersion={desktopVersion}
        confirmingDelete={confirmingDelete}
        setConfirmingDelete={setConfirmingDelete}
        deleteFocusRef={deleteFocusRef}
        runningSessionsOpen={runningSessionsOpen}
        setRunningSessionsOpen={setRunningSessionsOpen}
        handleAttachSession={handleAttachSession}
        connection={connection}
        failure={failure}
        shutdown={shutdown}
        update={update}
        definitionActions={definitionActions}
      />

      {agent.isExpanded && (
        // The rows read whether the agent refuses changes right now (#7346).
        <AgentChangesBlockedContext.Provider value={isReconnecting}>
          <AgentRootDropZone
            agentId={agent.id}
            onAreaClick={tree.handleTreeAreaClick}
            ariaLabel={`${agent.name} connections`}
          >
            {isConnected || isReconnecting ? (
              <AgentNodeTree
                agent={agent}
                isReconnecting={isReconnecting}
                reconnectCause={reconnectCause}
                agentSessions={agentSessions}
                agentDefinitions={agentDefinitions}
                agentFolders={agentFolders}
                sessionGroups={sessionGroups}
                sessionLabels={sessionLabels}
                sessionNames={sessionNames}
                openSessionTabs={openSessionTabs}
                openSessionStatuses={openSessionStatuses}
                highlightQuery={highlightQuery}
                listLoad={listLoad}
                creatingFolder={creatingFolder}
                setCreatingFolder={setCreatingFolder}
                tree={tree}
                sessionActions={sessionActions}
                definitionActions={definitionActions}
              />
            ) : (
              <AgentNodeIdleHint
                agent={agent}
                action={rowPresentation.action}
                reasonOffersSetup={reasonOffersSetup}
                openSetupDialog={openSetupDialog}
              />
            )}
          </AgentRootDropZone>
        </AgentChangesBlockedContext.Provider>
      )}
    </div>
  );
}
