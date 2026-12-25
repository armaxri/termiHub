/**
 * Store side of the large-tree tools (#6842): collapse / expand many folders
 * at once and the one-shot "Sort by name" with its Undo.
 *
 * Both show at once through one optimistic overlay and persist through the
 * existing commands: `save_folder` for a folder's expansion, `move_folder`
 * (#6839) for the folder order and `reorder_connections` for the connection
 * order. A same-parent `move_folder` keeps the folder's id, so a sort changes
 * no id and nothing else has to follow it.
 */

import { toast } from "@/components/ui";
import {
  persistFolder,
  persistFolderMove,
  reorderConnections as persistConnectionOrder,
} from "@/services/storage";
import { currentConnectionsView, persistWithOverlay } from "@/store/connectionsBridge";
import { orderTreeLevel, setFoldersExpanded } from "@/store/connectionsOverlay";
import {
  currentLevelOrder,
  reorderWithinSlots,
  siblingMoves,
  sortedLevelOrder,
  type TreeLevelOrder,
} from "@/utils/connectionTreeTools";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { showUndoToast } from "@/utils/undoableDelete";

/**
 * Set `isExpanded` on the listed folders (unknown ids are skipped) and
 * persist each folder that changes, one after another.
 */
export function setFoldersExpandedPersisted(folderIds: readonly string[], expanded: boolean): void {
  const ids = new Set(folderIds);
  const changed = currentConnectionsView().folders.filter(
    (f) => ids.has(f.id) && f.isExpanded !== expanded
  );
  if (changed.length === 0) return;
  frontendLog("connection_sync", `setFoldersExpanded: ${changed.length} -> ${expanded}`);
  persistWithOverlay(
    setFoldersExpanded(
      changed.map((f) => f.id),
      expanded
    ),
    async () => {
      for (const folder of changed) await persistFolder({ ...folder, isExpanded: expanded });
    }
  ).catch((err) => {
    frontendLog("app_store", `Failed to persist folder expansion: ${errorMessage(err)}`);
    toast.failure({ title: `Couldn't save folder state`, reason: err });
  });
}

/**
 * Give the level `parentId` the order `order` and persist it: the folder
 * moves first, then the connection order. Members that no longer exist are
 * skipped and members not named keep their place, so an Undo after other
 * edits still restores what it can. Resolves `false` when nothing changed.
 */
async function applyLevelOrder(parentId: string | null, order: TreeLevelOrder): Promise<boolean> {
  const { folders, connections } = currentConnectionsView();
  const allIds = connections.map((c) => c.id);
  const connectionIds = reorderWithinSlots(allIds, order.connectionIds);
  const moves = siblingMoves(folders, parentId, order.folderIds);
  const connectionsChange = connectionIds.some((id, i) => id !== allIds[i]);
  if (moves.length === 0 && !connectionsChange) return false;
  await persistWithOverlay(orderTreeLevel(parentId, order.folderIds, connectionIds), async () => {
    for (const move of moves) await persistFolderMove(move.folderId, parentId, move.index);
    if (connectionsChange) await persistConnectionOrder(connectionIds);
  });
  return true;
}

/** "“Dev”" for a folder, "the top level" for the root. */
function levelName(parentId: string | null): string {
  if (parentId === null) return "the top level";
  const folder = currentConnectionsView().folders.find((f) => f.id === parentId);
  return folder ? `“${folder.name}”` : "the folder";
}

/**
 * Sort one level of the tree by name (#6842): the subfolders and the
 * connections directly in `parentId` (`null` = the top level), each in
 * natural, case-insensitive order. Subfolders keep their own order. A
 * one-shot reorder, persisted, with an Undo toast that restores the old
 * order as one step.
 */
export function sortLevelByName(parentId: string | null): void {
  const { folders, connections } = currentConnectionsView();
  const before = currentLevelOrder(folders, connections, parentId);
  const target = sortedLevelOrder(folders, connections, parentId);
  const level = levelName(parentId);
  frontendLog("connection_sync", `sortLevelByName: ${parentId ?? "<root>"}`);
  applyLevelOrder(parentId, target)
    .then((changed) => {
      if (!changed) {
        // toast-policy: explains-outcome — nothing moved, so the screen itself shows no change
        toast.info(`${capitalise(level)} is already sorted by name`, {
          testId: "sort-by-name-noop-toast",
        });
        return;
      }
      showUndoToast(`Sorted ${level} by name`, {
        testId: "sort-by-name-undo-toast",
        onUndo: () => {
          applyLevelOrder(parentId, before).catch((err) => {
            frontendLog("app_store", `Failed to undo sort: ${errorMessage(err)}`);
            toast.failure({ title: `Couldn't undo the sort`, reason: err });
          });
        },
      });
    })
    .catch((err) => {
      frontendLog("app_store", `Failed to sort by name: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't sort ${level} by name`, reason: err });
    });
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
