import { useCallback, useMemo } from "react";
import { useDndMonitor, type DragEndEvent } from "@dnd-kit/core";
import { folderMoveTargets } from "@/utils/connectionKeyboardMove";
import { handleFolderTreeKey } from "@/hooks/folderTreeKeys";
import { useFolderRename, type FolderRenameActions } from "@/hooks/useFolderRename";
import type { FolderMoveActions } from "../FolderMoveMenuItems";
import { extendSelectionDelta, isForeignEscape, isToggleSelectKey } from "../connectionSelection";
import {
  folderDropRefusal,
  folderMoveTargetsFor,
  folderSubtreeIds,
  resolveFolderDrop,
} from "@/utils/folderMove";
import { itemCountsByFolder } from "@/utils/folderTree";
import { refuseAgentChangeWhileReconnecting } from "@/utils/agentReconnectingGate";
import { useAppStore } from "@/store/appStore";
import { RemoteAgentDefinition } from "@/types/connection";
import { AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";
import { useTreeSelection } from "@/hooks/useTreeSelection";
import { useRovingListNav } from "@/hooks/useRovingListNav";
import { filterAgentTree } from "@/utils/agentTreeSearch";
import { computeAgentTreeNodes, type AgentVisibleNode } from "@/utils/computeAgentTreeNodes";
import { type OpenableAgentSession } from "@/utils/sessionBoundDefinition";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import { useStableCallback } from "@/hooks/useStableCallback";
import {
  AGENT_FOLDER_DRAG_TYPE,
  AGENT_FOLDER_DROP_TYPE,
  AGENT_ROOT_DROP_TYPE,
  bucketAgentTree,
  NO_AGENT_DEFINITIONS,
  NO_AGENT_FOLDERS,
  type AgentTreeNavProps,
} from "./agentTreeModel";
import type { AgentSessionGroups } from "../splitAgentSessions";
import { type AgentDefinitionActions } from "./useAgentDefinitionActions";
import { handleAgentTreeEdgeKey } from "./agentSectionKeys";

/** Inputs of {@link useAgentTree}. */
export interface AgentTreeOptions {
  agent: RemoteAgentDefinition;
  /** Active search query (empty = no filter). */
  filterQuery: string;
  /** The normalized query the rows highlight (#6848). */
  highlightQuery: string;
  /** Whether the agent renders its tree (connected or reconnecting). */
  treeActive: boolean;
  sessionGroups: AgentSessionGroups;
  agentFolders: AgentFolderInfo[];
  agentDefinitions: AgentDefinitionInfo[];
  handleAttachSession: (session: OpenableAgentSession) => void;
  definitionActions: AgentDefinitionActions;
  /** The agent is reconnecting and refuses changes (#7346). */
  changesBlocked?: boolean;
  /**
   * Whether the tree holds its section's one Tab stop (#8593): when not, none
   * of its rows is a Tab stop. Default `true` (an agent on its own).
   */
  ownsTabStop?: boolean;
  /** A row of the tree gained focus: the tree takes the section's Tab stop. */
  onRowFocus?: () => void;
}

/**
 * An agent's saved-connection tree: its search filter, the flattened visible
 * rows behind roving keyboard navigation (#1379), the multi-selection, moves
 * to a folder (#4641) and row handlers with stable identities (#6623).
 */
export function useAgentTree({
  agent,
  filterQuery,
  highlightQuery,
  treeActive,
  sessionGroups,
  agentFolders,
  agentDefinitions,
  handleAttachSession,
  definitionActions,
  changesBlocked = false,
  ownsTabStop = true,
  onRowFocus,
}: AgentTreeOptions) {
  const {
    handleOpenDefinition,
    handleNewConnection,
    handleEditDefinition,
    handleDuplicateDefinition,
    handleNetworkTool,
    handleStartPersistent,
    handleAttachPersistent,
    handleStopPersistent,
  } = definitionActions;
  // Folders and definitions by parent, once per change of the lists (#6623).
  const treeBuckets = useMemo(
    () => bucketAgentTree(agentFolders, agentDefinitions),
    [agentFolders, agentDefinitions]
  );
  const rootFolders = treeBuckets.foldersByParent.get(null) ?? NO_AGENT_FOLDERS;
  const rootDefinitions = treeBuckets.definitionsByFolder.get(null) ?? NO_AGENT_DEFINITIONS;

  const toggleAgentFolder = useAppStore((s) => s.toggleAgentFolder);
  const setAgentFoldersExpanded = useAppStore((s) => s.setAgentFoldersExpanded);
  const updateAgentFolder = useAppStore((s) => s.updateAgentFolder);
  const moveAgentFolder = useAppStore((s) => s.moveAgentFolder);
  // How many saved connections each folder holds, subfolders included: a
  // closed folder shows it, as in every foldered list (#7907).
  const folderCounts = useMemo(
    () => itemCountsByFolder(agentFolders, agentDefinitions),
    [agentFolders, agentDefinitions]
  );

  // Live search filter over this agent's saved definitions (auto-expands
  // matching folders). `null` when the query is empty. Sessions are live, not
  // saved entries, so they are never filtered out.
  const filter = useMemo(
    () => filterAgentTree(filterQuery, agentFolders, agentDefinitions),
    [filterQuery, agentFolders, agentDefinitions]
  );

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
    toggleItem: toggleDefSelected,
    extendTo: extendDefSelection,
    selectAll: selectAllDefs,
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
  // Alt+click sets the folder's whole subtree the same way (#6842).
  const handleToggleFolder = useCallback(
    (folderId: string, subtree = false) => {
      if (filter) return;
      if (!subtree) {
        toggleAgentFolder(agent.id, folderId);
        return;
      }
      const folder = agentFolders.find((f) => f.id === folderId);
      if (!folder) return;
      setAgentFoldersExpanded(
        agent.id,
        [...folderSubtreeIds(agentFolders, folderId)],
        !folder.isExpanded
      );
    },
    [filter, toggleAgentFolder, setAgentFoldersExpanded, agentFolders, agent.id]
  );
  // Collapse all / Expand all of the agent's "…" menu (#7986).
  const setAllFoldersExpanded = useCallback(
    (expanded: boolean) =>
      setAgentFoldersExpanded(
        agent.id,
        agentFolders.map((f) => f.id),
        expanded
      ),
    [setAgentFoldersExpanded, agent.id, agentFolders]
  );

  // The one folder rename (#5233, #7907): the menu's Rename and F2. Refused,
  // saying why, while the agent reconnects (#7346).
  // Stable, so the rename actions (and with them every memoised folder row)
  // keep their identity across renders (#6623).
  const renameFolder = useStableCallback(
    (folder: AgentFolderInfo) =>
      void updateAgentFolder(agent.id, { id: folder.id, name: folder.name })
  );
  const folderRenameBase = useFolderRename({
    folders: agentFolders,
    updateFolder: renameFolder,
    getNodeIndex,
    focusRow,
  });
  const folderRename = useMemo<FolderRenameActions<AgentFolderInfo>>(
    () => ({
      ...folderRenameBase,
      start: (folderId: string) => {
        if (refuseAgentChangeWhileReconnecting(changesBlocked)) return;
        folderRenameBase.start(folderId);
      },
    }),
    [folderRenameBase, changesBlocked]
  );

  // The folder moves (#6839, #7907): Move to folder ▸ and the drag. The agent
  // keeps its folders in name order (#7496), so there is no Move up / down.
  const folderMoves = useMemo<FolderMoveActions>(
    () => ({
      targetsFor: (folderId) => folderMoveTargetsFor(agentFolders, folderId),
      canMoveBy: () => false,
      moveBy: () => {},
      moveTo: (folderId, parentId) => {
        if (refuseAgentChangeWhileReconnecting(changesBlocked)) return;
        void moveAgentFolder(agent.id, folderId, parentId);
      },
      subtreeIds: (folderId) => folderSubtreeIds(agentFolders, folderId),
      dropRefusal: (folderId, overId) =>
        folderDropRefusal(agentFolders, folderId, { id: overId, type: "folder" }),
      nameOrdered: true,
    }),
    [agentFolders, moveAgentFolder, agent.id, changesBlocked]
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

  // A folder of this agent dropped on another of its folders nests there, on
  // the agent's own space it goes to the top level (#7986), as in every
  // foldered list. Saved connections dropped on a folder: see ConnectionList.
  const dropFolder = useStableCallback((event: DragEndEvent) => {
    const { active, over } = event;
    const data = active.data.current;
    if (!over || data?.type !== AGENT_FOLDER_DRAG_TYPE || data.agentId !== agent.id) return;
    const overData = over.data.current;
    if (overData?.agentId !== agent.id) return;
    const folderId = String(data.folderId);
    const target =
      overData.type === AGENT_ROOT_DROP_TYPE
        ? { id: "root" }
        : overData.type === AGENT_FOLDER_DROP_TYPE
          ? { id: String(overData.folderId), type: "folder" }
          : null;
    const placement = target ? resolveFolderDrop(agentFolders, folderId, target) : null;
    if (placement) folderMoves.moveTo(folderId, placement.parentId);
  });

  useDndMonitor({
    onDragEnd(event) {
      if (
        event.active.data.current?.type === "agent-connection" &&
        event.active.data.current?.agentId === agent.id
      ) {
        clearDefSelection();
      }
      dropFolder(event);
    },
  });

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
        onSelectAll: selectAllDefs,
        onClearSelection: clearDefSelection,
        getAnchorIndex: () => -1,
        onSelectRange: () => {},
        onSelectSingle: () => {},
      }),
    [makeKeyDownHandler, activateNode, clearDefSelection, selectAllDefs]
  );

  // Per-row keydown: tree-specific keys (expand/collapse, move to parent/child,
  // Space to activate) are handled here; everything else delegates to the
  // shared roving-nav handler.
  const handleTreeKeyDown = useCallback(
    (event: React.KeyboardEvent, nodeId: string) => {
      // An Escape a dialog, menu or field handled is not the tree's (#9721).
      if (isForeignEscape(event)) return;
      const index = getNodeIndex(nodeId);
      const node = visibleNodes[index];
      if (!node) return;
      // Keyboard multi-select (#6838, APG tree), as in the connection tree:
      // Shift+Up/Down extends the selection to the next row, Ctrl/Cmd+Space
      // toggles the focused saved connection.
      const extendDelta = extendSelectionDelta(event);
      if (extendDelta !== null) {
        event.preventDefault();
        const nextIndex = index + extendDelta;
        const next = visibleNodes[nextIndex];
        if (!next) return;
        focusRow(nextIndex);
        if (next.kind === "definition") {
          extendDefSelection(next.id, node.kind === "definition" ? node.id : null);
        }
        return;
      }
      if (isToggleSelectKey(event)) {
        event.preventDefault();
        if (node.kind === "definition") toggleDefSelected(node.id);
        return;
      }
      // The keys that leave the tree for its agent's header or the next
      // agent: the Remote agents section is one tree (#8593).
      if (
        handleAgentTreeEdgeKey(event, {
          index,
          count: visibleNodes.length,
          hasParent: node.parentId !== null,
          openFolder: node.kind === "folder" && node.isExpanded,
        })
      )
        return;
      // The folder keys every foldered tree shares (#7907).
      if (
        handleFolderTreeKey(event, {
          nodes: visibleNodes,
          index,
          toggleFolder: handleToggleFolder,
          focusRow,
        })
      )
        return;
      switch (event.key) {
        case " ": {
          event.preventDefault();
          activateNode(node);
          return;
        }
        default:
          rovingKeyDown(event);
      }
    },
    [
      visibleNodes,
      getNodeIndex,
      focusRow,
      activateNode,
      rovingKeyDown,
      handleToggleFolder,
      extendDefSelection,
      toggleDefSelected,
    ]
  );

  // Sync the roving active index when a row gains DOM focus (Tab, click).
  const handleRowFocus = useCallback(
    (index: number) => {
      setActiveIndex(index);
      onRowFocus?.();
    },
    [setActiveIndex, onRowFocus]
  );
  // The tree's Tab stop: none while another row of the section holds it (#8593).
  const tabStopIndex = ownsTabStop ? activeIndex : -1;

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
    activeIndex: tabStopIndex,
    getNodeIndex,
    getRowRef,
    onTreeKeyDown: stableTreeKeyDown,
    onRowFocus: handleRowFocus,
    onToggleFolder: stableToggleFolder,
  };

  return {
    filter,
    treeBuckets,
    folderCounts,
    folderRename,
    folderMoves,
    setAllFoldersExpanded,
    clearDefSelection,
    visibleRootFolders,
    visibleRootDefinitions,
    hasFilterMatches,
    rootNames,
    selectedDefIds,
    dragSelection,
    handleTreeAreaClick,
    activeIndex: tabStopIndex,
    rowCount: visibleNodes.length,
    getNodeIndex,
    getRowRef,
    handleTreeKeyDown,
    handleRowFocus,
    treeNav,
    agentFolderTargets,
    stableOpenDefinition,
    stableNewConnection,
    stableEditDefinition,
    stableDuplicateDefinition,
    stableNetworkTool,
    stableDefClick,
    stableStartPersistent,
    stableAttachPersistent,
    stableStopPersistent,
    stableMoveDefinitionToFolder,
    stableTreeKeyDown,
  };
}

/** What {@link useAgentTree} returns. */
export type AgentTree = ReturnType<typeof useAgentTree>;
