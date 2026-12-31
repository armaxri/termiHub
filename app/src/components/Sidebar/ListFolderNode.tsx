import { EmptyFolderHint } from "@/components/Sidebar/EmptyFolderHint";
import { FolderRowMenuItems, type FolderNewItem } from "@/components/Sidebar/FolderRowMenuItems";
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
import type { ListFolder } from "@/types/generated/ListFolder";
import type { ListFolderRow } from "@/utils/folderedListRows";
import { findMatchRange } from "@/utils/searchHighlight";
import { treeRowKeyShortcuts } from "@/utils/treeRowKeys";

/** How a folder row of a list takes part in its drag context. */
export interface ListFolderDnd {
  /** Its id in the drag context, apart from every other group's folders. */
  dndId: string;
  /** The drop type of the list's folder rows. */
  dropType: string;
  /** The drag type of the list's folder rows. */
  dragType: string;
  /** The drag type of its group's item rows: only those go in. */
  itemDragType: string;
}

/** Props of {@link ListFolderNode}. */
export interface ListFolderNodeProps<G extends string> {
  row: ListFolderRow;
  /** The group of the list it is in (Services: its kind; Monitors: its one group). */
  group: G;
  /** The search, for the name's match highlight. */
  query: string;
  /** The names beside it, for its label's cut. */
  siblingNames?: readonly string[];
  /** Roving-tabindex props of the row (ref included). */
  rowProps: FlatRovingItemProps<HTMLElement>;
  rename: FolderRenameActions<ListFolder>;
  moves: FolderMoveActions;
  /** The new-folder input shows in this folder. */
  creating: boolean;
  /** Show the new-folder input in this folder, or nowhere (`undefined`). */
  setCreatingIn: (parentId: string | undefined) => void;
  /** Create a folder named `name` in this folder. */
  onCreate: (name: string) => void;
  onToggle: (subtree?: boolean) => void;
  onSortByName: () => void;
  onDelete: () => void;
  /** Its "New … here" (#9823): makes a new item of its group inside it. */
  newItem: FolderNewItem;
  dnd: ListFolderDnd;
  /** What it says it holds while closed: "3 monitors". */
  countLabel: (count: number) => string;
  /** Its items, plural, for the empty hint: "monitors". */
  things: string;
  /** Test id stem: `<prefix>-toggle-<id>`, `<prefix>-more-<id>`. */
  testIdPrefix: string;
  className?: string;
}

/**
 * A folder of a foldered sidebar list (#9278, #9935): the one folder tree's
 * folder row, menu (`TreeRowMenu` with its "…"), inline rename, drag wiring,
 * new-subfolder input and empty hint, as an automation or connection folder
 * has them. Dropped on, it takes its group's items and folders; dragged, it
 * nests in another. Services and Monitors draw their folders with it.
 */
export function ListFolderNode<G extends string>({
  row,
  group,
  query,
  siblingNames,
  rowProps,
  rename,
  moves,
  creating,
  setCreatingIn,
  onCreate,
  onToggle,
  onSortByName,
  onDelete,
  newItem,
  dnd,
  countLabel,
  things,
  testIdPrefix,
  className,
}: ListFolderNodeProps<G>) {
  const { folder, depth, isExpanded: expanded } = row;
  const { ref, role: _role, "aria-level": level, tabIndex, ...rovingProps } = rowProps;
  // The input opens once the menu has closed, or its focus return cancels it (#5323).
  const subfolderMenu = useOpenAfterMenuClose(() => setCreatingIn(folder.id));
  const { setRowNode, isOver, activeData, isDragging, dragAttributes, dragListeners } =
    useFolderRowDnd({
      folderId: folder.id,
      dndId: dnd.dndId,
      dropType: dnd.dropType,
      dragType: dnd.dragType,
      dragData: { kind: group, folderId: folder.id },
      dropData: { kind: group, folderId: folder.id },
      rowRef: ref,
    });
  const draggedFolder =
    activeData?.type === dnd.dragType && activeData.kind === group
      ? String(activeData.folderId)
      : null;
  const otherGroup =
    activeData !== undefined && activeData.type !== dnd.itemDragType && draggedFolder === null;
  const refused =
    otherGroup ||
    Boolean(activeData?.inAgent) ||
    (draggedFolder !== null &&
      (moves.subtreeIds(draggedFolder).has(folder.id) ||
        moves.dropRefusal(draggedFolder, folder.id) !== null));
  const takes = isOver && !refused;

  const shown =
    rename.renamingId === folder.id ? (
      <InlineFolderInput
        depth={depth}
        initialName={folder.name}
        ariaLabel={`Rename folder ${folder.name}`}
        validate={(name) => rename.validate(folder as ListFolder, name)}
        onConfirm={(name) => rename.commit(folder as ListFolder, name)}
        onCancel={(reason) => rename.cancel(folder as ListFolder, reason)}
      />
    ) : (
      // The tree's one row menu (#8022): right-click, its "…" and Shift+F10
      // open the same items, as on every folder row.
      <TreeRowMenu
        items={
          <FolderRowMenuItems
            folder={folder}
            newItem={newItem}
            onNewSubfolder={() => {
              subfolderMenu.request();
              // The input shows inside the folder, so open it.
              if (!expanded) onToggle();
            }}
            onRename={() => rename.start(folder.id)}
            onSortByName={onSortByName}
            move={moves}
            onDelete={onDelete}
          />
        }
        name={folder.name}
        buttonTestId={`${testIdPrefix}-more-${folder.id}`}
        onCloseAutoFocus={subfolderMenu.onCloseAutoFocus}
      >
        {(more) => (
          <div className={treeItemRowClassName()} role="none">
            <TreeFolderRow
              {...rovingProps}
              buttonRef={setRowNode}
              label={folder.name}
              labelSiblings={siblingNames}
              labelHighlight={row.matched ? findMatchRange(folder.name, query.trim()) : null}
              expanded={expanded}
              indentPx={treeRowPaddingLeft(depth)}
              ariaLevel={level ?? depth + 2}
              tabIndex={tabIndex}
              dropOver={takes}
              dropRefused={isOver && refused}
              dragging={isDragging}
              dragAttributes={dragAttributes}
              dragListeners={dragListeners}
              testId={`${testIdPrefix}-toggle-${folder.id}`}
              count={expanded ? undefined : row.count}
              countLabel={countLabel}
              onClick={(e) => onToggle(e.altKey)}
              aria-keyshortcuts={treeRowKeyShortcuts({ rename: true, delete: true })}
            />
            {more}
          </div>
        )}
      </TreeRowMenu>
    );

  const empty = expanded && !row.hasChildren && query.trim() === "";
  return (
    <div role="none" className={className}>
      {shown}
      {creating && expanded && (
        <InlineFolderInput
          depth={depth + 1}
          validate={(name) => rename.validateNew(folder.id, name)}
          onConfirm={(name) => {
            setCreatingIn(undefined);
            onCreate(name);
          }}
          onCancel={() => setCreatingIn(undefined)}
        />
      )}
      {empty && !creating && (
        <EmptyFolderHint depth={depth + 1} folderId={folder.id} things={things} />
      )}
    </div>
  );
}
