import { useSyncExternalStore } from "react";
import { clock } from "@/utils/clock";
import type { ToastAction } from "./toast";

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
  /** When it was raised (`clock.now()`). */
  at: number;
  /** Its button, until it was pressed (from the toast or from the history). */
  action?: ToastAction;
  /** Raised while the window was in the background, and not yet seen. */
  missed: boolean;
}

/** What {@link useToastHistory} returns. */
export interface ToastHistorySnapshot {
  /** Newest first. */
  entries: readonly ToastHistoryEntry[];
  /** How many entries arrived while the window was in the background, unseen. */
  missed: number;
  /** Whether the history panel is open. */
  open: boolean;
}

let snapshot: ToastHistorySnapshot = { entries: [], missed: 0, open: false };
const listeners = new Set<() => void>();
let nextKey = 0;

function publish(next: Omit<ToastHistorySnapshot, "missed">): void {
  snapshot = { ...next, missed: next.entries.filter((e) => e.missed).length };
  for (const listener of Array.from(listeners)) listener();
}

/** Whether the user is likely not looking at this window right now. */
function windowInBackground(): boolean {
  if (typeof document === "undefined") return false;
  return document.hidden || !document.hasFocus();
}

/** The toast's own button, plus marking the entry as acted on when pressed. */
function trackedAction(key: number, action: ToastAction): ToastAction {
  return {
    ...action,
    onClick: () => {
      dropAction(key);
      action.onClick();
    },
  };
}

/** Forget the button of entry `key`: it was pressed, its offer is used up. */
function dropAction(key: number): void {
  const at = snapshot.entries.findIndex((e) => e.key === key);
  if (at < 0 || !snapshot.entries[at].action) return;
  const entries = snapshot.entries.slice();
  entries[at] = { ...entries[at], action: undefined };
  publish({ ...snapshot, entries });
}

/** A toast to record. */
export interface ToastRecord {
  id: string | number;
  kind: ToastHistoryKind;
  message: string;
  description?: string;
  action?: ToastAction;
}

/**
 * Record a toast that went on screen. A toast re-raised under the same id (a
 * loading toast resolving, a "Closed 3 tabs" offer growing) replaces its older
 * entry and moves to the top. Returns the action to give the toast: the same
 * button, which also marks the entry as acted on when pressed.
 */
export function recordToast(record: ToastRecord): ToastAction | undefined {
  const key = ++nextKey;
  const action = record.action ? trackedAction(key, record.action) : undefined;
  const entry: ToastHistoryEntry = {
    key,
    id: record.id,
    kind: record.kind,
    message: record.message,
    description: record.description,
    at: clock.now(),
    action: record.action,
    missed: !snapshot.open && windowInBackground(),
  };
  const rest = snapshot.entries.filter((e) => e.id !== record.id);
  publish({ ...snapshot, entries: [entry, ...rest].slice(0, MAX_HISTORY) });
  return action;
}

/**
 * Press the button of history entry `key` (#6904): drops it from the entry and
 * runs it. The caller dismisses the toast, as pressing it there would.
 */
export function runHistoryAction(key: number): void {
  const entry = snapshot.entries.find((e) => e.key === key);
  const action = entry?.action;
  if (!action) return;
  dropAction(key);
  action.onClick();
}

/** Open the notification history panel; everything in it counts as seen. */
export function openNotificationHistory(): void {
  publish({
    open: true,
    entries: snapshot.entries.map((e) => (e.missed ? { ...e, missed: false } : e)),
  });
}

/** Close the notification history panel. */
export function closeNotificationHistory(): void {
  if (!snapshot.open) return;
  publish({ ...snapshot, open: false });
}

/** Empty the history (its Clear button). */
export function clearToastHistory(): void {
  publish({ ...snapshot, entries: [] });
}

/** Reset everything, the panel included (tests). */
export function resetToastHistory(): void {
  nextKey = 0;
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
