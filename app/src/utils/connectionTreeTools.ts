/**
 * Pure helpers for the tools a large connection tree needs (#6842): folder
 * counts, a one-shot "Sort by name" and the order an Undo restores.
 *
 * Sibling order is array order, as everywhere in the tree: folders among the
 * folders sharing a parent, connections among the connections sharing a
 * folder. Folders always render before connections, so "folders first" needs
 * no extra rule.
 */
import type { ConnectionFolder, SavedConnection } from "@/types/connection";

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * Natural, case-insensitive name order: `host2` before `host10`, `alpha`
 * beside `Alpha`. Names equal under that rule fall back to a plain code-point
 * compare, so the result never depends on the input order.
 */
export function naturalNameCompare(a: string, b: string): number {
  const primary = nameCollator.compare(a, b);
  if (primary !== 0) return primary;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The number of connections in each folder, counting every subfolder below
 * it too. Folders with none map to 0. A connection whose folder is unknown is
 * not counted anywhere; a corrupt parent cycle cannot loop.
 */
export function connectionCountsByFolder(
  folders: readonly ConnectionFolder[],
  connections: readonly SavedConnection[]
): Map<string, number> {
  const parentOf = new Map<string, string | null>();
  for (const folder of folders) parentOf.set(folder.id, folder.parentId ?? null);
  const counts = new Map<string, number>();
  for (const folder of folders) counts.set(folder.id, 0);
  for (const connection of connections) {
    let current: string | null = connection.folderId ?? null;
    const seen = new Set<string>();
    while (current !== null && parentOf.has(current) && !seen.has(current)) {
      seen.add(current);
      counts.set(current, (counts.get(current) ?? 0) + 1);
      current = parentOf.get(current) ?? null;
    }
  }
  return counts;
}

/** "1 connection" / "12 connections", for a folder's accessible name. */
export function connectionCountLabel(count: number): string {
  return count === 1 ? "1 connection" : `${count} connections`;
}

/** The ids of the folders directly under `parentId` (`null` = top level), in order. */
export function siblingFolderIds(
  folders: readonly ConnectionFolder[],
  parentId: string | null
): string[] {
  return folders.filter((f) => (f.parentId ?? null) === parentId).map((f) => f.id);
}

/** The ids of the connections directly in `folderId` (`null` = top level), in order. */
export function folderConnectionIds(
  connections: readonly SavedConnection[],
  folderId: string | null
): string[] {
  return connections.filter((c) => (c.folderId ?? null) === folderId).map((c) => c.id);
}

/**
 * `allIds` with the members of `ordered` put in that order, each into the
 * slots those members already occupy; every other id stays where it is. Ids
 * in `ordered` that are not in `allIds` are ignored, and members of `allIds`
 * missing from `ordered` keep their relative order after the listed ones.
 */
export function reorderWithinSlots(
  allIds: readonly string[],
  ordered: readonly string[]
): string[] {
  const present = new Set(allIds);
  const listed = ordered.filter((id) => present.has(id));
  const listedSet = new Set(listed);
  // The members to place: the listed ones in order, then any other member of
  // the group (not named by `ordered`) in its current order.
  const group = new Set(ordered);
  const extra = allIds.filter((id) => group.has(id) && !listedSet.has(id));
  const queue = [...listed, ...extra];
  const members = new Set(queue);
  let next = 0;
  return allIds.map((id) => (members.has(id) ? queue[next++] : id));
}

/** One level of the tree in order: its subfolders, and its own connections. */
export interface TreeLevelOrder {
  folderIds: string[];
  connectionIds: string[];
}

/**
 * The order "Sort by name" gives the folder `parentId` (`null` = the top
 * level): its subfolders and its own connections, each in natural name
 * order. Deeper levels are left as they are.
 */
export function sortedLevelOrder(
  folders: readonly ConnectionFolder[],
  connections: readonly SavedConnection[],
  parentId: string | null
): TreeLevelOrder {
  const byName = <T extends { name: string }>(a: T, b: T) => naturalNameCompare(a.name, b.name);
  return {
    folderIds: folders
      .filter((f) => (f.parentId ?? null) === parentId)
      .sort(byName)
      .map((f) => f.id),
    connectionIds: connections
      .filter((c) => (c.folderId ?? null) === parentId)
      .sort(byName)
      .map((c) => c.id),
  };
}

/** The level's current order, in the shape of {@link sortedLevelOrder}. */
export function currentLevelOrder(
  folders: readonly ConnectionFolder[],
  connections: readonly SavedConnection[],
  parentId: string | null
): TreeLevelOrder {
  return {
    folderIds: siblingFolderIds(folders, parentId),
    connectionIds: folderConnectionIds(connections, parentId),
  };
}

/**
 * The folders with the siblings under `parentId` put in the order of
 * `folderIds` (into the slots they already hold); other folders, and siblings
 * not named, are left alone. Never mutates its input.
 */
export function orderSiblingFolders(
  folders: readonly ConnectionFolder[],
  parentId: string | null,
  folderIds: readonly string[]
): ConnectionFolder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const siblings = new Set(siblingFolderIds(folders, parentId));
  const ordered = reorderWithinSlots(
    folders.map((f) => f.id),
    folderIds.filter((id) => siblings.has(id))
  );
  return ordered.map((id) => byId.get(id) as ConnectionFolder);
}

/**
 * The `move_folder` calls (each `index` among the folder's siblings) that turn
 * the sibling order under `parentId` into `folderIds`, skipping folders that
 * are already in place. Applied one after another, in order.
 */
export function siblingMoves(
  folders: readonly ConnectionFolder[],
  parentId: string | null,
  folderIds: readonly string[]
): { folderId: string; index: number }[] {
  let current = siblingFolderIds(folders, parentId);
  const wanted = folderIds.filter((id) => current.includes(id));
  const moves: { folderId: string; index: number }[] = [];
  wanted.forEach((id, index) => {
    if (current[index] === id) return;
    current = current.filter((c) => c !== id);
    current.splice(index, 0, id);
    moves.push({ folderId: id, index });
  });
  return moves;
}
