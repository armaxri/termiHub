/**
 * The one local ↔ session copy engine (#3558, unified in #3563):
 * copy files and folders between the local disk and one remote session. It
 * backs the dual-pane transfer view, the sidebar's local → session paste
 * (`sessionFolderPaste.pasteFileLeg`), its session → local paste
 * (`useLocalFileSystem.pasteEntry`), the session browser's Upload / Download
 * buttons and OS-drop upload (`useSessionFileSystem`) and the drag-out staging
 * downloads (`useFileDragOut`, #3913).
 *
 * Each file leg goes through the existing transfer machinery:
 *
 * - a **queue-capable** session (SFTP / FTP / Docker, or an agent-hosted session on
 *   an agent with ranged file slices, #3587) registers a tracked transfer with
 *   `session_upload` / `session_download` and seeds its Transfer Queue row, so
 *   the file shows progress and can be paused, cancelled and retried;
 * - a **byte-based** session (an older agent) falls back to a blocking copy the
 *   backend does itself (`session_upload_local_file` /
 *   `session_download_to_local_file`), so the webview never touches the local
 *   file (#3115).
 *
 * A folder is recreated at the destination (an existing one is merged into)
 * and its tree copied file by file. A symbolic link to a folder is never
 * followed (#7723): an upload recreates it on a session that can hold links,
 * and otherwise it is skipped and reported (see `folderWalkGuard`).
 *
 * Names are checked before they are written (#7293, #7728): a name that was
 * not valid UTF-8 on its system is skipped and reported in either direction,
 * and on a case-insensitive local destination a sibling that differs from an
 * earlier one only in case is skipped and reported instead of overwriting it.
 * Between this computer on Linux and an agent host, which both hold names as
 * bytes, such a name is copied by its bytes instead (#7853): its local path
 * travels as a raw address through the transfer queue, and its destination
 * is joined on the bytes of its name.
 */

import {
  localListDir,
  localMkdir,
  sessionCreateSymlink,
  sessionDownload,
  sessionDownloadToLocalFile,
  sessionKeepsRawNames,
  sessionListFiles,
  sessionMkdir,
  sessionSupportsTransferQueue,
  sessionUpload,
  sessionUploadLocalFile,
} from "@/services/api";
import { seedTransferQueueRow } from "@/hooks/transferFeedback";
import { holdTransferGroup, startGrouped } from "@/hooks/batchTransferToasts";
import { copyBatchWords, runTransferBatch, type TransferBatch } from "@/hooks/transferBatch";
import {
  linkToFolderPaste,
  localEndpoint,
  recordFolderPaste,
  sessionEndpoint,
} from "@/services/folderPasteRecord";
import { FolderWalkGuard, isLinkedFolder } from "@/services/folderWalkGuard";
import { RemoteNameGuard } from "@/services/remoteNameGuard";
import type { FileEntry } from "@/types/connection";
import type { TransferGroup } from "@/types/transfer";
import {
  newTransferGroup,
  planFolderCopy,
  SharedFolderListings,
  withPlannedTotals,
} from "@/services/transferGroup";
import { fileOpFailureKind } from "@/utils/fileOpError";
import { joinPath } from "@/utils/paths";
import { displayAddress, joinEntryName } from "@/utils/rawPath";
import { withLoggedFallback } from "@/utils/loggedFallback";

/** Which pane of the transfer view. */
export type PaneSide = "local" | "remote";

/** The remote session the transfer view is attached to. */
export interface PaneRemote {
  sessionId: string;
  /** Whether the session drives the transfer queue (SFTP / FTP / Docker). */
  queueCapable: boolean;
  /**
   * Whether the session holds names as bytes (an agent host, #7853), so an
   * upload keeps a name that is not valid UTF-8. Absent: it does not.
   */
  rawNames?: boolean;
}

