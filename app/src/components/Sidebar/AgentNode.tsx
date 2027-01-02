/**
 * Agent folder node in the sidebar.
 *
 * Renders a remote agent as an expandable section with connection state,
 * active sessions, and a folder tree of saved connections (mirroring the
 * local connections experience). Its parts — header, session groups, saved
 * connections tree, dialogs and the hooks behind them — live in `AgentNode/`.
 */

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useReorderRow } from "@/hooks/useListReorder";
import { useInlineRename } from "@/hooks/useInlineRename";
import { currentAgentsView } from "@/store/agentsBridge";
import { remoteAgentRenameError } from "@/utils/connectionRename";
import { moveShortcutDelta } from "@/utils/connectionKeyboardMove";
import { useAppStore } from "@/store/appStore";
import { useAgentListLoad } from "@/store/agentListLoad";
import { RemoteAgentDefinition } from "@/types/connection";
import {
  AgentSetupStallLine,
  agentSetupStallText,
  useAgentSetupStallSteps,
  type AgentSetupStallStepId,
} from "./AgentSetupStallLine";
import { agentListHintText } from "./AgentListEmptyHint";
import { AgentReasonLine } from "./AgentReasonLine";
import {
  agentReasonMenuSteps,
  agentUpdateRequiredReason,
  type AgentFailureStepId,
} from "./agentFailureReason";
import "@/components/ServiceListItem/ServiceListItem.css";
import { useDesktopVersion } from "@/hooks/useDesktopVersion";
import { useAgentUpdateStrip, type AgentUpdateStepId } from "@/components/AgentUpdateBanner";
import {
  AgentLegacyServiceStrip,
  agentLegacyServiceSteps,
  agentLegacyServiceText,
  copyLegacyServiceCommand,
  type AgentLegacyServiceStepId,
} from "@/components/AgentLegacyServiceStrip";
import { AgentChangesBlockedContext } from "./AgentReconnectingMenuNote";
import { handleTreeRowActionKey } from "@/utils/treeRowKeys";
import { captureDeleteFocus } from "@/utils/deleteFocus";
import { useOpenAfterMenuClose } from "./useOpenAfterMenuClose";
import { findMatchRange, noResultsLabel } from "@/utils/searchHighlight";
import { agentTreeMatchNames } from "@/utils/agentTreeSearch";
import { useAgentReconnectCause } from "@/store/agentReconnectCause";
import {
  AGENT_ROW_SELECTOR,
  agentHeaderDetails,
  agentListScope,
} from "./AgentNode/agentHeaderHelpers";
import { agentHeaderMarkState, useAgentStagedUpdate } from "./AgentNode/AgentHeaderMark";
import { AgentRootDropZone } from "./AgentNode/AgentRootDropZone";
import { useAgentConnection } from "./AgentNode/useAgentConnection";
import { useAgentDelete } from "./AgentNode/useAgentDelete";
import { useAgentFailureSteps } from "./AgentNode/useAgentFailureSteps";
import { useAgentShutdown } from "./AgentNode/useAgentShutdown";
import { useAgentUpdate } from "./AgentNode/useAgentUpdate";
import { useAgentSessionActions } from "./AgentNode/useAgentSessionActions";
import { useAgentDefinitionActions } from "./AgentNode/useAgentDefinitionActions";
import { useAgentTree } from "./AgentNode/useAgentTree";
import { AgentHeader } from "./AgentNode/AgentHeader";
import { AgentNodeDialogs } from "./AgentNode/AgentNodeDialogs";
import { AgentNodeTree } from "./AgentNode/AgentNodeTree";
import { AgentNodeIdleHint, agentIdleHintText } from "./AgentNode/AgentNodeIdleHint";
import { useAgentNodeData } from "./AgentNode/useAgentNodeData";
import type { AgentHeaderActions } from "./AgentNode/agentHeaderTypes";
import { agentRowActionDeed, agentUpdateFlags } from "./AgentNode/agentRowAction";
import { useAgentRowRequest, type AgentRowRequestKind } from "./AgentNode/agentRowRequest";
import { useAgentSectionStop } from "./AgentNode/agentSectionRoving";
import { AGENT_NODE_ATTRIBUTE, handleAgentHeaderTreeKey } from "./AgentNode/agentSectionKeys";

export {
  agentRowPresentation,
  agentSessionStatusLabel,
  type AgentRowPresentation,
} from "./AgentNode/agentRowPresentation";
export { agentHeaderDetails, agentHeaderTooltipLines } from "./AgentNode/agentHeaderHelpers";
export { agentDefinitionHighlight, bucketAgentTree } from "./AgentNode/agentTreeModel";

// ── Main agent node ─────────────────────────────────────────────────

