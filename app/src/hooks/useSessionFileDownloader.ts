import { useCallback } from "react";
import { sessionStat } from "@/services/api";
import { probePaneRemote } from "@/services/paneTransfer";
import type { UploadTargetOptions } from "@/utils/fileDragMove";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { getBasename } from "@/utils/paths";
import { useDownloadEntries } from "./useDownloadEntries";
import { useFileMoveTransfer, type FileMoveTransfer } from "./useFileMoveTransfer";
import { downloadSessionEntryTo } from "./sessionFileDownload";
import type { FileEntry } from "@/types/connection";

/** A session file download outside the file browser, and its conflict question. */
export interface SessionFileDownloader {
  /** Download the session file at `path`, as the browser downloads its row. */
  downloadFile: (path: string) => Promise<void>;
  /** The conflict engine whose pending question a `FileMoveConflictDialog` shows. */
  conflict: FileMoveTransfer;
}

/** A download never pastes a clipboard. */
const NO_PASTE = async () => {};

/**
 * The file browser's Download (#8801, #9407) for a view that is not the file
 * browser, such as the editor's binary-file pane (#9436): the same folder
 * picker, opening in the last download folder, and the same Skip / Keep both /
 * Replace question when a name is taken. The view mounts a
 * `FileMoveConflictDialog` fed by `conflict`.
 */
export function useSessionFileDownloader(sessionId: string | null): SessionFileDownloader {
  const conflict = useFileMoveTransfer({ mode: "local", sessionId: null, pasteEntry: NO_PASTE });
  // The session's transport is probed when a download starts, not for every
  // open view; a single file needs no queued batch.
  const downloadEntryTo = useCallback(
    async (entry: FileEntry, targetDir: string, options?: UploadTargetOptions) => {
      if (!sessionId) return;
      await downloadSessionEntryTo(await probePaneRemote(sessionId), entry, targetDir, options);
    },
    [sessionId]
  );
  const download = useDownloadEntries({
    local: false,
    sessionId,
    downloadEntryTo,
    requestWriteBatch: conflict.requestWriteBatch,
  });
  const downloadFile = useCallback(
    async (path: string) => {
      if (!sessionId) return;
      await download([await statOrBare(sessionId, path)]);
    },
    [sessionId, download]
  );
  return { downloadFile, conflict };
}

/**
 * The session's own entry for `path` (its size and date for the conflict
 * question, its raw bytes for an undecodable name), or a bare file entry when
 * the stat fails: the download then reports what went wrong.
 */
async function statOrBare(sessionId: string, path: string): Promise<FileEntry> {
  try {
    return await sessionStat(sessionId, path);
  } catch (err) {
    frontendLog("file_download", `stat before download failed: ${errorMessage(err)}`);
    return {
      name: getBasename(path),
      path,
      isDirectory: false,
      size: 0,
      modified: "",
      permissions: null,
      writable: null,
    };
  }
}
