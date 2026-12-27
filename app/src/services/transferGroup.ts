import type { FileEntry } from "@/types/generated/FileEntry";
import type { TransferGroup } from "@/types/transfer";
import { countOf } from "@/utils/joinWords";
import { displayAddress } from "@/utils/rawPath";
import {
  isLinkedFolder,
  MAX_FOLDER_COPY_DEPTH,
  MAX_FOLDER_COPY_ENTRIES,
} from "@/services/folderWalkGuard";

/**
 * Start a folder copy's transfer group (#9133): every file transfer the copy
 * starts carries it, so the Transfers panel shows the copy as one folder row.
 * `destination` is where the folder lands; its last segment names the row.
 */
export function newTransferGroup(destination: string): TransferGroup {
  const shown = displayAddress(destination);
  const parts = shown.replace(/\\/g, "/").split("/").filter(Boolean);
  return {
    id: crypto.randomUUID(),
    name: parts[parts.length - 1] ?? shown,
    destination,
  };
}

/**
 * Start the transfer group of a multi-file upload or download (#9402): its
 * `files` share it, so the Transfers panel shows them as one row,
 * "12 files" into `destination`, whose Cancel and Pause reach every file.
 */
export function newBatchTransferGroup(destination: string, files: number): TransferGroup {
  return { id: crypto.randomUUID(), name: countOf(files, "file"), destination };
}

/** What a folder copy plans to copy (#9215): its files and their summed size. */
export interface FolderCopyPlan {
  files: number;
  bytes: number;
}

/** `group` carrying the planned totals of `plan` (#9215). */
export function withPlannedTotals(group: TransferGroup, plan: FolderCopyPlan): TransferGroup {
  return { ...group, totalFiles: plan.files, totalBytes: plan.bytes };
}

/**
 * Add the files of one listed folder to `plan`, and return its subfolders to
 * walk: a linked folder is never followed (#7723), as the copy skips it.
 */
function planListing(entries: readonly FileEntry[], plan: FolderCopyPlan): FileEntry[] {
  const folders: FileEntry[] = [];
  for (const entry of entries) {
    if (isLinkedFolder(entry)) continue;
    if (entry.isDirectory) folders.push(entry);
    else {
      plan.files += 1;
      plan.bytes += Math.max(0, entry.size ?? 0);
    }
  }
  return folders;
}

/**
 * The plan's walk listed more than a folder copy may (#7723): the copy, which
 * walks the same tree, stops there too, so it does not list it again.
 */
class FolderPlanBoundError extends Error {}

/** Lists one folder; `onPage` sees each part's size and may stop it by throwing. */
export type FolderLister = (
  dir: string,
  onPage?: (entries: number) => void
) => Promise<FileEntry[]>;

/**
 * Plan a folder copy (#9215): walk the source `root` through `list`, folder by
 * folder, and count the files the copy will copy and their bytes, so its
 * folder row knows its totals from the first file on.
 *
 * The plan is a best effort and never stops the copy: it resolves to `null`
 * when a listing fails, when the walk passes the copy's own bounds (#7723),
 * or once `stopped` says the copy ended. The row then counts the files it
 * started, as before.
 */
export async function planFolderCopy(
  root: string,
  list: FolderLister,
  stopped: () => boolean = () => false
): Promise<FolderCopyPlan | null> {
  const plan: FolderCopyPlan = { files: 0, bytes: 0 };
  const pending: { path: string; depth: number }[] = [{ path: root, depth: 0 }];
  let listed = 0;
  // Stops a listing that runs past the bound, or once the copy ended.
  const onPage = (entries: number) => {
    listed += entries;
    if (listed > MAX_FOLDER_COPY_ENTRIES) throw new FolderPlanBoundError("folder plan too large");
    if (stopped()) throw new Error("folder plan stopped");
  };
  try {
    for (let next = pending.pop(); next; next = pending.pop()) {
      if (stopped() || next.depth > MAX_FOLDER_COPY_DEPTH) return null;
      for (const folder of planListing(await list(next.path, onPage), plan)) {
        pending.push({ path: folder.path, depth: next.depth + 1 });
      }
    }
  } catch {
    // A failed listing only loses the plan; the copy reports its own errors.
    return null;
  }
  return stopped() ? null : plan;
}