/** The header row is no drop target of its own: the agent node is. */
function noNodeRef(): void {}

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
  // An agent surfaced by a matching child shows expanded under the filter, as
  // a matching folder does (#9468); clearing the filter restores its stored
  // state, which the header's toggle keeps changing meanwhile.
  const expanded = filterQuery.trim() !== "" || agent.isExpanded;
  const shownAgent = useMemo(
    () => (expanded === agent.isExpanded ? agent : { ...agent, isExpanded: expanded }),
    [agent, expanded]
  );
  // The shared reorder row (#7906): the agent node drags, and an agent
  // dragged onto it takes its place, like a connection on a connection.
  const reorder = useReorderRow({ id: agent.id, type: "agent" });
  const { setNodeRef: setSortableRef } = reorder;
  // The node is the drop target; its header row is the drag handle.
  const headerReorder = useMemo(() => ({ ...reorder, setNodeRef: noNodeRef }), [reorder]);

  const toggleRemoteAgent = useAppStore((s) => s.toggleRemoteAgent);
  // Delete agent: the one delete flow, with Undo (#7909, #10132).
  const agentDelete = useAgentDelete(agent);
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

  // Agent version + derived update state (#1347). An outdated or incompatible
  // agent offers "Update Agent..." in its context menu (#4038).
  // The desktop version is the expected version the agent is checked against,
  // mirroring the Rust `check_version` rule. While the desktop version is still
  // loading, the badge stays hidden ("unknown") rather than flashing incompatible.
  const desktopVersion = useDesktopVersion();
  const agentVersion = agent.capabilities?.agentVersion;
  // It does not work with this termiHub until it is updated: the update is the
  // row's one action, its menu's first item and its reason line's step (#8268).
  const {
    updateState: agentUpdateState,
    canUpdateAgent,
    updateRequired,
  } = agentUpdateFlags(agent, desktopVersion);
  const updateReason = useMemo(
    () => (updateRequired ? agentUpdateRequiredReason(agent.config.host) : null),
    [updateRequired, agent.config.host]
  );
  const { handleOpenUpdate } = update;
  const handleUpdateStep = useCallback(() => void handleOpenUpdate(), [handleOpenUpdate]);
  // The header's one mark (#8251) and its tooltip, which says the mark first.
  const stagedUpdate = useAgentStagedUpdate(agent.id, isConnected);
  const headerMark = agentHeaderMarkState({
    view: { isConnected, rowPresentation, setupElapsed },
    unverified: agent.unverifiedInstall === true,
    updateState: agentUpdateState,
    stagedUpdate,
  });
  const headerDetails = agentHeaderDetails(agent, headerMark.text, agentVersion);

  // Only a connected/reconnecting agent renders its tree, so the roving-nav
  // node list is empty otherwise (keeps activeIndex clamped to nothing).
  const treeActive = isConnected || isReconnecting;
  // The Remote agents section's one Tab stop (#8593): the header, a row of
  // this agent's tree, or neither. On its own the agent keeps its stops.
  const section = useAgentSectionStop(agent.id);
  const { setTreeRows, setActive: setSectionActive } = section;
  const onTreeRowFocus = useCallback(() => setSectionActive("tree"), [setSectionActive]);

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
    ownsTabStop: !section.inSection || section.stop === "tree",
    onRowFocus: onTreeRowFocus,
  });
  // The rows the search matched here, named while the agent cannot show its
  // tree (#9468): its saved connections stay known while it is offline.
  const offlineMatchNames = useMemo(
    () =>
      tree.filter && !treeActive
        ? agentTreeMatchNames(tree.filter, agentFolders, agentDefinitions)
        : undefined,
    [tree.filter, treeActive, agentFolders, agentDefinitions]
  );
  const hasTreeRows = expanded && tree.rowCount > 0;
  useEffect(() => {
    setTreeRows(hasTreeRows);
    return () => setTreeRows(false);
  }, [setTreeRows, hasTreeRows]);
  const onHeaderFocus = useCallback(() => setSectionActive("header"), [setSectionActive]);

  // Ctrl/Cmd+Shift+ArrowUp/Down on the focused agent header reorders the agent
  // (#4641), mirroring the shortcut on connection rows (#4528).
  const canMoveUp = canMoveBy?.(agent.id, -1) ?? false;
  const canMoveDown = canMoveBy?.(agent.id, 1) ?? false;
  const headerRowRef = useRef<HTMLElement | null>(null);
  const setHeaderRow = useCallback((el: HTMLElement | null) => {
    headerRowRef.current = el;
  }, []);
  // Focus goes on to the next agent once this one hides, and back after Undo:
  // the one path every list shares (#9723), from the keys and the menu alike.
  const requestAgentDelete = agentDelete.request;
  const requestDelete = useCallback(
    (row: HTMLElement | null) =>
      requestAgentDelete(
        row
          ? captureDeleteFocus(
              agentListScope(row) ?? null,
              [`agent-row-${agent.id}`],
              AGENT_ROW_SELECTOR
            )
          : undefined
      ),
    [requestAgentDelete, agent.id]
  );
  // Inline rename (#8468): F2 and the menu's Rename, the shared field and hook
  // of every row (#7966). The agent keeps its id, so focus goes back to its row.
  const renaming = useInlineRename({
    rename: (_id, name) => {
      const saved = currentAgentsView().remoteAgents.find((a) => a.id === agent.id);
      if (saved) useAppStore.getState().updateRemoteAgent({ ...saved, name });
    },
    validate: (id, name) => remoteAgentRenameError(currentAgentsView().remoteAgents, id, name),
    focusRow: () => headerRowRef.current?.focus(),
  });
  const startRename = renaming.start;
  const handleHeaderKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      // Row-action keys on the header row (#5181): Shift+F10 menu, F2 rename
      // in place (#8468), Delete confirm.
      const handled = handleTreeRowActionKey(event, {
        onRename: () => startRename(agent.id),
        onDelete: (row) => requestDelete(row),
      });
      if (handled) return;
      // The tree keys of the section's one tree (#8593).
      if (
        handleAgentHeaderTreeKey(event, {
          agentId: agent.id,
          expanded,
          toggle: () => toggleRemoteAgent(agent.id),
        })
      )
        return;
      const delta = moveShortcutDelta(event);
      if (delta === null || !onMoveBy) return;
      event.preventDefault();
      event.stopPropagation();
      onMoveBy(agent.id, delta);
    },
    [onMoveBy, agent.id, expanded, toggleRemoteAgent, startRename, requestDelete]
  );

  // The header's actions: its hover action, its menu, and what the command
  // palette asks the row to do (#8516).
  // A setup that has gone quiet (#6692): its line under the row, its steps
  // also in the row's menu (#9354).
  const stalled =
    isDisconnected && rowPresentation.action === "installing" && setupElapsed?.stalled
      ? setupElapsed
      : null;
  const stall = useAgentSetupStallSteps(agent.id);
  // Deferred-update strip: only for a connected agent with a staged update
  // (it self-gates on the store's staged/dismissed state, #1352). Its sentence
  // and steps also with the row: the strip is hidden in the tree (#9377).
  const updateStrip = useAgentUpdateStrip({
    agentId: agent.id,
    agentName: agent.name,
    sessionNames,
    onSetupAgent: () => openSetupDialog("setup"),
    onShowRunningSessions: () => setRunningSessionsOpen(true),
    enabled: isConnected,
    inTree: true,
  });
  // A root service an earlier setup left on the host (#7858): its steps also
  // in the row's menu, but no second Set up agent… (#9377).
  const setupRunning = setupPhase === "installing";
  const legacySteps = agent.legacyServiceCommand
    ? agentLegacyServiceSteps({
        menuHasSetup: !isConnected && !isConnecting && !isReconnecting,
        setupRunning,
      })
    : [];
  // The lines under the row are hidden from assistive tech in the tree, which
  // owns only tree items (#9338, #9354): the row says them in its description.
  const hint = agent.isExpanded ? agentTreeHint() : undefined;
  function agentTreeHint(): string | undefined {
    if (!treeActive) {
      return agentIdleHintText({
        agent,
        action: rowPresentation.action,
        reasonOffersSetup,
        matchNames: offlineMatchNames,
      });
    }
    if (agentSessions.length > 0) return undefined;
    if (tree.filter) {
      return tree.hasFilterMatches ? undefined : noResultsLabel("connections", tree.filter.query);
    }
    if (agentDefinitions.length > 0 || agentFolders.length > 0) return undefined;
    return agentListHintText({ load: listLoad, isReconnecting, updateRequired });
  }
  const headerReason =
    [
      failureReason?.text,
      updateReason?.text,
      stalled ? agentSetupStallText(agent.config.host, stalled.quietFor) : undefined,
      updateStrip.text,
      agent.legacyServiceCommand ? agentLegacyServiceText() : undefined,
      hint,
    ]
      .filter(Boolean)
      .join(" ") || undefined;
  // The steps the row's menu adds for the lines and strips under it (#9338,
  // #9354, #9377).
  const reasonSteps = [
    ...agentReasonMenuSteps(failureReason),
    ...(stalled ? stall.steps : []),
    ...updateStrip.steps,
    ...legacySteps,
  ];
  const takeReasonStep = (step: string) => {
    if (stalled && stall.steps.some((s) => s.id === step)) {
      stall.onStep(step as AgentSetupStallStepId);
    } else if (updateStrip.steps.some((s) => s.id === step)) {
      updateStrip.onStep(step as AgentUpdateStepId);
    } else if (legacySteps.some((s) => s.id === step)) {
      takeLegacyStep(step as AgentLegacyServiceStepId);
    } else handleFailureStep(step as AgentFailureStepId);
  };
  function takeLegacyStep(step: AgentLegacyServiceStepId) {
    if (step === "legacy-setup") openSetupDialog("setup");
    else if (agent.legacyServiceCommand) void copyLegacyServiceCommand(agent.legacyServiceCommand);
  }

  const headerActions: AgentHeaderActions = {
    toggleRemoteAgent,
    handleConnect,
    handleCancelConnect,
    handleStopReconnecting,
    openSetupDialog,
    handleNewConnection,
    newFolderMenu,
    handleRefresh,
    setRunningSessionsOpen,
    handleOpenUpdate,
    handleDisconnectFromMenu,
    requestShutdown: shutdown.requestShutdown,
    handleNewShellSession,
    handleNewSerialSession,
    onMoveBy,
    openConnectionEditorTab,
    startRename: () => startRename(agent.id),
    requestDelete: () => requestDelete(headerRowRef.current),
    setAllFoldersExpanded: tree.setAllFoldersExpanded,
    takeReasonStep,
  };
  const runRequest = useCallback(
    (kind: AgentRowRequestKind) => {
      if (kind === "disconnect") return handleDisconnectFromMenu();
      void agentRowActionDeed(kind, {
        handleConnect,
        handleCancelConnect,
        handleStopReconnecting,
        handleNewConnection,
        handleOpenUpdate,
        openSetupDialog,
      })();
    },
    [
      handleDisconnectFromMenu,
      handleConnect,
      handleCancelConnect,
      handleStopReconnecting,
      handleNewConnection,
      handleOpenUpdate,
      openSetupDialog,
    ]
  );
  useAgentRowRequest(agent.id, runRequest);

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
      className={`connection-list__group${expanded ? " connection-list__group--expanded" : ""}`}
      style={style}
      data-testid={`agent-node-${agent.id}`}
      {...{ [AGENT_NODE_ATTRIBUTE]: agent.id }}
      // Inside the Remote agents tree only its header and tree rows count.
      role={section.inSection ? "none" : undefined}
    >
      <AgentHeader
        agent={shownAgent}
        reorder={headerReorder}
        onKeyDown={handleHeaderKeyDown}
        details={headerDetails}
        reason={headerReason}
        mark={headerMark}
        agentNameHighlight={agentNameHighlight}
        rename={renaming.fieldFor(agent.id, agent.name)}
        rowRef={setHeaderRow}
        tabStop={section.stop === "header"}
        onFocus={onHeaderFocus}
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
          updateRequired,
          canReplaceUnverified: agent.unverifiedInstall === true,
          canMoveUp,
          canMoveDown,
          hasFolders: agentFolders.length > 0,
          reasonSteps,
        }}
        actions={headerActions}
      />

      {failureReason && (
        <AgentReasonLine agentId={agent.id} reason={failureReason} onStep={handleFailureStep} />
      )}

      {/* Why a connected agent is red and the fix, as a failed connect's line (#8268). */}
      {updateReason && (
        <AgentReasonLine agentId={agent.id} reason={updateReason} onStep={handleUpdateStep} />
      )}

      {stalled && (
        <AgentSetupStallLine
          agentId={agent.id}
          host={agent.config.host}
          quietFor={stalled.quietFor}
          stall={stall}
        />
      )}

      {/* Deferred-update strip (#1352): full width under the row, never
          inside it (#5821); its row says it and its menu has its steps (#9377). */}
      {updateStrip.element}

      {/* A root service an earlier setup left on the host (#7858): an agent
          state the backend keeps, so it shows whatever the connection state
          until a setup or update finds the service gone. */}
      {agent.legacyServiceCommand && (
        <AgentLegacyServiceStrip
          agentId={agent.id}
          agentName={agent.name}
          command={agent.legacyServiceCommand}
          onSetupAgent={() => openSetupDialog("setup")}
          setupRunning={setupRunning}
          // Under the agent's tree row: its row says it, its menu has the steps (#9377).
          inTree
        />
      )}

      <AgentNodeDialogs
        agent={agent}
        agentVersion={agentVersion}
        desktopVersion={desktopVersion}
        deleteDialog={agentDelete.dialog}
        runningSessionsOpen={runningSessionsOpen}
        setRunningSessionsOpen={setRunningSessionsOpen}
        handleAttachSession={handleAttachSession}
        connection={connection}
        failure={failure}
        shutdown={shutdown}
        update={update}
        definitionActions={definitionActions}
      />

      {expanded && (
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
                updateRequired={updateRequired}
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
                matchNames={offlineMatchNames}
                onConnect={() => void handleConnect()}
              />
            )}
          </AgentRootDropZone>
        </AgentChangesBlockedContext.Provider>
      )}
    </div>
  );
}
