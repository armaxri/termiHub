import { useCallback, useRef, useState } from "react";
import { toast } from "@/components/ui";
import { toastInputSlip } from "@/utils/inputSlip";
import { localListDir, sessionListFiles, sessionUploadReplacePreview } from "@/services/api";
import { currentFileBrowsersView } from "@/store/fileBrowsersBridge";
import type { FileClipboard } from "@/store/appStore";
import type { FileEntry } from "@/types/connection";
import type { TransferGroup } from "@/types/transfer";
import { frontendDurableInfo, frontendLog } from "@/utils/frontendLog";
import {
  describeEntries,
  caseVariantNames,
  compareKey,
  findNameConflicts,
  localNamesIgnoreCase,
  isAlreadyExistsError,
  keepBothName,
  planFileDrop,
  type FileTransferOperation,
  type PasteOptions,
} from "@/utils/fileDragMove";
import { clock, type TimerHandle } from "@/utils/clock";
import { errorMessage } from "@/utils/errorMessage";
import { parentDir } from "@/utils/paths";
import { displayAddress, entryNameKey } from "@/utils/rawPath";
import {
  countMergeReplacements,
  folderLister,
  type FolderLister,
  type FolderSource,
  type MergePair,
} from "./folderMergeCount";
import { FileWriteBatch } from "./fileWriteBatch";

/** A move/copy waiting on the user's overwrite confirmation. */
export interface PendingFileMoveConflict {
  entries: FileEntry[];
  destDir: string;
  operation: FileTransferOperation;
  /** Names already present in the destination, or `null` when it could not be listed. */
  conflicts: string[] | null;
  /**
   * `true` when this is a plain Paste of the user's copy/cut clipboard (#3458):
   * confirming runs the pane's normal paste (which clears a cut clipboard) rather
   * than a one-shot move/copy of `entries`.
   */
  fromClipboard?: boolean;
  /**
   * The existing spelling each entry replaces on a case-insensitive local
   * destination, by the entry's path (#7728); confirming writes it there.
   */
  destNames?: Record<string, string>;
  /**
   * The conflicts that are folders a copy merges into rather than replaces
   * (#9132): the dialog words those as a merge.
   */
  folders?: string[];
  /**
   * How many files inside the merged `folders` have a name the existing
   * folders already hold, and are replaced (#9154). `null` when it could not
   * be counted.
   */
  replacedInside?: number | null;
  /**
   * The conflicts a move cannot complete (#9154): it renames in one step,
   * which local, SFTP and FTP all refuse onto an existing folder.
   */
  blocked?: string[];
}

/**
 * What the conflict prompt shows of one copy of a file (#6621): its size in
 * bytes and its modified time (ISO 8601), each `null` when unknown.
 */
export interface FileConflictDetails {
  size: number | null;
  modified: string | null;
}

/**
 * The single-entry writes guarded by {@link FileMoveTransfer.requestWrite} (#5157);
 * "Copy" is the transfer view's copy between its panes (#8039); "Download" is
 * the file browser's download of one or more entries into a picked folder
 * (#8801); "Save a copy" is the editor's copy of its buffer onto the remote
 * host (#10303).
 */
export type FileWriteVerb = "Rename" | "Upload" | "Create" | "Copy" | "Download" | "Save a copy";

/**
 * A rename, upload or New File that would land `name` in `destDir`, routed
 * through the same exists-check and "{Verb} and Replace?" prompt as a move or
 * paste (#5157).
 */
export interface FileWriteRequest {
  verb: FileWriteVerb;
  /** The folder the entry is written into. */
  destDir: string;
  /** The entry name the write creates or replaces. */
  name: string;
  /** Whether the written entry is a folder (shapes the "Keep both" name). */
  isDirectory?: boolean;
  /** Offer "Keep Both" (write under a free name) next to Replace / Skip. */
  allowKeepBoth?: boolean;
  /**
   * `destDir` is on this computer whatever the pane shows (a download, #8801):
   * the exists-check lists the local folder, not the session's.
   */
  localDestination?: boolean;
  /**
   * The size and modified time of the entry being written (an upload's local
   * file), shown beside the existing entry's in the conflict prompt (#6621).
   */
  incoming?: FileConflictDetails | null;
  /**
   * The folder being written, so a merge into an existing folder can count
   * the files it replaces (#9154). Without it the count is unknown.
   */
  source?: FolderSource;
  /**
   * Perform the write as `name`. `overwrite` is `true` only once the user
   * confirmed replacing the existing entry; otherwise the transport should
   * refuse to clobber where it can (an atomic no-replace rename / exclusive
   * create), and a rejection that says the target already exists re-opens the
   * prompt instead of failing.
   */
  run: (name: string, overwrite: boolean, group?: TransferGroup) => Promise<void>;
  /**
   * `run` registers a backend-queued transfer (#9402): a batch starts it
   * beside its other files instead of awaiting it, and hands it the batch's
   * transfer `group`. Without it the batch runs the write in turn.
   */
  queued?: boolean;
  /** Called after a successful `run`, with the name actually written. */
  onDone?: (name: string) => void;
  /** Called when `run` rejects (other than the already-exists race above). */
  onError?: (err: unknown) => void;
}

