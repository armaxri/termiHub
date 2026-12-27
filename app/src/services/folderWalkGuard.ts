/**
 * The walk rule of every folder copy (#7723): a symbolic link to a folder is
 * never descended into, and the walk is bounded in depth and size.
 *
 * Following a link would copy what it points at, which can lie outside the
 * folder the user chose (`home -> ~` uploads `~/.ssh`), and a link loop
 * (`loop -> .`) would never end. The copy engines (the pane copy and the
 * folder paste) recreate such a link where the destination can hold one and
 * otherwise skip it; a skipped link is reported in one failure toast when the
 * copy ends. This is the rule the drag-out staging and the server-side SFTP
 * copy already follow.
 *
 * The bounds are a backstop for a backend that cannot tell a link from a
 * folder (an FTP `MLSD` listing): a loop it lists as a plain folder stops at
 * {@link MAX_FOLDER_COPY_DEPTH} with a clear error instead of running until
 * the disk or the stack gives out. The entry bound,
 * {@link MAX_FOLDER_COPY_ENTRIES}, stops a peer that lists without end, also
 * inside one paged folder, where it is checked after every page (#7807).
 *
 * A walk that lists many entries shows how far it got in one progress toast
 * that updates in place, so a long copy of a large tree is not silent (#7807);
 * its Hide takes it off the terminal (#9518).
 */

import { toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import type { FileEntry } from "@/types/connection";

/** How deep a folder copy may nest below the copied folder (as drag-out). */
export const MAX_FOLDER_COPY_DEPTH = 32;

/**
 * How many entries one folder copy may list in total (#7807, was 100,000 by
 * #7723). Ten times the largest folder the listing pages through in a few
 * pages, it lets real trees of hundreds of thousands of files copy, and still
 * ends a runaway peer before the walk's memory grows past a few hundred MB:
 * the folder paste holds the whole source listing (#5330) and the pane copy
 * at most one listing per level.
 */
export const MAX_FOLDER_COPY_ENTRIES = 1_000_000;

/** From how many listed entries a walk shows its progress. */
export const FOLDER_WALK_PROGRESS_FROM = 10_000;

/** How many more listed entries move the progress toast on. */
export const FOLDER_WALK_PROGRESS_STEP = 10_000;

let nextWalkId = 0;

/** Whether `entry` is a symbolic link to a folder, which a copy never enters. */
export function isLinkedFolder(entry: FileEntry): boolean {
  return entry.isDirectory && entry.isSymlink === true;
}

/** Collects the linked folders one copy skipped and bounds its walk. */
export class FolderWalkGuard {
  readonly skippedLinks: FileEntry[] = [];
  private listed = 0;
  private shownAt = 0;
  private readonly progressId = `folder-walk-${++nextWalkId}`;

  /** How many entries the walk has listed so far. */
  get listedEntries(): number {
    return this.listed;
  }

  /**
   * Check a folder `depth` levels below the copied folder before it is listed;
   * throws once the walk is nested too deep.
   */
  enter(path: string, depth: number): void {
    if (depth > MAX_FOLDER_COPY_DEPTH) {
      throw new Error(tf("transfer.folderWalk.tooDeep", { path, max: MAX_FOLDER_COPY_DEPTH }));
    }
  }

  /**
   * Count the entries of one listing (or one page of it); throws once the copy
   * lists too many, and moves the progress toast on.
   */
  count(entries: number): void {
    this.listed += entries;
    if (this.listed > MAX_FOLDER_COPY_ENTRIES) {
      throw new Error(
        tf("transfer.folderWalk.tooMany", { max: MAX_FOLDER_COPY_ENTRIES.toLocaleString("en") })
      );
    }
    this.showProgress();
  }

  /**
   * List one folder through `run`, counting each page as it arrives so the
   * bound stops a paged listing before the rest is fetched (#7807). Entries
   * `run` returns without reporting them by page are counted at the end.
   */
  async list(
    run: (onPage: (entries: number) => void) => Promise<FileEntry[]>
  ): Promise<FileEntry[]> {
    let counted = 0;
    const entries = await run((n) => {
      counted += n;
      this.count(n);
    });
    if (entries.length > counted) this.count(entries.length - counted);
    return entries;
  }

  /** Show or update the progress toast once the walk is large enough. */
  private showProgress(): void {
    if (this.listed < FOLDER_WALK_PROGRESS_FROM) return;
    if (this.shownAt > 0 && this.listed - this.shownAt < FOLDER_WALK_PROGRESS_STEP) return;
    this.shownAt = this.listed;
    // The shared progress toast (#9518): Hide takes it off the terminal while
    // the walk goes on; a later count does not bring it back. A progress
    // toast is never recorded in the notification history.
    toast.progress({
      id: this.progressId,
      title: tf("transfer.folderWalk.progress", { count: this.listed.toLocaleString("en") }),
    });
  }

  /** Record a linked folder that was neither followed nor recreated. */
  skipLink(entry: FileEntry): void {
    this.skippedLinks.push(entry);
  }

  /**
   * Close the progress toast, then report the skipped links in one failure
   * toast; nothing when none were. Every walk's owner calls it when the copy
   * ends, also when it failed. `sourceKept` says a move left its source in place because of them.
   */
  report(sourceKept = false): void {
    if (this.shownAt > 0) toast.dismiss(this.progressId);
    const count = this.skippedLinks.length;
    if (count === 0) return;
    toast.failure({
      title:
        count === 1
          ? tf("transfer.linkedFolder.skipped.title.one", { name: this.skippedLinks[0].name })
          : tf("transfer.linkedFolder.skipped.title", { count }),
      reason: t("transfer.linkedFolder.skipped.reason"),
      ...(sourceKept ? { next: t("transfer.unsafeName.sourceKept") } : {}),
      details: this.skippedLinks.map((link) =>
        link.symlinkTarget ? `${link.path} → ${link.symlinkTarget}` : link.path
      ),
    });
  }
}
