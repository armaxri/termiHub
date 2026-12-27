import { useCallback } from "react";
import { TransferTerminalError } from "@/services/api";
import { downloadToLocal, type PaneRemote } from "@/services/paneTransfer";
import { localKeepsRawNames } from "@/services/remoteNameGuard";
import type { FileEntry } from "@/types/connection";
import { errorMessage } from "@/utils/errorMessage";
import { isAlreadyExistsError, type UploadTargetOptions } from "@/utils/fileDragMove";
import { quoteName } from "@/utils/joinWords";
import { joinPath } from "@/utils/paths";
import { joinEntryName } from "@/utils/rawPath";
import { entryAddress } from "@/utils/undecodableName";
import { pasteRemoteFolderToLocal } from "./sessionFolderPaste";
import { runButtonLeg, runMaybeTrackedTransfer } from "./transferFeedback";

/**
 * Download one session entry into the local folder `targetDir` (#8801). A folder is
 * never handed to a single-file `session_download` (#3944): the engine
 * copies its tree, one queued or byte leg per file, recorded in the
 * interrupted-paste manifest (#3983) so a download cut short by a quit is
 * listed and resumable after a restart.
 *
 * The conflict check happens before this is called (the shared
 * `requestWriteBatch` of `useDownloadEntries`); `options.destName` is its
 * "Keep both" name. Only `options.overwrite` — the user's confirmed Replace —
 * writes over an existing entry; without it a refusal is handed back so the
 * prompt can ask. The file browser and the editor's binary-file pane (#9436)
 * both download through here.
 */
export async function downloadSessionEntryTo(
  remote: PaneRemote,
  entry: FileEntry,
  targetDir: string,
  options?: UploadTargetOptions
): Promise<void> {
  const overwrite = !!options?.overwrite;
  let refusal: unknown = null;
  const noClobber =
    <T>(leg: () => Promise<T>) =>
    async (): Promise<T> => {
      try {
        return await leg();
      } catch (err) {
        if (overwrite || !isAlreadyExistsError(err)) throw err;
        refusal = err;
        // Quiet: the caller re-opens its prompt instead.
        throw new TransferTerminalError("cancelled", errorMessage(err));
      }
    };
  const name = options?.destName ?? entry.name;
  const remotePath = entryAddress(entry);
  // A name that is not valid UTF-8 keeps its bytes where this computer can
  // hold them (#7853); elsewhere it lands under its text.
  const destPath =
    options?.destName || !localKeepsRawNames()
      ? joinPath(targetDir, name)
      : joinEntryName(targetDir, { name, path: remotePath }, joinPath);
  const label = `Download ${quoteName(name)}`;
  if (entry.isDirectory) {
    const download = async (): Promise<boolean> =>
      runMaybeTrackedTransfer(
        label,
        noClobber(() =>
          pasteRemoteFolderToLocal("copy", remote, remotePath, destPath, false, overwrite)
        ),
        {
          loading: `Downloading ${name}…`,
          success: `Downloaded ${name}`,
          retry: () => void download(),
          // Its files' Transfers rows show the progress (#9403).
          queued: remote.queueCapable,
        }
      );
    await download();
  } else {
    await runButtonLeg(
      remote.queueCapable,
      "Download",
      name,
      noClobber(() =>
        downloadToLocal(remote, remotePath, destPath, overwrite, undefined, options?.group)
      )
    );
  }
  if (refusal !== null) throw refusal;
}

/**
 * {@link downloadSessionEntryTo} bound to one session, for `useDownloadEntries`.
 * A `null` session downloads nothing.
 */
export function useSessionEntryDownload(
  sessionId: string | null,
  queueCapable: boolean
): (entry: FileEntry, targetDir: string, options?: UploadTargetOptions) => Promise<void> {
  return useCallback(
    async (entry: FileEntry, targetDir: string, options?: UploadTargetOptions) => {
      if (!sessionId) return;
      await downloadSessionEntryTo({ sessionId, queueCapable }, entry, targetDir, options);
    },
    [sessionId, queueCapable]
  );
}
