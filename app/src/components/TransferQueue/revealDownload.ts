import { toast } from "@/components/ui";
import { localOpenFolder } from "@/services/api";
import type { TransferEntry } from "@/types/transfer";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { parentDir } from "@/utils/paths";
import { fileManagerActionLabel } from "@/utils/platform";
import { isRawAddress } from "@/utils/rawPath";

/**
 * "Reveal in Finder" for a finished download (#5834).
 *
 * A download the user saved somewhere records that destination on its Transfer
 * Queue row (`localPath`). Once the row is `completed`, the transfer feedback
 * offers to open the folder holding the file in the OS file manager, worded per
 * platform ("Reveal in Finder" / "Show in File Explorer" / "Open in File
 * Manager"). It opens the folder through the validated `local_open_folder`
 * command, the same way the backup dialog reveals a saved backup.
 */

/**
 * The local file a finished download wrote, or `null` when there is none to
 * show. A file in a folder whose path is not valid UTF-8 (#7853) has none:
 * the file manager is handed the folder's path as text.
 */
export function revealableDownloadPath(entry: TransferEntry): string | null {
  if (entry.direction !== "download" || entry.state !== "completed") return null;
  if (!entry.localPath || isRawAddress(parentDir(entry.localPath))) return null;
  return entry.localPath;
}

/** Where a finished upload landed (#10183): its session and remote path. */
export interface UploadRevealTarget {
  /** The session the upload went to. */
  sessionId: string;
  /** The remote file, or the remote folder of a folder upload. */
  path: string;
  /** A folder upload opens at its folder; a file is shown selected in its own. */
  kind: "dir" | "file";
}

/**
 * The remote file (or folder) a finished upload wrote, for the row menu's
 * Reveal in file browser (#10183), or `null` when there is none to show.
 * `folder` marks a folder copy's row (#9133), whose path is its folder.
 */
export function revealableUploadTarget(
  entry: TransferEntry,
  folder = false
): UploadRevealTarget | null {
  if (entry.direction !== "upload" || entry.state !== "completed" || !entry.path) return null;
  return {
    sessionId: entry.sessionId,
    path: entry.path,
    kind: folder ? "dir" : "file",
  };
}

/**
 * The most recently finished download of `entries` that can be revealed, or
 * `null`. Rows are ordered by their last update, so this is the download that
 * just finished.
 */
export function latestRevealableDownload(entries: readonly TransferEntry[]): TransferEntry | null {
  let latest: TransferEntry | null = null;
  for (const entry of entries) {
    if (revealableDownloadPath(entry) === null) continue;
    if (latest === null || entry.updatedAt > latest.updatedAt) latest = entry;
  }
  return latest;
}

/** The platform's wording for the reveal action. */
export function revealDownloadLabel(): string {
  return fileManagerActionLabel();
}

/**
 * Open the folder holding `localPath` in the OS file manager. A failure (the
 * file was moved, the folder deleted) is reported, never swallowed.
 */
export function revealDownload(localPath: string): void {
  revealContainingFolder(localPath, "transfers", "Reveal download");
}

/**
 * Open the folder holding `localPath` in the OS file manager through the
 * validated `local_open_folder` command. Shared by the transfer reveal and the
 * Log Viewer's "Open log folder" (#7019). A failure is logged under `logTarget`
 * as "`<action>` failed: …" and shown as a toast, never swallowed.
 */
export function revealContainingFolder(localPath: string, logTarget: string, action: string): void {
  localOpenFolder(parentDir(localPath)).catch((err: unknown) => {
    frontendLog(logTarget, `${action} failed: ${errorMessage(err)}`);
    toast.failure({ title: `Couldn't open the folder`, reason: err });
  });
}