/** One copy request between the panes. */
export interface PaneCopyRequest {
  /** The pane the entries come from; they land in the other one. */
  from: PaneSide;
  entries: FileEntry[];
  /** The destination directory in the other pane. */
  destDir: string;
  remote: PaneRemote;
  /**
   * The name to write an entry under, by its path: the existing spelling of
   * an entry the user confirmed replacing on a case-insensitive destination
   * (#7728). Every other entry keeps its own name.
   */
  destNames?: Record<string, string>;
  /**
   * The user confirmed replacing what the destination already holds
   * (#7734). Without it every leg refuses to write over an existing file.
   */
  overwrite?: boolean;
  /**
   * The batch the entries belong to (#9134), when the caller runs a
   * selection through several requests (the transfer view asks its conflict
   * questions per entry) and finishes the batch itself. Without one the
   * request is its own batch.
   */
  batch?: TransferBatch;
}

/**
 * Start a queued upload of a local file to a session, seeding its Transfer Queue
 * row. `onRegistered` also sees the transfer id (a folder paste links it to its
 * manifest, #3643). Resolves with the bytes transferred once it completes.
 */
function startQueuedUpload(
  sessionId: string,
  localPath: string,
  remotePath: string,
  overwrite: boolean,
  onRegistered?: (transferId: string) => void,
  group?: TransferGroup
): Promise<number> {
  return startGrouped(sessionId, "upload", group, (registerInGroup) =>
    sessionUpload(sessionId, localPath, remotePath, overwrite, (transferId) => {
      registerInGroup(transferId);
      seedTransferQueueRow({ transferId, sessionId, direction: "upload", remotePath, group });
      onRegistered?.(transferId);
    })
  );
}

/**
 * Start a queued download of a session file to the local disk, seeding its
 * Transfer Queue row. `onRegistered` also sees the transfer id. Resolves with
 * the bytes transferred once it completes.
 *
 * The row records `localPath` so the finished download can be shown in the OS
 * file manager (#5834). A caller whose destination is not a place the user chose
 * (the drag-out staging copy) passes `showDestination: false`.
 *
 * `overwrite` is `true` only once the user confirmed replacing an existing
 * file (#7734); otherwise the download refuses to write over one.
 *
 * `group` is the folder copy the file is one of (#9133).
 */
export function startQueuedDownload(
  sessionId: string,
  remotePath: string,
  localPath: string,
  overwrite: boolean,
  onRegistered?: (transferId: string) => void,
  showDestination = true,
  group?: TransferGroup
): Promise<number> {
  return startGrouped(sessionId, "download", group, (registerInGroup) =>
    sessionDownload(sessionId, remotePath, localPath, overwrite, (transferId) => {
      registerInGroup(transferId);
      seedTransferQueueRow({
        transferId,
        sessionId,
        direction: "download",
        remotePath,
        ...(showDestination ? { localPath } : {}),
        group,
      });
      onRegistered?.(transferId);
    })
  );
}

/**
 * Copy one local file to a session: a queued upload on a queue-capable
 * session, a backend-side byte copy otherwise. Resolves to whether the leg is tracked
 * by the transfer queue (whose event path then owns the success toast).
 *
 * `overwrite` is `true` only once the user confirmed replacing an existing
 * file (#7734); otherwise an existing `remotePath` is refused ("already
 * exists") and left as it is. `group` is the folder copy the file is one
 * of (#9133).
 */
export async function uploadLocalFile(
  remote: PaneRemote,
  localPath: string,
  remotePath: string,
  overwrite: boolean,
  onRegistered?: (transferId: string) => void,
  group?: TransferGroup
): Promise<boolean> {
  // A local path that is not valid UTF-8 travels as its raw address, through
  // the queue too (#7853).
  if (remote.queueCapable) {
    await startQueuedUpload(
      remote.sessionId,
      localPath,
      remotePath,
      overwrite,
      onRegistered,
      group
    );
    return true;
  }
  await sessionUploadLocalFile(remote.sessionId, localPath, remotePath, overwrite);
  return false;
}

