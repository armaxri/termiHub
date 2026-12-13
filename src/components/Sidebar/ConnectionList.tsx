import { memo, useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import { useStableCallback } from "@/hooks/useStableCallback";
import { FOLDER_DRAG_TYPE, TreeDragSourceProvider, useTreeDragSource } from "./treeDragSource";
import { FolderMoveMenuItems, type FolderMoveActions } from "./FolderMoveMenuItems";
import { ConnectionFileMenuItems } from "./ConnectionFileMenuItems";
import {
  folderMoveTargetsFor,
  folderNeighbourPlacement,
  folderSubtreeIds,
  folderDropRefusal,
  resolveFolderDrop,
} from "@/utils/folderMove";
import {
  DndContext,
  DragOverlay,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  pointerWithin,
  DragEndEvent,
  DragOverEvent,
  DragStartEvent,
} from "@dnd-kit/core";
import { ReleaseScopedPointerSensor } from "@/utils/releaseScopedPointerSensor";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import {
  FolderPlus,
  Plus,
  Play,
  Pencil,
  Trash2,
  Copy,
  CopyPlus,
  ClipboardPaste,
  Activity,
  Server,
  Route,
  Link,
  Square,
  Puzzle,
  ArrowUp,
  ArrowDown,
  FolderInput,
  Folder,
  Palette,
  ArrowDownAZ,
  Waypoints,
  Star,
} from "lucide-react";
import { connectionCountsByFolder } from "@/utils/connectionTreeTools";
import { EmptyFolderHint } from "./EmptyFolderHint";
import { useAppStore, getActiveTab } from "@/store/appStore";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import {
  browseFilesOf,
  connectionFileActions,
  openTabOfConnection,
  openTransferViewOf,
} from "@/utils/connectionFileActions";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { SavedConnection, ConnectionFolder } from "@/types/connection";
import { type AgentDefinitionInfo } from "@/services/api";
import { newId } from "@/services/transport/ids";
import {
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
import { ConnectionIcon, FolderIcon } from "@/utils/connectionIcons";
import { FolderAppearanceDialog } from "./FolderAppearanceDialog";
import { BulkEditConnectionsDialog } from "./BulkEditConnectionsDialog";
import { bulkEditLabel, useBulkEditRequest } from "./bulkEditRequest";
import { Button, Tooltip, SearchInput, EmptyState, SidebarEmptyState } from "@/components/ui";
import { ConnectionsEmptyState } from "./ConnectionsEmptyState";
import { REMOTE_AGENTS_PURPOSE } from "./remoteAgentsCopy";
import { useGuardedConnect } from "@/hooks/useGuardedConnect";
import { useSectionResize } from "@/hooks/useSectionResize";
import { useTreeSelection } from "@/hooks/useTreeSelection";
import { SelectionCountLine } from "./SelectionCountLine";
import { useConnectionClipboard, type ConnectionClipboardActions } from "./useConnectionClipboard";
import {
  bulkCountFor,
  bulkNamesList,
  extendSelectionDelta,
  isToggleSelectKey,
  modKeyHint,
} from "./connectionSelection";
import {
  useSidebarFollowsActiveTab,
  revealConnectionRow,
  connectionAncestorFolderIds,
} from "@/hooks/useSidebarFollowsActiveTab";
import { useRovingListNav } from "@/hooks/useRovingListNav";
import { computeVisibleTreeNodes, type VisibleTreeNode } from "@/utils/computeVisibleTreeNodes";
import { experimentalTypeIds } from "@/utils/experimentalTypes";
import { pluginConnectionIssue } from "@/utils/pluginConnectionTypes";
import {
  connectionMatchField,
  filterConnectionTree,
  findMatchRange,
  matchCountLabel,
  type ConnectionTreeFilter,
} from "@/utils/connectionSearch";
import { connectionConfigHost } from "@/utils/connectionConfigFields";
import { connectionConfigFields } from "@/utils/connectionConfigFields";
import {
  CONNECTION_NETWORK_TOOLS,
  connectionNetworkTarget,
  connectionOffersNewTunnel,
  connectionToolPrefill,
} from "@/utils/networkToolActions";
import type { NetworkTool } from "@/types/terminal";
import {
  agentNameMatchesQuery,
  agentTreeHasMatch,
  filterAgentTree,
  type AgentTreeFilter,
} from "@/utils/agentTreeSearch";
import {
  getJumpHosts,
  jumpHostTooltip,
  jumpHostGatewayConnection,
  findJumpHostDependents,
  findFileRouteDependents,
} from "@/utils/jumpHost";
import {
  automationDependentsSentence,
  connectAutomationsLine,
  findAutomationDependents,
  hasAutomationDependents,
} from "@/utils/automationDependents";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import {
  captureNeighborFocus,
  handleTreeRowActionKey,
  rescueFocusAfterRemoval,
  treeRowKeyShortcuts,
  type FocusTarget,
} from "@/utils/treeRowKeys";
import { localKeyShortcut } from "@/services/localKeys";
import { folderDeleteMessage } from "./folderDeleteMessage";
import {
  persistUndoableDeleteOptOut,
  useUndoableDeleteOptOut,
} from "@/hooks/useUndoableDeleteOptOut";
import { AgentNode } from "./AgentNode";
import { subscribeRemoteAgentReveal } from "./remoteAgentReveal";
import { ConnectionPathDialog } from "./ConnectionPathDialog";
import { InlineFolderInput } from "./InlineFolderInput";
import { useOpenAfterMenuClose } from "./useOpenAfterMenuClose";
import {
  useConnectionFolderRename,
  type ConnectionFolderRenameActions,
} from "./useConnectionFolderRename";
import {
  TreeFolderRow,
  TreeItemRow,
  TreeLabel,
  treeItemPaddingLeft,
  treeRowPaddingLeft,
} from "./TreeRow";
import { SidebarGroupHeader } from "./SidebarGroupHeader";
import { FavoriteToggleButton } from "./FavoriteToggleButton";
import { FavoritesGroup } from "./FavoritesGroup";
import {
  bulkFavoriteLabel,
  bulkFavoriteUnstars,
  favoriteEntries,
  favoriteToggleLabel,
  setConnectionsFavorite,
  toggleConnectionFavorite,
} from "@/utils/connectionFavorites";
import { ConnectionsNewMenu } from "./ConnectionsNewMenu";
import { ConnectionsTreeMenu } from "./ConnectionsTreeMenu";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import "./ConnectionList.css";
import { isImeComposing } from "@/utils/imeComposition";
import { resolveConnectionDrop } from "@/utils/connectionDropTarget";
import { startSavedPersistentSession } from "@/utils/startSavedPersistentSession";
import { ConfirmStopSessionDialog } from "./ConfirmStopSessionDialog";
import {
  agentReorderIndices,
  connectionReorderIndices,
  folderMoveTargets,
  moveShortcutDelta,
  moveShortcutHint,
  type FolderMoveTarget,
} from "@/utils/connectionKeyboardMove";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { IMPORT_FROM_TOOL_ANCHOR } from "@/components/Settings/settingsAnchors";
import { useWindowEmpty } from "@/store/layoutSelectors";
/**
 * Keyboard / menu alternatives to dragging a connection in the tree (#4528):
 * Move Up / Move Down within its folder and Move to Folder. They reuse the
 * store actions the drag path calls.
 */
interface ConnectionMoveActions {
  /** Every folder, in tree order, for the Move to Folder submenu. */
  folderTargets: FolderMoveTarget[];
  /** Whether the connection can move one place up (`-1`) or down (`1`). */
  canMoveBy: (connectionId: string, delta: -1 | 1) => boolean;
  /** Move the connection one place up or down among its siblings. */
  moveBy: (connectionId: string, delta: -1 | 1) => void;
  /** Move the connection (or the multi-selection holding it) into a folder; `null` = top level. */
  moveToFolder: (connectionId: string, folderId: string | null) => void;
  /** Drag, menu and keyboard moves for folder rows (#6839). */
  folders: FolderMoveActions;
  /** Copy and Paste of connections between folders (#6841). */
  clipboard: ConnectionClipboardActions;
}

/** Whether the saved connections hold a match for `filter` (a folder name counts, #6840). */
function savedMatch(filter: ConnectionTreeFilter): boolean {
  return filter.matchingConnectionIds.size > 0 || filter.matchedFolderIds.size > 0;
}

/**
 * Shared keyboard-navigation / filter plumbing threaded through the tree so
 * every row participates in roving-tabindex focus and search filtering (#1356).
 *
 * Roving-tabindex focus + type-ahead are driven by the shared
 * {@link useRovingListNav} hook over the flattened visible node list; these
 * props expose the pieces each row needs to take part.
 */
interface TreeNavProps {
  /** Active search filter, or `null` when no query is entered. */
  filter: ConnectionTreeFilter | null;
  /**
   * Folders enclosing the active tab's saved connection (#5706). A collapsed one
   * is marked as containing the active connection.
   */
  activeConnectionFolderIds: ReadonlySet<string>;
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
  /** Keyboard / menu move commands for connection rows (#4528). */
  moveActions: ConnectionMoveActions;
  /** Inline rename for folder rows (#5233). */
  folderRename: ConnectionFolderRenameActions;
}

/**
 * The tree's folders and connections bucketed by parent folder (#6585), built
 * once per change of the lists, so a folder finds its children by lookup
 * instead of filtering every connection on every render. Key `null` = root.
 */
interface TreeBuckets {
  connectionsByFolder: ReadonlyMap<string | null, SavedConnection[]>;
  foldersByParent: ReadonlyMap<string | null, ConnectionFolder[]>;
  /** Connections in each folder, its subfolders included (#6842). */
  countsByFolder: ReadonlyMap<string, number>;
}

const NO_CONNECTIONS: SavedConnection[] = [];

/**
 * The pointer sensor's options, one object for every render (#6585): dnd-kit
 * memoises a sensor on its options' identity, and a new sensor hands every
 * draggable row a new internal context, so each row would re-render.
 */
const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 8 } };
const NO_FOLDERS: ConnectionFolder[] = [];

function bucketTree(folders: ConnectionFolder[], connections: SavedConnection[]): TreeBuckets {
  const connectionsByFolder = new Map<string | null, SavedConnection[]>();
  for (const connection of connections) {
    const bucket = connectionsByFolder.get(connection.folderId);
    if (bucket) bucket.push(connection);
    else connectionsByFolder.set(connection.folderId, [connection]);
  }
  const foldersByParent = new Map<string | null, ConnectionFolder[]>();
  for (const folder of folders) {
    const bucket = foldersByParent.get(folder.parentId);
    if (bucket) bucket.push(folder);
    else foldersByParent.set(folder.parentId, [folder]);
  }
  const countsByFolder = connectionCountsByFolder(folders, connections);
  return { connectionsByFolder, foldersByParent, countsByFolder };
}

interface TreeNodeProps extends TreeNavProps {
  folder: ConnectionFolder;
  buckets: TreeBuckets;
  /** Toggle a folder; `subtree` (Alt+click) sets its whole subtree the same way (#6842). */
  onToggle: (folderId: string, subtree?: boolean) => void;
  /** Connect; `onOpened` gets the opened tab (#7099). */
  onConnect: (connection: SavedConnection, onOpened?: (tabId: string) => void) => void;
  onEdit: (connectionId: string) => void;
  onDelete: (connectionId: string) => void;
  onDuplicate: (connectionId: string) => void;
  /** Open a network tool on the connection's host (#6833). */
  onNetworkTool: (connection: SavedConnection, tool: NetworkTool) => void;
  onDeleteFolder: (folderId: string) => void;
  onCreateSubfolder: (parentId: string, name: string) => void;
  onNewConnectionInFolder: (folderId: string) => void;
  /** Open the folder Appearance dialog (#5020). */
  onFolderAppearance: (folderId: string) => void;
  selectedConnectionIds: Set<string>;
  onConnectionClick: (connectionId: string, event: React.MouseEvent) => void;
  depth: number;
  /** The names shown at this folder's level, for its label's cut (#6461). */
  siblingNames?: readonly string[];
}

