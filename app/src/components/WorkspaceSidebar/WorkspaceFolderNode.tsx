import { EmptyFolderHint } from "@/components/Sidebar/EmptyFolderHint";
import { FolderRowMenuItems } from "@/components/Sidebar/FolderRowMenuItems";
import type { FolderMoveActions } from "@/components/Sidebar/FolderMoveMenuItems";
import { InlineFolderInput } from "@/components/Sidebar/InlineFolderInput";
import {
  TreeFolderRow,
  treeItemRowClassName,
  treeRowPaddingLeft,
} from "@/components/Sidebar/TreeRow";
import { TreeRowMenu } from "@/components/Sidebar/TreeRowMenu";
import { useOpenAfterMenuClose } from "@/components/Sidebar/useOpenAfterMenuClose";
import type { FlatRovingItemProps } from "@/hooks/useFlatRovingNav";
import type { FolderRenameActions } from "@/hooks/useFolderRename";
import { useFolderRowDnd } from "@/hooks/useFolderRowDnd";
import { t, tf } from "@/i18n/catalog";
import type { ListFolder } from "@/types/generated/ListFolder";
import type { FolderTreeFilter } from "@/utils/folderTree";
import { findMatchRange } from "@/utils/searchHighlight";
import { treeRowKeyShortcuts } from "@/utils/treeRowKeys";
import {
  WORKSPACE_FOLDER_DRAG_TYPE,
  WORKSPACE_FOLDER_DROP_TYPE,
  WORKSPACE_REORDER_TYPE,
  type WorkspaceTreeNode,
} from "./useWorkspaceTree";

/** "1 workspace" / "12 workspaces", for a closed folder's accessible name. */
function workspaceCountLabel(count: number): string {
  return count === 1
    ? t("workspace.folder.count.one")
    : tf("workspace.folder.count.other", { count });
}

/** Props of {@link WorkspaceFolderNode}. */
export interface WorkspaceFolderNodeProps {
  /** The folder's node in the flattened tree. */
  node: WorkspaceTreeNode;
  /** Workspaces inside, its subfolders included; shown while it is closed. */
  count: number;
  /** The active workspace is inside it: closed, it shows the shared cue. */
  containsActive: boolean;
  /** The names beside it, for its label's cut. */
  siblingNames?: readonly string[];
  /** The search, for the match highlight. */
  filter: FolderTreeFilter | null;
  /** Roving-tabindex props of the row (ref included). */
  rowProps: FlatRovingItemProps<HTMLElement>;
  rename: FolderRenameActions<ListFolder>;
  moves: FolderMoveActions;
  /** Where the new-folder input shows: a folder id, `null` = the top level, `undefined` = nowhere. */
  creatingIn: string | null | undefined;
  /** Show the new-folder input in `parentId`, or nowhere (`undefined`). */
  setCreatingIn: (parentId: string | null | undefined) => void;
  /** Create a folder named `name` in `parentId`. */
  onCreate: (name: string, parentId: string) => void;
  onToggle: (folderId: string, subtree?: boolean) => void;
  onSortByName: (folderId: string) => void;
  onDelete: (folderId: string) => void;
  /** Save the open layout as a new workspace inside the folder (#9823). */
  onSaveLayoutHere: (folderId: string) => void;
  /** Why the open layout cannot be saved now (an empty window, a locked store), or `null`. */
  saveOffReason: string | null;
}

/**
 * A folder of the Workspaces list with what shows below it (#9419): the one
 * folder tree's folder row, menu (`TreeRowMenu` with its "…"), inline rename,
 * drag wiring, new-subfolder input and empty hint, as an automation or
 * service folder has them. Closed over the active workspace, it carries the
 * connection tree's "contains the active" cue. Dropped on, it takes
 * workspaces and folders; dragged, it nests in another folder.
 */
