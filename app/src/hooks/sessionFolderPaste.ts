/**
 * The file-by-file paste engine behind a session file-browser paste
 * (`useSessionFileSystem.pasteEntry`), plus the persisted folder-paste
 * manifest that makes an interrupted folder paste visible after a restart
 * (#3630).
 *
 * A folder paste that crosses sessions (local → session, session → session,
 * session → local (#3912), or a byte-based backend) is copied one file at a
 * time from the frontend. Only
 * the file in flight has a persisted transfer record, so after an app restart
 * the files that had not started yet would silently never be copied. To make
 * that visible, such a paste records a manifest before its first file and
 * removes it once the whole folder landed ({@link pasteFolderRecorded}). A
 * manifest still recorded at the next launch is shown as a notice with a
 * Retry ({@link retryInterruptedFolderPaste}) that continues the paste: it
 * walks the folder again and skips every file the destination already holds
 * with the same size, so only the missing (or partly written) files are copied.
 *
 * Why a manifest rather than planning the folder backend-side and queueing
 * every file up front (as `local_copy_start` does for local folders): session
 * ids do not survive a restart, so pre-queued session rows could not resume by
 * themselves anyway, and the byte-based legs (older agents, mixed transports)
 * have no transfer queue at all. The manifest covers every variant the same
 * way and never reports a half-copied folder as complete.
 */
import {
  folderPasteBegin,
  folderPasteEnd,
  folderPasteLinkTransfer,
  localListDir,
  sessionCheckPaste,
  sessionCopy,
  sessionCopyRemote,
  sessionDeleteFile,
  sessionHasExecCapability,
  sessionListFiles,
  sessionMkdir,
  sessionReadFile,
  sessionRenameFile,
  sessionSupportsRemoteCopy,
  sessionSupportsTransferQueue,
  sessionWriteFile,
  type FolderPasteEndpoint,
  type FolderPasteOperation,
  type InterruptedFolderPaste,
} from "@/services/api";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import type { FileEntry } from "@/types/connection";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import {
  copyPaneFolder,
  probeKeepsRawNames,
  probePaneRemote,
  uploadLocalFile,
  type PaneRemote,
} from "@/services/paneTransfer";
import { FolderWalkGuard, isLinkedFolder } from "@/services/folderWalkGuard";
import { RemoteNameGuard } from "@/services/remoteNameGuard";
import { seedTransferQueueRow } from "./transferFeedback";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { joinRemotePath } from "@/utils/paths";
import { displayAddress, joinEntryName } from "@/utils/rawPath";

/**
 * Link a file transfer to the recorded folder paste it belongs to (#3643), so
 * the file in flight at a quit is reported with its folder's notice instead of
 * as its own paused row. Best-effort, like the manifest itself.
 */
function linkToFolderPaste(pasteId: string | undefined, transferId: string): void {
  if (!pasteId) return;
  folderPasteLinkTransfer(pasteId, transferId).catch((err) =>
    frontendLog("folder_paste", `Could not link transfer to folder paste: ${errorMessage(err)}`)
  );
}

/**
 * Stream a file between two sessions (SFTP or Docker at either end) as ONE
 * tracked transfer, seeding a single queue row keyed on the destination
 * (#3586). `overwrite`: the user confirmed replacing the file there (#7743).
 */
function startSessionRemoteCopy(
  srcSession: string,
  srcPath: string,
  dstSession: string,
  dstPath: string,
  overwrite: boolean,
  pasteId?: string
): Promise<number> {
  return sessionCopyRemote(srcSession, srcPath, dstSession, dstPath, overwrite, (transferId) => {
    seedTransferQueueRow({
      transferId,
      sessionId: dstSession,
      direction: "upload",
      remotePath: dstPath,
    });
    linkToFolderPaste(pasteId, transferId);
  });
}

