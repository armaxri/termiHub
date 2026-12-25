import { useSyncExternalStore } from "react";

/**
 * What the toast stack holds right now, in sonner's order (#8553).
 *
 * sonner shows at most {@link VISIBLE_TOASTS} toasts, newest first, and keeps
 * the rest in its list without a slot. It does not say which toasts it holds
 * back, so the toast helpers (`toast.ts`) mirror every toast they put on the
 * stack here: a new one goes in front, one updated in place keeps its place,
 * and one that closed (by its close button, its button, its timer or a dismiss)
 * leaves. From that mirror the toast hub knows how many toasts are out of view
 * and shows a "+N more" row, and the bell counts the failures nobody saw.
 *
 * Ranking (#8553): a failure or warning is never pushed out of view by a newer
 * plain success/info toast. {@link holdBackCandidate} names the plain toast to
 * take off the stack instead; `toast.ts` holds it back until there is room or
 * its lifetime runs out. An undo offer and a loading toast are not held back
 * (an offer is gone once its moment passes), so a failure behind three of them
 * stays out of view, counted by the "+N more" row.
 */

/** At most this many toasts show at once in the usual bottom-right stack. */
export const VISIBLE_TOASTS = 3;

/**
 * How a toast on the stack ranks: a failure (an error or a warning) first, then
 * a loading toast or an offer (a success/info toast with a button), then a
 * plain success/info confirmation, the only kind that is held back.
 */
export type StackKind = "failure" | "loading" | "offer" | "plain";

/** One toast on the stack. */
export interface StackEntry {
  /** The id sonner shows it under (`toast.ts` moves dismissed ids, #5904). */
  sonnerId: string | number;
  /** The id the caller knows it by, as the notification history records it. */
  id: string | number;
  kind: StackKind;
}

/** What the toast hub needs to show a "+N more" row. */
export interface StackOverflow {
  /** Toasts not in view: past the visible limit, or held back. */
  hidden: number;
  /** How many of those are failures or warnings. */
  hiddenFailures: number;
}

/** The toasts in view and out of view of `entries` (newest first) at `capacity`. */
export function splitStack(
  entries: readonly StackEntry[],
  capacity: number
): { visible: StackEntry[]; hidden: StackEntry[] } {
  const cap = Math.max(1, capacity);
  return { visible: entries.slice(0, cap), hidden: entries.slice(cap) };
}

/**
 * The plain toast to take off the stack so a failure comes into view, or null
 * when no failure is out of view or no plain toast is in view. The oldest plain
 * toast in view goes first: the newest is the one the user most likely still
 * reads.
 */
export function holdBackCandidate(
  entries: readonly StackEntry[],
  capacity: number
): StackEntry | null {
  const { visible, hidden } = splitStack(entries, capacity);
  if (!hidden.some((e) => e.kind === "failure")) return null;
  for (let i = visible.length - 1; i >= 0; i--) {
    if (visible[i].kind === "plain") return visible[i];
  }
  return null;
}

let entries: StackEntry[] = [];
let capacity = VISIBLE_TOASTS;
let heldCount = 0;
let overflow: StackOverflow = { hidden: 0, hiddenFailures: 0 };
const listeners = new Set<() => void>();
/** Told the ids of the failures out of view after every change. */
let visibilityListener: ((hiddenFailures: readonly (string | number)[]) => void) | null = null;

function publish(): void {
  const { hidden } = splitStack(entries, capacity);
  const hiddenFailures = hidden.filter((e) => e.kind === "failure");
  const next: StackOverflow = {
    hidden: hidden.length + heldCount,
    hiddenFailures: hiddenFailures.length,
  };
  visibilityListener?.(hiddenFailures.map((e) => e.id));
  if (next.hidden === overflow.hidden && next.hiddenFailures === overflow.hiddenFailures) return;
  overflow = next;
  for (const listener of Array.from(listeners)) listener();
}

/** Register the one listener told which failures are out of view (the history). */
export function onStackVisibility(listener: typeof visibilityListener): void {
  visibilityListener = listener;
}

/** A toast went on the stack, or was updated in place under `sonnerId`. */
export function stackShow(entry: StackEntry): void {
  const at = entries.findIndex((e) => e.sonnerId === entry.sonnerId);
  if (at >= 0) {
    entries = entries.slice();
    entries[at] = entry;
  } else {
    entries = [entry, ...entries];
  }
  publish();
}

/** The toast shown under `sonnerId` closed. */
export function stackRemove(sonnerId: string | number): void {
  const next = entries.filter((e) => e.sonnerId !== sonnerId);
  if (next.length === entries.length) return;
  entries = next;
  publish();
}

/** Every toast closed. */
export function stackClear(): void {
  entries = [];
  heldCount = 0;
  publish();
}

/** How many plain toasts are held back right now (`toast.ts`). */
export function setStackHeldCount(count: number): void {
  if (count === heldCount) return;
  heldCount = count;
  publish();
}

/**
 * How many toasts the stack shows at once: {@link VISIBLE_TOASTS}, or one while
 * it is docked over a dialog or pinned above a form (set by the toast hub).
 */
export function setStackCapacity(next: number): void {
  if (next === capacity) return;
  capacity = next;
  publish();
}

/** The stack's capacity right now. */
export function getStackCapacity(): number {
  return capacity;
}

/** The toasts on the stack, newest first. */
export function getStackEntries(): readonly StackEntry[] {
  return entries;
}

/** How many toasts are out of view right now, outside React. */
export function getStackOverflow(): StackOverflow {
  return overflow;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How many toasts are out of view, re-rendering when it changes. */
export function useStackOverflow(): StackOverflow {
  return useSyncExternalStore(subscribe, getStackOverflow, getStackOverflow);
}
