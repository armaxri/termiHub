/**
 * The rows of a foldered sidebar list (#9278, #9935): the one folder tree's
 * rows over any items, folders first, then the items at the top, each in the
 * user's order. Services builds each group's rows with it, Monitors its one
 * list. A search shows the folders above a match open, and a folder whose
 * name matches; a "Show only" chip shows the folders above what it leaves.
 * Pure, so every rule is a table test.
 */
import {
  filterFolderTree,
  flattenFolderTree,
  itemCountsByFolder,
  withoutHiddenFolders,
  type TreeFolder,
} from "@/utils/folderTree";

/** A folder row of a foldered list. */
export interface ListFolderRow {
  type: "folder";
  folder: TreeFolder;
  /** 0 at the list's (or group's) top. */
  depth: number;
  isExpanded: boolean;
  hasChildren: boolean;
  /** The folder above it; `null` at the top. */
  parentId: string | null;
  /** Its items, its subfolders' too: what it says while closed. */
  count: number;
  /** The search matched its name. */
  matched: boolean;
}

/** An item row of a foldered list. */
export interface ListItemRow<T> {
  type: "item";
  value: T;
  /** The folder it shows in; `null` at the top. */
  folderId: string | null;
  /** How deep in the folders it stands, 0 at the top. */
  depth: number;
}

/** What is asked for: the chip's items, and the chip's and the search's. */
export interface FolderedListAsk<T> {
  chip: (value: T) => boolean;
  matches: (value: T) => boolean;
}

/** What {@link folderedListRows} needs. */
export interface FolderedListInput<T> {
  /** The items in the user's order, each with its id and folder. */
  items: readonly { id: string; folderId: string | null; value: T }[];
  folders: readonly TreeFolder[];
  /** Folders whose delete waits for its Undo: gone, what is in them a level up. */
  hidden: ReadonlySet<string>;
  /** What is asked for; `null` without a search or chip. */
  asked: FolderedListAsk<T> | null;
  query: string;
}

/** The rows of a foldered list, and how many folders it shows (hidden ones not). */
export function folderedListRows<T>({
  items,
  folders,
  hidden,
  asked,
  query,
}: FolderedListInput<T>): {
  rows: (ListFolderRow | ListItemRow<T>)[];
  folderCount: number;
} {
  const view = withoutHiddenFolders(folders, items, hidden);
  let shown: { matchingItemIds: Set<string>; visibleFolderIds: Set<string> } | null = null;
  let matched: ReadonlySet<string> = new Set();
  if (asked) {
    // A search is the tree's own; a folder whose name matches shows what the
    // chip leaves of it.
    const tree = filterFolderTree(query, view.folders, view.items, (item) =>
      asked.matches(item.value)
    );
    matched = tree?.matchedFolderIds ?? matched;
    const kept = view.items.filter(
      (item) => asked.chip(item.value) && (tree ? tree.matchingItemIds.has(item.id) : true)
    );
    const parentOf = new Map(view.folders.map((f) => [f.id, f.parentId]));
    const visibleFolderIds = new Set<string>();
    const reveal = (id: string | null) => {
      for (let at = id; at !== null && parentOf.has(at) && !visibleFolderIds.has(at); ) {
        visibleFolderIds.add(at);
        at = parentOf.get(at) ?? null;
      }
    };
    kept.forEach((item) => reveal(item.folderId));
    matched.forEach(reveal);
    shown = { matchingItemIds: new Set(kept.map((item) => item.id)), visibleFolderIds };
  }
  const counts = itemCountsByFolder(view.folders, view.items);
  const rows = flattenFolderTree(view.folders, view.items, shown).flatMap(
    (node): (ListFolderRow | ListItemRow<T>)[] => {
      if (node.kind === "folder" && node.folder) {
        const { folder, depth, isExpanded, hasChildren, parentId } = node;
        return [
          {
            type: "folder",
            folder,
            depth,
            isExpanded,
            hasChildren,
            parentId,
            count: counts.get(folder.id) ?? 0,
            matched: matched.has(folder.id),
          },
        ];
      }
      if (!node.item) return [];
      return [{ type: "item", value: node.item.value, folderId: node.parentId, depth: node.depth }];
    }
  );
  return { rows, folderCount: view.folders.length };
}
