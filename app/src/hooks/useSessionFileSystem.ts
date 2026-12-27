import { useCallback, useEffect, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { currentFileBrowsersView } from "@/store/fileBrowsersBridge";
import { useProjectedFileBrowsers } from "@/store/useProjectedFileBrowsers";
import {
  sessionWriteFile,
  sessionDeleteFile,
  sessionRenameFile,
  sessionListFiles,
  sessionMkdir,
  sessionSetPermissions,
  sessionSetOwner,
  sessionCreateSymlink,
  sessionVscodeOpenRemote,
  sessionHasExecCapability,
  sessionFileCapabilities,
  sessionSupportsTransferQueue,
  localStat,
  TransferTerminalError,
} from "@/services/api";
import { FileEntry } from "@/types/connection";
import type { FileAttributeOps } from "@/types/generated/FileAttributeOps";
import { frontendLog } from "@/utils/frontendLog";
import { runButtonLeg, runMaybeTrackedTransfer, pickPathsOrReport } from "./transferFeedback";
import { downloadSessionFile } from "./sessionFileDownload";
import { errorMessage } from "@/utils/errorMessage";
import {
  isAlreadyExistsError,
  pasteVerbLabels,
  type PasteOptions,
  type UploadTargetOptions,
  type RenameOptions,
  type WriteTargetOptions,
} from "@/utils/fileDragMove";
import {
  pasteFileLeg,
  pasteFolderRecorded,
  pasteRemoteFolderToLocal,
  probeRemoteCopy,
  uploadLocalFolderToSession,
  type PasteTransport,
} from "./sessionFolderPaste";
import { downloadToLocal, probeKeepsRawNames, uploadLocalFile } from "@/services/paneTransfer";
import { entryAddress } from "@/utils/undecodableName";
import { localKeepsRawNames, RemoteNameGuard } from "@/services/remoteNameGuard";
import { getBasename, joinPath, joinRemotePath, normalizeDirPath, parentDir } from "@/utils/paths";
import { appendToName, isRawAddress, joinEntryName } from "@/utils/rawPath";
import { clock } from "@/utils/clock";
import type { OwnerValue } from "@/utils/fileOwner";
import { quoteName } from "@/utils/joinWords";

/** No attribute op offered — before the capability probe resolves, or on error. */
const NO_ATTRIBUTE_OPS: FileAttributeOps = { permissions: false, owner: false, symlink: false };

/**
 * Hook for session-based file system operations.
 *
 * Backs every file-browser-capable connection type routed through the session
 * layer: remote-agent sessions, Docker, FTP, and — since the SFTP convergence
 * (#2421) — SSH. File ops flow through the active terminal session's file
 * browser capability (`session_*` commands) rather than a separate `SftpManager`
 * session.
 *
 * # Queued vs byte-based transfers (#2421)
 *
 * Two transport shapes back a session (mirroring the editor split in #2420):
 *
 * - A **queue-capable** session — SFTP-backed (SSH), FTP-backed or Docker — drives the
 *   rich transfer-queue engine: `session_download` / `session_upload` register a
 *   background transfer that keeps the listing live and feeds the Transfer Queue
 *   with progress/ETA/pause/resume/retry. The backend resolves the executor from
 *   the live session, so FTP credentials never cross into the frontend.
 * - An agent-hosted session drives the same queue when its agent serves ranged
 *   file slices (`fileRanges`, #3587), one `connection.files.*` request per chunk.
 * - A **byte-based** backend (an older agent) cannot drive the queue, so
 *   transfers fall back to a blocking `session_read_file` / `session_write_file`
 *   round-trip.
 *
 * Two capability signals gate this:
 *
 * - {@link transferQueueCapable} — from the `session_supports_transfer_queue`
 *   probe (`true` for SFTP, FTP, Docker or a ranged agent session) — routes download/upload/local-paste-upload
 *   through the queue engine vs the byte-based fallback.
 * - {@link sftpCapable} — from the `session_has_exec_capability` probe, which
 *   **resolves** only for an SFTP-backed session — gates the SFTP-only features:
 *   VS Code remote open and the direct SFTP↔SFTP remote-copy stream. FTP has
 *   none of these, so it stays queue-capable but not `sftpCapable`.
 *
 * chmod / chown / symlink are gated on their own per-session capability, the
 * `session_file_capabilities` probe (#4353): an agent-hosted SSH or local
 * session supports them through the agent although it is not `sftpCapable`.
 */
export function useSessionFileSystem() {
  // The session pane's view (listing, cwd, loading, error) is sourced from the
  // authoritative `file-browser` projection region (#2283); the live session id
  // (`sessionFileBrowserId`) is the backend session model and stays an `appStore`
  // read (it gates `isConnected` and targets the session file ops).
  const sessionPane = useProjectedFileBrowsers().session;
  const sessionFileEntries = sessionPane.entries;
  const sessionCurrentPath = sessionPane.path;
  const sessionFileLoading = sessionPane.loading;
  const sessionFileError = sessionPane.error;
  const sessionFileBrowserId = useAppStore((s) => s.sessionFileBrowserId);
  const navigateSession = useAppStore((s) => s.navigateSession);
  const refreshSession = useAppStore((s) => s.refreshSession);
  const clearFileBrowserError = useAppStore((s) => s.clearFileBrowserError);

  // Whether the current session's backend is SFTP-backed and can therefore drive
  // the dedicated transfer channel + VS Code remote open (#2421). Determined by
  // the `session_has_exec_capability` probe, which resolves only for an
  // SFTP-backed session and rejects for a byte-based backend (see the hook
  // doc-comment). `false` until the probe resolves, so a byte-based backend (and
  // the brief pre-probe window) uses the byte-based read/write fallback.
  const [sftpCapable, setSftpCapable] = useState(false);

  useEffect(() => {
    setSftpCapable(false);
    if (!sessionFileBrowserId) return;
    let cancelled = false;
    const sessionId = sessionFileBrowserId;
    sessionHasExecCapability(sessionId)
      .then(() => {
        if (cancelled) return;
        // Resolved → the session is SFTP-backed; enable the dedicated channel.
        setSftpCapable(true);
        frontendLog("session_file_browser", `session ${sessionId} is SFTP-backed`);
      })
      .catch((err) => {
        if (cancelled) return;
        // Rejected → byte-based backend; keep the read/write fallback.
        setSftpCapable(false);
        frontendLog(
          "session_file_browser",
          `session ${sessionId} is not SFTP-backed; byte-based transfers: ${errorMessage(err)}`
        );
      });
    return () => {
      cancelled = true;
    };
  }, [sessionFileBrowserId]);

  // Whether the current session can drive the rich transfer-queue engine — SFTP,
  // FTP or Docker (#3567). Gates whether download/upload route through
  // the queue (progress/ETA/pause/resume/retry) or the blocking byte-based
  // fallback that a remote-agent session uses. Determined by the
  // `session_supports_transfer_queue` probe; `false` until it resolves, so the
  // brief pre-probe window (and a byte-based backend) stays on the fallback.
  const [transferQueueCapable, setTransferQueueCapable] = useState(false);

  // Which attribute ops (chmod / chown / symlink) the session's file browser
  // performs (#4353), from the `session_file_capabilities` probe. All off until
  // it resolves, and when it rejects, so no action is offered that would fail.
  const [attributeOps, setAttributeOps] = useState<FileAttributeOps>(NO_ATTRIBUTE_OPS);

  useEffect(() => {
    setAttributeOps(NO_ATTRIBUTE_OPS);
    if (!sessionFileBrowserId) return;
    let cancelled = false;
    const sessionId = sessionFileBrowserId;
    sessionFileCapabilities(sessionId)
      .then((ops) => {
        // A missing reply (e.g. an older backend) offers nothing.
        if (!cancelled) setAttributeOps(ops ?? NO_ATTRIBUTE_OPS);
      })
      .catch((err) => {
        if (cancelled) return;
        setAttributeOps(NO_ATTRIBUTE_OPS);
        frontendLog(
          "session_file_browser",
          `session ${sessionId} file capabilities unavailable: ${errorMessage(err)}`
        );
      });
    return () => {
      cancelled = true;
    };
  }, [sessionFileBrowserId]);

  useEffect(() => {
    setTransferQueueCapable(false);
    if (!sessionFileBrowserId) return;
    let cancelled = false;
    const sessionId = sessionFileBrowserId;
    sessionSupportsTransferQueue(sessionId)
      .then((supported) => {
        if (cancelled) return;
        setTransferQueueCapable(supported);
        frontendLog(
          "session_file_browser",
          `session ${sessionId} transfer-queue capable: ${supported}`
        );
      })
      .catch((err) => {
        if (cancelled) return;
        // A probe failure keeps the safe byte-based fallback.
        setTransferQueueCapable(false);
        frontendLog(
          "session_file_browser",
          `session ${sessionId} transfer-queue probe failed: ${errorMessage(err)}`
        );
      });
    return () => {
      cancelled = true;
    };
  }, [sessionFileBrowserId]);

  const navigateTo = useCallback(
    (path: string) => {
      if (!sessionFileBrowserId) return;
      navigateSession(sessionFileBrowserId, path);
    },
    [sessionFileBrowserId, navigateSession]
  );

  const navigateUp = useCallback(() => {
    const parentPath = parentDir(sessionCurrentPath);
    if (parentPath === normalizeDirPath(sessionCurrentPath)) return;
    navigateTo(parentPath);
  }, [sessionCurrentPath, navigateTo]);

  // Return the promise so a Retry Button can drive its async pending state.
  const refresh = useCallback(() => refreshSession(), [refreshSession]);

  const dismissError = useCallback(() => clearFileBrowserError("session"), [clearFileBrowserError]);

  // The Upload / Download buttons and the OS-drop upload copy through the
  // shared pane transfer engine (#3913): a queued transfer with a seeded
  // Transfer Queue row on a queue-capable session (SFTP / FTP / Docker —
  // progress, pause, cancel, retry; also an agent session with ranged slices),
  // a byte round-trip otherwise.
  //
  // A single file keeps its Save-as dialog. A folder — and every entry of a
  // multi-select Download — is copied into a local folder the user picked once
  // (#8801), see `downloadEntryTo`.
  const downloadFile = useCallback(
    async (remotePath: string, fileName: string) => {
      if (!sessionFileBrowserId) return;
      const remote = { sessionId: sessionFileBrowserId, queueCapable: transferQueueCapable };
      await downloadSessionFile(remote, remotePath, fileName);
    },
    [sessionFileBrowserId, transferQueueCapable]
  );

  // Download one entry into the local folder `targetDir` (#8801). A folder is
  // never handed to a single-file `session_download` (#3944): the engine
  // copies its tree, one queued or byte leg per file, recorded in the
  // interrupted-paste manifest (#3983) so a download cut short by a quit is
  // listed and resumable after a restart.
  //
  // The conflict check happens before this is called (the file browser's
  // `requestWriteBatch`); `options.destName` is its "Keep both" name. Only
  // `options.overwrite` — the user's confirmed Replace — writes over an
  // existing entry; without it a refusal is handed back so the prompt can ask.
  const downloadEntryTo = useCallback(
    async (entry: FileEntry, targetDir: string, options?: UploadTargetOptions) => {
      if (!sessionFileBrowserId) return;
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
      const remote = { sessionId: sessionFileBrowserId, queueCapable: transferQueueCapable };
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
              queued: transferQueueCapable,
            }
          );
        await download();
      } else {
        await runButtonLeg(
          transferQueueCapable,
          "Download",
          name,
          noClobber(() =>
            downloadToLocal(remote, remotePath, destPath, overwrite, undefined, options?.group)
          )
        );
      }
      if (refusal !== null) throw refusal;
    },
    [sessionFileBrowserId, transferQueueCapable]
  );

  // A dropped local folder (#3966) is copied into the current folder by the
  // same engine, one queued or byte leg per file, instead of a single-file
  // `session_upload` of the folder path. If the local stat fails, the path
  // takes the single-file upload, and the backend guard refuses a folder
  // there with a clear error (#3944).
  //
  // The conflict check happens before this is called (the file browser's
  // `requestWrite`, #5157); `options.destName` is its "Keep Both" name. Only
  // `options.overwrite` — the user's confirmed Replace — lets the upload write
  // over an existing file (#7734); without it an entry created remotely after
  // that check is refused, and the refusal is handed back (instead of being
  // reported here) so the caller's prompt can ask.
  const uploadFileFromPath = useCallback(
    async (localPath: string, options?: UploadTargetOptions) => {
      if (!sessionFileBrowserId) return;
      const overwrite = !!options?.overwrite;
      // A no-clobber refusal, held back from the leg's own feedback (#7734).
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
      const fileName = options?.destName ?? (getBasename(localPath) || "upload");
      // A local path that is not valid UTF-8 (#7853) keeps the bytes of its
      // names onto a session that holds names as bytes (an agent host).
      const raw = isRawAddress(localPath);
      const rawNames = raw && (await probeKeepsRawNames(sessionFileBrowserId));
      const remote = {
        sessionId: sessionFileBrowserId,
        queueCapable: transferQueueCapable,
        rawNames,
      };
      const destDir = options?.destDir ?? sessionCurrentPath;
      const destPath = options?.destName
        ? joinPath(destDir, options.destName)
        : joinEntryName(destDir, { name: fileName, path: localPath }, joinPath);
      let entry: FileEntry | null = null;
      try {
        entry = await localStat(localPath);
      } catch (err) {
        // Unknown kind: take the single-file upload (see above).
        frontendLog(
          "session_file_browser",
          `stat of ${localPath} failed, uploading as a single file: ${errorMessage(err)}`
        );
      }
      // Such a name is refused onto a session that would take its lossy text.
      if (raw && entry && !options?.destName) {
        RemoteNameGuard.forLocalSource(rawNames).require(entry);
      }
      // A Retry from the failure toast refreshes the listing too (#7098).
      const refreshIfDone = (done: boolean) => {
        if (done) refreshSession();
      };
      let ok: boolean;
      if (entry?.isDirectory) {
        // Recorded in the interrupted-paste manifest like a local → session
        // paste (#3983), so an upload cut short by a quit is listed and
        // resumable after a restart.
        const upload = async (): Promise<boolean> =>
          runMaybeTrackedTransfer(
            `Upload ${quoteName(fileName)}`,
            noClobber(() => uploadLocalFolderToSession(remote, localPath, destPath, overwrite)),
            {
              loading: `Uploading ${fileName}…`,
              success: `Uploaded ${fileName}`,
              retry: () => void upload().then(refreshIfDone),
              // Its files' Transfers rows show the progress (#9403).
              queued: transferQueueCapable,
            }
          );
        ok = await upload();
      } else {
        ok = await runButtonLeg(
          transferQueueCapable,
          "Upload",
          fileName,
          noClobber(() =>
            uploadLocalFile(remote, localPath, destPath, overwrite, undefined, options?.group)
          ),
          refreshIfDone
        );
      }
      if (refusal !== null) throw refusal;
      refreshIfDone(ok);
    },
    [sessionFileBrowserId, sessionCurrentPath, refreshSession, transferQueueCapable]
  );

  // `uploadMany` replaces the direct upload of the picked files — the file
  // browser passes its conflict-checked batch upload (#5157, #6521), which asks
  // one question for all existing names. Several files can be picked (#6165):
  // without `uploadMany` each is uploaded as its own transfer, in turn.
  // `folders` picks folders instead of files (#8801); a picked folder takes
  // the same path as a dropped one, its tree copied into the current folder.
  const uploadFile = useCallback(
    async (uploadMany?: (localPaths: string[]) => Promise<void>, folders = false) => {
      if (!sessionFileBrowserId) return;
      const localPaths = await pickPathsOrReport("Upload", async () => {
        const { open } = await import("@/services/nativeDialog");
        return folders
          ? open({ title: "Select folders to upload", directory: true, multiple: true })
          : open({ title: "Select files to upload", multiple: true });
      });
      if (localPaths.length === 0) return;
      if (uploadMany) {
        await uploadMany(localPaths);
        return;
      }
      for (const localPath of localPaths) {
        await uploadFileFromPath(localPath);
      }
    },
    [sessionFileBrowserId, uploadFileFromPath]
  );

  const createDirectory = useCallback(
    async (name: string) => {
      if (!sessionFileBrowserId) return;
      const dirPath = joinRemotePath(sessionCurrentPath, name);
      await sessionMkdir(sessionFileBrowserId, dirPath);
      refreshSession();
    },
    [sessionFileBrowserId, sessionCurrentPath, refreshSession]
  );

  // New File writes over an existing file only after the user confirmed a
  // Replace in the file browser's exists-check (#5157, #7743); otherwise the
  // backend refuses a file that is there (a session-side stat, so a file
  // created remotely in the instant before the write is still replaced).
  const createFile = useCallback(
    async (name: string, options?: WriteTargetOptions) => {
      if (!sessionFileBrowserId) return;
      const filePath = joinRemotePath(sessionCurrentPath, name);
      await sessionWriteFile(sessionFileBrowserId, filePath, [], !!options?.overwrite);
      refreshSession();
    },
    [sessionFileBrowserId, sessionCurrentPath, refreshSession]
  );

  const deleteEntry = useCallback(
    async (path: string, _isDirectory: boolean) => {
      if (!sessionFileBrowserId) return;
      await sessionDeleteFile(sessionFileBrowserId, path);
      refreshSession();
    },
    [sessionFileBrowserId, refreshSession]
  );

  // Rename relies on the file browser's exists-check (#5157). Transports
  // differ on an existing target: SFTP's rename refuses to replace it (OpenSSH
  // answers "Failure"), the agent / Docker / FTP ones replace it. So a
  // confirmed replacement whose rename fails moves the existing target aside
  // (only a file, never a folder), retries, then deletes the set-aside copy —
  // or moves it back if the retry fails too, so nothing is lost. Without
  // confirmation an entry created remotely between the check and the rename
  // may still be replaced on the clobbering transports (TOCTOU).
  const renameEntry = useCallback(
    async (oldPath: string, newName: string, options?: RenameOptions) => {
      if (!sessionFileBrowserId) return;
      const sessionId = sessionFileBrowserId;
      const dir = parentDir(oldPath);
      const newPath = joinPath(dir, newName);
      // A name that is not valid UTF-8 is renamed by its raw address (#7824).
      const source = options?.source ?? oldPath;
      try {
        await sessionRenameFile(sessionId, source, newPath);
      } catch (err) {
        if (!options?.overwrite) throw err;
        const target = (await sessionListFiles(sessionId, dir)).find((e) => e.name === newName);
        if (!target || target.isDirectory) throw err;
        frontendLog(
          "session_file_browser",
          `rename onto ${newPath} failed (${errorMessage(err)}); replacing the existing file`
        );
        // On the bytes in a folder whose path is not valid UTF-8 (#7865).
        const aside = appendToName(newPath, `.termihub-replaced-${clock.now()}`);
        await sessionRenameFile(sessionId, newPath, aside);
        try {
          await sessionRenameFile(sessionId, source, newPath);
        } catch (retryErr) {
          await sessionRenameFile(sessionId, aside, newPath);
          throw retryErr;
        }
        await sessionDeleteFile(sessionId, aside).catch((deleteErr: unknown) =>
          frontendLog(
            "session_file_browser",
            `could not delete the replaced ${aside}: ${errorMessage(deleteErr)}`
          )
        );
      }
      refreshSession();
    },
    [sessionFileBrowserId, refreshSession]
  );

  const setPermissions = useCallback(
    async (path: string, mode: number) => {
      if (!sessionFileBrowserId) return;
      await sessionSetPermissions(sessionFileBrowserId, path, mode);
      refreshSession();
    },
    [sessionFileBrowserId, refreshSession]
  );

  const setOwner = useCallback(
    async (path: string, user: OwnerValue, group: OwnerValue) => {
      if (!sessionFileBrowserId) return;
      // A session's backend takes numeric ids only (#8318); the dialog never
      // offers names here.
      if (typeof user === "string" || typeof group === "string") {
        throw new Error("This connection can't look up user or group names: type the numeric ID.");
      }
      await sessionSetOwner(sessionFileBrowserId, path, user, group);
      refreshSession();
    },
    [sessionFileBrowserId, refreshSession]
  );

  const createSymlink = useCallback(
    async (target: string, linkName: string) => {
      if (!sessionFileBrowserId) return;
      const linkPath = joinRemotePath(sessionCurrentPath, linkName);
      await sessionCreateSymlink(sessionFileBrowserId, target, linkPath);
      refreshSession();
    },
    [sessionFileBrowserId, sessionCurrentPath, refreshSession]
  );

  const openInVscode = useCallback(
    async (remotePath: string) => {
      // Only an SFTP-backed session can drive VS Code remote open (download →
      // edit → re-upload). A byte-based backend has no such channel (#2421).
      if (!sessionFileBrowserId || !sftpCapable) return;
      await sessionVscodeOpenRemote(sessionFileBrowserId, remotePath);
    },
    [sessionFileBrowserId, sftpCapable]
  );

  const copyEntry = useCallback(
    (entries: FileEntry[]) => {
      useAppStore.getState().setFileClipboard({
        entries,
        operation: "copy",
        sourceMode: "session",
        sourcePath: sessionCurrentPath,
        terminalSessionId: sessionFileBrowserId,
      });
    },
    [sessionCurrentPath, sessionFileBrowserId]
  );

  const cutEntry = useCallback(
    (entries: FileEntry[]) => {
      useAppStore.getState().setFileClipboard({
        entries,
        operation: "cut",
        sourceMode: "session",
        sourcePath: sessionCurrentPath,
        terminalSessionId: sessionFileBrowserId,
      });
    },
    [sessionCurrentPath, sessionFileBrowserId]
  );

  const pasteEntry = useCallback(
    async (options?: PasteOptions) => {
      // An explicit clipboard (drag-to-move / Move to… dialog) is a one-shot
      // transfer that never touches — or clears — the user's copy/cut clipboard.
      const clipboard = options?.clipboard ?? currentFileBrowsersView().clipboard;
      if (!clipboard || !sessionFileBrowserId) return;

      const destSession = sessionFileBrowserId;
      const destDir = options?.destDir ?? sessionCurrentPath;
      const labels = pasteVerbLabels(options?.verb);

      // The clipboard's source session (and whether it can stream a remote
      // copy) is constant across every entry, so resolve it once rather than
      // probing per file. A session source keys on `terminalSessionId` — SSH
      // flows through here too since the convergence (#2421), so the retired
      // `sftpSessionId` field is unused; a same-session paste falls back to the
      // active session id. `null` for a local source.
      const srcSession =
        clipboard.sourceMode === "session" ? (clipboard.terminalSessionId ?? destSession) : null;
      // Both ends must stream (SFTP, Docker or an agent serving ranged
      // slices, #3586/#4115) for a tracked remote copy; a local source never
      // needs the probe.
      const [srcRemoteCopy, destRemoteCopy] =
        srcSession === null
          ? [false, false]
          : await Promise.all([
              probeRemoteCopy(srcSession),
              srcSession === destSession ? null : probeRemoteCopy(destSession),
            ]).then(([src, dest]) => [src, dest ?? src]);

      const transport: PasteTransport = {
        operation: clipboard.operation,
        sourceMode: clipboard.sourceMode === "session" ? "session" : "local",
        srcSession,
        destSession,
        srcRemoteCopy,
        destRemoteCopy,
        destSftp: sftpCapable,
        destQueueCapable: transferQueueCapable,
        // A name that is not valid UTF-8 is copied by its bytes onto a
        // session that holds names as bytes: uploaded from this computer
        // (#7853), or copied from another session that listed its bytes
        // (#7946).
        destRawNames: srcSession !== destSession && (await probeKeepsRawNames(destSession)),
        // Only a confirmed Replace writes over a file (#7734).
        overwrite: !!options?.overwrite,
      };

      // Resolves to whether the leg drove the dedicated (event-emitting) channel.
      const pasteOne = async (clipEntry: FileEntry): Promise<boolean> => {
        // A session's name is remote: refuse an unsafe one before it is
        // joined onto the destination (#7293). One that is not valid UTF-8
        // keeps its bytes within one session (#7842) and onto another that
        // holds names as bytes (#7946).
        if (transport.sourceMode === "session") {
          RemoteNameGuard.forRemoteDestination(
            srcSession === destSession || !!transport.destRawNames
          ).require(clipEntry);
        } else if (isRawAddress(clipEntry.path)) {
          // A local name that is not valid UTF-8 only onto a session that
          // holds names as bytes (#7853).
          RemoteNameGuard.forLocalSource(transport.destRawNames).require(clipEntry);
        }
        // A name that is not valid UTF-8 keeps its bytes (#7842).
        const destPath = joinEntryName(destDir, clipEntry, joinPath);
        // A folder copied file by file is recorded while it runs, so an
        // interrupted paste is reported after a restart (#3630).
        return clipEntry.isDirectory
          ? pasteFolderRecorded(transport, clipEntry.path, destPath)
          : pasteFileLeg(transport, clipEntry.path, destPath, true);
      };

      for (const clipEntry of clipboard.entries) {
        // A paste leg may drive the dedicated SFTP channel (event path owns the
        // success toast) or fall back to a byte-based round-trip that emits no
        // event; runMaybeTrackedTransfer surfaces the byte-based success itself
        // without double-toasting the SFTP path (#2906).
        const ok = await runMaybeTrackedTransfer(
          options?.verb ?? "Paste",
          () => pasteOne(clipEntry),
          {
            loading: `${labels.loading} ${clipEntry.name}…`,
            success: `${labels.done} ${clipEntry.name}`,
          }
        );
        // Abort on first failure so a cut clipboard is not cleared and the user is
        // not left with a partial, silently-incomplete paste.
        if (!ok) return;
      }

      if (clipboard.operation === "cut" && !options?.clipboard) {
        useAppStore.getState().setFileClipboard(null);
      }

      refreshSession();
    },
    [sessionFileBrowserId, sessionCurrentPath, refreshSession, sftpCapable, transferQueueCapable]
  );

  return {
    fileEntries: sessionFileEntries,
    currentPath: sessionCurrentPath,
    isConnected: sessionFileBrowserId !== null,
    isLoading: sessionFileLoading,
    error: sessionFileError,
    navigateTo,
    navigateUp,
    refresh,
    dismissError,
    downloadFile,
    downloadEntryTo,
    uploadFile,
    uploadFileFromPath,
    createDirectory,
    createFile,
    deleteEntry,
    renameEntry,
    setPermissions,
    setOwner,
    createSymlink,
    // chmod / chown / symlink follow the session's own capability (#4353):
    // SSH (SFTP), a Unix local filesystem and an agent-hosted SSH or local
    // session support them; Docker / FTP / WSL do not.
    supportsPermissions: attributeOps.permissions,
    supportsOwner: attributeOps.owner,
    supportsSymlink: attributeOps.symlink,
    // Picks the remote drag-out staging path: a queue-capable (SFTP / FTP /
    // Docker) session stages through the transfer queue (#3457); byte-based
    // (agent) sessions are staged by the backend instead (#3491).
    supportsDragOut: transferQueueCapable,
    // A multi-file upload or download queues every file at once (#9402).
    transferQueueCapable,
    openInVscode,
    copyEntry,
    cutEntry,
    pasteEntry,
  };
}
