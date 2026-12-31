import { useCallback, useMemo } from "react";
import { create } from "zustand";
import {
  useListFolders,
  type ListFolderGroup,
  type ListFolders,
} from "@/components/Sidebar/useListFolders";
import { toast } from "@/components/ui";
import { announceReorder, neighbourReorderMove } from "@/hooks/useListReorder";
import { t, tf } from "@/i18n/catalog";
import { networkHttpMonitorMoveToFolder } from "@/services/networkApi";
import { useAppStore } from "@/store/appStore";
import { hiddenMonitorFolders } from "@/store/hiddenWhileDeleting";
import type { HttpMonitorState } from "@/types/network";
import type { ListFolder } from "@/types/generated/ListFolder";
import {
  folderedListRows,
  type FolderedListAsk,
  type ListFolderRow,
  type ListItemRow,
} from "@/utils/folderedListRows";
import type { FolderTreeKeyNode } from "@/hooks/folderTreeKeys";
import { MONITOR_REORDER_TYPE } from "./MonitorListRow";
import { monitorRowName } from "./monitorRow";

/** Monitors is one list: its folders are one group's (#9935). */
export const MONITOR_GROUP = "monitor";
type MonitorGroup = typeof MONITOR_GROUP;
const MONITOR_GROUPS: readonly MonitorGroup[] = [MONITOR_GROUP];

/** The drop type of a Monitors folder row: a monitor dropped there goes in (#9935). */
export const MONITOR_FOLDER_DROP_TYPE = "monitor-folder";
/** The drag type of a Monitors folder row (#9935). */
export const MONITOR_FOLDER_DRAG_TYPE = "monitor-folder-drag";

/** A folder's id in the drag context, apart from every other list's folders. */
export const monitorFolderDndId = (folderId: string): string => `${MONITOR_GROUP}:${folderId}`;

/** What a closed folder says it holds: "1 monitor", "3 monitors". */
export const monitorFolderCountLabel = (count: number): string =>
  count === 1 ? t("monitor.folder.count.one") : tf("monitor.folder.count.other", { count });

/** A row of the Monitors list: a folder, or a monitor in its folder. */
export type MonitorListRow = ListFolderRow | ListItemRow<HttpMonitorState>;

/** A monitor row's id: its config's. */
export const monitorRowId = (row: ListItemRow<HttpMonitorState>): string => row.value.config.id;

/** A row's name, for type-ahead and the names side by side. */
export const monitorListRowName = (row: MonitorListRow): string =>
  row.type === "folder" ? row.folder.name : monitorRowName(row.value);

/** A row as the shared folder keys see it. */
export function monitorKeyNode(row: MonitorListRow): FolderTreeKeyNode {
  if (row.type === "folder") {
    const { folder, depth, isExpanded, hasChildren, parentId } = row;
    return { id: folder.id, kind: "folder", depth, isExpanded, hasChildren, parentId };
  }
  return {
    id: monitorRowId(row),
    kind: "item",
    depth: row.depth,
    isExpanded: false,
    hasChildren: false,
    parentId: row.folderId,
  };
}

/** What {@link monitorRows} needs. */
export interface MonitorRowsInput {
  /** Every monitor, in the user's order. */
  monitors: readonly HttpMonitorState[];
  folders: readonly ListFolder[];
  hidden: ReadonlySet<string>;
  /** The monitors a search or chip shows; `null` while neither runs. */
  asked: FolderedListAsk<HttpMonitorState> | null;
}

/**
 * The rows of the Monitors list (#9935): the shared foldered rows, its
 * folders first, then the monitors at the top, in the user's order. A search
 * or a "Show only" chip shows the folders above what it leaves, open.
 */
export function monitorRows({ monitors, folders, hidden, asked }: MonitorRowsInput) {
  return folderedListRows({
    items: monitors.map((monitor) => ({
      id: monitor.config.id,
      folderId: monitor.config.folderId ?? null,
      value: monitor,
    })),
    folders,
    hidden,
    asked,
    query: "",
  });
}

/** The Monitors folders: the shared list folders of its one group. */
export type MonitorFolders = ListFolders<MonitorGroup>;

/**
 * The folders of the Monitors list (#9935), the one folder tree's
 * (`useListFolders`), as Services has them: stored with the monitors.
 */
export function useMonitorFolders(searching: boolean): MonitorFolders {
  const folders = useAppStore((s) => s.httpMonitorFolders);
  const monitors = useAppStore((s) => s.httpMonitors);
  const actions = useAppStore((s) => s.httpMonitorFolderActions);
  const groups = useMemo<Record<MonitorGroup, ListFolderGroup>>(
    () => ({
      monitor: {
        folders,
        items: monitors.map((m) => ({ id: m.config.id, folderId: m.config.folderId ?? null })),
        actions,
        noun: "monitor",
        itemDragType: MONITOR_REORDER_TYPE,
      },
    }),
    [folders, monitors, actions]
  );
  return useListFolders({
    order: MONITOR_GROUPS,
    groups,
    hiddenSet: hiddenMonitorFolders,
    folderDropType: MONITOR_FOLDER_DROP_TYPE,
    folderDragType: MONITOR_FOLDER_DRAG_TYPE,
    searching,
  });
}

/**
 * Move up / down within a folder (#7977, #9935): Ctrl/Cmd+Shift+Arrow and the
 * row menu swap a monitor with the neighbour the user sees in its folder,
 * computed in the full stored order.
 */
export function useMonitorMoves(rows: readonly MonitorListRow[]) {
  const all = useAppStore((s) => s.httpMonitors);
  const reorder = useAppStore((s) => s.reorderHttpMonitors);
  const allItems = useMemo(() => all.map((m) => ({ id: m.config.id })), [all]);
  const siblingsOf = useCallback(
    (folderId: string | null) =>
      rows.flatMap((row) =>
        row.type === "item" && row.folderId === folderId ? [{ id: monitorRowId(row) }] : []
      ),
    [rows]
  );
  const canMove = useCallback(
    (row: ListItemRow<HttpMonitorState>, delta: -1 | 1) =>
      neighbourReorderMove(monitorRowId(row), delta, siblingsOf(row.folderId), allItems) !== null,
    [siblingsOf, allItems]
  );
  const move = useCallback(
    (row: ListItemRow<HttpMonitorState>, delta: -1 | 1) => {
      const id = monitorRowId(row);
      const siblings = siblingsOf(row.folderId);
      const step = neighbourReorderMove(id, delta, siblings, allItems);
      if (!step) return;
      void reorder(step.oldIndex, step.newIndex);
      const position = siblings.findIndex((item) => item.id === id) + delta;
      announceReorder(monitorRowName(row.value), position + 1, siblings.length);
    },
    [siblingsOf, allItems, reorder]
  );
  return { canMove, move };
}

/**
 * Put a new monitor into the folder it was made from (#9935). A move that
 * fails leaves it at the top, and says so.
 */
export async function placeInFolder(monitorId: string, folderId: string | null): Promise<void> {
  if (folderId === null) return;
  try {
    await networkHttpMonitorMoveToFolder([monitorId], folderId);
  } catch (err) {
    toast.failure({ title: t("monitor.folder.moveFailed"), reason: err });
  }
}

/**
 * The toolbar's "New folder" (#9935): it asks, and the Monitors list shows
 * the new-folder input at its top and clears the request.
 */
export const useMonitorFolderRequest = create<{
  newFolder: boolean;
  request: () => void;
  clear: () => void;
}>((set) => ({
  newFolder: false,
  request: () => set({ newFolder: true }),
  clear: () => set({ newFolder: false }),
}));
