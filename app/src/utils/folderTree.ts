/**
 * The one folder tree of the sidebar's foldered lists (#7907, design-system
 * Rule 7): Connections and Automations (and, as they move onto it, agent
 * connections). Pure helpers over any folder list and any item list:
 *
 * - sibling order is array order: folders among the folders sharing a parent,
 *   items among the items sharing a folder; folders render before items;
 * - an item whose folder is unknown is at the top level, so it never hides;
 * - a search keeps every matching item with the folders above it, and a folder
 *   whose own name matches shows its whole subtree (#6840);
 * - the flattened visible rows drive roving focus and the tree keys.
 *
 * The connection helpers (`computeVisibleTreeNodes`, `filterConnectionTree`,
 * `connectionCountsByFolder`) are these with connection words.
 */
import { textFieldsMatchQuery } from "@/utils/searchMatching";

/** The folder shape every foldered list shares. */
export interface TreeFolder {
  id: string;
  name: string;
  parentId: string | null;
  isExpanded: boolean;
}

/** An item of a foldered list: `folderId` absent or `null` = the top level. */
export interface FolderedItem {
  id: string;
  folderId?: string | null;
}

/** The folder an item shows in: its own when it exists, else the top level. */
function effectiveFolderId(item: FolderedItem, folderIds: ReadonlySet<string>): string | null {
  const id = item.folderId ?? null;
  return id !== null && folderIds.has(id) ? id : null;
}

/** The ids of every folder, for {@link effectiveFolderId}. */
export function folderIdSet(folders: readonly { id: string }[]): Set<string> {
  return new Set(folders.map((f) => f.id));
}

/**
 * The number of items in each folder, counting every subfolder below it too.
 * Folders with none map to 0. An item whose folder is unknown is not counted
 * anywhere; a corrupt parent cycle cannot loop.
 */
export function itemCountsByFolder(
  folders: readonly Pick<TreeFolder, "id" | "parentId">[],
  items: readonly FolderedItem[]
): Map<string, number> {
  const parentOf = new Map<string, string | null>();
  for (const folder of folders) parentOf.set(folder.id, folder.parentId ?? null);
  const counts = new Map<string, number>();
  for (const folder of folders) counts.set(folder.id, 0);
  for (const item of items) {
    let current: string | null = item.folderId ?? null;
    const seen = new Set<string>();
    while (current !== null && parentOf.has(current) && !seen.has(current)) {
      seen.add(current);
      counts.set(current, (counts.get(current) ?? 0) + 1);
      current = parentOf.get(current) ?? null;
    }
  }
  return counts;
}

/** The result of {@link filterFolderTree}: what a search shows. */
export interface FolderTreeFilter {
  /** Normalized (trimmed, lower-cased) query. */
  query: string;
  /** Items to render: their own matches plus everything inside a matched folder. */
  matchingItemIds: Set<string>;
  /** Folders holding a match (transitively): rendered and expanded. */
  visibleFolderIds: Set<string>;
  /** Folders whose own name matches. */
  matchedFolderIds: Set<string>;
  /** Rows that matched on their own: matched folders plus matching items. */
  matchCount: number;
}

/**
 * Filter a folder tree by a search query, or `null` for an empty query (the
 * whole tree with its stored expansion). `matches` says whether an item
 * matches the normalized query on its own fields.
 */
