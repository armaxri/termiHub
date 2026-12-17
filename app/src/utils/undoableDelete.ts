import { useMemo } from "react";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { toast } from "@/components/ui";
import { clock, type TimerHandle } from "@/utils/clock";

/**
 * How long a delete stays undoable: the Undo toast's lifetime, and for a
 * deferred delete the delay before it is committed (#5158).
 */
export const UNDO_WINDOW_MS = 10_000;

/** Options for {@link showUndoToast}. */
export interface UndoToastOptions {
  /** Restores what was deleted. Called at most once, from the Undo button. */
  onUndo: () => void;
  /** Reuse an existing toast id, e.g. to resolve a "Deleting…" loading toast. */
  id?: string | number;
  /** `data-testid` for the toast element; its Undo button gets `<testId>-undo`. */
  testId?: string;
}

/**
 * Show the toast for a delete that can be undone: it carries an Undo button
 * and stays up for {@link UNDO_WINDOW_MS}. Returns the toast id. An undo offer
 * uses the neutral info style, not the green success one (#5956): a delete is
 * not a success to confirm, and the Undo button is the point of the toast.
 */
export function showUndoToast(message: string, opts: UndoToastOptions): string | number {
  let used = false;
  // toast-policy: undo — offers Undo for what was just deleted
  return toast.info(message, {
    id: opts.id,
    duration: UNDO_WINDOW_MS,
    testId: opts.testId,
    action: {
      label: "Undo",
      testId: opts.testId ? `${opts.testId}-undo` : undefined,
      onClick: () => {
        if (used) return;
        used = true;
        opts.onUndo();
      },
    },
  });
}

/** Rejection reason of a deferred delete that the user undid. */
export class DeleteUndoneError extends Error {
  constructor() {
    super("delete undone");
    this.name = "DeleteUndoneError";
  }
}

/** True when `err` is the rejection of an undone deferred delete. */
export function isDeleteUndone(err: unknown): err is DeleteUndoneError {
  return err instanceof DeleteUndoneError;
}

/** A delete whose commit waits out the undo window. */
export interface DeferredDelete {
  /** Settles when the commit ran (or rejects with {@link DeleteUndoneError}). */
  promise: Promise<void>;
  /** Undo: drop the commit. Returns false when it already ran. */
  cancel: () => boolean;
}

/**
 * Commit functions of the deferred deletes still inside their undo window. Each
 * returns its commit's settlement, so a flush can wait for the writes.
 */
const pending = new Set<() => Promise<void>>();

/**
 * Longest a flush waits for the flushed commits before letting the window
 * close or the app quit anyway, so a hung backend cannot block a quit.
 */
export const FLUSH_TIMEOUT_MS = 5_000;

/**
 * Hold a delete back for {@link UNDO_WINDOW_MS} before committing it, so an
 * Undo can drop it without touching storage. Used where re-creating the
 * deleted item cannot restore it exactly (a connection folder: removing it
 * re-parents and re-ids its children). The commit runs when the window ends, or
 * earlier from {@link flushPendingDeletes} when the window or app closes.
 */
export function deferDelete(commit: () => Promise<void>): DeferredDelete {
  let resolveFn!: () => void;
  let rejectFn!: (err: unknown) => void;
  const promise = new Promise<void>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  let settled = false;

  const run = (): Promise<void> => {
    if (settled) return promise.then(noop, noop);
    settled = true;
    clock.clearTimeout(timer);
    pending.delete(run);
    let committed: Promise<void>;
    try {
      committed = commit();
    } catch (err) {
      committed = Promise.reject(err);
    }
    committed.then(resolveFn, rejectFn);
    return committed.then(noop, noop);
  };
  const timer = clock.setTimeout(() => void run(), UNDO_WINDOW_MS);
  pending.add(run);

  const cancel = () => {
    if (settled) return false;
    settled = true;
    clock.clearTimeout(timer);
    pending.delete(run);
    rejectFn(new DeleteUndoneError());
    return true;
  };

  return { promise, cancel };
}