/** Everything a paste needs to know about its two endpoints. */
export interface PasteTransport {
  operation: FolderPasteOperation;
  /** Local disk (`srcSession` is `null`) or a session. */
  sourceMode: "local" | "session";
  srcSession: string | null;
  destSession: string;
  /** The source session can stream a remote copy (SFTP or Docker, #3586). */
  srcRemoteCopy: boolean;
  /** The destination session can stream a remote copy (SFTP or Docker). */
  destRemoteCopy: boolean;
  /** The destination session is SFTP-backed (server-side folder copy). */
  destSftp: boolean;
  /** The destination session drives the rich transfer queue (SFTP/FTP/Docker). */
  destQueueCapable: boolean;
  /**
   * The destination session holds names as bytes (an agent host or an SFTP
   * server, #7853, #7825), so a name that is not valid UTF-8 is copied by
   * its bytes: uploaded from this computer, or copied from another session
   * whose listing carried them (#7946). Absent: such a name is skipped and
   * reported, except within one session.
   */
  destRawNames?: boolean;
  /**
   * Continue an interrupted folder paste (#3630): skip every file the
   * destination already holds with the same size, and never take the
   * single-operation shortcuts (a rename / server-side copy would act on a
   * partly copied destination).
   */
  continueExisting?: boolean;
  /**
   * The user confirmed replacing what the destination already holds
   * (#7734, #7743). Without it an upload or a session-to-session copy
   * refuses to write over an existing file.
   */
  overwrite?: boolean;
  /**
   * The manifest id of the recorded folder paste this copy runs for (#3643).
   * Each tracked file transfer is linked to it, so the file in flight at a
   * quit comes back with the folder's notice, not as an orphan paused row.
   */
  pasteId?: string;
}

/**
 * Copy ONE file entry from `srcPath` → `destPath`. Resolves to whether the leg
 * drove the dedicated (event-emitting) transfer channel — `true` lets the
 * caller defer the success toast to the event path, `false` marks a byte-based
 * round-trip that owns its own toast (#2906). `deleteSourceOnCut` is `false`
 * during a directory recursion (the whole source subtree is removed once,
 * after it has copied) and `true` for a top-level single-file cut.
 */
export async function pasteFileLeg(
  t: PasteTransport,
  srcPath: string,
  destPath: string,
  deleteSourceOnCut: boolean
): Promise<boolean> {
  if (t.sourceMode === "session") {
    const src = t.srcSession ?? t.destSession;
    if (t.operation === "cut" && src === t.destSession) {
      // Same-session move: a metadata rename with no transfer-progress event.
      await sessionRenameFile(t.destSession, srcPath, destPath);
      return false;
    }
    // A top-level paste from another session that shares this one's files
    // (one agent host, one server): a file pasted onto itself is refused
    // before anything is written, so a cut never deletes its only copy (#5355).
    if (deleteSourceOnCut && src !== t.destSession) await checkSessionPaste(t, srcPath, destPath);
    // Only a confirmed Replace writes over a file; a continued paste rewrites
    // the files it left partly copied (#7743).
    const overwrite = !!(t.overwrite || t.continueExisting);
    // Cross-session or copy. When BOTH endpoints can stream (SFTP or Docker),
    // copy directly source→destination through the desktop as ONE tracked
    // transfer — no local temp file, no whole-file round trip
    // (#3586). An FTP or agent endpoint has no streaming reader/writer for a
    // remote copy, so it keeps the read/write fallback below.
    let tracked: boolean;
    if (t.srcRemoteCopy && t.destRemoteCopy) {
      await startSessionRemoteCopy(src, srcPath, t.destSession, destPath, overwrite, t.pasteId);
      tracked = true;
    } else {
      // Byte-based fallback: blocking read/write round-trip, which registers no
      // tracked transfer.
      const data = await sessionReadFile(src, srcPath);
      await sessionWriteFile(t.destSession, destPath, data, overwrite);
      tracked = false;
    }
    if (t.operation === "cut" && deleteSourceOnCut) {
      await sessionDeleteFile(src, srcPath);
    }
    return tracked;
  }
  // local→session: the same per-leg upload as the dual-pane transfer view
  // (#3563) — a queued transfer on a queue-capable (SFTP/FTP/Docker/agent with
  // ranged slices) session, a blocking byte round-trip otherwise.
  // A continued paste rewrites the files it left partly copied (#7734).
  return uploadLocalFile(
    { sessionId: t.destSession, queueCapable: t.destQueueCapable, rawNames: t.destRawNames },
    srcPath,
    destPath,
    !!(t.overwrite || t.continueExisting),
    (transferId) => linkToFolderPaste(t.pasteId, transferId)
  );
}

/**
 * Whether a folder paste completes in ONE backend operation (a same-session
 * rename, or a same-session server-side copy on SFTP) rather than file by file.
 */
