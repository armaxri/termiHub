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
import type { AutomationFolder } from "@/types/generated/AutomationFolder";
import { findMatchRange } from "@/utils/searchHighlight";
import type { FolderTreeFilter } from "@/utils/folderTree";
import { treeRowKeyShortcuts } from "@/utils/treeRowKeys";
import {
  AUTOMATION_FOLDER_DRAG_TYPE,
  AUTOMATION_FOLDER_DROP_TYPE,
  AUTOMATION_REORDER_TYPE,
} from "./useAutomationTree";

/** "1 automation" / "12 automations", for a folder's accessible name. */
function automationCountLabel(count: number): string {
  return count === 1 ? "1 automation" : `${count} automations`;
}

/** Props of {@link AutomationFolderRow}. */
export interface AutomationFolderRowProps {
  folder: AutomationFolder;
  depth: number;
  expanded: boolean;
  /** Automations inside, its subfolders included; shown while it is closed. */
  count: number;
  /** The names beside it, for its label's cut. */
  siblingNames?: readonly string[];
  /** The search, for the match highlight. */
  filter: FolderTreeFilter | null;
  /** Roving-tabindex props of the row (ref included). */
  rowProps: FlatRovingItemProps<HTMLElement>;
  rename: FolderRenameActions<AutomationFolder>;
  moves: FolderMoveActions;
  onToggle: (folderId: string, subtree?: boolean) => void;
  /** Open the inline input for a subfolder of it. */
  onNewSubfolder: (folderId: string) => void;
  onSortByName: (folderId: string) => void;
  onDelete: (folderId: string) => void;
  /** Make a new automation inside the folder (#9823). */
  onNewAutomation: (folderId: string) => void;
}

/**
 * A folder of the Automations list (#7907): the connection tree's folder row,
 * menu (`TreeRowMenu`, with its "…", #8022), inline rename and drag wiring,
 * from the one folder tree. Dropped on,
 * it takes automations and folders; dragged, it nests in another folder.
 */
export function AutomationFolderRow({
  folder,
  depth,
  expanded,
  count,
  siblingNames,
  filter,
  rowProps,
  rename,
  moves,
  onToggle,
  onNewSubfolder,
  onSortByName,
  onDelete,
  onNewAutomation,
}: AutomationFolderRowProps) {
  const { ref, role: _role, "aria-level": _level, tabIndex, ...rovingProps } = rowProps;
  // The input opens once the menu has closed, or its focus return cancels it (#5323).
  const subfolderMenu = useOpenAfterMenuClose(() => onNewSubfolder(folder.id));
  const { setRowNode, isOver, activeData, isDragging, dragAttributes, dragListeners } =
    useFolderRowDnd({
      folderId: folder.id,
      dropType: AUTOMATION_FOLDER_DROP_TYPE,
      dragType: AUTOMATION_FOLDER_DRAG_TYPE,
      dragData: { folderId: folder.id },
      rowRef: ref,
    });
  const draggedFolder =
    activeData?.type === AUTOMATION_FOLDER_DRAG_TYPE ? String(activeData.folderId) : null;
  const refused =
    draggedFolder !== null &&
    (moves.subtreeIds(draggedFolder).has(folder.id) ||
      moves.dropRefusal(draggedFolder, folder.id) !== null);
  const takes =
    isOver && !refused && (draggedFolder !== null || activeData?.type === AUTOMATION_REORDER_TYPE);

  if (rename.renamingId === folder.id) {
    return (
      <InlineFolderInput
        depth={depth}
        initialName={folder.name}
        ariaLabel={`Rename folder ${folder.name}`}
        validate={(name) => rename.validate(folder, name)}
        onConfirm={(name) => rename.commit(folder, name)}
        onCancel={(reason) => rename.cancel(folder, reason)}
      />
    );
  }
  return (
    // The tree's one row menu (#8022): right-click, its "…" and Shift+F10
    // open the same items, as on a connection or an agent folder row.
    <TreeRowMenu
      items={
        <FolderRowMenuItems
          folder={folder}
          newItem={{
            label: "New automation",
            onSelect: () => onNewAutomation(folder.id),
            testId: "context-folder-new-automation",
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
      buttonTestId={`folder-more-${folder.id}`}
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
            testId={`folder-toggle-${folder.id}`}
            count={expanded ? undefined : count}
            countLabel={automationCountLabel}
            onClick={(e) => onToggle(folder.id, e.altKey)}
            aria-keyshortcuts={treeRowKeyShortcuts({ rename: true, delete: true })}
          />
          {more}
        </div>
      )}
    </TreeRowMenu>
  );
}
