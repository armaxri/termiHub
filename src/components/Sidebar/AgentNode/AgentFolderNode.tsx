import { memo, useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useDroppable } from "@dnd-kit/core";
import { Plus, Pencil, Trash2, FolderPlus } from "lucide-react";
import type { NetworkTool } from "@/types/terminal";
import { type FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import {
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  MenuItem,
  MenuSeparator,
} from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";
import { ConfirmDeleteDialog } from "../ConfirmDeleteDialog";
import { AgentReconnectingMenuNote, useAgentChangesBlocked } from "../AgentReconnectingMenuNote";
import { refuseAgentChangeWhileReconnecting } from "@/utils/agentReconnectingGate";
import {
  agentTreeScope,
  captureNeighborFocus,
  handleTreeRowActionKey,
  rescueFocusAfterRemoval,
  treeRowKeyShortcuts,
  type FocusTarget,
} from "@/utils/treeRowKeys";
import { localKeyShortcut } from "@/services/localKeys";
import { agentFolderDeleteMessage } from "../agentDeleteMessages";
import { InlineFolderInput, type InlineFolderCancelReason } from "../InlineFolderInput";
import { useOpenAfterMenuClose } from "../useOpenAfterMenuClose";
import { folderRenameError } from "@/utils/folderRename";
import { TreeFolderRow, treeRowPaddingLeft } from "../TreeRow";
import { EmptyFolderHint } from "../EmptyFolderHint";
import { findMatchRange } from "@/utils/connectionSearch";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import { useTreeDragSource } from "../treeDragSource";
import {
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
export const AgentFolderNode = memo(function AgentFolderNode({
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