/**
 * Commit every deferred delete now. Called before a window closes or the app
 * quits so a delete inside its undo window is not lost — for a connection that
 * includes removing its stored credentials, so none is left orphaned (#6837).
 * Resolves once the commits settled, or after {@link FLUSH_TIMEOUT_MS} at the
 * latest (failures are reported by each delete's own handler).
 */
export async function flushPendingDeletes(): Promise<void> {
  const runs = [...pending];
  if (runs.length === 0) return;
  const settledAll = Promise.all(runs.map((run) => run()));
  let timer: TimerHandle | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = clock.setTimeout(resolve, FLUSH_TIMEOUT_MS);
  });
  await Promise.race([settledAll, timeout]);
  if (timer !== undefined) clock.clearTimeout(timer);
}

function noop(): void {}

/** Items hidden while their delete waits out the Undo window. */
export interface HiddenItems {
  /** Ids no list shows: deleted, or inside their Undo window. */
  ids: string[];
  hide: (id: string) => void;
  show: (id: string) => void;
}

/** A store of {@link HiddenItems}, one per kind of item. */
export type HiddenSet = UseBoundStore<StoreApi<HiddenItems>>;

/**
 * A set of items a deferred delete hides (#6831, #7909). A delete hides the
 * item at once; Undo or a failed commit shows it again. A committed id stays:
 * ids are never reused, and a list that refreshes late still hides it.
 */
export function createHiddenSet(): HiddenSet {
  return create<HiddenItems>((set) => ({
    ids: [],
    hide: (id) => set((s) => (s.ids.includes(id) ? s : { ids: [...s.ids, id] })),
    show: (id) => set((s) => ({ ids: s.ids.filter((d) => d !== id) })),
  }));
}

/** `items` without the ones in `hiddenIds`. */
export function withoutHidden<T>(
  items: readonly T[],
  hiddenIds: readonly string[],
  idOf: (item: T) => string
): T[] {
  if (hiddenIds.length === 0) return items as T[];
  return items.filter((item) => !hiddenIds.includes(idOf(item)));
}

/** The items a list shows: all but the ones `hidden` holds. */
export function useWithoutHidden<T>(
  hidden: HiddenSet,
  items: readonly T[],
  idOf: (item: T) => string
): T[] {
  const ids = hidden((s) => s.ids);
  // `idOf` is a plain accessor; the list re-filters when items or ids change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => withoutHidden(items, ids, idOf), [items, ids]);
}

/** Options for {@link deleteWithUndo}. */
export interface DeleteWithUndoOptions {
  /** Hides the item at once (an Undo or a failed commit shows it again). */
  hidden: HiddenSet;
  id: string;
  /** Deletes it for good, once the Undo window ended. */
  commit: () => Promise<void>;
  /** The Undo toast's text. */
  message: string;
  /** Title of the toast when the commit fails. */
  failureTitle: string;
  /** Shown when Undo comes after the commit already ran. */
  alreadyDeleted: string;
  /** `data-testid` of the Undo toast. */
  testId?: string;
}

/**
 * Delete an item with Undo (#7909): hide it, commit the delete only once the
 * Undo window ends, and offer Undo meanwhile, which shows it again untouched.
 * A commit that fails shows the item again and says why.
 */
export function deleteWithUndo(opts: DeleteWithUndoOptions): DeferredDelete {
  const { hidden, id } = opts;
  hidden.getState().hide(id);
  const deferred = deferDelete(opts.commit);
  deferred.promise.catch((err: unknown) => {
    if (isDeleteUndone(err)) return;
    hidden.getState().show(id);
    toast.failure({ title: opts.failureTitle, reason: err });
  });
  showUndoToast(opts.message, {
    testId: opts.testId,
    onUndo: () => {
      if (deferred.cancel()) hidden.getState().show(id);
      else toast.error(opts.alreadyDeleted);
    },
  });
  return deferred;
}
