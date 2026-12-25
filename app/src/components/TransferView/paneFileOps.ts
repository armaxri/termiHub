import type { TrashReceipt } from "@/types/generated/TrashReceipt";
import {
  localDelete,
  localListDir,
  localMkdir,
  localMoveToTrash,
  localRename,
  sessionDeleteFile,
  sessionListFiles,
  sessionMkdir,
  sessionRenameFile,
} from "@/services/api";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileEntry } from "@/types/connection";

/**
 * The file operations one transfer-view pane runs on its own side (#6643):
 * list a folder, create one, rename and delete entries. The local pane works on
 * the local disk; the remote pane through the session's file browser.
 */
export interface PaneFileOps {
  list: (path: string) => Promise<FileEntry[]>;
  mkdir: (path: string) => Promise<void>;
  rename: (oldPath: string, newPath: string) => Promise<void>;
  /** Delete `entry` for good. */
  remove: (entry: FileEntry) => Promise<void>;
  /**
   * Move `entry` to the OS Trash (#8802); only the local pane has one. The
   * receipt lets the delete toast offer Undo (#8812).
   */
  trash?: (entry: FileEntry) => Promise<TrashReceipt>;
}

/** Operations that refuse: the remote pane without a session. */
const UNAVAILABLE: PaneFileOps = {
  list: () => Promise.reject(new Error("No remote connection")),
  mkdir: () => Promise.reject(new Error("No remote connection")),
  rename: () => Promise.reject(new Error("No remote connection")),
  remove: () => Promise.reject(new Error("No remote connection")),
};

/** The file operations of the `side` pane (`sessionId` for the remote one). */
export function paneFileOps(side: PaneSide, sessionId: string | null): PaneFileOps {
  if (side === "local") {
    return {
      list: localListDir,
      mkdir: localMkdir,
      // Never clobber an existing entry on rename (#5157).
      rename: (oldPath, newPath) => localRename(oldPath, newPath, { overwrite: false }),
      remove: (entry) => localDelete(entry.path, entry.isDirectory),
      trash: (entry) => localMoveToTrash(entry.path),
    };
  }
  if (!sessionId) return UNAVAILABLE;
  return {
    list: (path) => sessionListFiles(sessionId, path),
    mkdir: (path) => sessionMkdir(sessionId, path),
    rename: (oldPath, newPath) => sessionRenameFile(sessionId, oldPath, newPath),
    remove: (entry) => sessionDeleteFile(sessionId, entry.path),
  };
}

/**
 * Why `name` cannot name an entry in a folder holding `existing` (names), or
 * `null` when it can. `current` is the entry's own name on a rename: keeping it
 * is not a clash.
 */
export function entryNameError(
  name: string,
  existing: readonly string[],
  current?: string
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Enter a name.";
  if (trimmed === "." || trimmed === "..") return `“${trimmed}” is not a valid name.`;
  if (/[/\\]/.test(trimmed)) return "A name cannot contain / or \\.";
  if (trimmed !== current && existing.includes(trimmed)) {
    return `“${trimmed}” already exists here.`;
  }
  return null;
}
