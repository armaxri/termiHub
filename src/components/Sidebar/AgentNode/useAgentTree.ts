import { useCallback, useMemo } from "react";
import { useDndMonitor } from "@dnd-kit/core";
import { folderMoveTargets } from "@/utils/connectionKeyboardMove";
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
  bucketAgentTree,
  NO_AGENT_DEFINITIONS,
  NO_AGENT_FOLDERS,
  type AgentTreeNavProps,
} from "./agentTreeModel";
import type { AgentSessionGroups } from "../splitAgentSessions";
import { type AgentDefinitionActions } from "./useAgentDefinitionActions";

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

  return {
    filter,
    treeBuckets,
    visibleRootFolders,
    visibleRootDefinitions,
    hasFilterMatches,
    rootNames,
    selectedDefIds,
    dragSelection,
    handleTreeAreaClick,
    activeIndex,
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