export function filterFolderTree<I extends FolderedItem>(
  query: string,
  folders: readonly TreeFolder[],
  items: readonly I[],
  matches: (item: I, normalizedQuery: string) => boolean
): FolderTreeFilter | null {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return null;
  const known = folderIdSet(folders);
  const matchingItemIds = new Set<string>();
  for (const item of items) if (matches(item, normalizedQuery)) matchingItemIds.add(item.id);
  const ownMatches = matchingItemIds.size;

  const childFolders = (parentId: string | null) => folders.filter((f) => f.parentId === parentId);
  const folderItems = (folderId: string | null) =>
    items.filter((i) => effectiveFolderId(i, known) === folderId);
  const matchedFolderIds = new Set<string>();
  const visibleFolderIds = new Set<string>();

  function revealSubtree(folder: TreeFolder): void {
    visibleFolderIds.add(folder.id);
    for (const item of folderItems(folder.id)) matchingItemIds.add(item.id);
    childFolders(folder.id).forEach(revealSubtree);
  }

  function markVisible(folder: TreeFolder): boolean {
    if (textFieldsMatchQuery([folder.name], normalizedQuery)) {
      matchedFolderIds.add(folder.id);
      childFolders(folder.id).forEach(markVisible);
      revealSubtree(folder);
      return true;
    }
    let hasMatch = folderItems(folder.id).some((i) => matchingItemIds.has(i.id));
    for (const child of childFolders(folder.id)) {
      if (markVisible(child)) hasMatch = true;
    }
    if (hasMatch) visibleFolderIds.add(folder.id);
    return hasMatch;
  }
  childFolders(null).forEach(markVisible);

  return {
    query: normalizedQuery,
    matchingItemIds,
    visibleFolderIds,
    matchedFolderIds,
    matchCount: matchedFolderIds.size + ownMatches,
  };
}

/** One rendered row of a folder tree, in top-to-bottom order. */
export interface FolderTreeNode<I> {
  id: string;
  kind: "folder" | "item";
  depth: number;
  /** Folders: effective expansion. Items: always `false`. */
  isExpanded: boolean;
  /** Folders: whether any child row is rendered. */
  hasChildren: boolean;
  /** The folder above the row (`null` at the top level): ArrowLeft goes there. */
  parentId: string | null;
  /** Folder rows: the folder. */
  folder?: TreeFolder;
  /** Item rows: the item. */
  item?: I;
}

/**
 * Flatten the tree into the rows that render, in visual order. Under a filter
 * only matching items and the folders above them show, expanded whatever is
 * stored; without one each folder's `isExpanded` decides.
 */
export function flattenFolderTree<I extends FolderedItem>(
  folders: readonly TreeFolder[],
  items: readonly I[],
  filter: Pick<FolderTreeFilter, "visibleFolderIds" | "matchingItemIds"> | null
): FolderTreeNode<I>[] {
  const nodes: FolderTreeNode<I>[] = [];
  const known = folderIdSet(folders);
  const childFolders = (parentId: string | null) =>
    folders.filter(
      (f) => f.parentId === parentId && (filter ? filter.visibleFolderIds.has(f.id) : true)
    );
  const folderItems = (folderId: string | null) =>
    items.filter(
      (i) =>
        effectiveFolderId(i, known) === folderId &&
        (filter ? filter.matchingItemIds.has(i.id) : true)
    );
  const pushItems = (folderId: string | null, depth: number) =>
    folderItems(folderId).forEach((item) =>
      nodes.push({
        id: item.id,
        kind: "item",
        depth,
        isExpanded: false,
        hasChildren: false,
        parentId: folderId,
        item,
      })
    );
  const seen = new Set<string>();
  function pushFolder(folder: TreeFolder, depth: number): void {
    if (seen.has(folder.id)) return;
    seen.add(folder.id);
    const kids = childFolders(folder.id);
    const expanded = filter ? true : folder.isExpanded;
    nodes.push({
      id: folder.id,
      kind: "folder",
      depth,
      isExpanded: expanded,
      hasChildren: kids.length + folderItems(folder.id).length > 0,
      parentId: folder.parentId,
      folder,
    });
    if (!expanded) return;
    kids.forEach((k) => pushFolder(k, depth + 1));
    pushItems(folder.id, depth + 1);
  }
  childFolders(null).forEach((f) => pushFolder(f, 0));
  pushItems(null, 0);
  return nodes;
}

/**
 * The names of the folder and of every folder above it, from the top, e.g.
 * `["Work", "Dev"]`; empty at the top level. A corrupt parent cycle cannot loop.
 */
