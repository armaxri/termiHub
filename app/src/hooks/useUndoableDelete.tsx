import { useCallback, useRef, useState, type ReactElement } from "react";
import { ConfirmDeleteDialog } from "@/components/ui";
import {
  persistUndoableDeleteOptOut,
  useUndoableDeleteOptOut,
} from "@/hooks/useUndoableDeleteOptOut";
import {
  alreadyDeletedManyMessage,
  alreadyDeletedMessage,
  deletedManyMessage,
  deletedMessage,
  deleteFailedManyTitle,
  deleteFailedTitle,
  deleteMessage,
  deleteTitle,
  type DeleteEntity,
} from "@/utils/deleteWording";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { deleteWithUndo, showUndoToast, type HiddenSet } from "@/utils/undoableDelete";
import { followDeleteFocus, type DeleteFocus } from "@/utils/deleteFocus";

/** What the confirmation says about one delete. */
export interface DeleteDescription {
  /** The item's name: the title and the Undo toast quote it. */
  name: string;
  /** Replaces the title, e.g. `Delete 3 connections?` for a bulk delete. */
  title?: string;
  /** What goes with it, as sentences; the undo sentence follows them. */
  details?: ReadonlyArray<string | false | null | undefined>;
  /**
   * Always ask, without "Don't ask again": a bulk delete, one other items
   * use, or one that stops something running.
   */
  alwaysAsk?: boolean;
  /**
   * A second line on the Undo toast, e.g. what was stopped before the delete
   * and cannot come back with it (#10132).
   */
  toastDescription?: string;
}

/**
 * How the item goes. Every delete offers Undo; only who holds the Undo
 * differs.
 */
export type UndoableRemoval<T> =
  | {
      /**
       * The hook hides the item in `hidden`, commits `commit` once the Undo
       * window ends, and shows the Undo toast.
       */
      hidden: HiddenSet;
      /** The item's id, or the ids of a bulk delete (#9685): one Undo brings all back. */
      id: (target: T) => string | readonly string[];
      commit: (target: T) => Promise<void>;
      /** `data-testid` of the Undo toast. */
      toastTestId?: string;
    }
  | {
      /**
       * The store already hides the item and shows the Undo toast (saved
       * connections and folders, tunnels, file servers, monitors), and reports
       * a failure itself.
       */
      removeWithUndo: (target: T) => void | Promise<void>;
    }
  | {
      /**
       * Removes the item at once and returns how to put it back; the hook
       * shows the Undo toast. For an item saved through the Settings draft (a
       * custom theme, #7940): `optedOut` is true when the user ticked "Don't
       * ask again", and the removal saves `confirmUndoableDelete: false` in the
       * same change, because the draft would overwrite a separate write.
       */
      removeNow: (target: T, optedOut: boolean) => () => void;
      /** `data-testid` of the Undo toast. */
      toastTestId?: string;
    };

/** Options of {@link useUndoableDelete}. */
export interface UndoableDeleteSpec<T> {
  /** What kind of item: picks the wording. */
  entity: DeleteEntity;
  describe: (target: T) => DeleteDescription;
  removal: UndoableRemoval<T>;
  /**
   * Ask first. On by default; off only for removing a history entry, whose
   * row going away is the confirmation (#5859), or per target for a delete
   * its own confirm already asked about (a remote agent's Stop and delete,
   * #10132).
   */
  confirm?: boolean | ((target: T) => boolean);
  /** Runs when the delete starts, e.g. to move focus off the removed row. */
  onDeleted?: (target: T) => void;
  /** Runs when the user cancels the confirmation. */
  onCancelled?: (target: T) => void;
}

/** What {@link useUndoableDelete} returns. */
export interface UndoableDelete<T> {
  /**
   * Delete `target`: asks first unless the user opted out, then offers Undo.
   * `focus` (from `captureDeleteFocus`, #9723) moves focus to the neighbouring
   * row once the rows are gone, and back to the restored row after Undo.
   */
  request: (target: T, focus?: DeleteFocus) => void;
  /** The target awaiting confirmation, or `null`. */
  pending: T | null;
  /** The confirmation. Render it once, anywhere in the list. */
  dialog: ReactElement;
}

