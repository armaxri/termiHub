import { ListFolderNode } from "@/components/Sidebar/ListFolderNode";
import type { FlatRovingItemProps } from "@/hooks/useFlatRovingNav";
import type { FolderRenameActions } from "@/hooks/useFolderRename";
import { t } from "@/i18n/catalog";
import type { ListFolder } from "@/types/generated/ListFolder";
import type { ListFolderRow } from "@/utils/folderedListRows";
import { MONITOR_REORDER_TYPE } from "./MonitorListRow";
import {
  MONITOR_FOLDER_DRAG_TYPE,
  MONITOR_FOLDER_DROP_TYPE,
  MONITOR_GROUP,
  monitorFolderCountLabel,
  monitorFolderDndId,
  type MonitorFolders,
} from "./monitorFolders";
import { openNewMonitor } from "./monitorShowRequest";

/** Props of {@link MonitorFolderNode}. */
export interface MonitorFolderNodeProps {
  row: ListFolderRow;
  /** The names beside it, for its label's cut. */
  siblingNames?: readonly string[];
  /** Roving-tabindex props of the row (ref included). */
  rowProps: FlatRovingItemProps<HTMLElement>;
  rename: FolderRenameActions<ListFolder>;
  folderTree: MonitorFolders;
  /** The folder the new-folder input shows in (`null` = the top), none while `undefined`. */
  creatingIn: string | null | undefined;
  setCreatingIn: (parentId: string | undefined) => void;
  onDelete: () => void;
}

/**
 * A folder of the Monitors list (#9935): the shared `ListFolderNode` a
 * Services folder is drawn with, its "New monitor" making a monitor inside
 * it. Dropped on, it takes monitors and folders; dragged, it nests in another.
 */
export function MonitorFolderNode({
  row,
  siblingNames,
  rowProps,
  rename,
  folderTree,
  creatingIn,
  setCreatingIn,
  onDelete,
}: MonitorFolderNodeProps) {
  const { folder } = row;
  const actions = folderTree.actions[MONITOR_GROUP];
  return (
    <ListFolderNode
      row={row}
      group={MONITOR_GROUP}
      query=""
      siblingNames={siblingNames}
      rowProps={rowProps}
      rename={rename}
      moves={folderTree.moves[MONITOR_GROUP]}
      creating={creatingIn === folder.id}
      setCreatingIn={setCreatingIn}
      onCreate={(name) => void actions.add(name, folder.id)}
      onToggle={(subtree) => folderTree.toggle(MONITOR_GROUP, folder.id, subtree)}
      onSortByName={() => actions.sortByName(folder.id)}
      onDelete={onDelete}
      newItem={{
        label: t("monitor.folder.new"),
        testId: "context-folder-new-monitor",
        onSelect: () => openNewMonitor(folder.id),
      }}
      dnd={{
        dndId: monitorFolderDndId(folder.id),
        dropType: MONITOR_FOLDER_DROP_TYPE,
        dragType: MONITOR_FOLDER_DRAG_TYPE,
        itemDragType: MONITOR_REORDER_TYPE,
      }}
      countLabel={monitorFolderCountLabel}
      things="monitors"
      testIdPrefix="monitor-folder"
      className="network-sidebar__folder"
    />
  );
}
