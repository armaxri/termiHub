import { useCallback } from "react";
import type { FileEntry } from "@/types/connection";
import { open as openDialog } from "@/services/nativeDialog";
import { quoteName } from "@/utils/joinWords";
import { lastDownloadFolder, rememberDownloadFolder } from "./lastDownloadFolder";
import { pickPathOrReport } from "./transferFeedback";
import type { FileWriteRequest, FileWriteVerb } from "./useFileMoveTransfer";
import type { UploadTargetOptions } from "@/utils/fileDragMove";

/** The words of a download (one file, a folder or several items), by where the entries live. */
export interface DownloadEntriesWords {
  /** The folder picker's title, and the label its failure toast names. */
  pickerTitle: string;
  pickerLabel: string;
  /** The verb of the "already exists" question. */
  verb: FileWriteVerb;
}

/**
 * The picker and question words of one file, a folder or several entries saved
 * into one folder (#8945, #9407). A local browser's menu offers "Save a copy…" (#8933), so its
 * picker reads "Save a copy of “sub” to…" and its question is a copy; a remote
 * browser keeps "Download “sub” to…".
 */
export function downloadEntriesWords(local: boolean, entries: FileEntry[]): DownloadEntriesWords {
  const what = entries.length === 1 ? quoteName(entries[0].name) : `${entries.length} items`;
  if (local) {
    const action = `Save a copy of ${what}`;
    return { pickerTitle: `${action} to…`, pickerLabel: action, verb: "Copy" };
  }
  const action = `Download ${what}`;
  return { pickerTitle: `${action} to…`, pickerLabel: action, verb: "Download" };
}

interface UseDownloadEntriesOptions {
  /** Whether the browser shows this computer's files (its download is a copy). */
  local: boolean;
  /** The session the entries live in, `null` for this computer's (#9154). */
  sessionId?: string | null;
  /**
   * The session queues its downloads (#9402): every entry is then started at
   * once, its files as one batch the Transfers panel cancels as one row.
   */
  queued?: boolean;
  downloadEntryTo: (
    entry: FileEntry,
    targetDir: string,
    options?: UploadTargetOptions
  ) => Promise<void>;
  requestWriteBatch: (requests: FileWriteRequest[]) => Promise<void>;
}

/**
 * Download one file, a folder, or several entries into one local folder the user
 * picks once (#8801): no dialog per item. One file takes this same path (#9407),
 * so it also gets termiHub's question, with Keep both, when its name is taken.
 * The names already there are asked about in one question, as for an upload
 * batch (#6521), and each entry is then its own transfer: queued where the
 * session can, all at once (#9402). The picker opens in the folder the last
 * download went to, and remembers the one picked now.
 */
export function useDownloadEntries({
  local,
  sessionId = null,
  queued = false,
  downloadEntryTo,
  requestWriteBatch,
}: UseDownloadEntriesOptions): (entries: FileEntry[]) => Promise<void> {
  return useCallback(
    async (entries: FileEntry[]) => {
      if (entries.length === 0) return;
      const words = downloadEntriesWords(local, entries);
      const targetDir = await pickPathOrReport(words.pickerLabel, () =>
        openDialog({
          title: words.pickerTitle,
          directory: true,
          multiple: false,
          defaultPath: lastDownloadFolder(),
        })
      );
      if (!targetDir) return;
      rememberDownloadFolder(targetDir);
      await requestWriteBatch(
        entries.map(
          (entry): FileWriteRequest => ({
            verb: words.verb,
            destDir: targetDir,
            name: entry.name,
            isDirectory: entry.isDirectory,
            allowKeepBoth: true,
            localDestination: true,
            // Lets a merge count the files it replaces (#9154).
            ...(entry.isDirectory && { source: { path: entry.path, sessionId } }),
            incoming: entry.isDirectory
              ? null
              : { size: entry.size, modified: entry.modified || null },
            // Only a "Keep both" name replaces the entry's own (its raw bytes, #7853).
            queued,
            run: (destName, overwrite, group) =>
              downloadEntryTo(entry, targetDir, {
                destName: destName === entry.name ? undefined : destName,
                overwrite,
                ...(group && { group }),
              }),
          })
        )
      );
    },
    [local, sessionId, queued, downloadEntryTo, requestWriteBatch]
  );
}
