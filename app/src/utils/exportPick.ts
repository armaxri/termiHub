/**
 * The export picker's tree and ticks (#8203), kept pure so each list's partial
 * export is tested without a dialog. Connections, automations and workspaces
 * all export through the one picker: a list of items, optionally in folders,
 * every item ticked by default.
 */
import type { CheckboxChecked } from "@/components/ui/Checkbox";

/** One thing the user can tick: a connection, an automation, a workspace. */
export interface PickItem {
  id: string;
  name: string;
  /** The folder it is in; absent or `null` at the top level. */
  folderId?: string | null;
  /** A second line: what it is, or what it runs. */
  detail?: string;
}

/** A folder of the list, the same shape for connections and automations. */
export interface PickFolder {
  id: string;
  name: string;
  parentId: string | null;
}

/** A row of the picker: a folder with what is in it, or an item. */
export type PickNode =
  | { kind: "folder"; folder: PickFolder; children: PickNode[]; itemIds: string[] }
  | { kind: "item"; item: PickItem };

/**
 * The picker's tree: folders first, in their stored order, then the items, as
 * the sidebars show them. A folder without an item anywhere below it is left
 * out (nothing in it can be picked); an item whose folder is not known sits at
 * the top level.
 */
export function buildPickTree(
  items: readonly PickItem[],
  folders: readonly PickFolder[] = []
): PickNode[] {
  const known = new Set(folders.map((f) => f.id));
  const parentOf = (item: PickItem): string | null =>
    item.folderId && known.has(item.folderId) ? item.folderId : null;
  const visited = new Set<string>();
  const level = (parentId: string | null): PickNode[] => {
    const nodes: PickNode[] = [];
    for (const folder of folders) {
      if (folder.parentId !== parentId || visited.has(folder.id)) continue;
      // A folder is walked once, so a broken parent cycle cannot loop.
      visited.add(folder.id);
      const children = level(folder.id);
      const itemIds = children.flatMap((c) => (c.kind === "item" ? [c.item.id] : c.itemIds));
      if (itemIds.length > 0) nodes.push({ kind: "folder", folder, children, itemIds });
    }
    for (const item of items) {
      if (parentOf(item) === parentId) nodes.push({ kind: "item", item });
    }
    return nodes;
  };
  return level(null);
}

/** A folder's box: ticked when all of its items are, mixed when some are. */
export function folderChecked(
  itemIds: readonly string[],
  selected: ReadonlySet<string>
): CheckboxChecked {
  const ticked = itemIds.filter((id) => selected.has(id)).length;
  if (ticked === 0) return false;
  return ticked === itemIds.length ? true : "indeterminate";
}

/**
 * Tick (`on`) or untick `ids`. Ticking one also ticks what comes with it
 * (`includes`: the automations an automation runs, #8203); unticking takes only
 * the ones named, so the user can still leave a called one out.
 */
export function setPicked(
  selected: ReadonlySet<string>,
  ids: readonly string[],
  on: boolean,
  includes?: (id: string) => readonly string[]
): Set<string> {
  const next = new Set(selected);
  for (const id of ids) {
    if (!on) {
      next.delete(id);
      continue;
    }
    next.add(id);
    for (const other of includes?.(id) ?? []) next.add(other);
  }
  return next;
}

/**
 * The items a ticked one needs that are not ticked: the automations a picked
 * automation runs but the file would not hold. In list order.
 */
export function missingIncludes(
  ids: readonly string[],
  selected: ReadonlySet<string>,
  includes?: (id: string) => readonly string[]
): string[] {
  if (!includes) return [];
  const missing = new Set<string>();
  for (const id of ids) {
    if (!selected.has(id)) continue;
    for (const other of includes(id)) if (!selected.has(other)) missing.add(other);
  }
  return ids.filter((id) => missing.has(id));
}

/**
 * What the export takes: `null` when every item is ticked (the whole list, as
 * before #8203, empty folders included), else the ticked ids in list order.
 */
export function pickedIds(ids: readonly string[], selected: ReadonlySet<string>): string[] | null {
  const picked = ids.filter((id) => selected.has(id));
  return picked.length === ids.length ? null : picked;
}
