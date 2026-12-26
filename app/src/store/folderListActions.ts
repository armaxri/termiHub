/**
 * The store half of the one folder tree (#7907, #9278): what a foldered list
 * does with its folders, whatever stores them. Automations, SSH tunnels and
 * file servers all go through it; only the backend calls are each list's own.
 * The moves, refusals and sort orders are the connection tree's
 * (`utils/folderMove.ts`, `utils/connectionTreeTools.ts`). Every change shows
 * at once and is then stored; a store that fails puts back what is stored and
 * says why.
 */
import { toast } from "@/components/ui";
import {
  orderSiblingFolders,
  reorderWithinSlots,
  sortedLevelOrder,
} from "@/utils/connectionTreeTools";
import { errorMessage } from "@/utils/errorMessage";
import {
  currentFolderPlacement,
  folderMoveRefusal,
  placeFolder,
  type FolderPlacement,
} from "@/utils/folderMove";
import { folderIdSet, type TreeFolder } from "@/utils/folderTree";
import { frontendLog } from "@/utils/frontendLog";
import { showUndoToast } from "@/utils/undoableDelete";

/** What a foldered list's items need: an id, a name and the folder it is in. */
export interface FolderListItem {
  id: string;
  name: string;
  folderId?: string | null;
}

/** The backend calls of one foldered list. */
export interface FolderListBackend<F extends TreeFolder> {
  /** Store the whole folder list (create, rename, move, sort, open/close). */
  saveFolders: (folders: F[]) => Promise<void>;
  /** Delete a folder; what is in it moves to its parent. */
  deleteFolder: (folderId: string) => Promise<void>;
  /** Put items into a folder (`null` = the top level). */
  moveToFolder: (ids: string[], folderId: string | null) => Promise<void>;
  /** Store the items' full id order. */
  reorder: (ids: string[]) => Promise<void>;
}

/** How the actions read and change one list in the store. */
export interface FolderListAccess<I extends FolderListItem, F extends TreeFolder> {
  items: () => readonly I[];
  folders: () => readonly F[];
  setItems: (items: I[]) => void;
  setFolders: (folders: F[]) => void;
  /** Put back what is stored, after a change that could not be stored. */
  restore: () => void | Promise<void>;
  /** A new folder's id. */
  newFolderId: () => string;
  /** A new folder with these fields (each list's folder may carry more). */
  makeFolder: (folder: TreeFolder) => F;
  /** The items, plural, for a failure toast: "automations". */
  things: string;
  /** Where failures are logged: "automation folder". */
  logName: string;
}

/** The folder actions of one foldered list. */
export interface FolderListActions<F extends TreeFolder> {
  /** Create a folder under `parentId` (`null` = the top level); resolves with its id. */
  add: (name: string, parentId: string | null) => Promise<string>;
  /** Store a folder's changed fields (its name). */
  update: (folder: F) => void;
  /** Open or close one folder; the state is remembered. */
  toggle: (folderId: string) => void;
  /** Open or close these folders at once (Collapse / Expand all, Alt+click). */
  setExpanded: (folderIds: readonly string[], expanded: boolean) => void;
  /**
   * Move a folder under `parentId` to `index` among its new siblings (`null` =
   * last), as a connection folder moves: refused with the reason into itself,
   * a subfolder or beside a same-named sibling, and offering Undo.
   */
  move: (folderId: string, parentId: string | null, index: number | null) => void;
  /** Sort a folder's (or the top level's) subfolders and items by name. */
  sortByName: (parentId: string | null) => void;
  /** Put items into a folder (`null` = the top level). */
  moveItemsToFolder: (ids: readonly string[], folderId: string | null) => void;
  /** Delete a folder for good; what is in it moves to its parent (the Undo flow commits here). */
  remove: (folderId: string) => Promise<void>;
}