const TreeNode = memo(function TreeNode({
  folder,
  buckets,
  onToggle,
  onConnect,
  onEdit,
  onDelete,
  onDuplicate,
  onNetworkTool,
  onDeleteFolder,
  onCreateSubfolder,
  onNewConnectionInFolder,
  onFolderAppearance,
  selectedConnectionIds,
  onConnectionClick,
  depth,
  filter,
  activeConnectionFolderIds,
  activeIndex,
  getNodeIndex,
  getRowRef,
  onTreeKeyDown,
  onRowFocus,
  moveActions,
  folderRename,
  siblingNames,
}: TreeNodeProps) {
  const [creatingSubfolder, setCreatingSubfolder] = useState(false);
  const sortFolderByName = useAppStore((s) => s.sortFolderByName);
  // Under an active filter, matched folders are force-expanded regardless of
  // their stored state (auto-expand matches).
  const expanded = filter ? filter.visibleFolderIds.has(folder.id) : folder.isExpanded;
  // The input opens only once the menu has closed, or the menu's focus return
  // blurs (and so cancels) it (#5323).
  const subfolderMenu = useOpenAfterMenuClose(() => setCreatingSubfolder(true));
  const childFolders = buckets.foldersByParent.get(folder.id) ?? NO_FOLDERS;
  const connections = buckets.connectionsByFolder.get(folder.id) ?? NO_CONNECTIONS;
  const visibleChildFolders = useMemo(
    () => (filter ? childFolders.filter((f) => filter.visibleFolderIds.has(f.id)) : childFolders),
    [filter, childFolders]
  );
  const visibleConnections = useMemo(
    () =>
      filter ? connections.filter((c) => filter.matchingConnectionIds.has(c.id)) : connections,
    [filter, connections]
  );
  // The names its children show side by side: each is cut against them (#6461).
  // The list keeps its identity while the names do, so the level is split once
  // and each row only looks its name up (#6585).
  const childNames = useSiblingNames(
    visibleChildFolders.map((f) => f.name),
    visibleConnections.map((c) => c.name)
  );

  const { setNodeRef, isOver } = useDroppable({
    id: folder.id,
    data: { type: "folder" },
  });
  // A folder row is also draggable (#6839): dropped on another folder it nests
  // there, dropped on the tree's empty space it moves to the top level. The
  // subtree it cannot go into is worked out only when a drag starts.
  const subtreeIds = moveActions.folders.subtreeIds;
  const {
    attributes: dragAttributes,
    listeners: dragListeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: `folder-drag:${folder.id}`,
    data: {
      type: FOLDER_DRAG_TYPE,
      folder,
      blockedFolderIds: () => subtreeIds(folder.id),
    },
  });
  const rowIndex = getNodeIndex(folder.id);
  const rowRef = getRowRef(rowIndex);
  // Merge the droppable, draggable and roving-nav refs so the folder button is
  // a drop target, a drag handle and a focusable roving-tabindex row.
  const setRowNode = useCallback(
    (el: HTMLButtonElement | null) => {
      setNodeRef(el);
      setDragRef(el);
      rowRef(el);
    },
    [setNodeRef, setDragRef, rowRef]
  );
  const drag = useTreeDragSource();
  // A refused target says why (#6895): itself, a subfolder, or a same-named
  // sibling. Worked out only for the row the folder is over.
  const folderDragRefused =
    isOver &&
    drag.type === FOLDER_DRAG_TYPE &&
    (!!drag.blockedFolderIds?.has(folder.id) ||
      (!!drag.folderId && moveActions.folders.dropRefusal(drag.folderId, folder.id) !== null));
  const isConnectionOver =
    isOver && drag.type !== "agent" && drag.type !== "agent-connection" && !folderDragRefused;

  return (
    <div className="connection-tree__node" role="none">
      {folderRename.renamingId === folder.id ? (
        <InlineFolderInput
          depth={depth}
          initialName={folder.name}
          ariaLabel={`Rename folder ${folder.name}`}
          validate={(name) => folderRename.validate(folder, name)}
          onConfirm={(name) => folderRename.commit(folder, name)}
          onCancel={(reason) => folderRename.cancel(folder, reason)}
        />
      ) : (
        <ContextMenuRoot>
          <ContextMenuTrigger asChild>
            <TreeFolderRow
              buttonRef={setRowNode}
              label={folder.name}
              labelSiblings={siblingNames}
              labelHighlight={
                filter?.matchedFolderIds.has(folder.id)
                  ? findMatchRange(folder.name, filter.query)
                  : null
              }
              icon={<FolderIcon iconColor={folder.iconColor} iconEmoji={folder.iconEmoji} />}
              expanded={expanded}
              indentPx={treeRowPaddingLeft(depth)}
              ariaLevel={depth + 1}
              tabIndex={rowIndex === activeIndex ? 0 : -1}
              dropOver={isConnectionOver}
              dropRefused={folderDragRefused}
              dragging={isDragging}
              dragAttributes={dragAttributes}
              dragListeners={dragListeners}
              testId={`folder-toggle-${folder.id}`}
              containsActiveLabel={
                !expanded && activeConnectionFolderIds.has(folder.id)
                  ? "Contains the active connection"
                  : undefined
              }
              count={expanded ? undefined : (buckets.countsByFolder.get(folder.id) ?? 0)}
              onClick={(e) => onToggle(folder.id, e.altKey)}
              onKeyDown={(e) => onTreeKeyDown(e, folder.id)}
              onFocus={() => onRowFocus(rowIndex)}
              aria-keyshortcuts={treeRowKeyShortcuts({ rename: true, delete: true })}
            />
          </ContextMenuTrigger>
          <ContextMenuContent
            onCloseAutoFocus={(event) => {
              moveActions.clipboard.onMenuCloseAutoFocus(event);
              subfolderMenu.onCloseAutoFocus(event);
            }}
          >
            <MenuItem
              onSelect={() => onNewConnectionInFolder(folder.id)}
              data-testid="context-folder-new-connection"
            >
              <Plus size={ICON_SIZE.sm} /> New connection
            </MenuItem>
            <MenuItem
              onSelect={() => {
                subfolderMenu.request();
                // The input renders inside the children, so open the folder.
                if (!expanded) onToggle(folder.id);
              }}
              data-testid="context-folder-new-subfolder"
            >
              <FolderPlus size={ICON_SIZE.sm} /> New subfolder
            </MenuItem>
            <MenuItem
              onSelect={() => onFolderAppearance(folder.id)}
              data-testid="context-folder-appearance"
            >
              <Palette size={ICON_SIZE.sm} /> Appearance…
            </MenuItem>
            <MenuItem
              onSelect={() => folderRename.start(folder.id)}
              shortcut={localKeyShortcut("treeRow", "rename")}
              data-testid="context-folder-rename"
            >
              <Pencil size={ICON_SIZE.sm} /> Rename
            </MenuItem>
            <MenuItem
              onSelect={() => sortFolderByName(folder.id)}
              data-testid="context-folder-sort-by-name"
            >
              <ArrowDownAZ size={ICON_SIZE.sm} /> Sort by name
            </MenuItem>
            <PasteMenuItem
              clipboard={moveActions.clipboard}
              folderId={folder.id}
              testId="context-folder-paste"
            />
            <MenuSeparator />
            <FolderMoveMenuItems folder={folder} actions={moveActions.folders} />
            <MenuSeparator />
            <MenuItem
              danger
              onSelect={() => onDeleteFolder(folder.id)}
              shortcut={localKeyShortcut("treeRow", "delete")}
              data-testid="context-folder-delete"
            >
              <Trash2 size={ICON_SIZE.sm} /> Delete folder
            </MenuItem>
          </ContextMenuContent>
        </ContextMenuRoot>
      )}
      {expanded && (
        <div className="connection-tree__children" role="group">
          {creatingSubfolder && (
            <InlineFolderInput
              depth={depth + 1}
              validate={(name) => folderRename.validateNew(folder.id, name)}
              onConfirm={(name) => {
                onCreateSubfolder(folder.id, name);
                setCreatingSubfolder(false);
              }}
              onCancel={() => setCreatingSubfolder(false)}
            />
          )}
          {visibleChildFolders.map((child) => (
            <TreeNode
              key={child.id}
              folder={child}
              buckets={buckets}
              onToggle={onToggle}
              onConnect={onConnect}
              onEdit={onEdit}
              onDelete={onDelete}
              onDuplicate={onDuplicate}
              onNetworkTool={onNetworkTool}
              onDeleteFolder={onDeleteFolder}
              onCreateSubfolder={onCreateSubfolder}
              onNewConnectionInFolder={onNewConnectionInFolder}
              onFolderAppearance={onFolderAppearance}
              selectedConnectionIds={selectedConnectionIds}
              onConnectionClick={onConnectionClick}
              depth={depth + 1}
              filter={filter}
              activeConnectionFolderIds={activeConnectionFolderIds}
              activeIndex={activeIndex}
              getNodeIndex={getNodeIndex}
              getRowRef={getRowRef}
              onTreeKeyDown={onTreeKeyDown}
              onRowFocus={onRowFocus}
              moveActions={moveActions}
              folderRename={folderRename}
              siblingNames={childNames}
            />
          ))}
          {!filter &&
            !creatingSubfolder &&
            childFolders.length === 0 &&
            connections.length === 0 && (
              <EmptyFolderHint
                depth={depth + 1}
                folderId={folder.id}
                onNewConnection={() => onNewConnectionInFolder(folder.id)}
              />
            )}
          {visibleConnections.map((conn) => {
            const connIndex = getNodeIndex(conn.id);
            return (
              <ConnectionItem
                key={conn.id}
                connection={conn}
                depth={depth + 1}
                siblingNames={childNames}
                filterQuery={filter?.query}
                isSelected={selectedConnectionIds.has(conn.id)}
                bulkCount={bulkCountFor(selectedConnectionIds, conn.id)}
                onConnect={onConnect}
                onEdit={onEdit}
                onDelete={onDelete}
                onDuplicate={onDuplicate}
                onNetworkTool={onNetworkTool}
                onConnectionClick={onConnectionClick}
                rowIndex={connIndex}
                tabStop={connIndex === activeIndex}
                getRowRef={getRowRef}
                onTreeKeyDown={onTreeKeyDown}
                onRowFocus={onRowFocus}
                moveActions={moveActions}
              />
            );
          })}
        </div>
      )}
    </div>
  );
});

interface ConnectionItemProps extends Pick<
  TreeNavProps,
  "getRowRef" | "onTreeKeyDown" | "onRowFocus" | "moveActions"
> {
  /** The row's index in the flattened visible node list. */
  rowIndex: number;
  /** Whether the row is the roving-tabindex stop (`tabIndex` 0). */
  tabStop: boolean;
  connection: SavedConnection;
  depth: number;
  /**
   * A root row: it starts in the folder rows' chevron column, so it lines up
   * with the root folders and never reads as a child of the last expanded
   * folder (#7500, as the agent tree does since #7496). Rows inside a folder
   * keep the chevron column free, so their icons line up with their sibling
   * folders' icons (#640).
   */
  atRoot?: boolean;
  isSelected: boolean;
  /**
   * The size of the multi-selection this row belongs to, or 0 when the row is
   * not part of one (#6838). The menu then names the count and offers only the
   * actions that apply to the whole selection.
   */
  bulkCount: number;
  /** Connect; `onOpened` gets the opened tab (#7099). */
  onConnect: (connection: SavedConnection, onOpened?: (tabId: string) => void) => void;
  onEdit: (connectionId: string) => void;
  onDelete: (connectionId: string) => void;
  onDuplicate: (connectionId: string) => void;
  /** Open a network tool on the connection's host (#6833). */
  onNetworkTool: (connection: SavedConnection, tool: NetworkTool) => void;
  onConnectionClick: (connectionId: string, event: React.MouseEvent) => void;
  /** The names shown at this row's level, for its name's cut (#6461). */
  siblingNames?: readonly string[];
  /** The active filter's normalized query: highlights why the row matched (#6840). */
  filterQuery?: string;
}

/**
 * Why a row matched the filter (#6840): the matched part of its name, and the
 * line under its name — its description, or its host when the match was on
 * the host (which the row does not otherwise show), with the matched part.
 */
function useFilterHit(connection: SavedConnection, filterQuery: string | undefined) {
  return useMemo(() => {
    const field = filterQuery ? connectionMatchField(connection, filterQuery) : null;
    const onHost = field === "host";
    const subline = onHost ? connectionConfigHost(connection.config) : connection.description;
    const query = filterQuery ?? "";
    return {
      onHost,
      subline,
      nameMatch: field === "name" ? findMatchRange(connection.name, query) : null,
      sublineMatch:
        subline && (onHost || field === "description") ? findMatchRange(subline, query) : null,
    };
  }, [connection, filterQuery]);
}

/**
 * A saved connection's row. Memoised (#6585): its parent passes only values
 * and stable callbacks, so a row re-renders only when its own connection,
 * selection, tab stop or name cut changes, not on every tree render.
 */