export function folderNames(
  folders: readonly PathFolder[],
  folderId: string | null | undefined
): string[] {
  const names: string[] = [];
  let current = folderId ?? null;
  for (let i = 0; i <= folders.length && current !== null; i++) {
    const id: string = current;
    const folder = folders.find((f) => f.id === id);
    if (!folder) break;
    names.unshift(folder.name);
    current = folder.parentId ?? null;
  }
  return names;
}

/** The folder's path from the top, e.g. `Work / Dev`; empty at the top level. */
export function folderPath(folders: readonly TreeFolder[], folderId: string | null): string {
  return folderNames(folders, folderId).join(" / ");
}

/** What a folder path is resolved against: a folder's id, name and parent. */
export interface PathFolder {
  id: string;
  name: string;
  parentId?: string | null;
}

/**
 * The folder at `path` (names from `parentId` down), or `undefined` when a
 * level of it does not exist. An empty path is `parentId` itself. Sibling names
 * are told apart exactly, so `Prod` under `Deploy` is not `Prod` under `Test`.
 */
export function findFolderByPath(
  folders: readonly PathFolder[],
  path: readonly string[],
  parentId: string | null = null
): string | null | undefined {
  let parent = parentId;
  for (const name of path) {
    const found = folders.find((f) => (f.parentId ?? null) === parent && f.name === name);
    if (!found) return undefined;
    parent = found.id;
  }
  return parent;
}

/**
 * The folder at `path` below `parentId`, creating the levels that do not exist
 * yet (#7987): an import puts what it brings into the folders of the same names
 * where they exist, and makes the others. `create` makes one folder; each one is
 * appended to `folders`, so a later path finds it. Returns the folder's id
 * (`parentId` for an empty path).
 */
export function ensureFolderPath<F extends PathFolder>(
  folders: F[],
  path: readonly string[],
  create: (parentId: string | null, name: string) => F,
  parentId: string | null = null
): string | null {
  let parent = parentId;
  for (const name of path) {
    const found = findFolderByPath(folders, [name], parent);
    if (found !== undefined) {
      parent = found;
      continue;
    }
    const folder = create(parent, name);
    folders.push(folder);
    parent = folder.id;
  }
  return parent;
}

/**
 * Every folder's path, parents before children and siblings in their order:
 * creating them in this order rebuilds the tree, the empty folders included.
 */
export function folderPaths(folders: readonly TreeFolder[]): string[][] {
  const paths: string[][] = [];
  const seen = new Set<string>();
  const walk = (parentId: string | null, above: readonly string[]) => {
    for (const folder of folders) {
      if (folder.parentId !== parentId || seen.has(folder.id)) continue;
      seen.add(folder.id);
      const path = [...above, folder.name];
      paths.push(path);
      walk(folder.id, path);
    }
  };
  walk(null, []);
  return paths;
}

/**
 * The tree as it shows while folders are being deleted (their Undo window,
 * #7909): the hidden folders are gone and what was in them shows in the
 * nearest folder above that is not, as it will once the delete is stored.
 * Unchanged (the same arrays) when nothing is hidden.
 */
export function withoutHiddenFolders<F extends TreeFolder, I extends FolderedItem>(
  folders: readonly F[],
  items: readonly I[],
  hidden: ReadonlySet<string>
): { folders: readonly F[]; items: readonly I[] } {
  if (!folders.some((f) => hidden.has(f.id))) return { folders, items };
  const parentOf = new Map(folders.map((f) => [f.id, f.parentId]));
  const shownAbove = (id: string | null): string | null => {
    let current = id;
    for (let i = 0; i <= folders.length && current !== null && hidden.has(current); i++) {
      current = parentOf.get(current) ?? null;
    }
    return current;
  };
  return {
    folders: folders
      .filter((f) => !hidden.has(f.id))
      .map((f) => {
        const parentId = shownAbove(f.parentId);
        return parentId === f.parentId ? f : { ...f, parentId };
      }),
    items: items.map((item) => {
      const folderId = shownAbove(item.folderId ?? null);
      return folderId === (item.folderId ?? null) ? item : { ...item, folderId };
    }),
  };
}
