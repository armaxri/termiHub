import { useSyncExternalStore } from "react";
import { clock } from "@/utils/clock";
import { attentionWindow, requestWindowAttention } from "@/utils/windowAttention";
import type { ToastAction } from "./toast";
import type { ToastGlyph } from "./toastGlyphs";
import { onStackVisibility } from "./toastStackModel";

/**
 * The session's notification history (#6904): the last toasts that reached the
 * toast stack, so a toast that went while the user looked elsewhere can be read
 * again, and its button pressed while it is still on offer.
 *
 * It lives in memory only: it is bounded to {@link MAX_HISTORY} entries and
 * starts empty on every launch. Nothing of it is written to disk, so message
 * text that names hosts or paths is never persisted.
 *
 * The toast helpers feed it: errors and warnings always, success/info toasts when they go to
 * the toast stack (background events and undo offers, #5859). Feedback a dialog
 * shows in its own status line and loading toasts are not recorded; a loading
 * toast is recorded once it resolves into a result.
 *
 * The bell counts what nobody saw (#8553): entries raised while the window was
 * in the background, and failures and warnings the toast stack holds out of
 * view (past its visible limit), also with the window in front. Opening the
 * panel counts everything as seen.
 *
 * A failure or warning raised while the window is in the background also asks
 * the OS for attention (#9494): the dock icon bounces, the taskbar button
 * flashes, through the shared, rate-limited {@link requestWindowAttention}.
 * This is the one place every background failure toast asks; success and info
 * never do.
 */

/** At most this many notifications are kept; the oldest go first. */
export const MAX_HISTORY = 50;

/** The intent of a recorded notification. */
export type ToastHistoryKind = "success" | "info" | "warning" | "error";

/** One notification in the history. */
export interface ToastHistoryEntry {
  /** Unique key of this entry (a toast id can be re-raised and recorded again). */
  key: number;
  /** The toast's id, to dismiss it or ask whether its offer still stands. */
  id: string | number;
  kind: ToastHistoryKind;
  message: string;
  description?: string;
  /** The lines behind its "Details" disclosure (#7197), drawn the same way in its row (#9109). */
  details?: readonly string[];
  /** When it was last raised (`clock.now()`). */
  at: number;
  /**
   * How many times the same notification (kind, message, description and
   * details) was raised (#9109): repeats fold into one row, shown as "×N".
   */
  count: number;
  /** Its button, until it or its decline was pressed (from the toast or from the history). */
  action?: ToastAction;
  /** Its decline-slot button (#9110), until it or the action was pressed. */
  cancel?: ToastAction;
  /** Its link under the description ("Show", "Show output"); pressing it leaves the offer. */
  link?: ToastAction;
  /** The meaning glyph it drew in place of its kind's (#8561), drawn in its row too. */
  glyph?: ToastGlyph;
  /** Raised while the window was in the background, and not yet seen. */
  missed: boolean;
  /**
   * The panel was open when it came or has been opened since (#8553): a
   * failure out of view on the toast stack no longer counts as unseen.
   */
  seen: boolean;
  /**
   * Nobody had seen it when the panel was last opened (#9232): the bell counted
   * it, so its row carries a "New" mark until the panel is opened again.
   */
  fresh?: boolean;
}

/** What {@link useToastHistory} returns. */
export interface ToastHistorySnapshot {
  /** Newest first. */
  entries: readonly ToastHistoryEntry[];
  /**
   * How many entries nobody saw: those that arrived while the window was in
   * the background, and failures/warnings held out of view on the toast stack
   * since the panel was last opened (#8553).
   */
  missed: number;
  /** How many of {@link missed} are failures (errors), for the bell's tone. */
  missedFailures: number;
  /** Whether the history panel is open. */
  open: boolean;
}

let snapshot: ToastHistorySnapshot = { entries: [], missed: 0, missedFailures: 0, open: false };
const listeners = new Set<() => void>();
let nextKey = 0;
/** Ids of the failures/warnings the toast stack holds out of view (#8553). */
let hiddenFailureIds: ReadonlySet<string | number> = new Set();