const ConnectionItem = memo(function ConnectionItem({
  connection,
  depth,
  atRoot = false,
  siblingNames,
  filterQuery,
  isSelected,
  bulkCount,
  onConnect,
  onEdit,
  onDelete,
  onDuplicate,
  onNetworkTool,
  onConnectionClick,
  rowIndex,
  tabStop,
  getRowRef,
  onTreeKeyDown,
  onRowFocus,
  moveActions,
}: ConnectionItemProps) {
  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: connection.id,
    data: { type: "connection", connection },
  });
  // The connection is also a drop target so a connection dragged onto it reorders
  // among its siblings (or moves into its folder across folders) — #2594. Sharing
  // the connection id across the draggable/droppable registries is fine; dnd-kit
  // keys them separately.
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: connection.id,
    data: { type: "connection", connection },
  });
  const drag = useTreeDragSource();
  // A connection is the active drag over this row's drop zone (ignore agent drags,
  // which have their own targets) — drives the reorder drop-indicator styling.
  const isConnectionReorderOver =
    isOver &&
    !isDragging &&
    drag.type === "connection" &&
    drag.connectionFolderId === connection.folderId;
  const rowRef = getRowRef(rowIndex);
  // Merge the draggable + droppable refs with the roving-nav row ref so the
  // connection button is draggable, a drop target, and a focusable roving-tabindex
  // row all at once.
  const setRowNode = useCallback(
    (el: HTMLButtonElement | null) => {
      setDragRef(el);
      setDropRef(el);
      rowRef(el);
    },
    [setDragRef, setDropRef, rowRef]
  );

  // Desktop-local persistent-session wiring (#1881). A saved connection whose
  // type reports the `persistent` capability can run as a background session:
  // it shows the ∞ badge + a run-state dot and gains Start/Attach/Stop controls,
  // mirroring the agent-hosted definitions in AgentNode. Persistence state is
  // keyed by the plain connection id in the store's `persistentSessions` map.
  const persistentCapable = useAppStore(
    (s) =>
      s.connectionTypes.find((t) => t.typeId === connection.config.type)?.capabilities.persistent ??
      false
  );
  const persistentEntry = useAppStore((s) => s.persistentSessions[connection.id]);
  const attachPersistentSession = useAppStore((s) => s.attachPersistentSession);
  const stopPersistentSession = useAppStore((s) => s.stopPersistentSession);

  const runState = persistentEntry?.state ?? null;
  const isPersistentRunning = runState === "running" || runState === "attached";
  const isPersistentTransitioning = runState === "starting" || runState === "stopping";
  const hasPersistentError = runState === "error";
  const isPersistentStopped = !runState || runState === "stopped" || hasPersistentError;

  const handleStartPersistent = useCallback(() => {
    void startSavedPersistentSession(connection.id);
  }, [connection.id]);

  const handleAttachPersistent = useCallback(() => {
    void attachPersistentSession(connection.id);
  }, [attachPersistentSession, connection.id]);

  // A persistent session exists so that it survives, so Stop asks first (#5375).
  const [confirmingStop, setConfirmingStop] = useState(false);
  const handleStopPersistent = useCallback(() => setConfirmingStop(true), []);
  const confirmStopPersistent = useCallback(() => {
    setConfirmingStop(false);
    void stopPersistentSession(connection.id);
  }, [stopPersistentSession, connection.id]);

  // Missing/unavailable plugin marker (#3344). Derived from the backend plugin
  // manager's list, which the store re-fetches on every plugin change, so the
  // marker clears live once the plugin is installed, enabled or trusted. Hidden
  // until the list has loaded once (an empty list then means "unknown").
  const plugins = useAppStore((s) => s.plugins);
  const pluginsLoaded = useAppStore((s) => s.pluginsLoaded);
  const selectPlugin = useAppStore((s) => s.selectPlugin);
  const setSidebarView = useAppStore((s) => s.setSidebarView);
  const openTunnelEditorTab = useAppStore((s) => s.openTunnelEditorTab);
  const pluginIssue = useMemo(
    () => (pluginsLoaded ? pluginConnectionIssue(connection.config.type, plugins) : null),
    [pluginsLoaded, plugins, connection.config.type]
  );
  // Shortcut to fix it: an installed plugin opens its detail tab (enable /
  // trust); a missing one opens the Plugins sidebar to install it.
  const handleManagePlugin = useCallback(() => {
    if (!pluginIssue) return;
    if (pluginIssue.installed) selectPlugin(pluginIssue.pluginId);
    else setSidebarView("plugins");
  }, [pluginIssue, selectPlugin, setSidebarView]);

  const jumpHosts = getJumpHosts(connection.config);
  // Where the connection connects to, for its "Network tools" submenu (#6833).
  const networkTarget = useMemo(
    () =>
      connectionNetworkTarget(connection.config.type, connectionConfigFields(connection.config)),
    [connection.config]
  );
  const filterHit = useFilterHit(connection, filterQuery);
  // What runs when it connects (#7159): a string, so other rows don't re-render.
  const connectLine = useAppStore((s) => connectAutomationsLine(s.automations, connection.id));
  const [showConnectionPath, setShowConnectionPath] = useState(false);
  // "Browse files" and "Open transfer view" (#7099): file-capable types only.
  const connectionTypes = useAppStore((s) => s.connectionTypes);
  const globalFileBrowserEnabled = useProjectedSettings().fileBrowserEnabled;
  const fileActions = useMemo(
    () =>
      connectionFileActions(
        connection.config.type,
        connection.config,
        connectionTypes,
        globalFileBrowserEnabled
      ),
    [connection.config, connectionTypes, globalFileBrowserEnabled]
  );
  const openConnectionTab = useCallback(
    (then: (tabId: string) => void) => onConnect(connection, then),
    [onConnect, connection]
  );

  return (
    <>
      {confirmingStop && (
        <ConfirmStopSessionDialog
          name={connection.name}
          onConfirm={confirmStopPersistent}
          onCancel={() => setConfirmingStop(false)}
        />
      )}
      {showConnectionPath && (
        <ConnectionPathDialog
          open={showConnectionPath}
          connection={connection}
          onClose={() => setShowConnectionPath(false)}
        />
      )}
      <ContextMenuRoot>
        <ContextMenuTrigger asChild>
          <div className="connection-tree__item-row" role="none">
            <TreeItemRow
              buttonRef={setRowNode}
              indentPx={atRoot ? treeRowPaddingLeft(depth) : treeItemPaddingLeft(depth)}
              ariaLevel={depth + 1}
              tabIndex={tabStop ? 0 : -1}
              ariaSelected={isSelected}
              dragging={isDragging}
              selected={isSelected}
              persistent={persistentCapable}
              reorderOver={isConnectionReorderOver}
              unavailable={pluginIssue !== null}
              described={!!filterHit.subline}
              title={
                (pluginIssue
                  ? `${connection.name}: ${pluginIssue.message}`
                  : `Double-click to connect: ${connection.name}`) +
                (connectLine ? `\n${connectLine}` : "")
              }
              testId={`connection-item-${connection.id}`}
              dragAttributes={attributes}
              dragListeners={listeners}
              onClick={(e) => onConnectionClick(connection.id, e)}
              onDoubleClick={() => onConnect(connection)}
              onKeyDown={(e) => onTreeKeyDown(e, connection.id)}
              onFocus={() => onRowFocus(rowIndex)}
              aria-keyshortcuts={treeRowKeyShortcuts({ rename: true, delete: true })}
            >
              <ConnectionIcon
                config={connection.config}
                customIcon={connection.icon}
                iconColor={connection.iconColor}
                iconEmoji={connection.iconEmoji}
                size={ICON_SIZE.md}
                testId={`connection-icon-${connection.id}`}
              />
              {filterHit.subline ? (
                <span className="connection-tree__text">
                  <TreeLabel siblings={siblingNames} highlight={filterHit.nameMatch}>
                    {connection.name}
                  </TreeLabel>
                  <span
                    className="connection-tree__description"
                    data-testid={
                      filterHit.onHost
                        ? `connection-host-match-${connection.id}`
                        : `connection-description-${connection.id}`
                    }
                  >
                    {filterHit.sublineMatch ? (
                      <>
                        {filterHit.subline.slice(0, filterHit.sublineMatch.start)}
                        <mark className="connection-tree__match">
                          {filterHit.subline.slice(
                            filterHit.sublineMatch.start,
                            filterHit.sublineMatch.end
                          )}
                        </mark>
                        {filterHit.subline.slice(filterHit.sublineMatch.end)}
                      </>
                    ) : (
                      filterHit.subline
                    )}
                  </span>
                </span>
              ) : (
                <TreeLabel siblings={siblingNames} highlight={filterHit.nameMatch}>
                  {connection.name}
                </TreeLabel>
              )}
              {pluginIssue && (
                <Tooltip content={pluginIssue.message} side="top">
                  <span
                    className="connection-tree__plugin-missing"
                    role="img"
                    aria-label={pluginIssue.message}
                    data-testid={`connection-plugin-missing-${connection.id}`}
                    data-reason={pluginIssue.reason}
                  >
                    <Puzzle size={ICON_SIZE.xs} aria-hidden="true" />
                  </span>
                </Tooltip>
              )}
              {jumpHosts.length > 0 && (
                // #5850: a route glyph (not a bare '⇆') named in a tooltip and
                // to assistive tech: "Connects via <bastion>".
                <Tooltip content={jumpHostTooltip(jumpHosts)} side="top">
                  <span
                    className="connection-tree__jump-badge"
                    role="img"
                    aria-label={jumpHostTooltip(jumpHosts)}
                    data-testid={`connection-jump-badge-${connection.id}`}
                  >
                    <Route size={ICON_SIZE.xs} aria-hidden="true" data-icon="route" />
                    {jumpHosts.length > 1 && (
                      <span className="connection-tree__jump-count" aria-hidden="true">
                        {jumpHosts.length}
                      </span>
                    )}
                  </span>
                </Tooltip>
              )}
              {/* Persistence surfacing (#2099): normal desktop-local
                  connections (ssh/docker/wsl/serial/local) are multi-instance
                  and die with the window, so they carry NO persistence marker —
                  no ∞, no hourglass, no state dot. The ∞ lives only on agent
                  persistent shells (see AgentNode.tsx). The row shows the name
                  only; the type is the icon (#5757). */}
            </TreeItemRow>
            {/* Beside the row button, not in it (#7270): a button holds no other.
                Left of the star, in the row's flow; Tab reaches each one. */}
            {persistentCapable && !isPersistentTransitioning && (
              <span className="connection-tree__persistent-actions">
                {isPersistentStopped ? (
                  <Tooltip content="Start session" side="top">
                    <Button
                      variant="ghost"
                      size="xs"
                      iconOnly
                      icon={<Play size={ICON_SIZE.xs} />}
                      aria-label="Start session"
                      data-testid={`persistent-start-${connection.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleStartPersistent();
                      }}
                    />
                  </Tooltip>
                ) : (
                  <>
                    <Tooltip content="Attach new tab" side="top">
                      <Button
                        variant="ghost"
                        size="xs"
                        iconOnly
                        icon={<Link size={ICON_SIZE.xs} />}
                        aria-label="Attach new tab"
                        data-testid={`persistent-attach-${connection.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleAttachPersistent();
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
                        data-testid={`persistent-stop-${connection.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleStopPersistent();
                        }}
                      />
                    </Tooltip>
                  </>
                )}
              </span>
            )}
            {/* Beside the row button, not in it: a button holds no other. */}
            <FavoriteToggleButton
              starred={connection.favorite === true}
              onToggle={() => void toggleConnectionFavorite(connection.id)}
              testId={`connection-favorite-${connection.id}`}
            />
            {!persistentCapable && (
              <Tooltip content="Connect" side="right">
                <Button
                  variant="ghost"
                  size="xs"
                  iconOnly
                  className="connection-tree__connect"
                  icon={<Play size={ICON_SIZE.sm} />}
                  aria-label={`Connect to ${connection.name}`}
                  tabIndex={-1}
                  onClick={(e) => {
                    e.stopPropagation();
                    onConnect(connection);
                  }}
                  data-testid={`connection-connect-${connection.id}`}
                />
              </Tooltip>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={moveActions.clipboard.onMenuCloseAutoFocus}>
          {persistentCapable && isPersistentStopped && (
            <MenuItem
              onSelect={handleStartPersistent}
              data-testid="context-connection-start-persistent"
            >
              <Play size={ICON_SIZE.sm} /> Start session
            </MenuItem>
          )}
          {persistentCapable && isPersistentRunning && (
            <>
              <MenuItem
                onSelect={handleAttachPersistent}
                data-testid="context-connection-attach-persistent"
              >
                <Link size={ICON_SIZE.sm} /> Attach new tab
              </MenuItem>
              <MenuItem
                danger
                onSelect={handleStopPersistent}
                data-testid="context-connection-stop-persistent"
              >
                <Square size={ICON_SIZE.sm} /> Stop session
              </MenuItem>
            </>
          )}
          {persistentCapable && !isPersistentTransitioning && <MenuSeparator />}
          <MenuItem
            onSelect={() => onConnect(connection)}
            shortcut={localKeyShortcut("treeRow", "activate")}
            data-testid="context-connection-connect"
          >
            <Play size={ICON_SIZE.sm} /> Connect
          </MenuItem>
          {pluginIssue && (
            <MenuItem onSelect={handleManagePlugin} data-testid="context-connection-manage-plugin">
              <Puzzle size={ICON_SIZE.sm} />{" "}
              {pluginIssue.installed
                ? `Manage plugin '${pluginIssue.pluginName}'`
                : `Install plugin '${pluginIssue.pluginId}'…`}
            </MenuItem>
          )}
          <ConnectionFileMenuItems
            actions={fileActions}
            onBrowseFiles={() =>
              browseFilesOf(openTabOfConnection(connection.id), openConnectionTab)
            }
            onOpenTransferView={() =>
              openTransferViewOf(openTabOfConnection(connection.id), openConnectionTab)
            }
            testIdPrefix="context-connection"
          />
          {networkTarget && (
            <MenuSub>
              <MenuSubTrigger data-testid="context-connection-network-tools">
                <Activity size={ICON_SIZE.sm} /> Network tools
              </MenuSubTrigger>
              <MenuSubContent data-testid="context-connection-network-tools-submenu">
                {CONNECTION_NETWORK_TOOLS.map(({ tool, label, testId }) => (
                  <MenuItem
                    key={tool}
                    onSelect={() => onNetworkTool(connection, tool)}
                    data-testid={`context-connection-${testId}`}
                  >
                    {label}
                  </MenuItem>
                ))}
              </MenuSubContent>
            </MenuSub>
          )}
          {/* A tunnel through this server, without Edit ▸ SSH tunnels (#7089). */}
          {connectionOffersNewTunnel(connection.config.type) && (
            <MenuItem
              onSelect={() => openTunnelEditorTab(null, { sshConnectionId: connection.id })}
              data-testid="context-connection-new-tunnel"
            >
              <Waypoints size={ICON_SIZE.sm} /> New tunnel…
            </MenuItem>
          )}
          {/* F2 opens the connection's editor (#5181), so Edit carries it. */}
          {/* On a multi-selection, Edit changes their shared fields at once (#7231). */}
          {bulkCount > 0 ? (
            <MenuItem
              onSelect={() => {
                const request = useBulkEditRequest.getState();
                request.open(request.selection);
              }}
              data-testid="context-connection-bulk-edit"
            >
              <Pencil size={ICON_SIZE.sm} /> {bulkEditLabel(bulkCount)}
            </MenuItem>
          ) : (
            <MenuItem
              onSelect={() => onEdit(connection.id)}
              shortcut={localKeyShortcut("treeRow", "rename")}
              data-testid="context-connection-edit"
            >
              <Pencil size={ICON_SIZE.sm} /> Edit
            </MenuItem>
          )}
          {/* On a multi-selection, the star acts on all of it too (#7307). */}
          {bulkCount > 0 ? (
            <BulkFavoriteMenuItem />
          ) : (
            <MenuItem
              onSelect={() => void toggleConnectionFavorite(connection.id)}
              data-testid="context-connection-favorite"
            >
              <Star size={ICON_SIZE.sm} /> {favoriteToggleLabel(connection.favorite === true)}
            </MenuItem>
          )}
          {jumpHosts.length > 0 && (
            <>
              <MenuSeparator />
              <MenuItem
                onSelect={() => {
                  // Resolve a saved-connection reference hop against the
                  // unified view (main store + enabled external files), #3620.
                  const gateway = jumpHostGatewayConnection(
                    connection,
                    currentConnectionsView().connections
                  );
                  if (!gateway) return;
                  if ("error" in gateway) {
                    toast.failure({
                      title: "Couldn't open jump host terminal",
                      reason: gateway.error,
                    });
                    return;
                  }
                  onConnect(gateway.connection);
                }}
                data-testid="context-connection-open-jump-host"
              >
                <Server size={ICON_SIZE.sm} /> Open jump host terminal
              </MenuItem>
              <MenuItem
                onSelect={() => setShowConnectionPath(true)}
                data-testid="context-connection-show-path"
              >
                <Route size={ICON_SIZE.sm} /> Show connection path
              </MenuItem>
              <MenuSeparator />
            </>
          )}
          {/* Duplicate and Copy act on the whole selection (#6841). */}
          <MenuItem
            onSelect={() => {
              moveActions.clipboard.claimMenuFocus();
              onDuplicate(connection.id);
            }}
            data-testid="context-connection-duplicate"
          >
            <CopyPlus size={ICON_SIZE.sm} />{" "}
            {bulkCount > 0 ? `Duplicate ${bulkCount} connections` : "Duplicate"}
            <span className="ui-menu__hint">{modKeyHint("D")}</span>
          </MenuItem>
          <MenuItem
            onSelect={() => moveActions.clipboard.copy(connection.id)}
            data-testid="context-connection-copy"
          >
            <Copy size={ICON_SIZE.sm} /> {bulkCount > 0 ? `Copy ${bulkCount} connections` : "Copy"}
            <span className="ui-menu__hint">{modKeyHint("C")}</span>
          </MenuItem>
          <MenuSeparator />
          <ConnectionMoveItems
            connection={connection}
            moveActions={moveActions}
            bulkCount={bulkCount}
          />
          <MenuSeparator />
          <MenuItem
            danger
            onSelect={() => onDelete(connection.id)}
            shortcut={localKeyShortcut("treeRow", "delete")}
            data-testid="context-connection-delete"
          >
            <Trash2 size={ICON_SIZE.sm} />{" "}
            {bulkCount > 0 ? `Delete ${bulkCount} connections` : "Delete"}
          </MenuItem>
        </ContextMenuContent>
      </ContextMenuRoot>
    </>
  );
});

/**
 * "Add N to favorites" for the tree's multi-selection (#7307), or "Remove N
 * from favorites" once all of it is starred. It acts on the selection the tree
 * publishes: its visible rows, as Edit N connections… does. Rendered only
 * while the menu is open, so the rows do not follow the selection themselves.
 */
function BulkFavoriteMenuItem() {
  const ids = useBulkEditRequest((s) => s.selection);
  const { connections } = useProjectedConnections();
  const selected = connections.filter((c) => ids.includes(c.id));
  const unstars = bulkFavoriteUnstars(selected);
  return (
    <MenuItem
      onSelect={() => void setConnectionsFavorite(ids, !unstars)}
      data-testid="context-connection-favorite"
    >
      <Star size={ICON_SIZE.sm} /> {bulkFavoriteLabel(ids.length, unstars)}
    </MenuItem>
  );
}

/** "Paste" into a folder or the top level (#6841); disabled until something is copied. */
function PasteMenuItem({
  clipboard,
  folderId,
  testId,
}: {
  clipboard: ConnectionClipboardActions;
  folderId: string | null;
  testId: string;
}) {
  return (
    <MenuItem
      disabled={!clipboard.canPaste}
      onSelect={() => {
        clipboard.claimMenuFocus();
        clipboard.paste(folderId);
      }}
      data-testid={testId}
    >
      <ClipboardPaste size={ICON_SIZE.sm} /> Paste
      <span className="ui-menu__hint">{modKeyHint("V")}</span>
    </MenuItem>
  );
}

/** Context-menu items that move a connection without dragging it (#4528). */
function ConnectionMoveItems({
  connection,
  moveActions,
  bulkCount,
}: {
  connection: SavedConnection;
  moveActions: ConnectionMoveActions;
  /** Size of the multi-selection the row is in, 0 for a single row (#6838). */
  bulkCount: number;
}) {
  const { folderTargets, canMoveBy, moveBy, moveToFolder } = moveActions;
  // A selection moves as a whole into a folder, so "current" and the
  // disabled state apply only to a single row.
  const atRoot = bulkCount === 0 && connection.folderId === null;
  return (
    <>
      <MenuSub>
        <MenuSubTrigger data-testid="context-connection-move-folder">
          <FolderInput size={ICON_SIZE.sm} />{" "}
          {bulkCount > 0 ? `Move ${bulkCount} to folder` : "Move to folder"}
        </MenuSubTrigger>
        <MenuSubContent data-testid="context-connection-move-folder-submenu">
          <MenuItem
            disabled={atRoot}
            onSelect={() => moveToFolder(connection.id, null)}
            data-testid="context-connection-move-folder-root"
          >
            <Folder size={ICON_SIZE.sm} /> Top level
            {atRoot && <span className="ui-menu__hint">current</span>}
          </MenuItem>
          {folderTargets.length > 0 && <MenuSeparator />}
          {folderTargets.map((target) => {
            const isCurrent = bulkCount === 0 && connection.folderId === target.id;
            return (
              <MenuItem
                key={target.id}
                disabled={isCurrent}
                onSelect={() => moveToFolder(connection.id, target.id)}
                data-testid={`context-connection-move-folder-${target.id}`}
              >
                <Folder size={ICON_SIZE.sm} /> {target.label}
                {isCurrent && <span className="ui-menu__hint">current</span>}
              </MenuItem>
            );
          })}
        </MenuSubContent>
      </MenuSub>
      {/* Move up / down reorder one row; a selection only moves into a folder. */}
      {bulkCount === 0 && (
        <ConnectionReorderItems connection={connection} canMoveBy={canMoveBy} moveBy={moveBy} />
      )}
    </>
  );
}

/** Move up / Move down for a single connection row (#4528). */
function ConnectionReorderItems({
  connection,
  canMoveBy,
  moveBy,
}: {
  connection: SavedConnection;
  canMoveBy: ConnectionMoveActions["canMoveBy"];
  moveBy: ConnectionMoveActions["moveBy"];
}) {
  return (
    <>
      <MenuItem
        disabled={!canMoveBy(connection.id, -1)}
        onSelect={() => moveBy(connection.id, -1)}
        data-testid="context-connection-move-up"
      >
        <ArrowUp size={ICON_SIZE.sm} /> Move up
        <span className="ui-menu__hint">{moveShortcutHint("Up")}</span>
      </MenuItem>
      <MenuItem
        disabled={!canMoveBy(connection.id, 1)}
        onSelect={() => moveBy(connection.id, 1)}
        data-testid="context-connection-move-down"
      >
        <ArrowDown size={ICON_SIZE.sm} /> Move down
        <span className="ui-menu__hint">{moveShortcutHint("Down")}</span>
      </MenuItem>
    </>
  );
}

function buildExpandedIndexMap(sectionsExpanded: boolean[]): { map: number[]; count: number } {
  const map: number[] = [];
  let count = 0;
  for (const isExpanded of sectionsExpanded) {
    map.push(isExpanded ? count++ : -1);
  }
  return { map, count };
}

export function ConnectionList() {
  const [creatingFolder, setCreatingFolder] = useState(false);
  // The folder whose Appearance dialog is open (#5020).
  const [appearanceFolderId, setAppearanceFolderId] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState("");
  const [draggingConnection, setDraggingConnection] = useState<SavedConnection | null>(null);
  const [draggingFolder, setDraggingFolder] = useState<ConnectionFolder | null>(null);
  // Why the dragged folder cannot drop where it is (#6895), shown in its overlay.
  const [folderDropReason, setFolderDropReason] = useState<string | null>(null);
  const [draggingAgentName, setDraggingAgentName] = useState<string | null>(null);
  const [draggingAgentDef, setDraggingAgentDef] = useState<AgentDefinitionInfo | null>(null);
  const [draggingSelectionCount, setDraggingSelectionCount] = useState(0);
  /** Pending connection / folder delete confirmation. */
  const [deleteConfirm, setDeleteConfirm] = useState<{
    message: string;
    /** True for a delete with an Undo toast: the dialog offers the opt-out. */
    undoable?: boolean;
    onConfirm: () => void;
  } | null>(null);
  const folderOptOut = useUndoableDeleteOptOut();
  // The saved-connection / folder inventory, sourced from the authoritative
  // `connections` region (#2225).
  const { folders, connections: allConnections } = useProjectedConnections();
  const connectionTypes = useAppStore((s) => s.connectionTypes);
  // The ordered remote-agent list + per-agent saved-definition map, sourced from
  // the authoritative `agents` region (#2226).
  const { remoteAgents, agentDefinitions, agentFolders } = useProjectedAgents();
  const experimental = useExperimentalFeatures();

  // Gate experimental (graphical remote-desktop) connections out of the sidebar
  // when the flag is off (#1705), so an already-saved VNC/RDP/mock connection is
  // hidden from normal navigation exactly as the type picker hides its type.
  const connections = useMemo(() => {
    if (experimental) return allConnections;
    const gated = experimentalTypeIds(connectionTypes);
    if (gated.size === 0) return allConnections;
    return allConnections.filter((c) => !gated.has(c.config.type));
  }, [experimental, allConnections, connectionTypes]);
  const toggleFolder = useAppStore((s) => s.toggleFolder);
  const setFoldersExpanded = useAppStore((s) => s.setFoldersExpanded);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const openNetworkDiagnosticTab = useAppStore((s) => s.openNetworkDiagnosticTab);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  // The empty window's welcome holds the one primary "New connection" (#6578).
  const windowEmpty = useWindowEmpty();
  const deleteConnectionsWithUndo = useAppStore((s) => s.deleteConnectionsWithUndo);
  const deleteFolderWithUndo = useAppStore((s) => s.deleteFolderWithUndo);
  const addFolder = useAppStore((s) => s.addFolder);
  const updateFolder = useAppStore((s) => s.updateFolder);
  const moveConnectionToFolder = useAppStore((s) => s.moveConnectionToFolder);
  const bulkMoveConnectionsToFolder = useAppStore((s) => s.bulkMoveConnectionsToFolder);
  const reorderConnections = useAppStore((s) => s.reorderConnections);
  const reorderRemoteAgents = useAppStore((s) => s.reorderRemoteAgents);
  const moveAgentDefToFolder = useAppStore((s) => s.moveAgentDefToFolder);
  const bulkMoveAgentDefsToFolder = useAppStore((s) => s.bulkMoveAgentDefsToFolder);

  const pointerSensor = useSensor(ReleaseScopedPointerSensor, POINTER_SENSOR_OPTIONS);
  const sensors = useSensors(pointerSensor);

  const rootFolders = useMemo(() => folders.filter((f) => f.parentId === null), [folders]);
  const rootConnections = useMemo(
    () => connections.filter((c) => c.folderId === null),
    [connections]
  );

  // Live search filter over the connection tree (name/host). `null` when empty.
  const filter = useMemo(
    () => filterConnectionTree(filterQuery, folders, connections),
    [filterQuery, folders, connections]
  );

  // Flattened, in-order list of the rows actually rendered — drives both
  // roving-tabindex keyboard navigation and Shift+Click range selection, so
  // both stay in sync with the active filter.
  const treeNodes = useMemo(
    () => computeVisibleTreeNodes(folders, connections, filter),
    [folders, connections, filter]
  );

  const flatVisibleConnectionIds = useMemo(
    () => treeNodes.filter((n) => n.kind === "connection").map((n) => n.id),
    [treeNodes]
  );

  const {
    selectedIds: selectedConnectionIds,
    handleItemClick: handleConnectionClick,
    handleAreaClick: handleTreeAreaClick,
    clearSelection: clearConnectionSelection,
    selectSingle: selectConnectionSingle,
    toggleItem: toggleConnectionSelected,
    extendTo: extendConnectionSelection,
    selectAll: selectAllConnections,
    selectMany: selectConnections,
  } = useTreeSelection(flatVisibleConnectionIds);
  // The rows a menu action on `connectionId` acts on: the visible part of the
  // selection when the row is in a multi-selection, else the row alone. A bulk
  // action never reaches a row the user cannot see as selected (#6838).
  const bulkTargetsFor = useCallback(
    (connectionId: string): string[] => {
      if (!selectedConnectionIds.has(connectionId) || selectedConnectionIds.size < 2) {
        return [connectionId];
      }
      return flatVisibleConnectionIds.filter((id) => selectedConnectionIds.has(id));
    },
    [selectedConnectionIds, flatVisibleConnectionIds]
  );

  // The multi-selection, for the palette's "Edit N connections…" (#7231).
  const publishBulkSelection = useBulkEditRequest((s) => s.publishSelection);
  useEffect(() => {
    publishBulkSelection(
      selectedConnectionIds.size > 1
        ? flatVisibleConnectionIds.filter((id) => selectedConnectionIds.has(id))
        : []
    );
  }, [selectedConnectionIds, flatVisibleConnectionIds, publishBulkSelection]);
  useEffect(() => () => publishBulkSelection([]), [publishBulkSelection]);

  // The selected row follows the focused tab's saved connection (#5642).
  const isKnownConnection = useCallback(
    (id: string) => connections.some((c) => c.id === id),
    [connections]
  );
  // A connection inside a collapsed folder has no row (#5706): the folder's
  // persisted expansion is left alone; instead the enclosing collapsed folder
  // is marked and scrolled into view, and expanding it reveals the row.
  const activeConnectionId = useAppStore((s) => getActiveTab(s)?.connectionId ?? null);
  const activeConnectionAncestors = useMemo(
    () => connectionAncestorFolderIds(activeConnectionId, connections, folders),
    [activeConnectionId, connections, folders]
  );
  const activeConnectionFolderIds = useMemo(
    () => new Set(activeConnectionAncestors),
    [activeConnectionAncestors]
  );
  const revealConnection = useCallback(
    (id: string) => revealConnectionRow(id, connectionAncestorFolderIds(id, connections, folders)),
    [connections, folders]
  );
  useSidebarFollowsActiveTab(isKnownConnection, selectConnectionSingle, revealConnection);

  // Flat-list index lookup by node id, so each row can resolve its position in
  // the roving-nav item array (`treeNodes`) for tabindex and ref wiring.
  const nodeIndexById = useMemo(() => {
    const map = new Map<string, number>();
    treeNodes.forEach((node, index) => map.set(node.id, index));
    return map;
  }, [treeNodes]);
  const getNodeIndex = useCallback((id: string) => nodeIndexById.get(id) ?? -1, [nodeIndexById]);

  // Type-ahead label for a node: a connection's name, or a folder's name.
  const folderNameById = useMemo(() => new Map(folders.map((f) => [f.id, f.name])), [folders]);
  const getNodeLabel = useCallback(
    (node: VisibleTreeNode) =>
      node.kind === "connection"
        ? (node.connection?.name ?? "")
        : (folderNameById.get(node.id) ?? ""),
    [folderNameById]
  );

  // Roving-tabindex keyboard navigation + type-ahead over the flattened visible
  // rows, shared with the file browser (#1461). The hook owns the active focus
  // index, type-ahead buffer, and per-row ref wiring; tree-specific keys
  // (ArrowLeft/ArrowRight collapse/expand, Space) are layered on below.
  const { activeIndex, setActiveIndex, getRowRef, focusRow, makeKeyDownHandler } = useRovingListNav<
    VisibleTreeNode,
    HTMLButtonElement
  >(treeNodes, getNodeLabel);

  // Connect entry point: a plain-FTP connection that has not been suppressed
  // shows the insecure-connection warning before its control connection opens;
  // every other connection proceeds immediately (shared with #7070).
  const { connect: handleConnect, dialog: insecureFtpDialog } = useGuardedConnect();

  // While a search filter is active, folders are force-expanded by the render
  // logic and their stored `isExpanded` is ignored (#1378). Suppress folder
  // toggles (click + keyboard) so a toggle has no hidden effect and clearing the
  // filter restores exactly the expansion state the tree had before filtering.
  // A folder the user is expanding while it hides the active connection: once
  // the expansion has rendered, the connection row is scrolled into view (or,
  // inside a still-collapsed subfolder, that subfolder's marked row) (#5706).
  // The folder click also reaches the tree's click-on-empty deselect, so a
  // selection that was on the hidden connection is restored with the reveal.
  const sortFolderByName = useAppStore((s) => s.sortFolderByName);
  // Collapse / Expand all (#6842). A search shows its matches expanded whatever
  // is stored, so the filter is cleared first: the result is the overview the
  // user asked for, not a stored change hidden behind the filter.
  const handleSetAllFoldersExpanded = useCallback(
    (expanded: boolean) => {
      setFilterQuery("");
      setLocalCollapsed(false);
      setFoldersExpanded(
        folders.map((f) => f.id),
        expanded
      );
    },
    [folders, setFoldersExpanded]
  );
  const pendingReveal = useRef<{ folderId: string; reselect: boolean } | null>(null);
  const handleToggleFolder = useCallback(
    (folderId: string, subtree = false) => {
      if (filter) return;
      const expanding = folders.find((f) => f.id === folderId)?.isExpanded === false;
      if (subtree) {
        // Alt+click (#6842): the folder and every folder below it follow suit.
        setFoldersExpanded([...folderSubtreeIds(folders, folderId)], expanding);
        return;
      }
      if (expanding && activeConnectionId && activeConnectionFolderIds.has(folderId)) {
        pendingReveal.current = {
          folderId,
          reselect: selectedConnectionIds.has(activeConnectionId),
        };
      }
      toggleFolder(folderId);
    },
    [
      filter,
      folders,
      toggleFolder,
      setFoldersExpanded,
      activeConnectionId,
      activeConnectionFolderIds,
      selectedConnectionIds,
    ]
  );
  useEffect(() => {
    const pending = pendingReveal.current;
    if (!pending || !folders.some((f) => f.id === pending.folderId && f.isExpanded)) return;
    pendingReveal.current = null;
    if (!activeConnectionId || !activeConnectionFolderIds.has(pending.folderId)) return;
    if (pending.reselect) selectConnectionSingle(activeConnectionId);
    revealConnectionRow(activeConnectionId, activeConnectionAncestors);
  }, [
    folders,
    activeConnectionId,
    activeConnectionFolderIds,
    activeConnectionAncestors,
    selectConnectionSingle,
  ]);

  // Activate a row: folders toggle, connections connect — shared by Enter (via
  // the roving-nav handler) and Space (tree-specific handler below).
  const activateNode = useCallback(
    (node: VisibleTreeNode) => {
      if (node.kind === "folder") handleToggleFolder(node.id);
      else if (node.connection) handleConnect(node.connection);
    },
    [handleToggleFolder, handleConnect]
  );

  // Shared roving-nav keydown handler (Up/Down, Home/End, Enter, type-ahead,
  // Escape, Ctrl/Cmd+A). Plain navigation moves focus without touching the
  // multi-selection (APG tree), so the range/single callbacks stay inert;
  // Shift+Up/Down and Ctrl/Cmd+Space are handled in `handleTreeKeyDown` (#6838).
  const rovingKeyDown = useMemo(
    () =>
      makeKeyDownHandler({
        onActivate: activateNode,
        onNavigateUp: () => {},
        onRename: () => {},
        onSelectAll: selectAllConnections,
        onClearSelection: clearConnectionSelection,
        getAnchorIndex: () => -1,
        onSelectRange: () => {},
        onSelectSingle: () => {},
      }),
    [makeKeyDownHandler, activateNode, clearConnectionSelection, selectAllConnections]
  );

  // Keyboard / menu alternatives to dragging a connection (#4528, WCAG 2.1.1 /
  // 2.5.7). They call the same store actions as `handleDragEnd`. A moved row
  // keeps focus: its flat index changes, so focus is restored by id once the
  // re-ordered tree renders.
  const refocusNodeIdRef = useRef<string | null>(null);
  useEffect(() => {
    const nodeId = refocusNodeIdRef.current;
    if (!nodeId) return;
    const index = nodeIndexById.get(nodeId);
    if (index === undefined) return;
    refocusNodeIdRef.current = null;
    focusRow(index);
  }, [nodeIndexById, focusRow]);

  const folderTargets = useMemo(() => folderMoveTargets(folders), [folders]);
  const canMoveConnectionBy = useCallback(
    (connectionId: string, delta: -1 | 1) =>
      connectionReorderIndices(connectionId, delta, connections, allConnections) !== null,
    [connections, allConnections]
  );
  const moveConnectionBy = useCallback(
    (connectionId: string, delta: -1 | 1) => {
      const move = connectionReorderIndices(connectionId, delta, connections, allConnections);
      if (!move) return;
      refocusNodeIdRef.current = connectionId;
      reorderConnections(move.oldIndex, move.newIndex);
    },
    [connections, allConnections, reorderConnections]
  );
  // Like a drop onto a folder: a connection that is part of a multi-selection
  // moves the whole selection; connections already in the folder are skipped.
  const moveConnectionToFolderFromMenu = useCallback(
    (connectionId: string, folderId: string | null) => {
      const candidates = bulkTargetsFor(connectionId);
      const bulk = candidates.length > 1;
      const ids = candidates.filter(
        (id) => connections.find((c) => c.id === id)?.folderId !== folderId
      );
      if (ids.length === 1) moveConnectionToFolder(ids[0], folderId);
      else if (ids.length > 1) bulkMoveConnectionsToFolder(ids, folderId);
      if (bulk) clearConnectionSelection();
    },
    [
      bulkTargetsFor,
      connections,
      moveConnectionToFolder,
      bulkMoveConnectionsToFolder,
      clearConnectionSelection,
    ]
  );
  // The move commands run on a menu pick, so they take stable identities: a
  // selection change must not hand every memoised row new actions (#6585).
  // `canMoveBy` runs while the menu renders, so it stays a plain callback.
  const stableMoveBy = useStableCallback(moveConnectionBy);
  const stableMoveToFolder = useStableCallback(moveConnectionToFolderFromMenu);
  // Folder moves (#6839): drag, the folder menu and Ctrl/Cmd+Shift+Up/Down
  // all end in the store's `moveFolder`, which refuses a cycle with a reason
  // and offers Undo. A moved folder keeps focus (by its id) like a moved row.
  const moveFolder = useAppStore((s) => s.moveFolder);
  const folderMoveActions = useMemo<FolderMoveActions>(
    () => ({
      targetsFor: (folderId) => folderMoveTargetsFor(folders, folderId),
      canMoveBy: (folderId, delta) => folderNeighbourPlacement(folders, folderId, delta) !== null,
      moveBy: (folderId, delta) => {
        const placement = folderNeighbourPlacement(folders, folderId, delta);
        if (!placement) return;
        refocusNodeIdRef.current = folderId;
        moveFolder(folderId, placement.parentId, placement.index);
      },
      moveTo: (folderId, parentId) => moveFolder(folderId, parentId, null),
      subtreeIds: (folderId) => folderSubtreeIds(folders, folderId),
      dropRefusal: (folderId, overId) =>
        folderDropRefusal(folders, folderId, { id: overId, type: "folder" }),
    }),
    [folders, moveFolder]
  );
  // Duplicate, Copy and Paste (#6841): menu items and Ctrl/Cmd+D / C / V.
  const connectionClipboard = useConnectionClipboard({
    connections,
    folders,
    bulkTargetsFor,
    nodeIndexById,
    selectMany: selectConnections,
    focusRow,
    filterActive: filter !== null,
  });
  const { clipboard, handleKey: handleClipboardKey } = connectionClipboard;
  const moveActions = useMemo<ConnectionMoveActions>(
    () => ({
      folderTargets,
      canMoveBy: canMoveConnectionBy,
      moveBy: stableMoveBy,
      moveToFolder: stableMoveToFolder,
      folders: folderMoveActions,
      clipboard,
    }),
    [
      folderTargets,
      canMoveConnectionBy,
      stableMoveBy,
      stableMoveToFolder,
      folderMoveActions,
      clipboard,
    ]
  );

  // Per-row keydown: tree-specific keys (expand/collapse, move to parent/child,
  // Space to activate) are handled here; everything else delegates to the
  // shared roving-nav handler. Ctrl/Cmd+Shift+ArrowUp/Down moves a focused
  // connection within its folder instead of moving focus (#4528).
  const handleTreeKeyDown = useCallback(
    (event: React.KeyboardEvent, nodeId: string) => {
      const index = getNodeIndex(nodeId);
      const node = treeNodes[index];
      if (!node) return;
      if (handleClipboardKey(event, node)) return;
      const moveDelta = moveShortcutDelta(event);
      if (moveDelta !== null) {
        event.preventDefault();
        event.stopPropagation();
        if (node.kind === "connection") moveConnectionBy(node.id, moveDelta);
        else folderMoveActions.moveBy(node.id, moveDelta);
        return;
      }
      // Keyboard multi-select (#6838, APG tree): Shift+Up/Down extends the
      // selection to the next row, Ctrl/Cmd+Space toggles the focused row.
      const extendDelta = extendSelectionDelta(event);
      if (extendDelta !== null) {
        event.preventDefault();
        const nextIndex = index + extendDelta;
        const next = treeNodes[nextIndex];
        if (!next) return;
        focusRow(nextIndex);
        if (next.kind === "connection") {
          extendConnectionSelection(next.id, node.kind === "connection" ? node.id : null);
        }
        return;
      }
      if (isToggleSelectKey(event)) {
        event.preventDefault();
        if (node.kind === "connection") toggleConnectionSelected(node.id);
        return;
      }
      switch (event.key) {
        case "ArrowRight": {
          if (node.kind !== "folder") return;
          event.preventDefault();
          if (!node.isExpanded && node.hasChildren) {
            handleToggleFolder(node.id);
          } else if (node.isExpanded) {
            const child = treeNodes[index + 1];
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
    [
      treeNodes,
      getNodeIndex,
      focusRow,
      activateNode,
      rovingKeyDown,
      handleToggleFolder,
      moveConnectionBy,
      folderMoveActions,
      extendConnectionSelection,
      toggleConnectionSelected,
      handleClipboardKey,
    ]
  );

  // Sync the roving active index when a row gains DOM focus (Tab, click).
  const handleRowFocus = useCallback((index: number) => setActiveIndex(index), [setActiveIndex]);

  const handleFilterKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (isImeComposing(event)) return;
      if (event.key === "Enter") {
        event.preventDefault();
        // Top hit = first connection row in filter-aware visual order.
        const topHitId = flatVisibleConnectionIds[0];
        if (topHitId) {
          const target = connections.find((c) => c.id === topHitId);
          if (target) handleConnect(target);
        }
      } else if (event.key === "Escape") {
        event.preventDefault();
        setFilterQuery("");
      }
    },
    [flatVisibleConnectionIds, connections, handleConnect]
  );

  const handleEdit = useCallback(
    (connectionId: string) => {
      openConnectionEditorTab(connectionId);
    },
    [openConnectionEditorTab]
  );

  // Folder and connection deletes confirm (unless opted out) and then offer
  // Undo (#5158, #6837); they share the one "don't ask again" setting.
  const { shouldConfirm: confirmUndoableDelete, take: takeUndoableOptOut } = folderOptOut;

  // A connection delete offers Undo (#6837). A bulk delete, or one that other
  // connections reference, always confirms first; a single unreferenced delete
  // confirms unless the user opted out, like a folder delete (#5158).
  const handleDelete = useCallback(
    (connectionId: string, focusAfter?: FocusTarget) => {
      const targetIds = bulkTargetsFor(connectionId);
      const bulk = targetIds.length > 1;
      const doDelete = () => {
        deleteConnectionsWithUndo(targetIds);
        if (bulk) clearConnectionSelection();
        if (focusAfter) rescueFocusAfterRemoval(focusAfter);
      };

      // Build a count-aware base message, then append a jump-host warning when
      // any target is still referenced as a saved jump host (#941): deleting it
      // would break those connections' chains once the undo window ends.
      const target = connections.find((c) => c.id === connectionId);
      // A bulk confirm names what goes (#6838): the first five, then "+N more".
      const baseMessage = bulk
        ? `Delete ${targetIds.length} connections? ${bulkNamesList(
            targetIds.map((id) => connections.find((c) => c.id === id)?.name ?? id)
          )}.`
        : `Delete “${target?.name ?? "this connection"}”?`;

      const subject = bulk ? "These connections are" : "This connection is";
      const dependents = findJumpHostDependents(connections, targetIds);
      let message = baseMessage;
      if (dependents.length > 0) {
        const names = dependents.map((d) => d.name).join(", ");
        message = `${message} ${subject} used as a jump host by ${dependents.length} other connection(s): ${names}.`;
      }
      // A connection linked as another's file-transfer route (#4194) would leave
      // that connection with "no route" for file transfer once deleted (#4380).
      const routeDependents = findFileRouteDependents(connections, targetIds);
      if (routeDependents.length > 0) {
        const names = routeDependents.map((d) => d.name).join(", ");
        const also = bulk ? "They are also" : "It is also";
        const lead = dependents.length > 0 ? also : subject;
        message = `${message} ${lead} used as the file-transfer route by ${routeDependents.length} other connection(s): ${names}.`;
      }

      // Automations whose triggers name it and schedules that run on it stop
      // once it is gone (#7159); read at delete time, so the rows don't re-render.
      const { automations, schedules } = useAppStore.getState();
      const automationDependents = findAutomationDependents(automations, schedules, targetIds);
      const automationsReferenced = hasAutomationDependents(automationDependents);
      if (automationsReferenced) {
        message = `${message} ${automationDependentsSentence(automationDependents, bulk)}`;
      }

      const referenced =
        dependents.length > 0 || routeDependents.length > 0 || automationsReferenced;
      // Only the plain single delete may skip the dialog or offer the opt-out.
      const optOutAllowed = !bulk && !referenced;
      if (optOutAllowed && !confirmUndoableDelete) {
        doDelete();
        return;
      }
      setDeleteConfirm({
        message,
        undoable: optOutAllowed,
        onConfirm: () => {
          setDeleteConfirm(null);
          if (optOutAllowed && takeUndoableOptOut()) persistUndoableDeleteOptOut();
          doDelete();
        },
      });
    },
    [
      deleteConnectionsWithUndo,
      bulkTargetsFor,
      clearConnectionSelection,
      connections,
      confirmUndoableDelete,
      takeUndoableOptOut,
    ]
  );

  const handleDuplicate = connectionClipboard.duplicate;

  const handleDeleteFolder = useCallback(
    (folderId: string, focusAfter?: FocusTarget) => {
      if (!confirmUndoableDelete) {
        deleteFolderWithUndo(folderId);
        if (focusAfter) rescueFocusAfterRemoval(focusAfter);
        return;
      }
      setDeleteConfirm({
        message: folderDeleteMessage(folders, allConnections, folderId),
        undoable: true,
        onConfirm: () => {
          setDeleteConfirm(null);
          if (takeUndoableOptOut()) persistUndoableDeleteOptOut();
          deleteFolderWithUndo(folderId);
          if (focusAfter) rescueFocusAfterRemoval(focusAfter);
        },
      });
    },
    [deleteFolderWithUndo, confirmUndoableDelete, takeUndoableOptOut, folders, allConnections]
  );

  // Inline folder rename (#5233): the menu's Rename item and F2 on a folder row.
  const folderRename = useConnectionFolderRename({
    folders,
    connections: allConnections,
    updateFolder,
    getNodeIndex,
    focusRow,
  });

  // Row-action keys on a focused tree row (#5181): Shift+F10 / the Menu key
  // open its context menu, F2 opens a connection's editor (where it is
  // renamed) or renames a folder in place (#5233), Delete / Backspace start the
  // same confirmed delete as the menu.
  // Focus moves to the neighbouring row once the deleted row is gone. Every
  // other key falls through to the tree navigation handler.
  const handleRowKeyDown = useCallback(
    (event: React.KeyboardEvent, nodeId: string) => {
      const node = treeNodes[getNodeIndex(nodeId)];
      const handled =
        node &&
        handleTreeRowActionKey(
          event as React.KeyboardEvent<HTMLElement>,
          node.kind === "connection"
            ? {
                onRename: () => handleEdit(node.id),
                onDelete: (row) => handleDelete(node.id, captureNeighborFocus(row)),
              }
            : {
                onRename: () => folderRename.start(node.id),
                onDelete: (row) => handleDeleteFolder(node.id, captureNeighborFocus(row)),
              }
        );
      if (!handled) handleTreeKeyDown(event, nodeId);
    },
    [
      treeNodes,
      getNodeIndex,
      handleEdit,
      handleDelete,
      handleDeleteFolder,
      handleTreeKeyDown,
      folderRename,
    ]
  );

  const handleCreateFolder = useCallback(
    (parentId: string | null, name: string) => {
      addFolder({
        id: newId("folder"),
        name,
        parentId,
        isExpanded: true,
      });
    },
    [addFolder]
  );

  const handleNewConnection = useCallback(() => {
    openConnectionEditorTab("new");
  }, [openConnectionEditorTab]);

  /**
   * Deep link to Settings → Import & Migration (#5195): imports are one-time
   * actions, so the sidebar carries only this single entry point and every
   * importer (SSH config, CSV inventory, JSON, MobaXterm) lives on that page;
   * it lands on the "From another tool" group (#6581).
   */
  const handleOpenImportSettings = useCallback(() => {
    openSettingsTab({ category: "import", section: IMPORT_FROM_TOOL_ANCHOR });
  }, [openSettingsTab]);

  const handleNewConnectionInFolder = useCallback(
    (folderId: string) => {
      openConnectionEditorTab("new", folderId);
    },
    [openConnectionEditorTab]
  );

  const handleNewAgent = useCallback(() => {
    openConnectionEditorTab("new-remote-agent");
  }, [openConnectionEditorTab]);

  // A saved connection's host opens a network tool prefilled, titled after
  // the host, under the idle-tab reuse rules (#6832, #6833).
  const handleNetworkTool = useCallback(
    (connection: SavedConnection, tool: NetworkTool) => {
      const target = connectionNetworkTarget(
        connection.config.type,
        connectionConfigFields(connection.config)
      );
      if (!target) return;
      const { host, ports } = connectionToolPrefill(tool, target);
      openNetworkDiagnosticTab(tool, host, connection.id, ports);
    },
    [openNetworkDiagnosticTab]
  );

  // Row handlers with stable identities: they close over the selection and the
  // visible rows, which change often, and would otherwise re-render every
  // memoised row each time (#6585).
  const stableToggleFolder = useStableCallback(handleToggleFolder);
  const stableConnect = useStableCallback(handleConnect);
  const stableEdit = useStableCallback(handleEdit);
  // The pinned Favorites group (#7230). Hidden while filtering: the tree shows
  // the matches then.
  const favorites = useMemo(
    () =>
      filterQuery.trim() === ""
        ? favoriteEntries(connections, remoteAgents, agentDefinitions, experimental)
        : [],
    [filterQuery, connections, remoteAgents, agentDefinitions, experimental]
  );
  const stableDelete = useStableCallback(handleDelete);
  const stableDuplicate = useStableCallback(handleDuplicate);
  const stableDeleteFolder = useStableCallback(handleDeleteFolder);
  const stableCreateFolder = useStableCallback(handleCreateFolder);
  const stableNewConnectionInFolder = useStableCallback(handleNewConnectionInFolder);
  const stableConnectionClick = useStableCallback(handleConnectionClick);
  const stableRowKeyDown = useStableCallback(handleRowKeyDown);

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const data = event.active.data.current;
      setDraggingFolder(
        data?.type === FOLDER_DRAG_TYPE ? ((data.folder as ConnectionFolder) ?? null) : null
      );
      if (data?.type === FOLDER_DRAG_TYPE) {
        setDraggingConnection(null);
        setDraggingAgentName(null);
        setDraggingAgentDef(null);
        setDraggingSelectionCount(0);
      } else if (data?.type === "agent") {
        setDraggingConnection(null);
        setDraggingAgentDef(null);
        setDraggingSelectionCount(0);
        const agent = remoteAgents.find((a) => a.id === event.active.id);
        setDraggingAgentName(agent?.name ?? null);
      } else if (data?.type === "agent-connection") {
        setDraggingConnection(null);
        setDraggingAgentName(null);
        const selectionCount = (data.selectionCount as number) ?? 1;
        if (selectionCount > 1) {
          setDraggingAgentDef(null);
          setDraggingSelectionCount(selectionCount);
        } else {
          setDraggingAgentDef(data.definition as AgentDefinitionInfo);
          setDraggingSelectionCount(1);
        }
      } else {
        setDraggingAgentName(null);
        setDraggingAgentDef(null);
        const conn = data?.connection as SavedConnection | undefined;
        if (!conn) return;

        // If dragging a selected item, drag the whole selection
        if (selectedConnectionIds.has(conn.id) && selectedConnectionIds.size > 1) {
          setDraggingConnection(null);
          setDraggingSelectionCount(selectedConnectionIds.size);
        } else {
          // Not part of current selection — switch to single-item drag
          selectConnectionSingle(conn.id);
          setDraggingConnection(conn);
          setDraggingSelectionCount(1);
        }
      }
    },
    [remoteAgents, selectedConnectionIds, selectConnectionSingle]
  );

  // A dragged folder's overlay says why the target under it refuses it (#6895).
  // dnd-kit calls this when the target changes, not on every pointer move.
  const handleDragOver = useCallback(
    (event: DragOverEvent) => {
      const { active, over } = event;
      if (active.data.current?.type !== FOLDER_DRAG_TYPE) return;
      const dragged = active.data.current.folder as ConnectionFolder;
      const target = over
        ? { id: over.id as string, type: over.data.current?.type as string | undefined }
        : null;
      setFolderDropReason(folderDropRefusal(folders, dragged.id, target));
    },
    [folders]
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setDraggingConnection(null);
      setDraggingFolder(null);
      setFolderDropReason(null);
      setDraggingAgentName(null);
      setDraggingAgentDef(null);
      setDraggingSelectionCount(0);
      const { active, over } = event;
      if (!over) return;

      // A folder dropped on a folder or the tree's empty space (#6839).
      if (active.data.current?.type === FOLDER_DRAG_TYPE) {
        const dragged = active.data.current.folder as ConnectionFolder;
        const placement = resolveFolderDrop(folders, dragged.id, {
          id: over.id as string,
          type: over.data.current?.type as string | undefined,
        });
        if (placement) moveFolder(dragged.id, placement.parentId, placement.index);
        return;
      }

      // Handle agent-connection drag to an agent folder or agent root
      if (active.data.current?.type === "agent-connection") {
        const definition = active.data.current.definition as AgentDefinitionInfo;
        const defAgentId = active.data.current.agentId as string;
        const draggedSelectedIds = (active.data.current.selectedDefIds as string[]) ?? [
          definition.id,
        ];
        const overId = over.id as string;

        let targetFolderId: string | null | undefined;

        if (overId === `agent-root:${defAgentId}`) {
          targetFolderId = null;
        } else if (
          over.data.current?.type === "agent-folder" &&
          (over.data.current?.agentId as string) === defAgentId
        ) {
          targetFolderId = over.data.current.folderId as string;
        }

        if (targetFolderId === undefined) return;

        const agentDefs = agentDefinitions[defAgentId] ?? [];
        const idsToMove = draggedSelectedIds.filter((id) => {
          const def = agentDefs.find((d) => d.id === id);
          return def?.folderId !== targetFolderId;
        });

        if (idsToMove.length === 1) {
          moveAgentDefToFolder(defAgentId, idsToMove[0], targetFolderId);
        } else if (idsToMove.length > 1) {
          bulkMoveAgentDefsToFolder(defAgentId, idsToMove, targetFolderId);
        }
        return;
      }

      // Handle agent reorder
      if (active.data.current?.type === "agent" && over.data.current?.type === "agent") {
        const activeId = active.id as string;
        const overId = over.id as string;
        if (activeId !== overId) {
          const oldIndex = remoteAgents.findIndex((a) => a.id === activeId);
          const newIndex = remoteAgents.findIndex((a) => a.id === overId);
          if (oldIndex !== -1 && newIndex !== -1) {
            reorderRemoteAgents(oldIndex, newIndex);
          }
        }
        return;
      }

      // Handle connection drag to folder/root
      const draggedConnection = active.data.current?.connection as SavedConnection | undefined;
      if (!draggedConnection) return;

      const action = resolveConnectionDrop({
        dragged: draggedConnection,
        over: {
          id: over.id as string,
          type: over.data.current?.type as string | undefined,
          connection: over.data.current?.connection as SavedConnection | undefined,
        },
        selectedIds: selectedConnectionIds,
        connections,
        allConnections,
      });

      if (action.kind === "ignore") return;
      if (action.kind === "reorder") {
        reorderConnections(action.oldIndex, action.newIndex);
      } else if (action.kind === "move") {
        const { connectionIds, targetFolderId } = action;
        if (connectionIds.length === 1) {
          moveConnectionToFolder(connectionIds[0], targetFolderId);
        } else if (connectionIds.length > 1) {
          bulkMoveConnectionsToFolder(connectionIds, targetFolderId);
        }
      }

      clearConnectionSelection();
    },
    [
      moveConnectionToFolder,
      bulkMoveConnectionsToFolder,
      reorderConnections,
      moveAgentDefToFolder,
      bulkMoveAgentDefsToFolder,
      agentDefinitions,
      remoteAgents,
      reorderRemoteAgents,
      selectedConnectionIds,
      connections,
      allConnections,
      clearConnectionSelection,
      folders,
      moveFolder,
    ]
  );

  const [localCollapsed, setLocalCollapsed] = useState(false);
  // Remote Agents collapse (#5010): an empty section starts collapsed and a
  // populated one expanded. An explicit header toggle wins, but only while the
  // section's emptiness is unchanged — adding the first agent (or removing the
  // last) re-applies the default, so a new agent is never hidden behind a
  // collapse the user made on the empty section.
  const remoteAgentsEmpty = remoteAgents.length === 0;
  const [remoteAgentsOverride, setRemoteAgentsOverride] = useState<{
    collapsed: boolean;
    whenEmpty: boolean;
  } | null>(null);
  const remoteAgentsCollapsed =
    remoteAgentsOverride && remoteAgentsOverride.whenEmpty === remoteAgentsEmpty
      ? remoteAgentsOverride.collapsed
      : remoteAgentsEmpty;
  // After the editor creates or saves an agent, expand Remote agents and
  // scroll the agent into view once its row renders (R-081, #5851).
  const [revealAgentId, setRevealAgentId] = useState<string | null>(null);
  useEffect(
    () =>
      subscribeRemoteAgentReveal((agentId) => {
        setRemoteAgentsOverride({ collapsed: false, whenEmpty: false });
        setRevealAgentId(agentId);
      }),
    []
  );
  useEffect(() => {
    if (!revealAgentId) return;
    const row = document.querySelector<HTMLElement>(`[data-testid="agent-node-${revealAgentId}"]`);
    if (!row) return;
    row.scrollIntoView?.({ block: "nearest" });
    setRevealAgentId(null);
  }, [revealAgentId, remoteAgents, remoteAgentsCollapsed]);
  const toggleRemoteAgentsCollapsed = useCallback(
    () =>
      setRemoteAgentsOverride({ collapsed: !remoteAgentsCollapsed, whenEmpty: remoteAgentsEmpty }),
    [remoteAgentsCollapsed, remoteAgentsEmpty]
  );

  // The Remote Agents section only occupies a flex slot when it is both
  // rendered (experimental) and expanded. Keying it on `experimental` alone
  // (ignoring `remoteAgentsCollapsed`) left the collapsed wrapper flex-growing
  // to fill the column, so its contents folded away but the empty space
  // remained (#1822).
  const outerSectionsExpanded = useMemo(
    () => [!localCollapsed, experimental && !remoteAgentsCollapsed] as boolean[],
    [localCollapsed, experimental, remoteAgentsCollapsed]
  );
  const { map: outerExpandedIndexMap, count: outerExpandedCount } = useMemo(
    () => buildExpandedIndexMap(outerSectionsExpanded),
    [outerSectionsExpanded]
  );
  const {
    flexValues: outerFlexValues,
    handleProps: outerHandleProps,
    sectionRefs: outerSectionRefs,
  } = useSectionResize(outerExpandedCount);
  const outerConnIdx = outerExpandedIndexMap[0];
  const outerRemoteIdx = outerExpandedIndexMap[1];
  const outerResizeProps =
    outerConnIdx >= 0 && outerRemoteIdx >= 0 && outerRemoteIdx === outerConnIdx + 1
      ? outerHandleProps(outerConnIdx)
      : {};
  const isOuterResizable = "onMouseDown" in outerResizeProps;

  // One filter for saved and agent connections (R-035). Remote Agents search
  // (#2485): the query narrows *which* agents render, not
  // only each agent's contents. An agent is surfaced when its own name/label
  // matches (e.g. `dev0` → "Dev Agent (dev0)") OR it holds a matching saved
  // connection. A name-matched agent is shown with its full tree (its content
  // filter is cleared), while an agent surfaced only by a child match keeps the
  // content filter so just the matching connections show.
  const normalizedAgentQuery = filterQuery.trim().toLowerCase();
  const agentNameMatches = useCallback(
    (agent: (typeof remoteAgents)[number]) =>
      agentNameMatchesQuery(agent.name, normalizedAgentQuery, agent.description),
    [normalizedAgentQuery]
  );
  // Each agent's saved tree under the query: its matching connections and the
  // folders whose name matches (#6848).
  const agentTreeFilters = useMemo(() => {
    const filters = new Map<string, AgentTreeFilter | null>();
    if (!normalizedAgentQuery) return filters;
    for (const a of remoteAgents) {
      filters.set(
        a.id,
        filterAgentTree(
          normalizedAgentQuery,
          agentFolders[a.id] ?? [],
          agentDefinitions[a.id] ?? []
        )
      );
    }
    return filters;
  }, [normalizedAgentQuery, remoteAgents, agentFolders, agentDefinitions]);
  const visibleAgents = useMemo(
    () =>
      normalizedAgentQuery
        ? remoteAgents.filter(
            (a) => agentNameMatches(a) || agentTreeHasMatch(agentTreeFilters.get(a.id) ?? null)
          )
        : remoteAgents,
    [normalizedAgentQuery, remoteAgents, agentNameMatches, agentTreeFilters]
  );

  // Keyboard / menu alternative to dragging an agent node (#4641): move it one
  // place up or down among the agents the sidebar shows, through the same
  // `reorderRemoteAgents` call the drag path makes.
  const canMoveAgentBy = useCallback(
    (agentId: string, delta: -1 | 1) =>
      agentReorderIndices(agentId, delta, visibleAgents, remoteAgents) !== null,
    [visibleAgents, remoteAgents]
  );
  const moveAgentBy = useCallback(
    (agentId: string, delta: -1 | 1) => {
      const move = agentReorderIndices(agentId, delta, visibleAgents, remoteAgents);
      if (move) reorderRemoteAgents(move.oldIndex, move.newIndex);
    },
    [visibleAgents, remoteAgents, reorderRemoteAgents]
  );

  // Whether the agents' section shows a match, so the saved tree does not say
  // that nothing matches above it (R-035).
  const agentsMatch = experimental && normalizedAgentQuery !== "" && visibleAgents.length > 0;
  const nothingMatches = filter !== null && !savedMatch(filter) && !agentsMatch;
  // Only the agents match: Saved shrinks to its header and a muted line, so the
  // matches move up instead of sitting under an empty, half-height section (#6342).
  const savedNoMatch = filter !== null && !savedMatch(filter) && agentsMatch;
  // "N matches" beside the filter (#6840): the saved rows that matched on their
  // own plus the agents' matches (a matched agent, its matching connections and
  // the folders whose name matches, #6848).
  const agentMatchCount =
    experimental && normalizedAgentQuery
      ? visibleAgents.reduce(
          (n, a) =>
            n + (agentNameMatches(a) ? 1 : 0) + (agentTreeFilters.get(a.id)?.matchCount ?? 0),
          0
        )
      : 0;
  const matchCount = filter ? filter.matchCount + agentMatchCount : null;

  return (
    <div className="connection-list">
      {/* One filter for the saved and the agents' connections (R-035). */}
      <div className="connection-list__filter">
        <SearchInput
          value={filterQuery}
          onValueChange={setFilterQuery}
          onKeyDown={handleFilterKeyDown}
          placeholder="Filter connections…"
          aria-label="Filter connections"
          data-testid="connection-filter-input"
          clearLabel="Clear filter"
          clearTestId="connection-filter-clear"
        />
        {/* Polite, so typing is not interrupted; always mounted, so the first
            count is announced too (#6840). */}
        <span
          className="connection-list__filter-count"
          role="status"
          aria-live="polite"
          data-testid="connection-filter-count"
        >
          {matchCount === null ? "" : matchCountLabel(matchCount)}
        </span>
      </div>
      {nothingMatches && (
        <EmptyState
          title={`No connections match “${filterQuery.trim()}”.`}
          data-testid="connections-filter-empty"
        />
      )}
      <FavoritesGroup entries={favorites} onConnect={stableConnect} onEdit={stableEdit} />
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={() => {
          setDraggingFolder(null);
          setFolderDropReason(null);
        }}
      >
        <TreeDragSourceProvider>
          <div
            ref={(el) => {
              if (outerConnIdx >= 0) outerSectionRefs.current[outerConnIdx] = el;
            }}
            className={`connection-list__group${!localCollapsed ? " connection-list__group--expanded" : ""}`}
            style={
              savedNoMatch
                ? { flex: "0 0 auto" }
                : outerConnIdx >= 0
                  ? { flex: outerFlexValues[outerConnIdx] }
                  : undefined
            }
            data-testid="connection-list-group-connections"
            data-no-match={savedNoMatch || undefined}
          >
            <SidebarGroupHeader
              title="Saved"
              expanded={!localCollapsed}
              onToggle={() => setLocalCollapsed((v) => !v)}
              headerTestId="sidebar-group-header-connections"
              toggleTestId="connection-list-group-toggle"
              actions={
                <>
                  <ConnectionsTreeMenu
                    hasFolders={folders.length > 0}
                    onCollapseAll={() => handleSetAllFoldersExpanded(false)}
                    onExpandAll={() => handleSetAllFoldersExpanded(true)}
                    onSortByName={() => sortFolderByName(null)}
                  />
                  <ConnectionsNewMenu
                    onNewConnection={handleNewConnection}
                    onNewFolder={() => {
                      setLocalCollapsed(false);
                      setCreatingFolder(true);
                    }}
                    onImport={handleOpenImportSettings}
                  />
                </>
              }
            />
            {!localCollapsed && selectedConnectionIds.size > 1 && (
              <SelectionCountLine
                count={selectedConnectionIds.size}
                onClear={clearConnectionSelection}
              />
            )}
            {!localCollapsed && savedNoMatch && (
              <p className="connection-list__no-match" data-testid="connection-list-saved-no-match">
                No saved connections match.
              </p>
            )}
            {!localCollapsed && (
              <RootDropZone
                isCreatingFolder={creatingFolder}
                onCreateFolder={(name) => {
                  handleCreateFolder(null, name);
                  setCreatingFolder(false);
                }}
                onCancelCreateFolder={() => setCreatingFolder(false)}
                onNewConnection={handleNewConnection}
                compactEmptyState={experimental && !remoteAgentsEmpty}
                onImport={handleOpenImportSettings}
                primaryInWindow={windowEmpty}
                onNewFolder={() => setCreatingFolder(true)}
                rootFolders={rootFolders}
                rootConnections={rootConnections}
                folders={folders}
                connections={connections}
                onToggle={stableToggleFolder}
                onConnect={stableConnect}
                onEdit={stableEdit}
                onDelete={stableDelete}
                onDuplicate={stableDuplicate}
                onNetworkTool={handleNetworkTool}
                onDeleteFolder={stableDeleteFolder}
                onCreateSubfolder={stableCreateFolder}
                onNewConnectionInFolder={stableNewConnectionInFolder}
                onFolderAppearance={setAppearanceFolderId}
                selectedConnectionIds={selectedConnectionIds}
                onConnectionClick={stableConnectionClick}
                onTreeAreaClick={handleTreeAreaClick}
                filter={filter}
                activeConnectionFolderIds={activeConnectionFolderIds}
                activeIndex={activeIndex}
                getNodeIndex={getNodeIndex}
                getRowRef={getRowRef}
                onTreeKeyDown={stableRowKeyDown}
                onRowFocus={handleRowFocus}
                folderRename={folderRename}
                moveActions={moveActions}
              />
            )}
          </div>
          {experimental && (
            <>
              <div
                className={`connection-list__resize-handle${isOuterResizable ? " connection-list__resize-handle--resizable" : ""}`}
                data-testid="sidebar-outer-separator"
                {...outerResizeProps}
              />
              <div
                ref={(el) => {
                  if (outerRemoteIdx >= 0) outerSectionRefs.current[outerRemoteIdx] = el;
                }}
                className="connection-list__remote-agents"
                style={
                  savedNoMatch
                    ? { flex: "1 1 auto" }
                    : outerRemoteIdx >= 0
                      ? { flex: outerFlexValues[outerRemoteIdx] }
                      : undefined
                }
              >
                <SidebarGroupHeader
                  title="Remote agents"
                  hint={REMOTE_AGENTS_PURPOSE}
                  expanded={!remoteAgentsCollapsed}
                  onToggle={toggleRemoteAgentsCollapsed}
                  headerTestId="sidebar-group-header-remote-agents"
                  toggleTestId="connection-list-remote-agents-toggle"
                  actions={
                    <Tooltip content="New remote agent" side="top">
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        icon={<Plus size={ICON_SIZE.md} />}
                        onClick={handleNewAgent}
                        aria-label="New remote agent"
                        data-testid="connection-list-new-agent"
                      />
                    </Tooltip>
                  }
                />
                {!remoteAgentsCollapsed && (
                  <SortableContext
                    items={visibleAgents.map((a) => a.id)}
                    strategy={verticalListSortingStrategy}
                  >
                    <div
                      className="connection-list__agents-scroll"
                      data-testid="remote-agents-scroll"
                      data-agent-list
                    >
                      {/*
                      Every agent renders at its natural content height so the
                      whole list overflows and scrolls in this container — an
                      expanded agent's tree is not squeezed into a flex slice
                      (which previously fixed the total height and defeated the
                      scroll while clipping expanded content), it just makes the
                      list taller and reachable by scrolling (#2116).
                    */}
                      {visibleAgents.map((agent) => (
                        <AgentNode
                          key={agent.id}
                          agent={agent}
                          // A name-matched agent shows its full tree (no content
                          // filter); one surfaced only by a child match keeps the
                          // query so just the matching connections show (#2485).
                          filterQuery={agentNameMatches(agent) ? "" : filterQuery}
                          // Every row the query matches shows the matched text,
                          // a name-matched agent's too (#6848).
                          highlightQuery={normalizedAgentQuery}
                          canMoveBy={canMoveAgentBy}
                          onMoveBy={moveAgentBy}
                        />
                      ))}
                      {!normalizedAgentQuery && remoteAgents.length === 0 && (
                        // The empty section names its action (#5851).
                        <SidebarEmptyState
                          compact
                          icon={Server}
                          title="No remote agents yet"
                          purpose={REMOTE_AGENTS_PURPOSE}
                          primaryAction={{
                            label: "New remote agent",
                            icon: <Plus size={ICON_SIZE.sm} />,
                            onClick: handleNewAgent,
                            testId: "remote-agents-none-new-agent",
                          }}
                          data-testid="remote-agents-none"
                        />
                      )}
                    </div>
                  </SortableContext>
                )}
              </div>
            </>
          )}
          <DragOverlay>
            {draggingFolder ? (
              <div
                className="connection-tree__drag-overlay"
                data-testid="connection-tree-folder-drag-overlay"
              >
                <FolderIcon
                  iconColor={draggingFolder.iconColor}
                  iconEmoji={draggingFolder.iconEmoji}
                />
                <span>{draggingFolder.name}</span>
                {folderDropReason && (
                  <span
                    className="connection-tree__drag-overlay-refusal"
                    role="status"
                    data-testid="connection-tree-folder-drag-refusal"
                  >
                    {folderDropReason}
                  </span>
                )}
              </div>
            ) : draggingSelectionCount > 1 ? (
              <div className="connection-tree__drag-overlay">
                <span>{draggingSelectionCount} connections</span>
              </div>
            ) : draggingConnection ? (
              <div className="connection-tree__drag-overlay">
                <ConnectionIcon
                  config={draggingConnection.config}
                  customIcon={draggingConnection.icon}
                  iconColor={draggingConnection.iconColor}
                  iconEmoji={draggingConnection.iconEmoji}
                  size={ICON_SIZE.md}
                />
                <span>{draggingConnection.name}</span>
              </div>
            ) : draggingAgentDef ? (
              <div className="connection-tree__drag-overlay">
                <ConnectionIcon
                  config={{
                    type: "remote-session",
                    config: { sessionType: draggingAgentDef.sessionType },
                  }}
                  customIcon={draggingAgentDef.icon}
                  iconColor={draggingAgentDef.iconColor}
                  iconEmoji={draggingAgentDef.iconEmoji}
                  size={ICON_SIZE.md}
                />
                <span>{draggingAgentDef.name}</span>
              </div>
            ) : draggingAgentName ? (
              <div className="connection-tree__drag-overlay">
                <Server size={ICON_SIZE.sm} />
                <span>{draggingAgentName}</span>
              </div>
            ) : null}
          </DragOverlay>
        </TreeDragSourceProvider>
      </DndContext>
      <ConfirmDeleteDialog
        open={deleteConfirm !== null}
        message={deleteConfirm?.message ?? ""}
        onConfirm={() => deleteConfirm?.onConfirm()}
        onCancel={() => {
          folderOptOut.reset();
          setDeleteConfirm(null);
        }}
        dontAskAgain={deleteConfirm?.undoable ? folderOptOut.dontAskAgain : undefined}
      />
      {insecureFtpDialog}
      <BulkEditConnectionsDialog />
      <FolderAppearanceDialog
        folder={folders.find((f) => f.id === appearanceFolderId) ?? null}
        onOpenChange={(open) => {
          if (!open) setAppearanceFolderId(null);
        }}
        onSave={updateFolder}
      />
    </div>
  );
}

interface RootDropZoneProps extends TreeNavProps {
  isCreatingFolder: boolean;
  onCreateFolder: (name: string) => void;
  onCancelCreateFolder: () => void;
  onNewConnection: () => void;
  /** Show the one-line empty state: another sidebar group has content (#5702). */
  compactEmptyState: boolean;
  /** Opens Settings ▸ Import & migration ▸ From another tool (#6578). */
  onImport: () => void;
  /** The main area's empty-window welcome holds the one primary button (#6578). */
  primaryInWindow: boolean;
  onNewFolder: () => void;
  rootFolders: ConnectionFolder[];
  rootConnections: SavedConnection[];
  folders: ConnectionFolder[];
  connections: SavedConnection[];
  /** Toggle a folder; `subtree` (Alt+click) sets its whole subtree the same way (#6842). */
  onToggle: (folderId: string, subtree?: boolean) => void;
  /** Connect; `onOpened` gets the opened tab (#7099). */
  onConnect: (connection: SavedConnection, onOpened?: (tabId: string) => void) => void;
  onEdit: (connectionId: string) => void;
  onDelete: (connectionId: string) => void;
  onDuplicate: (connectionId: string) => void;
  /** Open a network tool on the connection's host (#6833). */
  onNetworkTool: (connection: SavedConnection, tool: NetworkTool) => void;
  onDeleteFolder: (folderId: string) => void;
  onCreateSubfolder: (parentId: string, name: string) => void;
  onNewConnectionInFolder: (folderId: string) => void;
  onFolderAppearance: (folderId: string) => void;
  selectedConnectionIds: Set<string>;
  onConnectionClick: (connectionId: string, event: React.MouseEvent) => void;
  onTreeAreaClick: (event: React.MouseEvent) => void;
}

function RootDropZone({
  isCreatingFolder,
  onCreateFolder,
  onCancelCreateFolder,
  onNewConnection,
  compactEmptyState,
  onImport,
  primaryInWindow,
  onNewFolder,
  rootFolders,
  rootConnections,
  folders,
  connections,
  onToggle,
  onConnect,
  onEdit,
  onDelete,
  onDuplicate,
  onNetworkTool,
  onDeleteFolder,
  onCreateSubfolder,
  onNewConnectionInFolder,
  onFolderAppearance,
  selectedConnectionIds,
  onConnectionClick,
  onTreeAreaClick,
  filter,
  activeConnectionFolderIds,
  activeIndex,
  getNodeIndex,
  getRowRef,
  onTreeKeyDown,
  onRowFocus,
  moveActions,
  folderRename,
}: RootDropZoneProps) {
  const sortFolderByName = useAppStore((s) => s.sortFolderByName);
  const { setNodeRef, isOver } = useDroppable({
    id: "root",
    data: { type: "root" },
  });
  const visibleRootFolders = useMemo(
    () => (filter ? rootFolders.filter((f) => filter.visibleFolderIds.has(f.id)) : rootFolders),
    [filter, rootFolders]
  );
  const visibleRootConnections = useMemo(
    () =>
      filter
        ? rootConnections.filter((c) => filter.matchingConnectionIds.has(c.id))
        : rootConnections,
    [filter, rootConnections]
  );
  // Each folder finds its children by lookup, not by filtering (#6585).
  const buckets = useMemo(() => bucketTree(folders, connections), [folders, connections]);
  const hasVisibleResults = visibleRootFolders.length + visibleRootConnections.length > 0;
  // The names the root level shows side by side: each is cut against them (#6461).
  const rootNames = useSiblingNames(
    visibleRootFolders.map((f) => f.name),
    visibleRootConnections.map((c) => c.name)
  );
  // As for New Subfolder: open the input only once the menu has closed (#5323).
  const newFolderMenu = useOpenAfterMenuClose(onNewFolder);
  const drag = useTreeDragSource();
  const isConnectionOver = isOver && drag.type !== "agent" && drag.type !== "agent-connection";

  return (
    <ContextMenuRoot>
      <ContextMenuTrigger asChild>
        {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus, jsx-a11y/click-events-have-key-events -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG); a click on empty space clears the selection, as Escape on a row does */}
        <div
          ref={setNodeRef}
          className={`connection-list__tree${isConnectionOver ? " connection-tree__root-drop--over" : ""}`}
          onClick={onTreeAreaClick}
          role="tree"
          aria-label="Connections"
          aria-multiselectable="true"
        >
          {isCreatingFolder && (
            <InlineFolderInput
              depth={0}
              validate={(name) => folderRename.validateNew(null, name)}
              onConfirm={onCreateFolder}
              onCancel={onCancelCreateFolder}
            />
          )}
          {!filter && !isCreatingFolder && !hasVisibleResults && (
            <ConnectionsEmptyState
              onNewConnection={onNewConnection}
              compact={compactEmptyState}
              onImport={onImport}
              primaryInWindow={primaryInWindow}
            />
          )}
          {visibleRootFolders.map((folder) => (
            <TreeNode
              key={folder.id}
              folder={folder}
              buckets={buckets}
              onToggle={onToggle}
              onConnect={onConnect}
              onEdit={onEdit}
              onDelete={onDelete}
              onDuplicate={onDuplicate}
              onNetworkTool={onNetworkTool}
              onDeleteFolder={onDeleteFolder}
              onCreateSubfolder={onCreateSubfolder}
              onNewConnectionInFolder={onNewConnectionInFolder}
              onFolderAppearance={onFolderAppearance}
              selectedConnectionIds={selectedConnectionIds}
              onConnectionClick={onConnectionClick}
              depth={0}
              filter={filter}
              activeConnectionFolderIds={activeConnectionFolderIds}
              activeIndex={activeIndex}
              getNodeIndex={getNodeIndex}
              getRowRef={getRowRef}
              onTreeKeyDown={onTreeKeyDown}
              onRowFocus={onRowFocus}
              moveActions={moveActions}
              folderRename={folderRename}
              siblingNames={rootNames}
            />
          ))}
          {visibleRootConnections.map((conn) => {
            const connIndex = getNodeIndex(conn.id);
            return (
              <ConnectionItem
                key={conn.id}
                connection={conn}
                depth={0}
                atRoot
                siblingNames={rootNames}
                filterQuery={filter?.query}
                isSelected={selectedConnectionIds.has(conn.id)}
                bulkCount={bulkCountFor(selectedConnectionIds, conn.id)}
                onConnect={onConnect}
                onEdit={onEdit}
                onDelete={onDelete}
                onDuplicate={onDuplicate}
                onNetworkTool={onNetworkTool}
                onConnectionClick={onConnectionClick}
                rowIndex={connIndex}
                tabStop={connIndex === activeIndex}
                getRowRef={getRowRef}
                onTreeKeyDown={onTreeKeyDown}
                onRowFocus={onRowFocus}
                moveActions={moveActions}
              />
            );
          })}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        onCloseAutoFocus={(event) => {
          moveActions.clipboard.onMenuCloseAutoFocus(event);
          newFolderMenu.onCloseAutoFocus(event);
        }}
      >
        <MenuItem onSelect={onNewConnection} data-testid="context-root-new-connection">
          <Plus size={ICON_SIZE.sm} /> New connection
        </MenuItem>
        <MenuItem onSelect={newFolderMenu.request} data-testid="context-root-new-folder">
          <FolderPlus size={ICON_SIZE.sm} /> New folder
        </MenuItem>
        <PasteMenuItem
          clipboard={moveActions.clipboard}
          folderId={null}
          testId="context-root-paste"
        />
        <MenuSeparator />
        <MenuItem onSelect={() => sortFolderByName(null)} data-testid="context-root-sort-by-name">
          <ArrowDownAZ size={ICON_SIZE.sm} /> Sort by name
        </MenuItem>
      </ContextMenuContent>
    </ContextMenuRoot>
  );
}