function isSingleOperationFolderPaste(t: PasteTransport): boolean {
  if (t.continueExisting) return false;
  return isSameSession(t) && (t.operation === "cut" || t.destSftp);
}

/**
 * The destination's existing entries when continuing a paste, creating the
 * folder when it is missing. A fresh paste always creates the folder.
 */
async function prepareDestFolder(t: PasteTransport, destPath: string): Promise<FileEntry[]> {
  if (t.continueExisting) {
    try {
      return await sessionListFiles(t.destSession, destPath);
    } catch {
      // Control-flow probe: a failed list means "not there yet", so create it
      // below and treat it as empty. Any other cause (permissions, a dropped
      // session) makes the mkdir below fail, and that error is surfaced.
    }
  }
  await sessionMkdir(t.destSession, destPath);
  return [];
}

/** Whether the destination already holds a complete copy of `child`. */
function alreadyCopied(child: FileEntry, existing: FileEntry[]): boolean {
  return existing.some((e) => e.name === child.name && !e.isDirectory && e.size === child.size);
}

/** One entry of a source folder, with its own entries when it is a folder. */
interface SourceNode {
  entry: FileEntry;
  children: SourceNode[];
}

/**
 * Ask the backend whether a session→session paste is the source onto itself
 * or a folder into its own subtree (#5330). A paste from another session is
 * checked too (#5355): two sessions on one agent host, one server or one
 * container share their files, and the backend refuses only those.
 */
async function checkSessionPaste(t: PasteTransport, src: string, dest: string): Promise<void> {
  if (t.sourceMode !== "session") return;
  const srcSession = t.srcSession ?? t.destSession;
  if (srcSession === t.destSession) {
    await sessionCheckPaste(t.destSession, src, dest);
  } else {
    await sessionCheckPaste(t.destSession, src, dest, srcSession);
  }
}

/** Whether both ends of a paste are the same session. */
function isSameSession(t: PasteTransport): boolean {
  return t.sourceMode === "session" && (t.srcSession ?? t.destSession) === t.destSession;
}

/** Whether a copy skipped any entry, so a move must keep its source. */
function skippedAny(nameGuard: RemoteNameGuard, walk: FolderWalkGuard): boolean {
  return nameGuard.rejected.length > 0 || walk.skippedLinks.length > 0;
}

/**
 * List the whole source folder before anything is created (#5330). A folder
 * pasted into its own subtree through a path the backend cannot resolve (a
 * symlink alias on FTP or an agent) would otherwise list its own new copy and
 * copy it again, without end.
 */
async function snapshotSource(
  t: PasteTransport,
  dir: string,
  guards: { nameGuard: RemoteNameGuard; walk: FolderWalkGuard },
  depth = 0
): Promise<SourceNode[]> {
  guards.walk.enter(dir, depth);
  const entries = await guards.walk.list((onPage) =>
    t.sourceMode === "local"
      ? localListDir(dir)
      : sessionListFiles(t.srcSession ?? t.destSession, dir, onPage)
  );
  const nodes: SourceNode[] = [];
  for (const entry of entries) {
    // A session's names are remote: one that is not a safe path component is
    // skipped (and reported) rather than joined onto the destination (#7293).
    // A local name that is not valid UTF-8 is too, unless the destination
    // holds names as bytes (#7853).
    if (!guards.nameGuard.accept(entry)) continue;
    // A link to a folder is never followed (#7723): it is skipped and reported.
    if (isLinkedFolder(entry)) {
      guards.walk.skipLink(entry);
      continue;
    }
    nodes.push({
      entry,
      children: entry.isDirectory ? await snapshotSource(t, entry.path, guards, depth + 1) : [],
    });
  }
  return nodes;
}

/**
 * Recreate the folder `srcDir` (listed in `nodes`) at `destPath`, copying each
 * file and recursing into subfolders. Resolves to whether any leg drove the
 * dedicated (event-emitting) channel.
 */