/** A rename / upload / New File waiting on the user's overwrite decision. */
export interface PendingFileWriteConflict {
  kind: "write";
  verb: FileWriteVerb;
  destDir: string;
  name: string;
  /** `[name]` when the entry exists, or `null` when `destDir` could not be listed. */
  conflicts: string[] | null;
  /** The free name "Keep Both" writes to, or `null` when it is not offered. */
  keepBothName: string | null;
  /** The size and modified time of the entry already in `destDir` (#6621). */
  existing?: FileConflictDetails | null;
  /** The size and modified time of the entry being written (#6621). */
  incoming?: FileConflictDetails | null;
  /**
   * `true` when the write is a folder copied onto an existing folder, which
   * merges into it rather than replacing it (#9132).
   */
  mergesFolder?: boolean;
  /** Files the merge replaces inside the folder (#9154); `null` = unknown. */
  replacedInside?: number | null;
  /**
   * `true` when a rename meets an existing folder, which it cannot replace
   * or merge into (#9154).
   */
  blocked?: boolean;
  /**
   * `true` when replacing the existing file can only write it in place
   * (#9214): FTP, SFTP without `posix-rename`, a link or hard-link
   * destination. A stopped upload then leaves it incomplete, so the dialog
   * says so. Absent when the backend could not tell.
   */
  inPlace?: boolean;
  /**
   * Set when this prompt is one of a multi-file batch's per-file questions
   * (#6521): which conflict of how many it is. The dialog then shows the
   * position, a "Do the same for the rest" checkbox and "Cancel upload".
   */
  batch?: { index: number; total: number };
}

/**
 * A multi-file upload or drop whose destination holds some of its names, or
 * could not be listed (#6521): one question for the whole batch.
 */
export interface PendingFileBatchConflict {
  kind: "batch";
  verb: FileWriteVerb;
  destDir: string;
  /** How many entries the batch writes. */
  total: number;
  /** The batch names already in `destDir`, or `null` when it could not be listed. */
  conflicts: string[] | null;
  /** Whether "Keep both" can be offered for every entry. */
  allowKeepBoth: boolean;
  /**
   * The conflicts that are folders the batch merges into rather than
   * replaces (#9132).
   */
  folders?: string[];
  /** Files the merges replace inside `folders` (#9154); `null` = unknown. */
  replacedInside?: number | null;
  /**
   * `true` when replacing the clashing files can only write them in place
   * (#9741), as on {@link PendingFileWriteConflict.inPlace}: probed once
   * per batch, on its first clashing file, since the answer is the server's.
   */
  inPlace?: boolean;
}

/** Whatever the conflict dialog is currently asking about. */
export type PendingFileConflict =
  | PendingFileMoveConflict
  | PendingFileWriteConflict
  | PendingFileBatchConflict;

/**
 * The answer to a batch question (#6521): what to do with the existing names
 * — `perItem` asks file by file — or `cancel` to stop the batch. On a per-file
 * prompt, `applyToRest` repeats the choice for the remaining conflicts.
 */
export interface FileBatchAnswer {
  choice: "replace" | "keepBoth" | "skip" | "perItem" | "cancel";
  applyToRest?: boolean;
}

/**
 * The size and modified time of `name` in a destination listing, or `null`
 * when the listing is missing or does not hold it (#6621).
 */
function entryDetails(listing: FileEntry[] | null, name: string): FileConflictDetails | null {
  const entry = listing?.find((e) => e.name === name);
  if (!entry) return null;
  return { size: entry.isDirectory ? null : entry.size, modified: entry.modified || null };
}

/**
 * The writes that copy a folder's contents into an existing folder of the same
 * name instead of replacing it (#9132): every folder copy merges, and an
 * existing file of the same name inside is replaced.
 */
const FOLDER_MERGING_VERBS: ReadonlySet<FileWriteVerb> = new Set(["Upload", "Download", "Copy"]);

/**
 * Whether `request` copies a folder onto a folder already in `listing`
 * (#9132), so confirming merges rather than replaces.
 */
function mergesFolder(request: FileWriteRequest, listing: FileEntry[] | null): boolean {
  return (
    !!request.isDirectory &&
    FOLDER_MERGING_VERBS.has(request.verb) &&
    !!listing?.find((e) => e.name === request.name)?.isDirectory
  );
}

