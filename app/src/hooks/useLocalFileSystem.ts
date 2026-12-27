import { useCallback } from "react";
import { save } from "@/services/nativeDialog";
import { useAppStore } from "@/store/appStore";
import { currentFileBrowsersView } from "@/store/fileBrowsersBridge";
import { useProjectedFileBrowsers } from "@/store/useProjectedFileBrowsers";
import {
  localMkdir,
  localDelete,
  localRename,
  localSetPermissions,
  localSetOwner,
  localCreateSymlink,
  localWriteFile,
  localCopyStart,
  TransferTerminalError,
  vscodeOpenLocal,
  LOCAL_TRANSFER_SESSION,
  sessionDeleteFile,
} from "@/services/api";
import { copyPaneEntry, probePaneRemote } from "@/services/paneTransfer";
import { RemoteNameGuard } from "@/services/remoteNameGuard";
import { pasteRemoteFolderToLocal } from "./sessionFolderPaste";
import { FileEntry } from "@/types/connection";
import {
  pickPathOrReport,
  runMaybeTrackedTransfer,
  seedTransferQueueRow,
} from "./transferFeedback";
import { toast } from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";
import {
  describeEntries,
  isAlreadyExistsError,
  pasteVerbLabels,
  type PasteOptions,
  type UploadTargetOptions,
  type RenameOptions,
  type WriteTargetOptions,
} from "@/utils/fileDragMove";
import { getBasename, joinPath, normalizeDirPath, parentDir } from "@/utils/paths";
import { displayAddress, joinEntryName } from "@/utils/rawPath";
import type { OwnerValue } from "@/utils/fileOwner";
import { quoteName } from "@/utils/joinWords";

/** How many skipped paths a toast names before summarising the rest. */
const SKIPPED_NAMED = 3;

/** Toast text for a folder copy's skipped special files (#3605). */
function describeSkipped(skipped: string[]): string {
  const n = skipped.length;
  const named = skipped.slice(0, SKIPPED_NAMED).join(", ");
  const rest = n > SKIPPED_NAMED ? ` and ${n - SKIPPED_NAMED} more` : "";
  return `Skipped ${n} special file${n === 1 ? "" : "s"} (sockets, pipes or devices): ${named}${rest}`;
}

/**
 * Start a local copy of `srcPath` to `destPath` (#3567, folders
 * #3605): a large file — or each large file of a folder — runs through the
 * transfer queue with its own row seeded under {@link LOCAL_TRANSFER_SESSION};
 * small files, folders and symlinks are copied directly, and a folder's
 * skipped special files are reported. Resolves to whether the queue tracked
 * any of it. `overwrite`: the user confirmed replacing what is at `destPath`
 * (#7743); without it an existing destination is refused and kept.
 */
function copyLocal(srcPath: string, destPath: string, overwrite: boolean): Promise<boolean> {
  return localCopyStart(
    srcPath,
    destPath,
    overwrite,
    (transferId, fileSrcPath) =>
      seedTransferQueueRow({
        transferId,
        sessionId: LOCAL_TRANSFER_SESSION,
        direction: "download",
        remotePath: fileSrcPath,
      }),
    // toast-policy: explains-outcome — says which items were skipped
    (skipped) => toast.info(describeSkipped(skipped))
  );
}

/**
 * Hook for local filesystem operations.
 * Same shape as useFileSystem for SFTP.
 *
 * The local pane's view (listing, cwd, loading, error) is sourced from the
 * authoritative `file-browser` projection region (#2283) via
 * {@link useProjectedFileBrowsers}; the file *actions* dispatch through the
 * `appStore` file-browser actions, which report each transition to the region.
 */
