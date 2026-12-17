import type { FolderedItem, TreeFolder } from "@/utils/folderTree";

/** Pluralise a count: `1 connection`, `2 connections`. */
function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * What goes with a deleted folder of any foldered list (#5158, #7907; `noun`
 * names its items, `connection` by default), for the delete
 * confirmation (#7909). Deleting a folder keeps its contents: its direct
 * connections and subfolders move up to the folder's parent, so this says
 * where they go; `null` for an empty folder.
 */
export function folderDeleteDetails(
  folders: readonly Pick<TreeFolder, "id" | "name" | "parentId">[],
  connections: readonly FolderedItem[],
  folderId: string,
  noun = "connection"
): string | null {
  const folder = folders.find((f) => f.id === folderId);
  const subfolders = folders.filter((f) => f.parentId === folderId).length;
  const children = connections.filter((c) => (c.folderId ?? null) === folderId).length;
  if (subfolders === 0 && children === 0) return null;

  const parts = [
    children > 0 ? count(children, noun) : null,
    subfolders > 0 ? count(subfolders, "subfolder") : null,
  ].filter((p): p is string => p !== null);
  const parent = folder?.parentId ? folders.find((f) => f.id === folder.parentId) : undefined;
  const target = parent ? `“${parent.name}”` : "the top level";
  return `Its ${parts.join(" and ")} will move to ${target}.`;
}