/** Whether nobody saw `entry`: missed in the background, or a failure held out of view. */
function unseen(entry: ToastHistoryEntry): boolean {
  return entry.missed || (!entry.seen && hiddenFailureIds.has(entry.id));
}

function publish(next: Omit<ToastHistorySnapshot, "missed" | "missedFailures">): void {
  const missed = next.entries.filter(unseen);
  snapshot = {
    ...next,
    missed: missed.length,
    missedFailures: missed.filter((e) => e.kind === "error").length,
  };
  for (const listener of Array.from(listeners)) listener();
}

/**
 * The failures/warnings the toast stack holds out of view changed (#8553):
 * they count as unseen until the panel is opened.
 */
function syncHiddenFailures(hiddenFailures: readonly (string | number)[]): void {
  if (
    hiddenFailures.length === hiddenFailureIds.size &&
    hiddenFailures.every((id) => hiddenFailureIds.has(id))
  ) {
    return;
  }
  hiddenFailureIds = new Set(hiddenFailures);
  publish(snapshot);
}

onStackVisibility(syncHiddenFailures);

/** Whether the user is likely not looking at this window right now. */
function windowInBackground(): boolean {
  if (typeof document === "undefined") return false;
  return document.hidden || !attentionWindow().isFocused();
}

/** Whether a toast of `kind` asks the OS for attention when the window is in the background. */
function asksForAttention(kind: ToastHistoryKind): boolean {
  return kind === "error" || kind === "warning";
}

/** The toast's own button, plus marking the entry as acted on when pressed. */
function trackedAction(key: number, action: ToastAction | undefined): ToastAction | undefined {
  if (!action) return undefined;
  return {
    ...action,
    onClick: () => {
      dropActions(key);
      action.onClick();
    },
  };
}

/**
 * Forget the buttons of entry `key`: one was pressed, so the offer is used up.
 * Pressing either the action or its decline closes the toast, so both go.
 */
function dropActions(key: number): void {
  const at = snapshot.entries.findIndex((e) => e.key === key);
  if (at < 0) return;
  const entry = snapshot.entries[at];
  if (!entry.action && !entry.cancel) return;
  const entries = snapshot.entries.slice();
  entries[at] = { ...entry, action: undefined, cancel: undefined };
  publish({ ...snapshot, entries });
}

/** A toast to record. */
export interface ToastRecord {
  id: string | number;
  kind: ToastHistoryKind;
  message: string;
  description?: string;
  details?: readonly string[];
  action?: ToastAction;
  cancel?: ToastAction;
  link?: ToastAction;
  glyph?: ToastGlyph;
  /**
   * The toast stack folded this repeat into the toast already showing under
   * `id` (#9228): it counts as one more raise of that entry.
   */
  repeat?: true;
}

/** The buttons to give the recorded toast, see {@link recordToast}. */
export interface RecordedButtons {
  action?: ToastAction;
  cancel?: ToastAction;
}

/** What makes two notifications the same: their kind and their words. */
export interface NotificationText {
  kind: ToastHistoryKind;
  message: string;
  description?: string;
  details?: readonly string[];
}

/**
 * Whether `a` says the same as `b`, so one is a repeat of the other (#9109):
 * the same kind, message, description and details. Recent notifications folds
 * such repeats into one row, and the toast stack into one toast (#9228).
 */
export function sameNotification(a: NotificationText, b: NotificationText): boolean {
  const lines = (d: readonly string[] | undefined) => (d ?? []).join("\n");
  return (
    a.kind === b.kind &&
    a.message === b.message &&
    (a.description ?? "") === (b.description ?? "") &&
    lines(a.details) === lines(b.details)
  );
}

/**
 * The count `record` gives its own id's entry: the same notification re-raised
 * in place keeps its count, one more when the toast stack folded a repeat into
 * it (#9228); anything else starts at one.
 */