/**
 * Copy one session file to the local disk: a queued download on a
 * queue-capable session, a backend-side byte copy otherwise. Resolves to whether the
 * leg is tracked by the transfer queue. `overwrite` as for
 * {@link uploadLocalFile}, for `localPath` (#7734); so is `group`.
 */
export async function downloadToLocal(
  remote: PaneRemote,
  remotePath: string,
  localPath: string,
  overwrite: boolean,
  onRegistered?: (transferId: string) => void,
  group?: TransferGroup
): Promise<boolean> {
  const { sessionId, queueCapable } = remote;
  // As for an upload: a local raw address is queued too (#7853).
  if (queueCapable) {
    await startQueuedDownload(
      sessionId,
      remotePath,
      localPath,
      overwrite,
      onRegistered,
      true,
      group
    );
    return true;
  }
  await sessionDownloadToLocalFile(sessionId, remotePath, localPath, overwrite);
  return false;
}

/**
 * Describe a session as a transfer endpoint. A failed capability probe keeps
 * the safe byte-based fallback.
 */
export async function probePaneRemote(sessionId: string): Promise<PaneRemote> {
  const [queueCapable, rawNames] = await Promise.all([
    withLoggedFallback(
      sessionSupportsTransferQueue(sessionId),
      false,
      "pane_transfer",
      `probe transfer-queue support of session ${sessionId}`,
      "debug"
    ),
    probeKeepsRawNames(sessionId),
  ]);
  return { sessionId, queueCapable, rawNames };
}

/**
 * Whether a session holds names as bytes (#7853); a failed probe means it
 * does not, so such a name is skipped and reported rather than written.
 */
export function probeKeepsRawNames(sessionId: string): Promise<boolean> {
  return withLoggedFallback(
    Promise.resolve(sessionId).then((id) => sessionKeepsRawNames(id)),
    false,
    "pane_transfer",
    `probe raw-name support of session ${sessionId}`,
    "debug"
  );
}

/**
 * Options of a copy between the panes.
 */
interface PaneCopyOptions {
  /**
   * Continue an interrupted folder paste (#3912): skip every file the
   * destination already holds with the same size, so only the missing (or
   * partly written) files are copied again.
   */
  continueExisting?: boolean;
  /**
   * Sees the id of every tracked file transfer, so a recorded folder paste can
   * link it to its manifest (#3643).
   */
  onRegistered?: (transferId: string) => void;
  /**
   * Checks every listed name before it is joined onto a destination folder
   * (#7293, #7728). A copy that passes none gets its own, reported when the
   * copy ends; a caller passes one to report itself (a move keeps its source
   * when any entry was skipped).
   */
  nameGuard?: RemoteNameGuard;
  /**
   * The name a single entry is written under (#7728): the existing spelling
   * the user confirmed replacing. The entry's own name otherwise.
   */
  destName?: string;
  /**
   * The user confirmed replacing what the destination already holds (#7734):
   * an existing file is written over. Without it every file refuses to
   * replace one. A continued paste (`continueExisting`) rewrites the files
   * it left partly copied.
   */
  overwrite?: boolean;
  /**
   * Bounds the folder walk and collects the linked folders it skipped
   * (#7723). A copy that passes none gets its own, reported when the copy
   * ends; a caller passes one to report itself (a move keeps its source when
   * a link was skipped).
   */
  walk?: FolderWalkGuard;
  /**
   * The folder copy every file transfer belongs to (#9133). A folder copy
   * that passes none starts its own, named after its destination.
   */
  group?: TransferGroup;
  /**
   * The folder copy's group as it stands now (#9215): it gains the copy's
   * planned totals once the planning walk finishes, so every file started
   * after that carries them. Set by {@link copyPaneFolder}; wins over
   * {@link group}.
   */
  plannedGroup?: { current: TransferGroup };
  /**
   * The listings the copy shares with its planning walk (#9215), so each
   * folder is listed once. Set by {@link copyPaneFolder}.
   */
  listings?: SharedFolderListings;
}

/** {@link PaneCopyOptions} once the copy's guards are in place. */
type GuardedCopyOptions = PaneCopyOptions & { nameGuard: RemoteNameGuard; walk: FolderWalkGuard };

