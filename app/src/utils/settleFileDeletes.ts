/**
 * Run one operation per selected file and report the ones that failed (#1394,
 * #8802). Every operation settles on its own, so one failure never stops the
 * rest and the report says which items went and which stayed. The sidebar
 * File browser and the transfer-view panes both delete through this.
 */

import { toast } from "@/components/ui";
import { trashName } from "@/utils/fileTrash";

/** One item whose operation failed, and why. */
export interface FailedEntry<E> {
  entry: E;
  error: unknown;
}

/** How a batch of per-item operations ended. */
export interface SettledEntries<E> {
  done: E[];
  failed: FailedEntry<E>[];
}

/** Run `run` on every entry at once; never rejects. */
export async function settleEach<E>(
  entries: readonly E[],
  run: (entry: E) => Promise<void>
): Promise<SettledEntries<E>> {
  const results = await Promise.allSettled(entries.map((e) => run(e)));
  const settled: SettledEntries<E> = { done: [], failed: [] };
  results.forEach((result, i) => {
    if (result.status === "fulfilled") settled.done.push(entries[i]);
    else settled.failed.push({ entry: entries[i], error: result.reason });
  });
  return settled;
}

/** What a batch did: a permanent delete, or a move to the Trash. */
export type FileDeleteAction = "delete" | "trash";

const noun = (n: number) => (n === 1 ? "item" : "items");

/**
 * The failure toast of a multi-item batch: `Couldn't delete 2 items` with the
 * names and how many went, `a, b (3 items deleted)`. A move to the Trash reads
 * `Couldn't move 2 items to the Trash` and `(3 items moved)`.
 */
export function partialFailureCopy(
  action: FileDeleteAction,
  failedNames: readonly string[],
  doneCount: number
): { title: string; reason: string } {
  const failed = failedNames.length;
  const title =
    action === "trash"
      ? `Couldn't move ${failed} ${noun(failed)} to the ${trashName()}`
      : `Couldn't delete ${failed} ${noun(failed)}`;
  const past = action === "trash" ? "moved" : "deleted";
  return { title, reason: `${failedNames.join(", ")} (${doneCount} ${noun(doneCount)} ${past})` };
}

/** Toast the failures of a multi-item batch; nothing when every item went. */
export function reportPartialFailure<E extends { name: string }>(
  action: FileDeleteAction,
  failed: readonly FailedEntry<E>[],
  doneCount: number
): void {
  if (failed.length === 0) return;
  toast.failure(
    partialFailureCopy(
      action,
      failed.map((f) => f.entry.name),
      doneCount
    )
  );
}