function sameIdCount(sameId: ToastHistoryEntry | undefined, record: ToastRecord): number {
  if (!sameId || !sameNotification(sameId, record)) return 1;
  return sameId.count + (record.repeat ? 1 : 0);
}

/**
 * Record a toast that went on screen. A toast re-raised under the same id (a
 * loading toast resolving, a "Closed 3 tabs" offer growing) replaces its older
 * entry and moves to the top. A repeat of an entry already listed, raised
 * under another id (a flapping agent, a retried connect), folds into it
 * (#9109): one row, moved to the top, counting the repeats, with the newest
 * buttons. Returns the buttons to give the toast: the same ones, which also
 * mark the entry as acted on when pressed.
 */
export function recordToast(record: ToastRecord): RecordedButtons {
  const key = ++nextKey;
  const sameId = snapshot.entries.find((e) => e.id === record.id);
  const repeat = snapshot.entries.find((e) => e.id !== record.id && sameNotification(e, record));
  const missed = !snapshot.open && windowInBackground();
  const entry: ToastHistoryEntry = {
    key,
    id: record.id,
    kind: record.kind,
    message: record.message,
    ...(record.description !== undefined ? { description: record.description } : {}),
    ...(record.details && record.details.length > 0 ? { details: record.details } : {}),
    at: clock.now(),
    count: (repeat?.count ?? 0) + sameIdCount(sameId, record),
    action: record.action,
    ...(record.cancel ? { cancel: record.cancel } : {}),
    ...(record.link ? { link: record.link } : {}),
    ...(record.glyph ? { glyph: record.glyph } : {}),
    missed: missed || Boolean(repeat?.missed),
    seen: snapshot.open,
  };
  const rest = snapshot.entries.filter((e) => e.id !== record.id && e !== repeat);
  publish({ ...snapshot, entries: [entry, ...rest].slice(0, MAX_HISTORY) });
  if (missed && asksForAttention(record.kind)) requestWindowAttention();
  return { action: trackedAction(key, record.action), cancel: trackedAction(key, record.cancel) };
}

/**
 * Press the button of history entry `key` (#6904), its action or its decline
 * (`slot`): drops the entry's buttons and runs it. The caller dismisses the toast, as pressing it there would.
 */
export function runHistoryAction(key: number, slot: "action" | "cancel" = "action"): void {
  const entry = snapshot.entries.find((e) => e.key === key);
  const action = entry?.[slot];
  if (!action) return;
  dropActions(key);
  action.onClick();
}

/**
 * Open the notification history panel; everything in it counts as seen. The
 * entries the bell counted as unseen are kept as `fresh` (#9232), so their
 * rows say "New"; the marks clear the next time the panel opens.
 */
export function openNotificationHistory(): void {
  if (snapshot.open) return;
  publish({
    open: true,
    entries: snapshot.entries.map((e) => {
      const fresh = unseen(e);
      if (!fresh && !e.fresh && !e.missed && e.seen) return e;
      return { ...e, missed: false, seen: true, fresh };
    }),
  });
}

/** Close the notification history panel. */
export function closeNotificationHistory(): void {
  if (!snapshot.open) return;
  publish({ ...snapshot, open: false });
}

/**
 * Empty the history (its Clear button). Entries for which `keep` holds stay
 * (#9232: rows whose Retry or Restart still stands).
 */
export function clearToastHistory(keep?: (entry: ToastHistoryEntry) => boolean): void {
  publish({ ...snapshot, entries: keep ? snapshot.entries.filter(keep) : [] });
}

/** Reset everything, the panel included (tests). */
export function resetToastHistory(): void {
  nextKey = 0;
  hiddenFailureIds = new Set();
  publish({ entries: [], open: false });
}

/** The current history, outside React. */
export function getToastHistory(): ToastHistorySnapshot {
  return snapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The notification history, re-rendering on every change. */
export function useToastHistory(): ToastHistorySnapshot {
  return useSyncExternalStore(subscribe, getToastHistory, getToastHistory);
}