/**
 * The name guard of a copy from `from` (#7293, #7728): an upload keeps a
 * name that is not valid UTF-8 when the session holds names as bytes (#7853).
 */
function nameGuardFor(from: PaneSide, remote: PaneRemote): RemoteNameGuard {
  return from === "remote"
    ? RemoteNameGuard.forLocalDestination()
    : RemoteNameGuard.forLocalSource(!!remote.rawNames);
}

/**
 * Run a folder copy from `from` with its guards: a name guard (#7293,
 * #7728) and a walk guard (#7723). A guard `options` does not carry is made
 * for the copy, and what it skipped is reported when it ends.
 */
async function withCopyGuards<T>(
  from: PaneSide,
  remote: PaneRemote,
  options: PaneCopyOptions,
  run: (options: GuardedCopyOptions) => Promise<T>
): Promise<T> {
  const ownNameGuard = options.nameGuard ? null : nameGuardFor(from, remote);
  const ownWalk = options.walk ? null : new FolderWalkGuard();
  const nameGuard = options.nameGuard ?? ownNameGuard ?? nameGuardFor(from, remote);
  const walk = options.walk ?? ownWalk ?? new FolderWalkGuard();
  try {
    return await run({ ...options, nameGuard, walk });
  } finally {
    ownNameGuard?.report();
    ownWalk?.report();
  }
}

/** Copy one file; resolves to whether the leg is tracked by the transfer queue. */
function copyFile(
  from: PaneSide,
  src: string,
  dest: string,
  remote: PaneRemote,
  options: PaneCopyOptions
): Promise<boolean> {
  // A continued paste rewrites the files it left partly copied (#7734).
  const overwrite = !!(options.overwrite || options.continueExisting);
  const group = options.plannedGroup?.current ?? options.group;
  return from === "local"
    ? uploadLocalFile(remote, src, dest, overwrite, options.onRegistered, group)
    : downloadToLocal(remote, src, dest, overwrite, options.onRegistered, group);
}

/**
 * List `dir` on one side of the transfer. `onPage` is told the size of each
 * part of a paged session listing as it arrives (#7807).
 */
function listSide(
  side: PaneSide,
  dir: string,
  remote: PaneRemote,
  onPage?: (entries: number) => void
): Promise<FileEntry[]> {
  return side === "remote" ? sessionListFiles(remote.sessionId, dir, onPage) : localListDir(dir);
}

/**
 * Create `dest` on the destination side. A failure is ignored when the folder
 * turns out to exist already (the copy then merges into it).
 */
async function ensureDir(to: PaneSide, dest: string, remote: PaneRemote): Promise<void> {
  try {
    await (to === "remote" ? sessionMkdir(remote.sessionId, dest) : localMkdir(dest));
  } catch (err) {
    await listSide(to, dest, remote).catch(() => {
      throw err;
    });
  }
}

/**
 * The destination folder's existing entries when continuing a paste, creating
 * the folder when it is missing. A fresh copy always creates (or merges into)
 * the folder and treats it as empty.
 */
async function prepareDestFolder(
  to: PaneSide,
  dest: string,
  remote: PaneRemote,
  continueExisting: boolean
): Promise<FileEntry[]> {
  if (continueExisting) {
    try {
      return await listSide(to, dest, remote);
    } catch (err) {
      // A folder too large to list exists, but its entries cannot be
      // compared: fail with that cause instead of a misleading mkdir error
      // (#7724).
      if (fileOpFailureKind(err) === "too_large") throw err;
      // Control-flow probe: a failed list means "not there yet", so create it
      // below and treat it as empty. Any other cause (permissions, a dropped
      // session) makes the mkdir below fail, and that error is surfaced.
    }
  }
  await ensureDir(to, dest, remote);
  return [];
}

/** Whether the destination already holds a complete copy of `child`. */
function alreadyCopied(child: FileEntry, existing: FileEntry[]): boolean {
  return existing.some((e) => e.name === child.name && !e.isDirectory && e.size === child.size);
}

