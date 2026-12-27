import type { TrashReceipt } from "@/types/generated/TrashReceipt";
import {
  localCreateSymlink,
  localDelete,
  localListDir,
  localMkdir,
  localMoveToTrash,
  localRename,
  localSetOwner,
  localSetPermissions,
  sessionCreateSymlink,
  sessionDeleteFile,
  sessionListFiles,
  sessionMkdir,
  sessionRenameFile,
  sessionSetOwner,
  sessionSetPermissions,
  sessionVscodeOpenRemote,
  vscodeOpenLocal,
} from "@/services/api";
import { numericOwnerIds, type OwnerValue } from "@/utils/fileOwner";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileEntry } from "@/types/connection";

/**
 * The file operations one transfer-view pane runs on its own side (#6643):
 * list a folder, create one, rename and delete entries, and change an entry's
 * permissions, owner or links or open it in VS Code (#9610). The local pane works on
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
  /** chmod `path` (#9610); offered where the side supports it. */
  setPermissions?: (path: string, mode: number) => Promise<void>;
  /** chown `path` (#9610); a session takes numeric ids only (#8318). */
  setOwner?: (path: string, user: OwnerValue, group: OwnerValue) => Promise<void>;
  /** Create a link at `linkPath` pointing at `target` (#9610). */
  createSymlink?: (target: string, linkPath: string) => Promise<void>;
  /** Open `path` in VS Code (#9610): locally, or a remote file through the session. */
  openInVscode?: (path: string) => Promise<void>;
}

/** Operations that refuse: the remote pane without a session. */
const refuse = () => Promise.reject(new Error("No remote connection"));
const UNAVAILABLE: PaneFileOps = { list: refuse, mkdir: refuse, rename: refuse, remove: refuse };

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
      setPermissions: localSetPermissions,
      setOwner: localSetOwner,
      createSymlink: localCreateSymlink,
      openInVscode: vscodeOpenLocal,
    };
  }
  if (!sessionId) return UNAVAILABLE;
  return {
    list: (path) => sessionListFiles(sessionId, path),
    mkdir: (path) => sessionMkdir(sessionId, path),
    rename: (oldPath, newPath) => sessionRenameFile(sessionId, oldPath, newPath),
    remove: (entry) => sessionDeleteFile(sessionId, entry.path),
    setPermissions: (path, mode) => sessionSetPermissions(sessionId, path, mode),
    setOwner: (path, user, group) => {
      const { uid, gid } = numericOwnerIds(user, group);
      return sessionSetOwner(sessionId, path, uid, gid);
    },
    createSymlink: (target, linkPath) => sessionCreateSymlink(sessionId, target, linkPath),
    openInVscode: (path) => sessionVscodeOpenRemote(sessionId, path),
  };
}