type PageHook = (entries: number) => void;

/**
 * Keep a shared listing's rejection from counting as unhandled while only one
 * side has taken it: the side that awaits it sees the rejection and reports
 * it, and the other side may never take it (the plan stopped, the copy
 * ended).
 */
function markShared(listing: Promise<FileEntry[]>): void {
  listing.then(undefined, (err: unknown) => {
    // Reported by whichever side awaits the listing.
    return err;
  });
}

/** One folder's listing in a {@link SharedFolderListings}. */
interface SharedListing {
  promise: Promise<FileEntry[]>;
  /** The plan started it: the copy follows its pages through {@link copyHook}. */
  byPlan: boolean;
  taken: number;
  /** Entries listed so far, page by page. */
  paged: number;
  /** The copy's walk guard, once the copy waits for this listing. */
  copyHook?: PageHook;
  /** What the copy's walk guard threw while it followed the listing. */
  copyError?: unknown;
}

/**
 * The listings a folder copy and its plan share (#9215), so planning the walk
 * beside the copy lists each folder once: whichever reaches a folder first
 * lists it, and the other takes that listing.
 *
 * The copy follows a listing the plan started page by page through its own
 * walk guard (#7807), which bounds it and shows its progress as before; a
 * listing that failed fails the copy with its own error. A listing leaves
 * the share once both have taken it.
 */
export class SharedFolderListings {
  private readonly listings = new Map<string, SharedListing>();

  constructor(private readonly list: FolderLister) {}

  /** The plan's listing of `dir`. */
  forPlan(dir: string, onPage?: PageHook): Promise<FileEntry[]> {
    const shared = this.listings.get(dir);
    if (shared) {
      this.release(dir, shared);
      return shared.promise;
    }
    const listing: SharedListing = {
      promise: Promise.resolve([]),
      byPlan: true,
      taken: 1,
      paged: 0,
    };
    listing.promise = this.list(dir, (entries) => {
      listing.paged += entries;
      onPage?.(entries);
      listing.copyHook?.(entries);
    });
    markShared(listing.promise);
    this.listings.set(dir, listing);
    return listing.promise;
  }

  /** The copy's listing of `dir`: the plan's when it started one, else its own. */
  async forCopy(dir: string, onPage?: PageHook): Promise<FileEntry[]> {
    const shared = this.listings.get(dir);
    if (!shared) {
      const promise = this.list(dir, onPage);
      markShared(promise);
      this.listings.set(dir, { promise, byPlan: false, taken: 1, paged: 0 });
      return promise;
    }
    this.release(dir, shared);
    if (!shared.byPlan) return shared.promise;
    if (onPage) {
      // Count what the plan listed already, then follow the rest.
      if (shared.paged > 0) onPage(shared.paged);
      shared.copyHook = (entries) => {
        try {
          onPage(entries);
        } catch (err) {
          shared.copyError = err;
          throw err;
        }
      };
    }
    try {
      return await shared.promise;
    } catch (err) {
      if (shared.copyError !== undefined) throw shared.copyError;
      // A listing that failed fails the copy as its own listing would.
      if (!(err instanceof FolderPlanBoundError)) throw err;
      // The plan's walk passed the bound the copy's walk guard keeps: the
      // guard stops the copy with its own words, without listing again.
      onPage?.(MAX_FOLDER_COPY_ENTRIES + 1);
      // A copy without a guard lists the folder itself.
      return this.list(dir, onPage);
    }
  }

  private release(dir: string, shared: SharedListing): void {
    shared.taken += 1;
    if (shared.taken >= 2) this.listings.delete(dir);
  }
}

/** A listed source tree, as a folder paste snapshots it before copying. */
export interface PlannedNode {
  entry: FileEntry;
  children: PlannedNode[];
}

/** The plan of a source tree already listed whole (#9215), as a folder paste does. */
export function planOfTree(nodes: readonly PlannedNode[]): FolderCopyPlan {
  const plan: FolderCopyPlan = { files: 0, bytes: 0 };
  const walk = (level: readonly PlannedNode[]) => {
    for (const { entry, children } of level) {
      if (entry.isDirectory) walk(children);
      else {
        plan.files += 1;
        plan.bytes += Math.max(0, entry.size ?? 0);
      }
    }
  };
  walk(nodes);
  return plan;
}
