/**
 * The result toast of a local move to the Trash (#8812): Undo where this
 * computer's Trash can put the items back, Show in Trash where it can't.
 * Raised by the one file-delete flow (`useFileDelete`), so the sidebar File
 * browser and the transfer view's local pane offer the same toast.
 */

import { toast } from "@/components/ui";
import { localRestoreFromTrash, localShowTrash } from "@/services/api";
import type { TrashReceipt } from "@/types/generated/TrashReceipt";
import { trashName } from "@/utils/fileTrash";
import { quoteName } from "@/utils/joinWords";
import { showUndoToast } from "@/utils/undoableDelete";
import { settleEach } from "@/utils/settleFileDeletes";

/** `data-testid` of the toast; its Undo button is `<id>-undo`. */
export const TRASH_UNDO_TEST_ID = "file-trash-undo";
/** `data-testid` of the Show in Trash toast and (`<id>-action`) its button. */
export const TRASH_SHOW_TEST_ID = "file-trash-show";

const noun = (n: number) => (n === 1 ? "item" : "items");

/** The file name at the end of `path` (either separator). */
function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** "Moved “a.txt” to the Trash" / "Moved 3 items to the Recycle Bin". */
export function movedToTrashMessage(names: readonly string[]): string {
  const what = names.length === 1 ? quoteName(names[0]) : `${names.length} ${noun(names.length)}`;
  return `Moved ${what} to the ${trashName()}`;
}

/** The "Show in Trash" button label, worded for this OS. */
export function showTrashLabel(): string {
  return `Show in ${trashName()}`;
}

/** Open the Trash in the file manager; a failure is reported. */
export function showTrash(): void {
  // The OS's word for its Trash ("Trash", "Recycle Bin"), not a user's name.
  const bin = trashName();
  localShowTrash().catch((err: unknown) =>
    toast.failure({ title: `Couldn't open the ${bin}`, reason: err })
  );
}

/** Put the items of `receipts` back, then report the ones that stayed. */
async function restore(receipts: readonly TrashReceipt[], onRestored: () => void): Promise<void> {
  const { done, failed } = await settleEach(receipts, localRestoreFromTrash);
  if (done.length > 0) onRestored();
  if (failed.length === 0) return;
  const action = { label: showTrashLabel(), onClick: showTrash };
  if (failed.length === 1 && receipts.length === 1) {
    toast.failure({
      title: `Couldn't put back ${quoteName(baseName(failed[0].entry.path))}`,
      reason: failed[0].error,
      action,
    });
    return;
  }
  const names = failed.map((f) => baseName(f.entry.path));
  toast.failure({
    title: `Couldn't put back ${failed.length} ${noun(failed.length)}`,
    reason: `${names.join(", ")} (${done.length} ${noun(done.length)} put back)`,
    action,
  });
}

/**
 * Offer what can follow a move of `receipts` to the Trash: Undo for the items
 * the Trash can put back (`onRestored` runs once some are back, to re-list),
 * else Show in Trash. Nothing when no item was moved.
 */
export function offerTrashUndo(receipts: readonly TrashReceipt[], onRestored: () => void): void {
  if (receipts.length === 0) return;
  const message = movedToTrashMessage(receipts.map((r) => baseName(r.path)));
  const restorable = receipts.filter((r) => r.restorable);
  if (restorable.length > 0) {
    showUndoToast(message, {
      testId: TRASH_UNDO_TEST_ID,
      onUndo: () => void restore(restorable, onRestored),
    });
    return;
  }
  // toast-policy: no-in-place-surface — the items went to the OS Trash, outside termiHub
  toast.info(message, {
    testId: TRASH_SHOW_TEST_ID,
    action: { label: showTrashLabel(), onClick: showTrash, testId: `${TRASH_SHOW_TEST_ID}-action` },
  });
}