/**
 * The folder pairs the requests that merge (#9132) write, or `null` when one
 * of them does not name its source folder (the count is then unknown).
 */
function mergePairs(requests: FileWriteRequest[], listing: FileEntry[]): MergePair[] | null {
  const pairs: MergePair[] = [];
  for (const request of requests) {
    const dest = listing.find((e) => e.name === request.name);
    if (!request.source || !dest) return null;
    pairs.push({ source: request.source.path, dest: dest.path });
  }
  return pairs;
}

/**
 * How long the conflict question waits for the replace preview (#9214)
 * before it asks without it. The backend gives up after 5 s itself.
 */
export const REPLACE_PREVIEW_TIMEOUT_MS = 6000;

/**
 * Whether an upload over the existing `remotePath` of `sessionId` would write
 * it in place (#9214): bounded by {@link REPLACE_PREVIEW_TIMEOUT_MS}, and
 * `false` whenever the preview fails, times out or cannot tell.
 */
async function replacesInPlace(sessionId: string, remotePath: string): Promise<boolean> {
  let timer: TimerHandle | undefined;
  const timeout = new Promise<"unknown">((resolve) => {
    timer = clock.setTimeout(() => resolve("unknown"), REPLACE_PREVIEW_TIMEOUT_MS);
  });
  try {
    const preview = await Promise.race([
      sessionUploadReplacePreview(sessionId, remotePath),
      timeout,
    ]);
    return preview === "inPlace";
  } catch (err) {
    frontendLog("file_browser", `Could not preview replacing ${remotePath}: ${errorMessage(err)}`);
    return false;
  } finally {
    clock.clearTimeout(timer);
  }
}

/** Whether a rename meets a folder already in `listing` (#9154). */
function renameBlocked(request: FileWriteRequest, listing: FileEntry[] | null): boolean {
  return request.verb === "Rename" && !!listing?.find((e) => e.name === request.name)?.isDirectory;
}

/** Whether a pending conflict is a single-entry write (#5157) rather than a move/copy. */
export function isWriteConflict(
  pending: PendingFileConflict | null
): pending is PendingFileWriteConflict {
  return pending !== null && "kind" in pending && pending.kind === "write";
}

/** Whether a pending conflict is a multi-file batch question (#6521). */
export function isBatchConflict(
  pending: PendingFileConflict | null
): pending is PendingFileBatchConflict {
  return pending !== null && "kind" in pending && pending.kind === "batch";
}

/** Inputs for {@link useFileMoveTransfer}. */
export interface UseFileMoveTransferArgs {
  /** The browser's active pane. */
  mode: "local" | "session" | "none";
  /** The live session backing a `session` pane (ignored for `local`). */
  sessionId: string | null;
  /** The pane's paste action, reused so every transport path stays shared. */
  pasteEntry: (options?: PasteOptions) => Promise<void>;
}

/** What {@link useFileMoveTransfer} exposes to the file browser. */
export interface FileMoveTransfer {
  /** Validate, conflict-check, and run (or queue for confirmation) a move/copy. */
  requestTransfer: (
    entries: FileEntry[],
    destDir: string,
    operation: FileTransferOperation,
    destEntry?: FileEntry | null
  ) => Promise<void>;
  /**
   * Paste the user's copy/cut clipboard into `destDir` (the pane's current
   * folder) through the same guards, conflict prompt and feedback as a drag or
   * Move to… request. Never rejects.
   */
  requestPaste: (destDir: string) => Promise<void>;
  /**
   * Check `request.name` against `request.destDir` and run the write — at once
   * when nothing is in the way, or after the user chose Replace / Keep Both in
   * the conflict prompt (#5157). Resolves once the request is finished
   * (written, skipped or failed), so a caller can sequence several drops.
   * Never rejects.
   */
  requestWrite: (request: FileWriteRequest) => Promise<void>;
  /**
   * Write several entries into one folder — a multi-file upload or OS drop
   * (#6521). The folder is listed once; if any names exist (or it cannot be
   * listed) one question covers the whole batch: replace, keep both or skip
   * them all, choose per file, or cancel. Resolves once the batch is finished.
   * Never rejects.
   */
  requestWriteBatch: (requests: FileWriteRequest[]) => Promise<void>;
  /** Answer the pending batch question or one of its per-file prompts (#6521). */
  answerBatch: (answer: FileBatchAnswer) => void;
  /** The request awaiting overwrite confirmation, if any. */
  pendingConflict: PendingFileConflict | null;
  /** Proceed with the pending request, replacing the conflicting names. */
  confirmConflict: () => Promise<void>;
  /** Write the pending single-entry request under its free "Keep Both" name. */
  keepBothConflict: () => Promise<void>;
  /** Abandon (skip) the pending request. */
  cancelConflict: () => void;
}

