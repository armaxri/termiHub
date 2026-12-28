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
import type { ListFolder } from "@/types/generated/ListFolder";
import { t } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { findMatchRange } from "@/utils/searchHighlight";
import type { FolderRow } from "@/utils/serviceRows";
import { treeRowKeyShortcuts } from "@/utils/treeRowKeys";
import {
  SERVICE_FOLDER_DRAG_TYPE,
  SERVICE_FOLDER_DROP_TYPE,
  serviceFolderCountLabel,
  serviceFolderDndId,
} from "./useServiceFolders";
import { SERVICE_REORDER_TYPE } from "./useServiceTree";
import type { NewServiceEntry } from "./newServiceEntries";
import { NewEntryLabel } from "./NewEntryLabel";

/** Props of {@link ServiceFolderNode}. */
export interface ServiceFolderNodeProps {
  row: FolderRow;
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
  /** The kinds of its group, as the toolbar's New ▾ lists them: its New ▸ (#9823). */
  newEntries: readonly NewServiceEntry[];
  /** Why its group's services cannot be made now (a locked store, #9368), or `null`. */
  newOffReason: string | null;
}

/**
 * A folder of a Services group (#9278): the one folder tree's folder row, menu
 * (`TreeRowMenu` with its "…"), inline rename, drag wiring, new-subfolder input
 * and empty hint, as an automation or connection folder has them. Dropped on,
 * it takes its group's services and folders; dragged, it nests in another.
 */
export function ServiceFolderNode({
  row,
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
  newEntries,
  newOffReason,
}: ServiceFolderNodeProps) {
  const { folder, kind, depth, isExpanded: expanded } = row;
  const { ref, role: _role, "aria-level": level, tabIndex, ...rovingProps } = rowProps;
  // The input opens once the menu has closed, or its focus return cancels it (#5323).
  const subfolderMenu = useOpenAfterMenuClose(() => setCreatingIn(folder.id));
  const { setRowNode, isOver, activeData, isDragging, dragAttributes, dragListeners } =
    useFolderRowDnd({
      folderId: folder.id,
      dndId: serviceFolderDndId(kind, folder.id),
      dropType: SERVICE_FOLDER_DROP_TYPE,
      dragType: SERVICE_FOLDER_DRAG_TYPE,
      dragData: { kind, folderId: folder.id },
      dropData: { kind, folderId: folder.id },
      rowRef: ref,
    });
  const draggedFolder =
    activeData?.type === SERVICE_FOLDER_DRAG_TYPE && activeData.kind === kind
      ? String(activeData.folderId)
      : null;
  const otherGroup =
    activeData !== undefined &&
    activeData.type !== SERVICE_REORDER_TYPE[kind] &&
    draggedFolder === null;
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
            newItem={{
              label: t(
                kind === "tunnel" ? "service.folder.new.tunnel" : "service.folder.new.fileServer"
              ),
              testId: `context-folder-new-${kind === "tunnel" ? "tunnel" : "file-server"}`,
              choices: newEntries.map((entry) => ({
                id: entry.id,
                label: <NewEntryLabel entry={entry} />,
                icon: <entry.icon size={ICON_SIZE.sm} />,
                onSelect: () => entry.openIn(folder.id),
                disabledReason: newOffReason,
                testId: `context-folder-new-${entry.id}`,
              })),
            }}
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
        buttonTestId={`service-folder-more-${folder.id}`}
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
              testId={`service-folder-toggle-${folder.id}`}
              count={expanded ? undefined : row.count}
              countLabel={serviceFolderCountLabel(kind)}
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
    <div role="none" className="services-sidebar__folder">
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
        <EmptyFolderHint
          depth={depth + 1}
          folderId={folder.id}
          things={kind === "tunnel" ? "tunnels" : "file servers"}
        />
      )}
    </div>
  );
}