export function WorkspaceFolderNode({
  node,
  count,
  containsActive,
  siblingNames,
  filter,
  rowProps,
  rename,
  moves,
  creatingIn,
  setCreatingIn,
  onCreate,
  onToggle,
  onSortByName,
  onDelete,
  onSaveLayoutHere,
  saveOffReason,
}: WorkspaceFolderNodeProps) {
  const folder = node.folder as ListFolder;
  const { depth, isExpanded: expanded } = node;
  const { ref, role: _role, "aria-level": _level, tabIndex, ...rovingProps } = rowProps;
  // The input opens once the menu has closed, or its focus return cancels it (#5323).
  const subfolderMenu = useOpenAfterMenuClose(() => setCreatingIn(folder.id));
  const { setRowNode, isOver, activeData, isDragging, dragAttributes, dragListeners } =
    useFolderRowDnd({
      folderId: folder.id,
      dropType: WORKSPACE_FOLDER_DROP_TYPE,
      dragType: WORKSPACE_FOLDER_DRAG_TYPE,
      dragData: { folderId: folder.id },
      rowRef: ref,
    });
  const draggedFolder =
    activeData?.type === WORKSPACE_FOLDER_DRAG_TYPE ? String(activeData.folderId) : null;
  const refused =
    draggedFolder !== null &&
    (moves.subtreeIds(draggedFolder).has(folder.id) ||
      moves.dropRefusal(draggedFolder, folder.id) !== null);
  const takes =
    isOver && !refused && (draggedFolder !== null || activeData?.type === WORKSPACE_REORDER_TYPE);

  const row =
    rename.renamingId === folder.id ? (
      <InlineFolderInput
        depth={depth}
        initialName={folder.name}
        ariaLabel={`Rename folder ${folder.name}`}
        validate={(name) => rename.validate(folder, name)}
        onConfirm={(name) => rename.commit(folder, name)}
        onCancel={(reason) => rename.cancel(folder, reason)}
      />
    ) : (
      // The tree's one row menu (#8022): right-click, its "…" and Shift+F10
      // open the same items, as on every folder row.
      <TreeRowMenu
        items={
          <FolderRowMenuItems
            folder={folder}
            newItem={{
              label: t("workspace.folder.saveLayoutHere"),
              onSelect: () => onSaveLayoutHere(folder.id),
              testId: "context-folder-save-layout-here",
              disabledReason: saveOffReason,
            }}
            onNewSubfolder={() => {
              subfolderMenu.request();
              // The input shows inside the folder, so open it.
              if (!expanded) onToggle(folder.id);
            }}
            onRename={() => rename.start(folder.id)}
            onSortByName={() => onSortByName(folder.id)}
            move={moves}
            onDelete={() => onDelete(folder.id)}
          />
        }
        name={folder.name}
        buttonTestId={`workspace-folder-more-${folder.id}`}
        onCloseAutoFocus={subfolderMenu.onCloseAutoFocus}
      >
        {(more) => (
          <div className={treeItemRowClassName()} role="none">
            <TreeFolderRow
              {...rovingProps}
              buttonRef={setRowNode}
              label={folder.name}
              labelSiblings={siblingNames}
              labelHighlight={
                filter?.matchedFolderIds.has(folder.id)
                  ? findMatchRange(folder.name, filter.query)
                  : null
              }
              expanded={expanded}
              indentPx={treeRowPaddingLeft(depth)}
              ariaLevel={depth + 1}
              tabIndex={tabIndex}
              dropOver={takes}
              dropRefused={isOver && refused}
              dragging={isDragging}
              dragAttributes={dragAttributes}
              dragListeners={dragListeners}
              testId={`workspace-folder-toggle-${folder.id}`}
              containsActiveLabel={
                !expanded && containsActive ? t("workspace.folder.containsActive") : undefined
              }
              count={expanded ? undefined : count}
              countLabel={workspaceCountLabel}
              onClick={(e) => onToggle(folder.id, e.altKey)}
              aria-keyshortcuts={treeRowKeyShortcuts({ rename: true, delete: true })}
            />
            {more}
          </div>
        )}
      </TreeRowMenu>
    );

  const creating = creatingIn === folder.id && expanded;
  const empty = expanded && !node.hasChildren && !filter;
  return (
    <div role="none" className="workspace-sidebar__folder">
      {row}
      {creating && (
        <InlineFolderInput
          depth={depth + 1}
          validate={(name) => rename.validateNew(folder.id, name)}
          onConfirm={(name) => {
            setCreatingIn(undefined);
            onCreate(name, folder.id);
          }}
          onCancel={() => setCreatingIn(undefined)}
        />
      )}
      {empty && !creating && (
        <EmptyFolderHint depth={depth + 1} folderId={folder.id} things="workspaces" />
      )}
    </div>
  );
}