/**
 * Move or copy file-browser entries into another folder of the same pane — the
 * engine behind drag-to-move and the "Move to… / Copy to…" dialog.
 *
 * The request is planned by {@link planFileDrop} (refusing a folder into its own
 * subtree or a read-only destination), then the destination is listed so a name
 * collision is confirmed before anything is replaced. Execution reuses the pane's
 * `pasteEntry` with a one-shot clipboard, so a same-filesystem move is a
 * server-side rename (no data copy), a same-session SFTP copy is a server-side
 * `session_copy`, and every other shape keeps the existing transfer-queue /
 * byte-based paths — without disturbing the user's copy/cut clipboard.
 */
export function useFileMoveTransfer({
  mode,
  sessionId,
  pasteEntry,
}: UseFileMoveTransferArgs): FileMoveTransfer {
  const [pendingConflict, setPendingConflict] = useState<PendingFileConflict | null>(null);
  // The pending write's request and the resolver of its `requestWrite` promise
  // (not render state: only the dialog's choice handlers read them).
  const pendingWriteRef = useRef<{ request: FileWriteRequest; resolve: () => void } | null>(null);
  // The resolver of the batch question currently shown (#6521), if any.
  const batchAnswerRef = useRef<((answer: FileBatchAnswer) => void) | null>(null);

  const execute = useCallback(
    async (
      entries: FileEntry[],
      destDir: string,
      operation: FileTransferOperation,
      destNames?: Record<string, string>,
      overwrite = false
    ) => {
      if (mode === "none" || entries.length === 0) return;
      const sourceMode = mode;
      const clipboard: FileClipboard = {
        entries,
        operation: operation === "move" ? "cut" : "copy",
        sourceMode,
        sourcePath: parentDir(entries[0].path),
        terminalSessionId: sourceMode === "session" ? sessionId : null,
      };
      const verb = operation === "move" ? "Move" : "Copy";
      const options: PasteOptions = {
        clipboard,
        destDir,
        verb,
        ...(destNames && { destNames }),
        ...(overwrite && { overwrite }),
      };
      // Durable (#4110): a drag that reaches the engine must leave a trace in
      // termihub.log, so a "nothing moved" failure tells drop-never-arrived apart
      // from transfer-ran.
      frontendDurableInfo(
        "file_browser",
        `${verb} ${entries.length} entr${entries.length === 1 ? "y" : "ies"} → ${destDir}`
      );
      // Both panes' paste own their loading → success/error feedback (the local
      // one as a summary toast, the session one per item on the transfer queue)
      // and never reject, so there is nothing to wrap here (#3458).
      await pasteEntry(options);
    },
    [mode, sessionId, pasteEntry]
  );

  const listDestination = useCallback(
    async (destDir: string, localDestination = false): Promise<FileEntry[] | null> => {
      try {
        return mode === "session" && sessionId && !localDestination
          ? await sessionListFiles(sessionId, destDir)
          : await localListDir(destDir);
      } catch (err) {
        frontendLog(
          "file_browser",
          `Could not list ${destDir} for conflicts: ${errorMessage(err)}`
        );
        return null;
      }
    },
    [mode, sessionId]
  );

  /** Whether names in the pane's folders compare without case (#7728). */
  const paneIgnoresCase = useCallback(() => mode === "local" && localNamesIgnoreCase(), [mode]);

  /**
   * The names of `entries` that `listing` already holds, and the existing
   * spelling each replaces. A local folder on macOS or Windows compares names
   * without case (#7728), so Readme.md replaces README.md there. When the
   * request `merges` (a copy, or a move between filesystems that copies
   * then deletes), `folders` lists the folders onto folders, which merge
   * rather than replace (#9132), and `pairs` their paths on both sides.
   * Otherwise it is a move by rename, which fails onto an existing folder:
   * `blocked` lists those (#9154).
   */
  const conflictsIn = useCallback(
    (entries: FileEntry[], listing: FileEntry[] | null, merges: boolean) => {
      if (listing === null) return { conflicts: null, pairs: [] };
      // A name that is not valid UTF-8 is keyed by its bytes (#7842).
      const names = listing.map(entryNameKey);
      const ignoreCase = paneIgnoresCase();
      const conflicts = findNameConflicts(entries, names, ignoreCase);
      const variants = ignoreCase ? caseVariantNames(entries, names) : {};
      const destNames = Object.keys(variants).length > 0 ? variants : undefined;
      const key = (e: FileEntry) => compareKey(entryNameKey(e), ignoreCase);
      const existingFolders = new Map(
        listing.filter((e) => e.isDirectory).map((e) => [key(e), e] as const)
      );
      const met = entries.flatMap((entry) => {
        const dest = existingFolders.get(key(entry));
        return dest ? [{ entry, dest }] : [];
      });
      if (!merges) {
        const blocked = met.map((m) => m.entry.name);
        return { conflicts, destNames, pairs: [], ...(blocked.length > 0 && { blocked }) };
      }
      const merged = met.filter((m) => m.entry.isDirectory);
      return {
        conflicts,
        destNames,
        ...(merged.length > 0 && { folders: merged.map((m) => m.entry.name) }),
        pairs: merged.map((m) => ({ source: m.entry.path, dest: m.dest.path })),
      };
    },
    [paneIgnoresCase]
  );

  /** The files merging `pairs` replaces (#9154), when there are any pairs. */
  const countInside = useCallback(
    async (pairs: MergePair[], listSource: FolderLister, listDest: FolderLister) =>
      pairs.length === 0
        ? {}
        : {
            replacedInside: await countMergeReplacements(
              pairs,
              listSource,
              listDest,
              paneIgnoresCase()
            ),
          },
    [paneIgnoresCase]
  );

  const requestTransfer = useCallback(
    async (
      entries: FileEntry[],
      destDir: string,
      operation: FileTransferOperation,
      destEntry?: FileEntry | null
    ) => {
      if (mode === "none" || (mode === "session" && !sessionId)) return;
      const plan = planFileDrop(entries, destDir, operation, destEntry);
      if (plan.kind === "refuse") {
        frontendDurableInfo(
          "file_browser",
          `${operation} into ${destDir} refused: ${plan.message}`
        );
        toastInputSlip(plan.message);
        return;
      }
      if (plan.kind === "noop") {
        frontendDurableInfo(
          "file_browser",
          `${operation} into ${destDir} skipped: every entry already lives there`
        );
        return;
      }
      const listing = await listDestination(destDir);
      const { pairs, ...found } = conflictsIn(plan.entries, listing, operation === "copy");
      const { conflicts } = found;
      if (conflicts === null || conflicts.length > 0) {
        frontendDurableInfo(
          "file_browser",
          `${operation} into ${destDir} awaits overwrite confirmation ` +
            `(conflicts: ${conflicts === null ? "destination not listable" : conflicts.join(", ")})`
        );
        // Never replace (or blindly write into an unverifiable destination)
        // without the user's say-so.
        // The entries come from this pane, so both sides list the same way.
        const inside = await countInside(pairs, listDestination, listDestination);
        setPendingConflict({ entries: plan.entries, destDir, operation, ...found, ...inside });
        return;
      }
      await execute(plan.entries, destDir, operation);
    },
    [mode, sessionId, listDestination, conflictsIn, countInside, execute]
  );

  const requestPaste = useCallback(
    async (destDir: string) => {
      const clipboard = currentFileBrowsersView().clipboard;
      if (mode === "none" || (mode === "session" && !sessionId)) return;
      if (!clipboard || clipboard.entries.length === 0) return;
      const operation: FileTransferOperation = clipboard.operation === "cut" ? "move" : "copy";
      // The into-self / same-folder guards only make sense when the clipboard
      // lives on the same filesystem as this pane.
      const sameFilesystem =
        clipboard.sourceMode === mode &&
        (mode === "local" || (clipboard.terminalSessionId ?? sessionId) === sessionId);
      let entries = clipboard.entries;
      if (sameFilesystem) {
        const plan = planFileDrop(entries, destDir, operation);
        if (plan.kind === "refuse") {
          toastInputSlip(plan.message);
          return;
        }
        if (plan.kind === "noop") {
          // Pasting into the folder the items came from would move them onto
          // themselves (or clobber the source on a copy): say so, do nothing.
          // toast-policy: explains-outcome — nothing moves, and this says why
          toast.info(
            `${describeEntries(entries)} ${entries.length === 1 ? "is" : "are"} already in ${displayAddress(destDir)}`
          );
          return;
        }
        entries = plan.entries;
      }
      const listing = await listDestination(destDir);
      // A move between filesystems copies then deletes, so it merges too.
      const merges = operation === "copy" || !sameFilesystem;
      const { pairs, ...found } = conflictsIn(entries, listing, merges);
      if (found.conflicts === null || found.conflicts.length > 0) {
        const source = folderLister(
          clipboard.sourceMode === "session" ? (clipboard.terminalSessionId ?? sessionId) : null
        );
        const inside = await countInside(pairs, source, listDestination);
        setPendingConflict({
          entries,
          destDir,
          operation,
          fromClipboard: true,
          ...found,
          ...inside,
        });
        return;
      }
      frontendLog(
        "file_browser",
        `Paste ${entries.length} entr${entries.length === 1 ? "y" : "ies"} → ${destDir}`
      );
      await pasteEntry({ destDir });
    },
    [mode, sessionId, pasteEntry, listDestination, conflictsIn, countInside]
  );

  /** Settle a pending write's `requestWrite` promise (the prompt is done with it). */
  const settlePendingWrite = useCallback(() => {
    const write = pendingWriteRef.current;
    pendingWriteRef.current = null;
    write?.resolve();
  }, []);

  /**
   * Run a write; a no-clobber refusal (the target appeared after the
   * exists-check, or the listing missed it — e.g. a case-insensitive
   * filesystem) re-opens the prompt instead of failing. Resolves to whether the
   * request is finished (`false` = now awaiting the prompt).
   */
  const attemptWrite = useCallback(
    async (request: FileWriteRequest, name: string, overwrite: boolean): Promise<boolean> => {
      try {
        await request.run(name, overwrite);
        request.onDone?.(name);
        return true;
      } catch (err) {
        if (!overwrite && isAlreadyExistsError(err)) {
          frontendDurableInfo(
            "file_browser",
            `${request.verb} of ${name} into ${request.destDir} refused: target already exists`
          );
          setPendingConflict({
            kind: "write",
            verb: request.verb,
            destDir: request.destDir,
            name,
            conflicts: [name],
            keepBothName: null,
            incoming: request.incoming ?? null,
          });
          return false;
        }
        request.onError?.(err);
        return true;
      }
    },
    []
  );

  /**
   * The files writing the merging `requests` into `listing`'s folder
   * replaces (#9154), listed where `like` writes.
   */
  const countWrites = useCallback(
    async (requests: FileWriteRequest[], listing: FileEntry[], like: FileWriteRequest) => {
      const pairs = mergePairs(requests, listing);
      if (pairs === null) return { replacedInside: null };
      const sources = new Set(requests.map((r) => r.source?.sessionId ?? null));
      // One lister per source; a batch's entries share one in practice.
      const listSource: FolderLister =
        sources.size === 1 ? folderLister([...sources][0]) : () => Promise.resolve(null);
      const listDest: FolderLister = (dir) => listDestination(dir, like.localDestination);
      const destLocal = like.localDestination || mode !== "session";
      return {
        replacedInside: await countMergeReplacements(
          pairs,
          listSource,
          listDest,
          destLocal && localNamesIgnoreCase()
        ),
      };
    },
    [listDestination, mode]
  );

  /** `mergesFolder` and the count of what the merge replaces, for one write. */
  const mergeDetails = useCallback(
    async (request: FileWriteRequest, listing: FileEntry[] | null) =>
      listing && mergesFolder(request, listing)
        ? { mergesFolder: true, ...(await countWrites([request], listing, request)) }
        : {},
    [countWrites]
  );

  /**
   * `inPlace` for an upload (or a transfer view's copy from this computer)
   * whose replace of the existing file in `listing` can only write it in
   * place (#9214); nothing when it can swap it safely, when the write is not
   * into the session, or when the preview cannot tell.
   */
  const replaceDetails = useCallback(
    async (request: FileWriteRequest, listing: FileEntry[] | null) => {
      // A transfer view's copy into the session is an upload too (#8039).
      if (request.verb !== "Upload" && request.verb !== "Copy") return {};
      if (request.localDestination) return {};
      if (mode !== "session" || !sessionId) return {};
      const existing = listing?.find((e) => e.name === request.name);
      if (!existing || existing.isDirectory || request.isDirectory) return {};
      return (await replacesInPlace(sessionId, existing.path)) ? { inPlace: true } : {};
    },
    [mode, sessionId]
  );

  /**
   * `inPlace` for a batch question (#9741): the replace preview of its first
   * clashing file (not folder), asked once, since a server either swaps files
   * safely or does not.
   */
  const batchReplaceDetails = useCallback(
    async (requests: FileWriteRequest[], listing: FileEntry[] | null) => {
      const clashing = requests.find((r) => {
        const existing = listing?.find((e) => e.name === r.name);
        return existing && !existing.isDirectory && !r.isDirectory;
      });
      return clashing ? replaceDetails(clashing, listing) : {};
    },
    [replaceDetails]
  );

  const requestWrite = useCallback(
    (request: FileWriteRequest): Promise<void> =>
      new Promise<void>((resolve) => {
        void (async () => {
          // A new request supersedes one still waiting on the prompt (skipped).
          if (pendingWriteRef.current) {
            setPendingConflict((p) => (isWriteConflict(p) ? null : p));
            settlePendingWrite();
          }
          const listing = await listDestination(request.destDir, request.localDestination);
          const names = listing?.map((e) => e.name) ?? null;
          const conflicts =
            names === null ? null : names.includes(request.name) ? [request.name] : [];
          if (conflicts !== null && conflicts.length === 0) {
            pendingWriteRef.current = { request, resolve };
            const finished = await attemptWrite(request, request.name, false);
            if (finished) settlePendingWrite();
            return;
          }
          frontendDurableInfo(
            "file_browser",
            `${request.verb} of ${request.name} into ${request.destDir} awaits overwrite ` +
              `confirmation (${conflicts === null ? "destination not listable" : "name exists"})`
          );
          const [merge, replace] = await Promise.all([
            mergeDetails(request, listing),
            replaceDetails(request, listing),
          ]);
          pendingWriteRef.current = { request, resolve };
          setPendingConflict({
            kind: "write",
            verb: request.verb,
            destDir: request.destDir,
            name: request.name,
            conflicts,
            keepBothName: request.allowKeepBoth
              ? keepBothName(request.name, names ?? [], request.isDirectory)
              : null,
            existing: entryDetails(listing, request.name),
            incoming: request.incoming ?? null,
            ...merge,
            ...replace,
            ...(renameBlocked(request, listing) && { blocked: true }),
          });
        })();
      }),
    [listDestination, attemptWrite, settlePendingWrite, mergeDetails, replaceDetails]
  );

  /** Show a batch question and wait for its answer (#6521). */
  const askBatch = useCallback(
    (pending: PendingFileBatchConflict | PendingFileWriteConflict) =>
      new Promise<FileBatchAnswer>((resolve) => {
        batchAnswerRef.current = resolve;
        setPendingConflict(pending);
      }),
    []
  );

  const answerBatch = useCallback((answer: FileBatchAnswer) => {
    const resolve = batchAnswerRef.current;
    batchAnswerRef.current = null;
    setPendingConflict(null);
    resolve?.(answer);
  }, []);

  /**
   * Run one write of a batch. Resolves to `"exists"` when a no-clobber write
   * found the name taken after all (it appeared after the listing, or the
   * listing missed it — e.g. a case-insensitive filesystem).
   */
  const runBatchWrite = useCallback(
    async (request: FileWriteRequest, name: string, overwrite: boolean, group?: TransferGroup) => {
      try {
        await request.run(name, overwrite, group);
        request.onDone?.(name);
        return "done" as const;
      } catch (err) {
        if (!overwrite && isAlreadyExistsError(err)) return "exists" as const;
        request.onError?.(err);
        return "done" as const;
      }
    },
    []
  );

  const requestWriteBatch = useCallback(
    async (requests: FileWriteRequest[]): Promise<void> => {
      if (requests.length === 0) return;
      if (requests.length === 1) return requestWrite(requests[0]);
      // A new batch supersedes one still waiting on its question (cancelled).
      if (batchAnswerRef.current) answerBatch({ choice: "cancel" });
      const { verb, destDir } = requests[0];
      const total = requests.length;
      const allowKeepBoth = requests.every((r) => r.allowKeepBoth);
      // Queued files start at once, beside each other (#9402).
      const batch = new FileWriteBatch(requests, destDir, runBatchWrite);
      // The batch reports once, when every file settled (#9403).
      try {
        const listing = await listDestination(destDir, requests[0].localDestination);
        const names = listing?.map((e) => e.name) ?? null;
        if (names === null) {
          // Asked once for the whole batch, not once per file.
          frontendDurableInfo(
            "file_browser",
            `${verb} of ${total} entries into ${destDir} awaits confirmation ` +
              "(destination not listable)"
          );
          const answer = await askBatch({
            kind: "batch",
            verb,
            destDir,
            total,
            conflicts: null,
            allowKeepBoth: false,
          });
          if (answer.choice === "cancel") return;
          for (const request of requests) await batch.write(request, request.name, true);
          await batch.settle();
          return;
        }
        const existing = new Set(names);
        const conflicts = requests.filter((r) => existing.has(r.name)).map((r) => r.name);
        const merging = requests.filter((r) => mergesFolder(r, listing));
        const folders = merging.map((r) => r.name);
        let applied: "replace" | "keepBoth" | "skip" | null = null;
        if (conflicts.length > 0) {
          frontendDurableInfo(
            "file_browser",
            `${verb} of ${total} entries into ${destDir} awaits overwrite confirmation ` +
              `(conflicts: ${conflicts.join(", ")})`
          );
          // A lone conflict goes straight to its per-file prompt.
          if (conflicts.length > 1) {
            const answer = await askBatch({
              kind: "batch",
              verb,
              destDir,
              total,
              conflicts,
              allowKeepBoth,
              ...(folders.length > 0 && {
                folders,
                ...(await countWrites(merging, listing ?? [], requests[0])),
              }),
              ...(await batchReplaceDetails(requests, listing)),
            });
            if (answer.choice === "cancel") return;
            if (answer.choice !== "perItem") applied = answer.choice;
          }
        }
        // Names a "Keep both" copy must avoid: the folder's and the batch's own.
        const taken = new Set([...names, ...requests.map((r) => r.name)]);
        let conflictTotal = conflicts.length;
        let conflictIndex = 0;
        /** Ask about (or apply the answer to) one name taken; `false` once cancelled. */
        const resolveConflict = async (request: FileWriteRequest): Promise<boolean> => {
          conflictIndex++;
          let choice = applied;
          if (choice === null) {
            const answer = await askBatch({
              kind: "write",
              verb,
              destDir,
              name: request.name,
              conflicts: [request.name],
              keepBothName: request.allowKeepBoth
                ? keepBothName(request.name, [...taken], request.isDirectory)
                : null,
              existing: entryDetails(listing, request.name),
              incoming: request.incoming ?? null,
              ...(await mergeDetails(request, listing)),
              ...(await replaceDetails(request, listing)),
              batch: { index: conflictIndex, total: conflictTotal },
            });
            if (answer.choice === "cancel") {
              frontendDurableInfo(
                "file_browser",
                `${verb} into ${destDir} cancelled at ${request.name}`
              );
              return false;
            }
            if (answer.choice === "perItem") return true;
            choice = answer.choice;
            if (answer.applyToRest) applied = choice;
          }
          if (choice === "skip") return true;
          if (choice === "replace" || !request.allowKeepBoth) {
            if (choice === "replace") await batch.write(request, request.name, true);
            return true;
          }
          // Keep both: a free name, written without overwrite; a racing creator
          // of that name only moves the copy on to the next free name.
          await batch.alongside(request, async () => {
            for (let attempt = 0; attempt < 5; attempt++) {
              const free = keepBothName(request.name, [...taken], request.isDirectory);
              taken.add(free);
              if ((await runBatchWrite(request, free, false, batch.group)) === "done") break;
            }
          });
          return true;
        };
        // Queued files whose name is free start first, before any question.
        const freeQueued = requests.filter((r) => r.queued && !existing.has(r.name));
        for (const request of freeQueued) await batch.write(request, request.name, false);
        for (const request of requests) {
          if (freeQueued.includes(request)) continue;
          if (!existing.has(request.name)) {
            const outcome = await batch.write(request, request.name, false);
            if (outcome !== "exists") continue;
            conflictTotal++;
          }
          if (!(await resolveConflict(request))) {
            await batch.settle();
            return;
          }
        }
        // Started files that found their name taken after all are asked last.
        for (let late = await batch.settle(); late.length > 0; late = await batch.settle()) {
          conflictTotal += late.length;
          for (const request of late) {
            if (!(await resolveConflict(request))) {
              await batch.settle();
              return;
            }
          }
        }
      } finally {
        batch.close();
      }
    },
    [
      requestWrite,
      answerBatch,
      listDestination,
      askBatch,
      runBatchWrite,
      countWrites,
      mergeDetails,
      replaceDetails,
      batchReplaceDetails,
    ]
  );

  const keepBothConflict = useCallback(async () => {
    if (batchAnswerRef.current) {
      answerBatch({ choice: "keepBoth" });
      return;
    }
    const pending = pendingConflict;
    const write = pendingWriteRef.current;
    setPendingConflict(null);
    if (!isWriteConflict(pending) || !write || pending.keepBothName === null) {
      settlePendingWrite();
      return;
    }
    // Keep Both writes a name that was free a moment ago without overwrite, so
    // a racing creator of that name re-opens the prompt rather than losing data.
    const finished = await attemptWrite(write.request, pending.keepBothName, false);
    if (finished) settlePendingWrite();
  }, [pendingConflict, attemptWrite, settlePendingWrite, answerBatch]);

  const confirmConflict = useCallback(async () => {
    if (batchAnswerRef.current) {
      answerBatch({ choice: "replace" });
      return;
    }
    const pending = pendingConflict;
    setPendingConflict(null);
    if (!pending || isBatchConflict(pending)) return;
    if (isWriteConflict(pending)) {
      const write = pendingWriteRef.current;
      if (write) await attemptWrite(write.request, pending.name, true);
      settlePendingWrite();
      return;
    }
    // Only this confirmed Replace lets the transfer write over a file (#7734).
    if (pending.fromClipboard) {
      const { destDir, destNames } = pending;
      await pasteEntry({ destDir, ...(destNames && { destNames }), overwrite: true });
      return;
    }
    await execute(pending.entries, pending.destDir, pending.operation, pending.destNames, true);
  }, [pendingConflict, execute, pasteEntry, attemptWrite, settlePendingWrite, answerBatch]);

  const cancelConflict = useCallback(() => {
    if (batchAnswerRef.current) {
      answerBatch({ choice: "cancel" });
      return;
    }
    setPendingConflict(null);
    settlePendingWrite();
  }, [settlePendingWrite, answerBatch]);

  return {
    requestTransfer,
    requestPaste,
    requestWrite,
    requestWriteBatch,
    answerBatch,
    pendingConflict,
    confirmConflict,
    keepBothConflict,
    cancelConflict,
  };
}