export function useLocalFileSystem() {
  const local = useProjectedFileBrowsers().local;
  const fileEntries = local.entries;
  const currentPath = local.path;
  const isLoading = local.loading;
  const error = local.error;
  const navigateLocal = useAppStore((s) => s.navigateLocal);
  const refreshLocal = useAppStore((s) => s.refreshLocal);
  const clearFileBrowserError = useAppStore((s) => s.clearFileBrowserError);

  const navigateTo = useCallback(
    (path: string) => {
      navigateLocal(path);
    },
    [navigateLocal]
  );

  const navigateUp = useCallback(() => {
    // A root (`/`, `C:/`, a UNC share) is its own parent: nothing above it.
    const parentPath = parentDir(currentPath);
    if (parentPath === normalizeDirPath(currentPath)) return;
    navigateTo(parentPath);
  }, [currentPath, navigateTo]);

  // Return the promise so a Retry Button can drive its async pending state.
  const refresh = useCallback(() => refreshLocal(), [refreshLocal]);

  const dismissError = useCallback(() => clearFileBrowserError("local"), [clearFileBrowserError]);

  const createDirectory = useCallback(
    async (name: string) => {
      await localMkdir(joinPath(currentPath, name));
      refreshLocal();
    },
    [currentPath, refreshLocal]
  );

  // New File is an atomic exclusive create unless the user confirmed replacing
  // an existing file (#5157), so it can never truncate one silently.
  const createFile = useCallback(
    async (name: string, options?: WriteTargetOptions) => {
      await localWriteFile(joinPath(currentPath, name), "", { exclusive: !options?.overwrite });
      refreshLocal();
    },
    [currentPath, refreshLocal]
  );

  const deleteEntry = useCallback(
    async (path: string, isDirectory: boolean) => {
      await localDelete(path, isDirectory);
      refreshLocal();
    },
    [refreshLocal]
  );

  // A no-replace rename (atomic where the OS supports it) unless the user
  // confirmed replacing the existing entry (#5157).
  const renameEntry = useCallback(
    async (oldPath: string, newName: string, options?: RenameOptions) => {
      await localRename(options?.source ?? oldPath, joinPath(parentDir(oldPath), newName), {
        overwrite: options?.overwrite ?? false,
      });
      refreshLocal();
    },
    [refreshLocal]
  );

  const setPermissions = useCallback(
    async (path: string, mode: number) => {
      await localSetPermissions(path, mode);
      refreshLocal();
    },
    [refreshLocal]
  );

  const setOwner = useCallback(
    async (path: string, user: OwnerValue, group: OwnerValue) => {
      await localSetOwner(path, user, group);
      refreshLocal();
    },
    [refreshLocal]
  );

  const createSymlink = useCallback(
    async (target: string, linkName: string) => {
      await localCreateSymlink(target, joinPath(currentPath, linkName));
      refreshLocal();
    },
    [currentPath, refreshLocal]
  );

  const openInVscode = useCallback(async (path: string) => {
    await vscodeOpenLocal(path);
  }, []);

  // Only `options.overwrite` — the user's confirmed Replace — lets the copy
  // write over an existing file (#7743); without it a file that is there is
  // refused, and the refusal is handed back (instead of being reported here)
  // so the caller's prompt can ask.
  const uploadFileFromPath = useCallback(
    async (localPath: string, options?: UploadTargetOptions) => {
      const fileName = options?.destName ?? (getBasename(localPath) || "file");
      const destPath = joinPath(options?.destDir ?? currentPath, fileName);
      if (normalizeDirPath(localPath) === destPath) return;
      const overwrite = !!options?.overwrite;
      // A no-clobber refusal, held back from the copy's own feedback.
      let refusal: unknown = null;
      const leg = async (): Promise<boolean> => {
        try {
          return await copyLocal(localPath, destPath, overwrite);
        } catch (err) {
          if (overwrite || !isAlreadyExistsError(err)) throw err;
          refusal = err;
          // Quiet: the caller re-opens its prompt instead.
          throw new TransferTerminalError("cancelled", errorMessage(err));
        }
      };
      // An OS drop onto the local pane: a large file is a queued copy whose event
      // path owns the terminal toast, a small one a direct copy we toast here.
      const copy = async (): Promise<void> => {
        const ok = await runMaybeTrackedTransfer(`Copy ${quoteName(fileName)}`, leg, {
          loading: `Copying ${fileName}…`,
          success: `Copied ${fileName}`,
          retry: () => void copy(),
        });
        if (ok) void refreshLocal();
      };
      await copy();
      if (refusal !== null) throw refusal;
    },
    [currentPath, refreshLocal]
  );

  const downloadFile = useCallback(async (filePath: string, fileName: string) => {
    const localPath = await pickPathOrReport(`Save ${quoteName(fileName)}`, () =>
      save({ title: "Save file as…", defaultPath: fileName })
    );
    if (!localPath) return;
    // A local Save-as: a large file is a queued copy (the backend also detects a
    // folder and copies it directly); a direct copy owns its feedback.
    const saveCopy = async (): Promise<void> => {
      // The Save dialog already asked before an existing file is replaced.
      await runMaybeTrackedTransfer(
        `Save ${quoteName(fileName)}`,
        () => copyLocal(filePath, localPath, true),
        {
          loading: `Saving ${fileName}…`,
          success: `Saved ${fileName}`,
          retry: () => void saveCopy(),
        }
      );
    };
    await saveCopy();
  }, []);

  // Copy one entry into the folder `targetDir` the user picked for a
  // "Save a copy…" of a folder or of several items (#8801). As for an OS drop, only
  // `options.overwrite` writes over an existing entry; a refusal is handed back
  // so the caller's prompt can ask.
  const downloadEntryTo = useCallback(
    async (entry: FileEntry, targetDir: string, options?: UploadTargetOptions) => {
      const name = options?.destName ?? entry.name;
      const destPath = options?.destName
        ? joinPath(targetDir, name)
        : joinEntryName(targetDir, entry, joinPath);
      if (normalizeDirPath(entry.path) === destPath) return;
      const overwrite = !!options?.overwrite;
      let refusal: unknown = null;
      const leg = async (): Promise<boolean> => {
        try {
          return await copyLocal(entry.path, destPath, overwrite);
        } catch (err) {
          if (overwrite || !isAlreadyExistsError(err)) throw err;
          refusal = err;
          // Quiet: the caller re-opens its prompt instead.
          throw new TransferTerminalError("cancelled", errorMessage(err));
        }
      };
      const saveCopy = async (): Promise<void> => {
        // The local menu's "Save a copy…" (#8933): its feedback is a copy (#8945).
        await runMaybeTrackedTransfer(`Save a copy of ${quoteName(name)}`, leg, {
          loading: `Saving a copy of ${name}…`,
          success: `Saved a copy of ${name}`,
          retry: () => void saveCopy(),
        });
      };
      await saveCopy();
      if (refusal !== null) throw refusal;
    },
    []
  );

  const copyEntry = useCallback(
    (entries: FileEntry[]) => {
      useAppStore.getState().setFileClipboard({
        entries,
        operation: "copy",
        sourceMode: "local",
        sourcePath: currentPath,
      });
    },
    [currentPath]
  );

  const cutEntry = useCallback(
    (entries: FileEntry[]) => {
      useAppStore.getState().setFileClipboard({
        entries,
        operation: "cut",
        sourceMode: "local",
        sourcePath: currentPath,
      });
    },
    [currentPath]
  );

  const pasteEntry = useCallback(
    async (options?: PasteOptions) => {
      // An explicit clipboard (drag-to-move / Move to… dialog) is a one-shot
      // transfer that never touches — or clears — the user's copy/cut clipboard.
      const clipboard = options?.clipboard ?? currentFileBrowsersView().clipboard;
      if (!clipboard) return;

      // A remote (session) clipboard is downloaded through the same local ↔
      // session engine as the dual-pane transfer view (#3563). Its session is
      // the one the items were copied or cut in.
      const srcSession = clipboard.sourceMode === "session" ? clipboard.terminalSessionId : null;
      if (clipboard.sourceMode === "session" && !srcSession) {
        toast.error(
          "Cannot paste: the remote session these items came from is no longer connected"
        );
        return;
      }

      const destDir = options?.destDir ?? currentPath;
      const verb = options?.verb ?? "Paste";
      const labels = pasteVerbLabels(verb);
      const what = describeEntries(clipboard.entries);
      const where = options?.destDir ? ` to ${displayAddress(destDir)}` : "";

      // A rename or a small/folder copy is a blocking round-trip with no
      // transfer-progress event, so own the loading → success/error feedback here
      // (#3458) — one summary toast for the whole paste. A large file copy runs
      // through the transfer queue (#3567), whose event path then owns the
      // terminal toast. The first failure aborts the rest, and the rejection is
      // swallowed so no caller sees an unhandled rejection.
      const ok = await runMaybeTrackedTransfer(
        `${verb} ${what}`,
        async () => {
          let tracked = false;
          const remote = srcSession ? await probePaneRemote(srcSession) : null;
          for (const clipEntry of clipboard.entries) {
            if (remote) {
              // A remote name is joined onto a local folder: refuse an unsafe
              // one before anything is written or moved (#7293).
              RemoteNameGuard.forLocalDestination().require(clipEntry);
            }
            // A confirmed replacement of an entry spelled differently writes
            // over that entry, under its own name (#7728).
            const destName = options?.destNames?.[clipEntry.path];
            // A name that is not valid UTF-8 keeps its bytes (#7842).
            const destPath = destName
              ? joinPath(destDir, destName)
              : joinEntryName(destDir, clipEntry, joinPath);
            if (remote) {
              // Session → local: queued download or byte round-trip. A folder
              // is recreated and copied file by file, recorded in the
              // interrupted-paste manifest like a paste into a session (#3912).
              // A cut removes each remote source only once it has fully landed
              // locally.
              if (clipEntry.isDirectory) {
                tracked =
                  (await pasteRemoteFolderToLocal(
                    clipboard.operation,
                    remote,
                    clipEntry.path,
                    destPath,
                    false,
                    !!options?.overwrite
                  )) || tracked;
              } else {
                tracked =
                  (await copyPaneEntry("remote", clipEntry, destDir, remote, {
                    ...(destName && { destName }),
                    // Only a confirmed Replace writes over a file (#7734).
                    overwrite: !!options?.overwrite,
                  })) || tracked;
                if (clipboard.operation === "cut") {
                  await sessionDeleteFile(remote.sessionId, clipEntry.path);
                }
              }
            } else if (clipboard.operation === "cut") {
              await localRename(clipEntry.path, destPath);
            } else {
              // Only a confirmed Replace writes over a file (#7743).
              tracked =
                (await copyLocal(clipEntry.path, destPath, !!options?.overwrite)) || tracked;
            }
          }
          return tracked;
        },
        { loading: `${labels.loading} ${what}…`, success: `${labels.done} ${what}${where}` }
      );

      // Keep a cut clipboard after a failure so the user can retry.
      if (ok && clipboard.operation === "cut" && !options?.clipboard) {
        useAppStore.getState().setFileClipboard(null);
      }

      // Refresh either way: a partial paste may already have changed the folder.
      void refreshLocal();
    },
    [currentPath, refreshLocal]
  );

  return {
    fileEntries,
    currentPath,
    isConnected: true,
    isLoading,
    error,
    navigateTo,
    navigateUp,
    refresh,
    dismissError,
    downloadFile,
    downloadEntryTo,
    uploadFile: async () => {
      /* no-op: files are already local */
    },
    uploadFileFromPath,
    createDirectory,
    createFile,
    deleteEntry,
    renameEntry,
    setPermissions,
    setOwner,
    createSymlink,
    // A local desktop host is the machine the user runs on; chmod / chown / symlink
    // are meaningful there (the backend still rejects them on non-Unix, and each
    // row only offers the permission-dependent actions when it carries a permission
    // string — i.e. on Unix).
    supportsPermissions: true,
    supportsOwner: true,
    supportsSymlink: true,
    // Local rows have real paths, so they can always be dragged out (#3457).
    supportsDragOut: true,
    // Local copies are not queued transfers (#9402).
    transferQueueCapable: false,
    openInVscode,
    copyEntry,
    cutEntry,
    pasteEntry,
  };
}
