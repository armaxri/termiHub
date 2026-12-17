/**
 * Pure helpers for moving a connection folder (#6839): re-parenting and
 * reordering by drag, menu or keyboard. They mirror the backend's
 * `apply_folder_move` (app/src-tauri/src/connection/folder_move.rs), so the
 * optimistic tree and the refusals match what the backend does.
 *
 * Sibling order is array order among the folders sharing a parent. The one
 * folder tree (#7907) moves every list's folders with them: connections,
 * agent connections and automations.
 */
import type { TreeFolder } from "@/utils/folderTree";

/** The part of a folder a move reads. */
type MovableFolder = Pick<TreeFolder, "id" | "name" | "parentId">;
import { folderMoveTargets, type FolderMoveTarget } from "@/utils/connectionKeyboardMove";

/** Whether `candidateId` is `folderId` or lies anywhere under it. */
export function isSelfOrDescendant(
  folders: readonly MovableFolder[],
  folderId: string,
  candidateId: string | null
): boolean {
  let current = candidateId;
  // Bounded by the folder count so a corrupt parent cycle cannot loop forever.
  for (let i = 0; i <= folders.length && current !== null; i++) {
    if (current === folderId) return true;
    const id: string = current;
    current = folders.find((f) => f.id === id)?.parentId ?? null;
  }
  return false;
}

/** Where a folder goes: under `parentId` (`null` = top level), at `index` among its siblings. */
export interface FolderPlacement {
  parentId: string | null;
  /** Position among the new siblings; `null` (or past the end) = last. */
  index: number | null;
}

function placeName(folders: readonly MovableFolder[], parentId: string | null): string {
  const parent = parentId === null ? undefined : folders.find((f) => f.id === parentId);
  return parent ? `in “${parent.name}”` : "at the top level";
}

/**
 * Why the folder cannot go to `parentId`, or `null` when it can. The same
 * rules (and words) as the backend: not into itself or a subfolder, not next
 * to a sibling with the same name.
 */
export function folderMoveRefusal(
  folders: readonly MovableFolder[],
  folderId: string,
  parentId: string | null
): string | null {
  const folder = folders.find((f) => f.id === folderId);
  if (!folder) return "The folder no longer exists";
  if (parentId !== null && !folders.some((f) => f.id === parentId)) {
    return "The target folder no longer exists";
  }
  if (parentId !== null && isSelfOrDescendant(folders, folderId, parentId)) {
    return "A folder cannot be moved into itself or one of its subfolders";
  }
  const clash = folders.some(
    (f) => f.id !== folderId && (f.parentId ?? null) === parentId && f.name === folder.name
  );
  if (clash) {
    return `A folder named “${folder.name}” already exists ${placeName(folders, parentId)}`;
  }
  return null;
}

/** The folder's siblings (same parent, itself included) in order. */
export function folderSiblings<F extends MovableFolder>(
  folders: readonly F[],
  parentId: string | null
): F[] {
  return folders.filter((f) => (f.parentId ?? null) === parentId);
}

/** The folder's current placement (its parent and position among its siblings). */
export function currentFolderPlacement(
  folders: readonly MovableFolder[],
  folderId: string
): FolderPlacement | null {
  const folder = folders.find((f) => f.id === folderId);
  if (!folder) return null;
  const parentId = folder.parentId ?? null;
  const index = folderSiblings(folders, parentId).findIndex((f) => f.id === folderId);
  return { parentId, index };
}

/**
 * The folders after moving `folderId` to `placement`, ids unchanged — the
 * optimistic shape until the backend answers with the recomputed path ids.
 * Unchanged (the same array) for an unknown folder.
 */
export function placeFolder<F extends MovableFolder>(
  folders: readonly F[],
  folderId: string,
  placement: FolderPlacement
): F[] {
  const from = folders.findIndex((f) => f.id === folderId);
  if (from === -1) return folders as F[];
  const moved = { ...folders[from], parentId: placement.parentId };
  const rest = folders.filter((_, i) => i !== from);
  const siblingPositions = rest
    .map((f, i) => ((f.parentId ?? null) === placement.parentId ? i : -1))
    .filter((i) => i !== -1);
  const at =
    placement.index !== null && placement.index < siblingPositions.length
      ? siblingPositions[placement.index]
      : siblingPositions.length > 0
        ? siblingPositions[siblingPositions.length - 1] + 1
        : rest.length;
  return [...rest.slice(0, at), moved, ...rest.slice(at)];
}

/**
 * The placement that moves `folderId` one place up (`-1`) or down (`1`)
 * among its siblings, or `null` when it is already first / last.
 */
export function folderNeighbourPlacement(
  folders: readonly MovableFolder[],
  folderId: string,
  delta: -1 | 1
): FolderPlacement | null {
  const current = currentFolderPlacement(folders, folderId);
  if (!current || current.index === null) return null;
  const count = folderSiblings(folders, current.parentId).length;
  const index = current.index + delta;
  if (index < 0 || index >= count) return null;
  return { parentId: current.parentId, index };
}

/**
 * The "Move to folder" targets for a folder: every folder except itself and
 * its subfolders (a move there is refused), labelled with its full path.
 */
export function folderMoveTargetsFor(
  folders: readonly MovableFolder[],
  folderId: string
): FolderMoveTarget[] {
  return folderMoveTargets(folders).filter((t) => !isSelfOrDescendant(folders, folderId, t.id));
}

/** The folder and every folder under it. */
export function folderSubtreeIds(folders: readonly MovableFolder[], folderId: string): Set<string> {
  return new Set(
    folders.filter((f) => isSelfOrDescendant(folders, folderId, f.id)).map((f) => f.id)
  );
}

/** What a dragged folder was dropped on (dnd-kit's `over`). */
export interface FolderDropOver {
  id: string;
  /** The drop target's `data.type`: `folder` for a folder row. */
  type?: string;
}

/**
 * Where a folder dropped on `over` goes (#6839): onto a folder nests it there,
 * onto the tree's empty space (`root`) moves it to the top level. `null` when
 * the drop does nothing — on a connection row, on the folder itself, or on the
 * parent it is already in. A drop on a subfolder still resolves, so the store
 * refuses it with the reason.
 */
export function resolveFolderDrop(
  folders: readonly MovableFolder[],
  folderId: string,
  over: FolderDropOver
): FolderPlacement | null {
  const folder = folders.find((f) => f.id === folderId);
  if (!folder) return null;
  let parentId: string | null;
  if (over.id === "root") parentId = null;
  else if (over.type === "folder") parentId = over.id;
  else return null;
  if (parentId === folderId || parentId === (folder.parentId ?? null)) return null;
  return { parentId, index: null };
}

/**
 * Why a folder dragged over `over` cannot be dropped there (#6895), or `null`
 * when it can (or the drop would do nothing, as on its own parent). Shown
 * while the folder is dragged, so a refused target says why before the drop:
 * the same reasons {@link folderMoveRefusal} gives the store.
 */
export function folderDropRefusal(
  folders: readonly MovableFolder[],
  folderId: string,
  over: FolderDropOver | null
): string | null {
  const folder = folders.find((f) => f.id === folderId);
  if (!folder || !over) return null;
  let parentId: string | null;
  if (over.id === "root") parentId = null;
  else if (over.type === "folder") parentId = over.id;
  else return null;
  if (parentId === (folder.parentId ?? null)) return null;
  return folderMoveRefusal(folders, folderId, parentId);
}
