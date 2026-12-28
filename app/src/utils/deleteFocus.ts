import { clock, type TimerHandle } from "@/utils/clock";
import { rescueFocusAfterRemoval, type FocusTarget } from "@/utils/treeRowKeys";
import { UNDO_WINDOW_MS } from "@/utils/undoableDelete";

/** The rows of a sidebar list: every list's rows carry `role="treeitem"`. */
export const LIST_ROW_SELECTOR = '[role="treeitem"]';

/** How long after a delete an Undo still brings focus back: the Undo window and a margin. */
const RESTORE_WATCH_MS = UNDO_WINDOW_MS + 2000;
const RESTORE_POLL_MS = 50;

/** A list: the element itself, or a resolver for one that may be re-created. */
export type ListScope = Element | null | (() => Element | null);

/**
 * Where focus goes around one list delete (#9723), captured while the rows are
 * still rendered by {@link captureDeleteFocus} and followed by
 * {@link followDeleteFocus}.
 */
export interface DeleteFocus {
  /**
   * Where focus lands once the removed rows are gone: the focused row while it
   * is still rendered, then the next row, else the previous one, else the list.
   */
  readonly after: FocusTarget;
  /** The removed rows' `data-testid`s, so an Undo finds them again. */
  readonly restoreIds: readonly string[];
  /** The removed rows as they were rendered: a restored row is a new element. */
  readonly removedRows: readonly HTMLElement[];
  /** The row focus was on (or the first removed row): the one Undo returns to. */
  readonly anchorId: string;
  /** The list, looked up afresh. */
  readonly list: () => Element | null;
}

function resolver(scope: ListScope): () => Element | null {
  if (typeof scope === "function") return scope;
  return () => (scope?.isConnected ? scope : null);
}

/** The first action of an empty state shown in a list (#9846). */
const EMPTY_ACTION_SELECTOR = ".ui-empty--sidebar button:not(:disabled)";

/**
 * With no row left: the first action of the list's empty state, when it shows
 * one in place of the rows (#9846), else the list itself, focusable for the
 * purpose.
 */
function focusableList(list: Element | null): HTMLElement | null {
  if (!(list instanceof HTMLElement)) return null;
  const action = list.querySelector<HTMLElement>(EMPTY_ACTION_SELECTOR);
  if (action) return action;
  if (!list.hasAttribute("tabindex")) list.setAttribute("tabindex", "-1");
  return list;
}

/**
 * Capture where focus goes when the rows with `removedTestIds` are deleted from
 * `list`, the one focus path every sidebar list shares (#9723): the next row
 * after the deleted ones, else the previous one, else the empty state's first
 * action, else the list itself. Call it
 * when the delete is requested, while the rows are still rendered.
 *
 * The anchor is the deleted row that holds focus (a keyboard delete), else the
 * first deleted row (a menu delete). Rows are found by `data-testid`, so the
 * caller names them as its tests do.
 *
 * @returns `undefined` when the list or none of the rows is rendered.
 */
export function captureDeleteFocus(
  list: ListScope,
  removedTestIds: readonly string[],
  selector = LIST_ROW_SELECTOR
): DeleteFocus | undefined {
  const resolve = resolver(list);
  const initial = resolve();
  if (!initial) return undefined;
  const rows = Array.from(initial.querySelectorAll<HTMLElement>(selector));
  const ids = new Set(removedTestIds);
  const removed = rows.filter((row) => ids.has(row.dataset.testid ?? ""));
  if (removed.length === 0) return undefined;
  const active = initial.ownerDocument.activeElement;
  const anchor = removed.find((row) => row.contains(active)) ?? removed[0];
  const anchorIndex = rows.indexOf(anchor);
  const gone = (row: HTMLElement) => removed.some((r) => r === row || r.contains(row));
  const next = rows.slice(anchorIndex + 1).filter((row) => !gone(row));
  const previous = rows
    .slice(0, anchorIndex)
    .filter((row) => !gone(row))
    .reverse();
  // Where the next row stands once the deleted ones are gone.
  const position = rows.slice(0, anchorIndex).filter((row) => !gone(row)).length;

  const target = () => {
    if (anchor.isConnected) return anchor;
    const current = resolve();
    if (!current?.isConnected) return null;
    const kept = next.find((row) => row.isConnected) ?? previous.find((row) => row.isConnected);
    if (kept) return kept;
    // The rows were re-created: the row now at the next row's place.
    const fresh = Array.from(current.querySelectorAll<HTMLElement>(selector));
    if (fresh.length > 0) return fresh[Math.min(position, fresh.length - 1)];
    return focusableList(current);
  };
  const after: FocusTarget = Object.assign(target, {
    row: anchor,
    scope: () => {
      const current = resolve();
      return current?.isConnected ? current : null;
    },
  });
  return {
    after,
    restoreIds: removed.map((row) => row.dataset.testid ?? ""),
    removedRows: removed,
    anchorId: anchor.dataset.testid ?? "",
    list: resolve,
  };
}

/** The one restore watch that may be running: focus is global. */
let activeRestore: { cancel: () => void } | null = null;

/**
 * Bring focus to a restored row after Undo (#9723). It acts once a removed row
 * shows again as a new element, and only while focus is lost: on `<body>`, in
 * the Undo toast, or still on the row the delete moved it to. It never takes
 * focus from something the user moved to, and ends after the Undo window.
 */
function watchRestore(focus: DeleteFocus): { cancel: () => void } {
  activeRestore?.cancel();
  const deadline = clock.now() + RESTORE_WATCH_MS;
  let timer: TimerHandle | undefined;
  let done = false;
  const watch = { cancel: () => stop() };

  function stop() {
    if (done) return;
    done = true;
    clock.clearTimeout(timer);
    if (activeRestore === watch) activeRestore = null;
  }

  function restoredRows(list: Element): HTMLElement[] {
    const ids = new Set(focus.restoreIds);
    return Array.from(list.querySelectorAll<HTMLElement>("[data-testid]")).filter(
      (el) => ids.has(el.dataset.testid ?? "") && !focus.removedRows.includes(el)
    );
  }

  function focusLost(doc: Document): boolean {
    const active = doc.activeElement;
    if (!active || active === doc.body) return true;
    if (active.closest("[data-sonner-toaster], [data-sonner-toast]")) return true;
    // Still where the delete put it: the Undo puts back what the user was on.
    return active === focus.after();
  }

  function check() {
    if (done) return;
    const list = focus.list();
    const restored = list ? restoredRows(list) : [];
    if (restored.length > 0) {
      const doc = restored[0].ownerDocument;
      if (focusLost(doc)) {
        const row = restored.find((el) => el.dataset.testid === focus.anchorId) ?? restored[0];
        row.focus();
      }
      return stop();
    }
    if (clock.now() >= deadline) return stop();
    timer = clock.setTimeout(check, RESTORE_POLL_MS);
  }

  activeRestore = watch;
  timer = clock.setTimeout(check, 0);
  return watch;
}

/**
 * Follow a captured {@link DeleteFocus} once the delete runs: move focus to the
 * neighbouring row when the deleted rows go (`rescueFocusAfterRemoval`), and
 * back to a restored row after Undo.
 *
 * @param settled - Settles once the delete was applied or failed, if known.
 */
export function followDeleteFocus(focus: DeleteFocus, settled?: PromiseLike<unknown> | void): void {
  rescueFocusAfterRemoval(focus.after, { settled });
  watchRestore(focus);
}