/**
 * Recreate the linked folder `link` at `dest` (#7723). Only an upload does:
 * the session then holds the same link, as a server-side SFTP copy leaves it.
 * A download never writes a link the remote side chose onto this computer.
 * Resolves to whether the link is in place; a session that cannot hold links
 * (FTP, Docker) refuses, and the link is then skipped.
 */
async function recreateLink(
  from: PaneSide,
  link: FileEntry,
  dest: string,
  remote: PaneRemote,
  existing: FileEntry[]
): Promise<boolean> {
  if (from !== "local" || !link.symlinkTarget) return false;
  if (existing.some((e) => e.name === link.name)) return true;
  return withLoggedFallback(
    sessionCreateSymlink(remote.sessionId, link.symlinkTarget, dest).then(() => true),
    false,
    "pane_transfer",
    `recreate the link ${link.path} at ${dest}`,
    "debug"
  );
}

/**
 * Copy the folder `srcDir` to `destPath` on the other side, recursively and
 * file by file. Resolves to whether any leg is tracked by the transfer queue.
 * A remote entry whose name is not one safe path component is skipped and
 * reported, never written (#7293), as is a name that was not valid UTF-8 and
 * a sibling that would land on an earlier one (#7728). A symbolic link to a
 * folder is never followed, and the walk is bounded in depth and size (#7723).
 */
export async function copyPaneFolder(
  from: PaneSide,
  srcDir: string,
  destPath: string,
  remote: PaneRemote,
  options: PaneCopyOptions = {}
): Promise<boolean> {
  // One folder copy, one group (#9133): the panel shows it as one row, and
  // it reports once, when the copy is done (#9403).
  const group = options.group ?? newTransferGroup(destPath);
  const releaseGroup = options.group ? () => undefined : holdTransferGroup(group);
  const plannedGroup = { current: group };
  let listings: SharedFolderListings | undefined;
  let ended = false;
  // Plan the walk beside the copy (#9215), never before it: the files started
  // once the plan is known carry its totals, and the folder row reads them
  // from there. The two share their listings, so each folder is listed once.
  // A continued paste skips what already landed, so it keeps counting the
  // files it starts, as does a copy whose plan fails.
  if (!options.group && !options.continueExisting) {
    const shared = new SharedFolderListings((dir, onPage) => listSide(from, dir, remote, onPage));
    listings = shared;
    void planFolderCopy(
      srcDir,
      (dir, onPage) => shared.forPlan(dir, onPage),
      () => ended
    ).then((plan) => {
      if (plan && !ended) plannedGroup.current = withPlannedTotals(group, plan);
    });
  }
  try {
    return await withCopyGuards(
      from,
      remote,
      { ...options, group, plannedGroup, ...(listings && { listings }) },
      (guarded) => copyFolderTree(from, srcDir, destPath, remote, guarded, 0)
    );
  } finally {
    ended = true;
    releaseGroup();
  }
}

/** {@link copyPaneFolder} below its name guard. */
async function copyFolderTree(
  from: PaneSide,
  srcDir: string,
  destPath: string,
  remote: PaneRemote,
  options: GuardedCopyOptions,
  depth: number
): Promise<boolean> {
  options.walk.enter(srcDir, depth);
  const to: PaneSide = from === "local" ? "remote" : "local";
  const existing = await prepareDestFolder(to, destPath, remote, !!options.continueExisting);
  const children = await options.walk.list((onPage) =>
    options.listings
      ? options.listings.forCopy(srcDir, onPage)
      : listSide(from, srcDir, remote, onPage)
  );
  let tracked = false;
  // The names this folder's copy has written, as the destination compares them.
  const siblings = new Set<string>();
  for (const child of children) {
    if (!options.nameGuard.accept(child, siblings)) continue;
    // A name that is not valid UTF-8 lands under its own bytes (#7853).
    const childDest = joinEntryName(destPath, child, joinPath);
    if (isLinkedFolder(child)) {
      if (!(await recreateLink(from, child, childDest, remote, existing))) {
        options.walk.skipLink(child);
      }
    } else if (child.isDirectory) {
      tracked =
        (await copyFolderTree(from, child.path, childDest, remote, options, depth + 1)) || tracked;
    } else if (!(options.continueExisting && alreadyCopied(child, existing))) {
      tracked = (await copyFile(from, child.path, childDest, remote, options)) || tracked;
    }
  }
  return tracked;
}

