import { useCallback, useRef, useState } from "react";
import { toast } from "@/components/ui";
import { ConfirmDeleteDialog } from "@/components/ui/ConfirmDeleteDialog";
import { parseBackendError } from "@/utils/backendErrorCode";
import {
  DELETE_PERMANENTLY_LABEL,
  deleteConfirmCopy,
  type DeleteConfirmEntry,
} from "@/utils/deleteConfirmCopy";
import { fileOpFailureKind } from "@/utils/fileOpError";
import { trashName } from "@/utils/fileTrash";
import type { TrashReceipt } from "@/types/generated/TrashReceipt";
import { offerTrashUndo } from "@/utils/trashUndo";
import { quoteName } from "@/utils/joinWords";
import {
  reportPartialFailure,
  settleEach,
  type FailedEntry,
  type FileDeleteAction,
} from "@/utils/settleFileDeletes";

/** The parts of an entry a delete reads. */
export type FileDeleteEntry = DeleteConfirmEntry;

/** How one side of the file browser deletes. */
export interface FileDeleteOptions<E extends FileDeleteEntry> {
  /** Delete one entry for good. */
  remove: (entry: E) => Promise<void>;
  /**
   * Move one entry to the OS Trash; leave it out where there is none (a remote
   * host). Its receipt lets the result toast offer Undo (#8812).
   */
  trash?: (entry: E) => Promise<TrashReceipt | void>;
  /** The remote machine the files are on, for the confirmation; leave it out for this computer. */
  host?: string | null;
  /**
   * Report a single item's failure; by default a plain failure toast. The
   * sidebar passes its own, which offers Refresh for a vanished file.
   */
  onSingleFailure?: (action: FileDeleteAction, entry: E, error: unknown) => void;
}

/** What a delete request may add. */
export interface FileDeleteRequest {
  /** Skip the Trash (Shift+Delete, "Delete permanently…"): always asks first. */
  permanent?: boolean;
  /**
   * Runs after each batch has settled: the move to the Trash, the permanent
   * delete once confirmed, and an Undo that put items back. Never on a
   * cancelled confirmation.
   */
  onDone?: () => void;
}

/** The delete flow of one file list. */
export interface FileDelete<E extends FileDeleteEntry> {
  /** Delete `entries`: to the Trash when there is one, else after a permanent-delete confirm. */
  request: (entries: E[], options?: FileDeleteRequest) => void;
  /** The permanent-delete confirmation; render it once. */
  dialog: React.ReactNode;
}

/** A pending permanent delete, waiting on its confirmation. */
interface PendingConfirm<E> {
  entries: E[];
  reason: string | null;
  onDone?: () => void;
}

/** The failures the Trash refused as unavailable here, and the rest. */
function splitTrashUnavailable<E>(failed: FailedEntry<E>[]) {
  const unavailable = failed.filter((f) => fileOpFailureKind(f.error) === "not_supported");
  const other = failed.filter((f) => !unavailable.includes(f));
  return { unavailable, other };
}

/**
 * The one delete flow of the sidebar File browser and the transfer-view panes
 * (#8802). On this computer Delete moves the items to the OS Trash without a
 * question; the rows going away are the feedback (#5859), and the toast offers
 * Undo, or Show in Trash where the OS can't put them back (#8812). A permanent delete
 * (Shift+Delete, every delete on a remote host, and items the Trash could not
 * take, with the reason) asks first. Every item settles on its own and a
 * partial failure names the items that stayed (#1394).
 */
export function useFileDelete<E extends FileDeleteEntry>({
  remove,
  trash,
  host,
  onSingleFailure,
}: FileDeleteOptions<E>): FileDelete<E> {
  const [pending, setPending] = useState<PendingConfirm<E> | null>(null);
  // The latest callbacks, so a confirm opened before a re-render runs the current ones.
  const latest = useRef({ remove, trash, onSingleFailure });
  latest.current = { remove, trash, onSingleFailure };

  const report = useCallback(
    (action: FileDeleteAction, total: number, failed: FailedEntry<E>[], doneCount: number) => {
      if (failed.length === 0) return;
      if (total === 1) {
        const { entry, error } = failed[0];
        const single = latest.current.onSingleFailure;
        // The OS's word for its Trash ("Trash", "Recycle Bin"), not a user's name.
        const bin = trashName();
        if (single) single(action, entry, error);
        else
          toast.failure({
            title:
              action === "trash"
                ? `Couldn't move ${quoteName(entry.name)} to the ${bin}`
                : `Couldn't delete ${quoteName(entry.name)}`,
            reason: error,
          });
        return;
      }
      reportPartialFailure(action, failed, doneCount);
    },
    []
  );

  const request = useCallback(
    (entries: E[], options: FileDeleteRequest = {}) => {
      if (entries.length === 0) return;
      const toTrash = latest.current.trash;
      if (options.permanent || !toTrash) {
        setPending({ entries, reason: null, onDone: options.onDone });
        return;
      }
      const receipts: TrashReceipt[] = [];
      const moveOne = async (entry: E) => {
        const receipt = await toTrash(entry);
        if (receipt) receipts.push(receipt);
      };
      void settleEach(entries, moveOne).then(({ done, failed }) => {
        const { unavailable, other } = splitTrashUnavailable(failed);
        report("trash", entries.length, other, done.length);
        options.onDone?.();
        // Undo (or Show in Trash where the OS can't put items back), #8812.
        offerTrashUndo(receipts, () => options.onDone?.());
        if (unavailable.length > 0) {
          // The Trash can't take these here: offer the permanent delete and say why.
          setPending({
            entries: unavailable.map((f) => f.entry),
            reason: parseBackendError(unavailable[0].error).message || null,
            onDone: options.onDone,
          });
        }
      });
    },
    [report]
  );

  const confirm = () => {
    const current = pending;
    setPending(null);
    if (!current) return;
    void settleEach(current.entries, latest.current.remove).then(({ done, failed }) => {
      report("delete", current.entries.length, failed, done.length);
      current.onDone?.();
    });
  };

  const copy = deleteConfirmCopy(pending?.entries ?? [], { host, reason: pending?.reason });
  const dialog = (
    <ConfirmDeleteDialog
      open={pending !== null}
      title={copy.title}
      message={copy.message}
      confirmLabel={DELETE_PERMANENTLY_LABEL}
      onConfirm={confirm}
      onCancel={() => setPending(null)}
    />
  );

  return { request, dialog };
}