/**
 * The one delete flow for every list of saved items (#7909): the shared
 * confirmation (with "Don't ask again" — the `confirmUndoableDelete` setting —
 * unless the delete must always ask), then an Undo toast that restores the
 * item. Remote file deletes are the exception: they cannot be undone, so they
 * use the confirmation alone.
 */
export function useUndoableDelete<T>(spec: UndoableDeleteSpec<T>): UndoableDelete<T> {
  const [pending, setPending] = useState<{
    target: T;
    description: DeleteDescription;
    focus?: DeleteFocus;
  } | null>(null);
  const optOut = useUndoableDeleteOptOut();
  // The latest spec, so `request` stays stable while callers pass inline specs.
  const specRef = useRef(spec);
  specRef.current = spec;

  const run = useCallback(
    (target: T, description: DeleteDescription, optedOut: boolean, focus?: DeleteFocus) => {
      const { entity, removal, onDeleted } = specRef.current;
      const name = description.name;
      let settled: Promise<unknown> | void = undefined;
      if ("removeNow" in removal) {
        const restore = removal.removeNow(target, optedOut);
        showUndoToast(deletedMessage(entity, name), {
          testId: removal.toastTestId,
          onUndo: restore,
        });
      } else if ("hidden" in removal) {
        const id = removal.id(target);
        const count = typeof id === "string" ? 1 : id.length;
        // A bulk delete names how many went (#9685), as Connections' does.
        const many = count > 1 && entity !== "historyEntry";
        deleteWithUndo({
          hidden: removal.hidden,
          id,
          commit: () => removal.commit(target),
          message: many ? deletedManyMessage(entity, count) : deletedMessage(entity, name),
          failureTitle: many
            ? deleteFailedManyTitle(entity, count)
            : deleteFailedTitle(entity, name),
          alreadyDeleted: many
            ? alreadyDeletedManyMessage(entity, count)
            : alreadyDeletedMessage(entity, name),
          testId: removal.toastTestId,
          description: description.toastDescription,
        });
      } else {
        // The store reports a failure itself; this only logs it.
        const removed = removal.removeWithUndo(target);
        settled = removed ?? undefined;
        removed?.catch((err: unknown) =>
          frontendLog("undoable_delete", `delete ${entity} ${name}: ${errorMessage(err)}`)
        );
      }
      onDeleted?.(target);
      // The one focus path after a delete and its Undo (#9723).
      if (focus) followDeleteFocus(focus, settled);
    },
    []
  );

  const shouldConfirm = optOut.shouldConfirm;
  const request = useCallback(
    (target: T, focus?: DeleteFocus) => {
      const description = specRef.current.describe(target);
      const confirm = specRef.current.confirm;
      const asks = typeof confirm === "function" ? confirm(target) : confirm !== false;
      if (!asks || (!description.alwaysAsk && !shouldConfirm)) {
        run(target, description, false, focus);
        return;
      }
      setPending({ target, description, focus });
    },
    [run, shouldConfirm]
  );

  const takeOptOut = optOut.take;
  const onConfirm = useCallback(() => {
    if (!pending) return;
    setPending(null);
    const optedOut = !pending.description.alwaysAsk && takeOptOut();
    // A removal that saves through the Settings draft persists it itself.
    if (optedOut && !("removeNow" in specRef.current.removal)) persistUndoableDeleteOptOut();
    run(pending.target, pending.description, optedOut, pending.focus);
  }, [pending, takeOptOut, run]);

  const resetOptOut = optOut.reset;
  const onCancel = useCallback(() => {
    resetOptOut();
    setPending(null);
    if (pending) specRef.current.onCancelled?.(pending.target);
  }, [pending, resetOptOut]);

  const description = pending?.description;
  const entity = spec.entity;
  const dialog = (
    <ConfirmDeleteDialog
      open={pending !== null}
      title={
        description
          ? (description.title ??
            (entity === "historyEntry" ? description.name : deleteTitle(entity, description.name)))
          : ""
      }
      message={description ? deleteMessage(description.details ?? [], true) : ""}
      onConfirm={onConfirm}
      onCancel={onCancel}
      dontAskAgain={description && !description.alwaysAsk ? optOut.dontAskAgain : undefined}
    />
  );

  return { request, pending: pending?.target ?? null, dialog };
}