/**
 * Copy one entry into `destDir` of the other side (recursively for a folder),
 * with no feedback of its own. Resolves to whether any leg is tracked by the
 * transfer queue. A remote entry whose own name is not one safe path component
 * fails the copy (#7293), as does an entry whose name was not valid UTF-8 on
 * its system (#7728).
 */
export async function copyPaneEntry(
  from: PaneSide,
  entry: FileEntry,
  destDir: string,
  remote: PaneRemote,
  options: PaneCopyOptions = {}
): Promise<boolean> {
  (options.nameGuard ?? nameGuardFor(from, remote)).require(entry);
  const dest = options.destName
    ? joinPath(destDir, options.destName)
    : joinEntryName(destDir, entry, joinPath);
  if (!entry.isDirectory) return copyFile(from, entry.path, dest, remote, options);
  return copyPaneFolder(from, entry.path, dest, remote, options);
}

/**
 * Copy the folder `entry` into `destDir` of the other side, recorded in the
 * folder-paste manifest while it runs, like a sidebar folder paste (#3630,
 * #9134): a copy cut short by a failure, a quit or a crash is reported at the
 * next launch by the shared interrupted-paste notice, whose Retry copies only
 * the files still missing. Resolves to whether any leg is tracked.
 */
function copyPaneFolderRecorded(
  from: PaneSide,
  entry: FileEntry,
  destDir: string,
  remote: PaneRemote,
  options: PaneCopyOptions
): Promise<boolean> {
  (options.nameGuard ?? nameGuardFor(from, remote)).require(entry);
  const dest = options.destName
    ? joinPath(destDir, options.destName)
    : joinEntryName(destDir, entry, joinPath);
  const [source, destination] =
    from === "local"
      ? [localEndpoint(entry.path), sessionEndpoint(remote.sessionId, dest)]
      : [sessionEndpoint(remote.sessionId, entry.path), localEndpoint(dest)];
  return recordFolderPaste("copy", source, destination, (pasteId) =>
    copyPaneFolder(from, entry.path, dest, remote, {
      ...options,
      onRegistered: (transferId) => linkToFolderPaste(pasteId, transferId),
    })
  );
}

/**
 * Copy `entries` from one pane into `destDir` of the other, with the
 * interruption handling every multi-item copy shares (`TransferBatch`,
 * #9134): each entry gets its own pending / success feedback, and a failure
 * stops the copy; the toast then names what failed and what was not tried,
 * offering Continue (skip it, copy the rest) and Stop. A folder is recorded
 * like a sidebar folder paste. In `request.batch` the entries only run; the
 * caller finishes that batch. Resolves to whether every entry was copied.
 */
export async function copyBetweenPanes(request: PaneCopyRequest): Promise<boolean> {
  const { from, entries, destDir, remote, destNames, overwrite, batch } = request;
  const items = entries.map((entry) => {
    const destName = destNames?.[entry.path];
    const options: PaneCopyOptions = {
      ...(destName && { destName }),
      ...(overwrite && { overwrite }),
    };
    return {
      name: entry.name,
      run: () =>
        entry.isDirectory
          ? copyPaneFolderRecorded(from, entry, destDir, remote, options)
          : copyPaneEntry(from, entry, destDir, remote, options),
    };
  });
  if (!batch) return runTransferBatch(items, copyBatchWords(displayAddress(destDir)));
  let all = true;
  for (const item of items) all = (await batch.run(item.name, item.run)) === "done" && all;
  return all;
}
