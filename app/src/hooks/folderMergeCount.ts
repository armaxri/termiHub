import { localListDir, sessionListFiles } from "@/services/api";
import type { FileEntry } from "@/types/connection";
import { errorMessage } from "@/utils/errorMessage";
import { compareKey } from "@/utils/fileDragMove";
import { frontendLog } from "@/utils/frontendLog";
import { entryNameKey } from "@/utils/rawPath";

/** Lists one folder, or resolves `null` when it cannot be listed. */
export type FolderLister = (dir: string) => Promise<FileEntry[] | null>;

/**
 * Where a folder being written lives (#9154): on this computer when
 * `sessionId` is `null`, else in that session.
 */
export interface FolderSource {
  path: string;
  sessionId: string | null;
}

/** A folder merged into the existing folder of the same name. */
export interface MergePair {
  source: string;
  dest: string;
}

/**
 * How many folders the count lists at most, both sides together. A merge
 * that needs more is reported as unknown rather than walking a huge tree
 * before the prompt opens.
 */
export const MERGE_COUNT_LISTING_LIMIT = 100;

/** A {@link FolderLister} for this computer (`null`) or a session. */
export function folderLister(sessionId: string | null): FolderLister {
  return async (dir) => {
    try {
      return sessionId ? await sessionListFiles(sessionId, dir) : await localListDir(dir);
    } catch (err) {
      frontendLog("file_browser", `Could not list ${dir} to count a merge: ${errorMessage(err)}`);
      return null;
    }
  };
}

/**
 * How many files a merge replaces (#9154): the names inside each merged
 * folder that the existing folder already holds, descending into the
 * subfolders both sides have. A name that is a file on one side and a folder
 * on the other counts as replaced too. `null` when a folder could not be
 * listed or the walk would pass {@link MERGE_COUNT_LISTING_LIMIT}.
 */
export async function countMergeReplacements(
  pairs: MergePair[],
  listSource: FolderLister,
  listDest: FolderLister,
  ignoreCase = false
): Promise<number | null> {
  const key = (e: FileEntry) => compareKey(entryNameKey(e), ignoreCase);
  const queue = [...pairs];
  let listings = 0;
  let count = 0;
  for (let pair = queue.shift(); pair; pair = queue.shift()) {
    listings += 2;
    if (listings > MERGE_COUNT_LISTING_LIMIT) return null;
    const [source, dest] = await Promise.all([listSource(pair.source), listDest(pair.dest)]);
    if (source === null || dest === null) return null;
    const existing = new Map(dest.map((e) => [key(e), e]));
    for (const entry of source) {
      const there = existing.get(key(entry));
      if (!there) continue;
      if (entry.isDirectory && there.isDirectory) {
        queue.push({ source: entry.path, dest: there.path });
      } else {
        count++;
      }
    }
  }
  return count;
}
