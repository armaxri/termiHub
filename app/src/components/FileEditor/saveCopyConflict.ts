import type { PendingFileWriteConflict } from "@/hooks/useFileMoveTransfer";
import type { FileEntry } from "@/types/connection";
import { keepBothName } from "@/utils/fileDragMove";
import { getBasename, parentDir } from "@/utils/paths";

/** What the editor knows when a remote "Save a copy" meets an existing file. */
export interface SaveCopyConflictInput {
  /** The path the copy was aimed at, which already exists. */
  destPath: string;
  /** The destination folder's listing, or `null` when it could not be listed. */
  listing: FileEntry[] | null;
  /** The copy's size in bytes, as it would be written. */
  size: number;
  /** When the copy is written (now), as an ISO time. */
  modified: string;
}

/**
 * The shared conflict question (#10303) for a remote "Save a copy" onto an
 * existing file, asked as the file browser's upload asks it: the name in the
 * sentence and its folder on its own line, the existing entry's size and date
 * from the folder's listing beside the new copy's, and Keep both under the
 * same free name. The file is known to exist (the exclusive write refused), so
 * a folder that cannot be listed still asks, offering the first free-looking
 * name; Keep both writes exclusively, so a taken one asks again.
 */
export function saveCopyConflict({
  destPath,
  listing,
  size,
  modified,
}: SaveCopyConflictInput): PendingFileWriteConflict {
  const name = getBasename(destPath);
  const entry = listing?.find((e) => e.name === name);
  const names = listing?.map((e) => e.name) ?? [];
  return {
    kind: "write",
    verb: "Save a copy",
    destDir: parentDir(destPath),
    name,
    conflicts: [name],
    keepBothName: keepBothName(name, [name, ...names]),
    existing: entry ? { size: entry.size, modified: entry.modified || null } : null,
    incoming: { size, modified },
  };
}