/** The folder actions of a list, given how to reach it and its backend. */
export function folderListActions<I extends FolderListItem, F extends TreeFolder>(
  access: FolderListAccess<I, F>,
  backend: FolderListBackend<F>
): FolderListActions<F> {
  /** What a failed change shows: its own `toast.failure`, with a title written out. */
  type ShowFailure = (err: unknown) => void;

  /** Put back what is stored after a failed change, and say what failed. */
  const failed = (err: unknown, show: ShowFailure) => {
    frontendLog("app_store", `${access.logName} change failed: ${errorMessage(err)}`);
    show(err);
    void access.restore();
  };

  /** Show `folders` at once and store them. */
  const storeFolders = (folders: F[], show: ShowFailure): Promise<void> => {
    access.setFolders(folders);
    return backend.saveFolders(folders).catch((err: unknown) => failed(err, show));
  };

  const runMove = (folderId: string, placement: FolderPlacement, offerUndo: boolean): void => {
    const folders = access.folders();
    const folder = folders.find((f) => f.id === folderId);
    const from = currentFolderPlacement(folders, folderId);
    if (!folder || !from) return;
    const sameParent = from.parentId === placement.parentId;
    if (sameParent && (placement.index ?? Number.MAX_SAFE_INTEGER) === from.index) return;
    const refusal = folderMoveRefusal(folders, folderId, placement.parentId);
    if (refusal) {
      toast.failure({ title: `Couldn't move “${folder.name}”`, reason: refusal });
      return;
    }
    void storeFolders(placeFolder([...folders], folderId, placement) as F[], (err) =>
      toast.failure({ title: `Couldn't move folder “${folder.name}”`, reason: err })
    ).then(() => {
      if (!offerUndo) return;
      showUndoToast(`Moved “${folder.name}”`, {
        testId: "folder-move-undo-toast",
        onUndo: () => runMove(folderId, from, false),
      });
    });
  };

  const setExpandedWhere = (ids: ReadonlySet<string>, expanded: (f: F) => boolean) => {
    const folders = access
      .folders()
      .map((f) => (ids.has(f.id) ? { ...f, isExpanded: expanded(f) } : f));
    void storeFolders(folders, (err) =>
      toast.failure({ title: "Couldn't remember the folder state", reason: err })
    );
  };

  return {
    add: async (name, parentId) => {
      const id = access.newFolderId();
      const folder = access.makeFolder({ id, name, parentId, isExpanded: true });
      await storeFolders([...access.folders(), folder], (err) =>
        toast.failure({ title: `Couldn't create folder “${name}”`, reason: err })
      );
      return id;
    },

    update: (folder) => {
      const folders = access.folders().map((f) => (f.id === folder.id ? folder : f));
      void storeFolders(folders, (err) =>
        toast.failure({ title: `Couldn't rename folder “${folder.name}”`, reason: err })
      );
    },

    toggle: (folderId) => setExpandedWhere(new Set([folderId]), (f) => !f.isExpanded),

    setExpanded: (folderIds, expanded) => setExpandedWhere(new Set(folderIds), () => expanded),

    move: (folderId, parentId, index) => runMove(folderId, { parentId, index }, true),

    sortByName: (parentId) => {
      const items = access.items();
      const folders = access.folders();
      const known = folderIdSet(folders);
      // An item whose folder is gone sorts with the top level, where it shows.
      const shown = items.map((item) => ({
        id: item.id,
        name: item.name,
        folderId: item.folderId && known.has(item.folderId) ? item.folderId : null,
      }));
      const order = sortedLevelOrder([...folders], shown, parentId);
      const sortedFolders = orderSiblingFolders([...folders], parentId, order.folderIds);
      const ids = reorderWithinSlots(
        items.map((item) => item.id),
        order.connectionIds
      );
      const byId = new Map(items.map((item) => [item.id, item]));
      access.setItems(ids.map((id) => byId.get(id) as I));
      const sortFailed: ShowFailure = (err) =>
        toast.failure({ title: "Couldn't sort by name", reason: err });
      void storeFolders(sortedFolders as F[], sortFailed);
      backend.reorder(ids).catch((err: unknown) => failed(err, sortFailed));
    },

    moveItemsToFolder: (ids, folderId) => {
      const wanted = new Set(ids);
      const items = access.items();
      const moving = items.filter(
        (item) => wanted.has(item.id) && (item.folderId ?? null) !== folderId
      );
      if (moving.length === 0) return;
      access.setItems(
        items.map((item) =>
          wanted.has(item.id) ? { ...item, folderId: folderId ?? undefined } : item
        )
      );
      backend
        .moveToFolder(
          moving.map((item) => item.id),
          folderId
        )
        .catch((err: unknown) =>
          failed(err, () =>
            moving.length === 1
              ? toast.failure({ title: `Couldn't move “${moving[0].name}”`, reason: err })
              : toast.failure({
                  title: `Couldn't move ${moving.length} ${access.things}`,
                  reason: err,
                })
          )
        );
    },

    remove: async (folderId) => {
      await backend.deleteFolder(folderId);
      await access.restore();
    },
  };
}