async function copySnapshot(
  t: PasteTransport,
  srcDir: string,
  nodes: SourceNode[],
  destPath: string,
  sourceKept: boolean
): Promise<boolean> {
  const existing = await prepareDestFolder(t, destPath);
  let tracked = false;
  for (const { entry: child, children } of nodes) {
    // Below a folder whose path is not valid UTF-8, or for such a name, the
    // destination is built on the bytes (#7842, #7865).
    const childDest = joinEntryName(destPath, child, joinRemotePath);
    if (child.isDirectory) {
      tracked = (await copySnapshot(t, child.path, children, childDest, sourceKept)) || tracked;
    } else if (!(t.continueExisting && alreadyCopied(child, existing))) {
      tracked = (await pasteFileLeg(t, child.path, childDest, false)) || tracked;
    }
  }
  // Cross-session / byte-based cut: remove the copied source subtree once the
  // whole tree has landed (a local source is never mutated by a paste). A
  // source with skipped entries is kept whole (#7293).
  if (t.operation === "cut" && t.sourceMode === "session" && !sourceKept) {
    await sessionDeleteFile(t.srcSession ?? t.destSession, srcDir);
  }
  return tracked;
}

/**
 * Recursively copy a DIRECTORY from `srcDir` → `destPath` so a pasted folder
 * lands with ALL of its contents. Resolves to whether any leg
 * drove the dedicated (event-emitting) channel.
 *
 * A same-session paste copied file by file first asks the backend whether the
 * destination is the source or inside it (#5330), with both paths resolved
 * there, and refuses before anything is created. The source is then listed
 * whole before the first folder is made, so it is copied as it was.
 */
export async function pasteFolderTree(
  t: PasteTransport,
  srcDir: string,
  destPath: string
): Promise<boolean> {
  if (isSingleOperationFolderPaste(t)) {
    if (t.operation === "cut") {
      // Same-session move: rename the directory in one metadata op.
      await sessionRenameFile(t.destSession, srcDir, destPath);
    } else {
      // Same-session copy on an SFTP-backed session: one server-side recursive
      // copy (#3201) — no desktop round-trip, no per-file enumeration.
      await sessionCopy(t.destSession, srcDir, destPath);
    }
    return false;
  }
  // Cross-session, byte-based, or local→session: recreate the directory on the
  // destination, then copy each child — recursing into subdirectories.
  await checkSessionPaste(t, srcDir, destPath);
  const nameGuard =
    t.sourceMode === "local"
      ? RemoteNameGuard.forLocalSource(!!t.destRawNames)
      : RemoteNameGuard.forRemoteDestination(isSameSession(t) || !!t.destRawNames);
  const walk = new FolderWalkGuard();
  let sourceKept = false;
  try {
    const nodes = await snapshotSource(t, srcDir, { nameGuard, walk });
    sourceKept = t.operation === "cut" && skippedAny(nameGuard, walk);
    return await copySnapshot(t, srcDir, nodes, destPath, sourceKept);
  } finally {
    nameGuard.report(sourceKept);
    walk.report(sourceKept);
  }
}

/** Describe a session endpoint from the tab that owns it (for the manifest). */
function sessionEndpoint(sessionId: string, path: string): FolderPasteEndpoint {
  const tab = getAllTabsAcrossGroupTrees().find((t) => t.sessionId === sessionId);
  return {
    sessionId,
    connectionId: tab?.connectionId ?? null,
    label: tab?.title ?? null,
    path,
  };
}

/** The local disk as a manifest endpoint (no session). */
function localEndpoint(path: string): FolderPasteEndpoint {
  return { sessionId: null, connectionId: null, label: "Local", path };
}

/** The manifest endpoints of a paste of `srcDir` → `destPath`. */
function manifestEndpoints(
  t: PasteTransport,
  srcDir: string,
  destPath: string
): [FolderPasteEndpoint, FolderPasteEndpoint] {
  const source =
    t.sourceMode === "local"
      ? localEndpoint(srcDir)
      : sessionEndpoint(t.srcSession ?? t.destSession, srcDir);
  return [source, sessionEndpoint(t.destSession, destPath)];
}

/**
 * Run a file-by-file folder paste recorded as a folder-paste manifest (#3630).
 * The manifest is removed only once `paste` resolves, so a paste interrupted
 * by a quit, crash or failure is reported after the next launch rather than
 * silently left half-copied. Recording is best-effort: a persistence failure
 * never blocks the paste (`paste` then gets no manifest id).
 */
