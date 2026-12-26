import { memo, useState, useMemo } from "react";
import type { NetworkTool } from "@/types/terminal";
import { type FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import { useAppStore } from "@/store/appStore";
import { AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";
import {
  AgentReconnectingMenuNote,
  useAgentChangesBlocked,
  useChangesUnavailableReason,
} from "../AgentReconnectingMenuNote";
import { refuseAgentChangeWhileReconnecting } from "@/utils/agentReconnectingGate";
import {
  agentTreeScope,
  captureNeighborFocus,
  handleTreeRowActionKey,
  treeRowKeyShortcuts,
} from "@/utils/treeRowKeys";
import { useAgentItemDelete } from "./useAgentItemDelete";
import { InlineFolderInput } from "../InlineFolderInput";
import { useOpenAfterMenuClose } from "../useOpenAfterMenuClose";
import { TreeFolderRow, treeItemRowClassName, treeRowPaddingLeft } from "../TreeRow";
import { TreeRowMenu } from "../TreeRowMenu";
import { EmptyFolderHint } from "../EmptyFolderHint";
import { FolderRowMenuItems } from "../FolderRowMenuItems";
import type { FolderMoveActions } from "../FolderMoveMenuItems";
import { folderDeleteDetails } from "../folderDeleteMessage";
import { findMatchRange } from "@/utils/searchHighlight";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import { useFolderRowDnd } from "@/hooks/useFolderRowDnd";
import type { FolderRenameActions } from "@/hooks/useFolderRename";
import { useTreeDragSource } from "../treeDragSource";
import {
  AGENT_FOLDER_DRAG_TYPE,
  AGENT_FOLDER_DROP_TYPE,
  agentFolderDndId,
  NO_AGENT_DEFINITIONS,
  NO_AGENT_FOLDERS,
  type AgentTreeBuckets,
  type AgentTreeNavProps,
} from "./agentTreeModel";
import { AgentConnectionItem } from "./AgentConnectionItem";

export interface AgentFolderNodeProps extends AgentTreeNavProps {
  agentId: string;
  folder: AgentFolderInfo;
  buckets: AgentTreeBuckets;
  /** Saved connections in each folder, subfolders included: a closed folder shows it. */
  folderCounts: ReadonlyMap<string, number>;
  /** The one folder rename (#7907): the menu's Rename and F2. */
  folderRename: FolderRenameActions<AgentFolderInfo>;
  /** The one folder moves (#7907): Move to folder ▸ and the drag. */
  folderMoves: FolderMoveActions;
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
 * An agent folder and its subtree, on the one folder tree (#7907, #7986): the
 * shared folder row, its drag wiring, menu, inline rename and empty hint, as
 * in Connections and Automations. Memoised (#6623) with its children looked
 * up in the agent's buckets, so a change elsewhere in the tree skips it.
 */
export const AgentFolderNode = memo(function AgentFolderNode({
  agentId,
  folder,
  buckets,
  folderCounts,
  folderRename,
  folderMoves,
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
  // The one delete flow (#7909): confirm, then Undo. A keyboard-started
  // delete moves focus to a neighbor once the row is gone (#5181).
  const deletion = useAgentItemDelete(agentId, "folder");

  const [creatingSubfolder, setCreatingSubfolder] = useState(false);
  // The subfolder input opens only once the menu has closed: opened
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
  // The agent moves a deleted folder's connections and subfolders to its top
  // level, so the shared details say "the top level".
  const requestDelete = () =>
    deletion.request({
      id: folder.id,
      name: folder.name,
      details: folderDeleteDetails(
        [{ ...folder, parentId: null }, ...childFolders],
        childDefinitions,
        folder.id
      ),
    });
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

  const rowIndex = getNodeIndex(folder.id);
  const rowRef = getRowRef(rowIndex);
  // The one folder row drag wiring (#7907): drop target, drag handle and
  // roving row. Folder ids are only unique per agent, so the ids are scoped.
  const subtreeIds = folderMoves.subtreeIds;
  const { setRowNode, isOver, isDragging, dragAttributes, dragListeners } = useFolderRowDnd({
    folderId: folder.id,
    dndId: agentFolderDndId(agentId, folder.id),
    dropType: AGENT_FOLDER_DROP_TYPE,
    dragType: AGENT_FOLDER_DRAG_TYPE,
    dropData: { agentId, folderId: folder.id },
    dragData: {
      agentId,
      folderId: folder.id,
      folder,
      blockedFolderIds: () => subtreeIds(folder.id),
    },
    rowRef,
  });
  // Plain drag values, not dnd-kit's per-pointer-move context (#6585).
  const drag = useTreeDragSource();
  const sameAgent = drag.agentId === agentId;
  // A refused folder target says why (#6895): itself, a subfolder, or a
  // same-named sibling.
  const folderDragRefused =
    isOver &&
    sameAgent &&
    drag.type === AGENT_FOLDER_DRAG_TYPE &&
    (!!drag.blockedFolderIds?.has(folder.id) ||
      (!!drag.folderId && folderMoves.dropRefusal(drag.folderId, folder.id) !== null));
  const takesDrop =
    isOver &&
    sameAgent &&
    (drag.type === "agent-connection" || drag.type === AGENT_FOLDER_DRAG_TYPE) &&
    !folderDragRefused;

  // The agent is reconnecting (#7346): it refuses changes to its folders and
  // saved connections, so the folder's change actions are disabled and say why.
  const changesBlocked = useAgentChangesBlocked();
  // The change rows stay reachable by the arrows and say why (#9283).
  const changesReason = useChangesUnavailableReason();

  return (
    <div>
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
        <TreeRowMenu
          items={
            <>
              <AgentReconnectingMenuNote blocked={changesBlocked} />
              <FolderRowMenuItems
                folder={folder}
                testIdPrefix="context-agent-folder"
                disabledReason={changesReason}
                newItem={{
                  label: "New connection",
                  onSelect: () => onNewConnection(folder.id),
                  testId: "context-agent-folder-new-connection",
                }}
                onNewSubfolder={() => {
                  subfolderMenu.request();
                  // The input renders inside the children, so open the folder.
                  if (!expanded) onToggleFolder(folder.id);
                }}
                onRename={() => folderRename.start(folder.id)}
                move={folderMoves}
                onDelete={requestDelete}
              />
            </>
          }
          name={folder.name}
          buttonTestId={`agent-folder-more-${folder.id}`}
          onCloseAutoFocus={subfolderMenu.onCloseAutoFocus}
        >
          {(more) => (
            <div className={treeItemRowClassName()} role="none">
              <TreeFolderRow
                buttonRef={setRowNode}
                label={folder.name}
                labelSiblings={siblingNames}
                labelHighlight={folderHighlight}
                testId={`agent-folder-toggle-${folder.id}`}
                expanded={expanded}
                indentPx={treeRowPaddingLeft(depth)}
                ariaLevel={depth + 1}
                tabIndex={rowIndex === activeIndex ? 0 : -1}
                dropOver={takesDrop}
                dropRefused={folderDragRefused}
                dragging={isDragging}
                dragAttributes={dragAttributes}
                dragListeners={dragListeners}
                count={expanded ? undefined : (folderCounts.get(folder.id) ?? 0)}
                onClick={(e) => onToggleFolder(folder.id, e.altKey)}
                onKeyDown={(e) => {
                  // Row-action keys (#5181): Shift+F10 menu, F2 rename (#5233),
                  // Delete confirm.
                  const handled = handleTreeRowActionKey(e, {
                    onRename: () => folderRename.start(folder.id),
                    onDelete: (row) => {
                      if (refuseAgentChangeWhileReconnecting(changesBlocked)) return;
                      deletion.focusAfter.current = captureNeighborFocus(
                        row,
                        undefined,
                        agentTreeScope(agentId)
                      );
                      requestDelete();
                    },
                  });
                  if (!handled) onTreeKeyDown(e, folder.id);
                }}
                onFocus={() => onRowFocus(rowIndex)}
                aria-keyshortcuts={treeRowKeyShortcuts({ rename: true, delete: true })}
              />
              {more}
            </div>
          )}
        </TreeRowMenu>
      )}
      {deletion.dialog}

      {expanded && (
        <div className="connection-tree__children" role="group">
          {creatingSubfolder && (
            <InlineFolderInput
              depth={depth + 1}
              validate={(name) => folderRename.validateNew(folder.id, name)}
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
              folderCounts={folderCounts}
              folderRename={folderRename}
              folderMoves={folderMoves}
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
          {!filter &&
            !creatingSubfolder &&
            childFolders.length === 0 &&
            childDefinitions.length === 0 && (
              // An expanded, empty folder says so instead of showing nothing (#7496).
              <EmptyFolderHint
                depth={depth + 1}
                folderId={folder.id}
                onNewConnection={() => {
                  if (refuseAgentChangeWhileReconnecting(changesBlocked)) return;
                  onNewConnection(folder.id);
                }}
              />
            )}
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