async function recordFolderPaste<T>(
  operation: FolderPasteOperation,
  source: FolderPasteEndpoint,
  destination: FolderPasteEndpoint,
  paste: (pasteId: string | undefined) => Promise<T>
): Promise<T> {
  let pasteId: string | undefined;
  try {
    pasteId = await folderPasteBegin(operation, source, destination);
  } catch (err) {
    frontendLog("folder_paste", `Could not record folder paste: ${errorMessage(err)}`);
  }
  const result = await paste(pasteId);
  if (pasteId) {
    try {
      await folderPasteEnd(pasteId);
    } catch (err) {
      frontendLog("folder_paste", `Could not clear folder paste: ${errorMessage(err)}`);
    }
  }
  return result;
}

/**
 * {@link pasteFolderTree}, recorded as a folder-paste manifest while it runs
 * when it is copied file by file (#3630), see {@link recordFolderPaste}.
 */
export async function pasteFolderRecorded(
  t: PasteTransport,
  srcDir: string,
  destPath: string
): Promise<boolean> {
  if (isSingleOperationFolderPaste(t)) return pasteFolderTree(t, srcDir, destPath);
  const [source, destination] = manifestEndpoints(t, srcDir, destPath);
  return recordFolderPaste(t.operation, source, destination, (pasteId) =>
    pasteFolderTree(pasteId ? { ...t, pasteId } : t, srcDir, destPath)
  );
}

/**
 * Paste the session folder `srcDir` to the local folder `destPath` (#3912)
 * through the shared pane-transfer engine, recorded in the same folder-paste
 * manifest as a paste into a session: each tracked download is linked to it
 * (#3643), and a move removes the remote source only once the whole folder
 * landed. `continueExisting` continues an interrupted paste, skipping the
 * files the local folder already holds with the same size. `overwrite`: the
 * user confirmed replacing what the local folder already holds (#7734).
 * Resolves to whether any leg is tracked by the transfer queue.
 */
export async function pasteRemoteFolderToLocal(
  operation: FolderPasteOperation,
  remote: PaneRemote,
  srcDir: string,
  destPath: string,
  continueExisting = false,
  overwrite = false
): Promise<boolean> {
  const source = sessionEndpoint(remote.sessionId, srcDir);
  return recordFolderPaste(operation, source, localEndpoint(destPath), async (pasteId) => {
    // Entries with unsafe names are skipped (#7293); a move then keeps its
    // source, so nothing that was not copied is deleted.
    const nameGuard = RemoteNameGuard.forLocalDestination();
    const walk = new FolderWalkGuard();
    let sourceKept = false;
    try {
      const tracked = await copyPaneFolder("remote", srcDir, destPath, remote, {
        continueExisting,
        overwrite,
        onRegistered: (transferId) => linkToFolderPaste(pasteId, transferId),
        nameGuard,
        walk,
      });
      sourceKept = operation === "cut" && skippedAny(nameGuard, walk);
      if (operation === "cut" && !sourceKept) await sessionDeleteFile(remote.sessionId, srcDir);
      return tracked;
    } finally {
      nameGuard.report(sourceKept);
      walk.report(sourceKept);
    }
  });
}

/**
 * Upload the local folder `srcDir` to the session folder `destPath` through
 * the shared pane-transfer engine (an OS-dropped folder, #3966), recorded in
 * the folder-paste manifest like a local → session paste (#3983). Each tracked
 * upload is linked to it (#3643), and the manifest ends only once the whole
 * folder landed. An interrupted upload continues through
 * {@link retryInterruptedFolderPaste} like any local → session paste.
 * `overwrite`: the user confirmed replacing what the session folder already
 * holds (#7734). Resolves to whether any leg is tracked by the transfer queue.
 */
export async function uploadLocalFolderToSession(
  remote: PaneRemote,
  srcDir: string,
  destPath: string,
  overwrite = false
): Promise<boolean> {
  const destination = sessionEndpoint(remote.sessionId, destPath);
  return recordFolderPaste("copy", localEndpoint(srcDir), destination, (pasteId) =>
    copyPaneFolder("local", srcDir, destPath, remote, {
      overwrite,
      onRegistered: (transferId) => linkToFolderPaste(pasteId, transferId),
    })
  );
}

/**
 * The live session an endpoint of an interrupted paste now runs on: the same
 * session when it is still open, otherwise the open tab of the same saved
 * connection (session ids do not survive a restart). `null` when neither is
 * open.
 */
export function resolveLiveSession(endpoint: FolderPasteEndpoint): string | null {
  const tabs = getAllTabsAcrossGroupTrees();
  if (endpoint.sessionId && tabs.some((t) => t.sessionId === endpoint.sessionId)) {
    return endpoint.sessionId;
  }
  if (!endpoint.connectionId) return null;
  return (
    tabs.find((t) => t.connectionId === endpoint.connectionId && t.sessionId)?.sessionId ?? null
  );
}

/** A short display name for an endpoint (its label, else its path). */
export function endpointLabel(endpoint: FolderPasteEndpoint): string {
  return endpoint.label ?? displayAddress(endpoint.path);
}

/** The last path segment of a folder path. */
export function folderName(path: string): string {
  // A raw folder (#7824) is named by its lossy text, as the listing shows it (#7867).
  const parts = displayAddress(path).replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** Raised when an endpoint of an interrupted paste has no open session. */
export class FolderPasteEndpointUnavailable extends Error {
  constructor(endpoint: FolderPasteEndpoint) {
    super(`Connect to ${endpointLabel(endpoint)} first, then retry.`);
    this.name = "FolderPasteEndpointUnavailable";
  }
}

async function probeSftp(sessionId: string): Promise<boolean> {
  return withLoggedFallback(
    sessionHasExecCapability(sessionId).then(() => true),
    false,
    "folder_paste",
    `probe SFTP exec capability of session ${sessionId}`,
    "debug"
  );
}

/**
 * Whether a session can be an end of a streamed remote copy (#3586); a failed
 * probe means it cannot.
 */
export async function probeRemoteCopy(sessionId: string): Promise<boolean> {
  return withLoggedFallback(
    sessionSupportsRemoteCopy(sessionId),
    false,
    "folder_paste",
    `probe remote-copy support of session ${sessionId}`,
    "debug"
  );
}

/**
 * Continue an interrupted session → local folder paste (#3912) on the live
 * session of its source. Rejects with {@link FolderPasteEndpointUnavailable}
 * when the source is not connected.
 */
async function retryRemoteToLocalPaste(paste: InterruptedFolderPaste): Promise<boolean> {
  const srcSession = resolveLiveSession(paste.source);
  if (!srcSession) throw new FolderPasteEndpointUnavailable(paste.source);
  const remote = await probePaneRemote(srcSession);
  return pasteRemoteFolderToLocal(
    paste.operation,
    remote,
    paste.source.path,
    paste.destination.path,
    true
  );
}

/**
 * Continue an interrupted folder paste (#3630). A paste into the local disk
 * (#3912) continues on its source's live session; otherwise resolve both endpoints to
 * their live sessions and paste the folder again in continue mode, copying
 * only the files the destination does not yet hold completely. Recorded like
 * any folder paste, so a second interruption is reported again. Rejects with
 * {@link FolderPasteEndpointUnavailable} when an endpoint is not connected.
 */
export async function retryInterruptedFolderPaste(paste: InterruptedFolderPaste): Promise<boolean> {
  if (!paste.destination.sessionId && !paste.destination.connectionId) {
    return retryRemoteToLocalPaste(paste);
  }
  const destSession = resolveLiveSession(paste.destination);
  if (!destSession) throw new FolderPasteEndpointUnavailable(paste.destination);
  const local = !paste.source.sessionId;
  const srcSession = local ? null : resolveLiveSession(paste.source);
  if (!local && !srcSession) throw new FolderPasteEndpointUnavailable(paste.source);
  const [destSftp, destRemoteCopy, srcRemoteCopy, destQueueCapable, destRawNames] =
    await Promise.all([
      probeSftp(destSession),
      probeRemoteCopy(destSession),
      srcSession ? probeRemoteCopy(srcSession) : Promise.resolve(false),
      withLoggedFallback(
        sessionSupportsTransferQueue(destSession),
        false,
        "folder_paste",
        `probe transfer-queue support of session ${destSession}`,
        "debug"
      ),
      srcSession === destSession ? Promise.resolve(false) : probeKeepsRawNames(destSession),
    ]);
  const t: PasteTransport = {
    operation: paste.operation,
    sourceMode: local ? "local" : "session",
    srcSession,
    destSession,
    srcRemoteCopy,
    destRemoteCopy,
    destSftp,
    destQueueCapable,
    destRawNames,
    continueExisting: true,
  };
  return pasteFolderRecorded(t, paste.source.path, paste.destination.path);
}
