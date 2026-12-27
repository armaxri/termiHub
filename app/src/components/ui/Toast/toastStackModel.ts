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
 *
 * A toast with a button is never collapsed behind "+N more" while a toast
 * without one, of no higher rank, is in view (#8878): {@link makeWayCandidate}
 * names that toast, and `toast.ts` holds it back the same way. So the
 * workspace import's "Review…" notice stays in view, and the plain warning
 * raised right after it waits behind "+N more" (a failure among the held,
 * counted as one) until there is room.
 */

/** At most this many toasts show at once in the usual bottom-right stack. */
export const VISIBLE_TOASTS = 3;

/**
 * Below this much room for the stack (#8766), in layout px from the window's
 * top to the stack's bottom edge, the bottom-right stack shows
 * {@link SHORT_VISIBLE_TOASTS} toast and a "+N more" row instead of three.
 * Three ordinary toasts stand about 330 px tall: in an 800x600 window (about
 * 560 px of room, a terminal area of about 520 px) they covered most of the
 * terminal, right where the prompt is. A 1280x720 window (about 680 px) keeps
 * three. Layout px, so 125 % or 150 % interface zoom shortens the room too
 * (an 800 px tall window at 125 % has about 600).
 */
export const SHORT_STACK_ROOM = 640;

/** How many toasts a short window's stack shows until "+N more" expands it (#8766). */
export const SHORT_VISIBLE_TOASTS = 1;

/** What decides the stack's capacity (#8766). */
export interface StackCapacityInput {
  /** Room for the stack, layout px from the window's top to the stack's bottom. */
  room: number;
  /** Docked over a dialog or pinned above a form: one compact toast. */
  compact: boolean;
  /** The user pressed "+N more" in a short window to see the stack in full. */
  expanded: boolean;
}

/**
 * How many toasts the stack shows at once (#8766): one while docked or pinned,
 * {@link SHORT_VISIBLE_TOASTS} while the room is under {@link SHORT_STACK_ROOM}
 * and the user has not expanded it, else {@link VISIBLE_TOASTS}. The ranking
 * ({@link holdBackCandidate}) works the same at every capacity, so a failure
 * is still never pushed out of view by a plain toast, and the "+N more" row
 * counts every toast out of view, and how many of them failed.
 */
export function stackCapacityFor({ room, compact, expanded }: StackCapacityInput): number {
  if (compact) return 1;
  if (expanded) return VISIBLE_TOASTS;
  return Number.isFinite(room) && room < SHORT_STACK_ROOM ? SHORT_VISIBLE_TOASTS : VISIBLE_TOASTS;
}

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
  /**
   * It carries a button (an action or a cancel): an undo offer, or a failure
   * or warning with a button. Kept in view ahead of toasts without one (#8878).
   */
  actionable?: boolean;
}

/** What the toast hub needs to show a "+N more" row. */
export interface StackOverflow {
  /** Toasts not in view: past the visible limit, or held back. */
  hidden: number;
  /** How many of those are failures or warnings. */
  hiddenFailures: number;
  /**
   * How many toasts "Dismiss all" takes down (#9499): every toast on the stack
   * or held back, except loading toasts (work in progress keeps its toast).
   */
  dismissable: number;
  /**
   * The user expanded a short window's stack with "+N more" (#8766). It stays
   * expanded until the stack is empty again.
   */
  expanded: boolean;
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

/** Rank of a kind for {@link makeWayCandidate}: failure, then loading or offer, then plain. */
const KIND_RANK: Record<StackKind, number> = { failure: 2, loading: 1, offer: 1, plain: 0 };

/**
 * The toast without a button to take off the stack so a toast with a button
 * comes into view (#8878), or null. While a toast with a button is out of
 * view, the oldest toast in view that has none, of no higher rank, makes way:
 * a warning without a button for a warning with Review…, a plain confirmation
 * for an undo offer, but never a failure for an offer. A loading toast is
 * never taken off (it resolves in place).
 */
export function makeWayCandidate(
  entries: readonly StackEntry[],
  capacity: number
): StackEntry | null {
  const { visible, hidden } = splitStack(entries, capacity);
  let rank = -1;
  for (const e of hidden) if (e.actionable) rank = Math.max(rank, KIND_RANK[e.kind]);
  if (rank < 0) return null;
  for (let i = visible.length - 1; i >= 0; i--) {
    const v = visible[i];
    if (!v.actionable && v.kind !== "loading" && KIND_RANK[v.kind] <= rank) return v;
  }
  return null;
}

let entries: StackEntry[] = [];
let capacity = VISIBLE_TOASTS;
let heldCount = 0;
/** Ids of the held toasts that are failures or warnings (#8878). */
let heldFailureIds: readonly (string | number)[] = [];
let expanded = false;
let overflow: StackOverflow = { hidden: 0, hiddenFailures: 0, dismissable: 0, expanded: false };
const listeners = new Set<() => void>();
/** Told the ids of the failures out of view after every change. */
let visibilityListener: ((hiddenFailures: readonly (string | number)[]) => void) | null = null;

function publish(): void {
  // An expanded stack collapses again once nothing is on it (#8766).
  if (expanded && entries.length === 0 && heldCount === 0) expanded = false;
  const { hidden } = splitStack(entries, capacity);
  const hiddenFailures = [
    ...hidden.filter((e) => e.kind === "failure").map((e) => e.id),
    ...heldFailureIds,
  ];
  const next: StackOverflow = {
    hidden: hidden.length + heldCount,
    hiddenFailures: hiddenFailures.length,
    dismissable: entries.filter((e) => e.kind !== "loading").length + heldCount,
    expanded,
  };
  visibilityListener?.(hiddenFailures);
  if (
    next.hidden === overflow.hidden &&
    next.hiddenFailures === overflow.hiddenFailures &&
    next.dismissable === overflow.dismissable &&
    next.expanded === overflow.expanded
  ) {
    return;
  }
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
  heldFailureIds = [];
  expanded = false;
  publish();
}

/**
 * How many toasts are held back right now (`toast.ts`), and which of them are
 * failures or warnings (#8878).
 */
export function setStackHeldCount(
  count: number,
  failureIds: readonly (string | number)[] = []
): void {
  if (
    count === heldCount &&
    failureIds.length === heldFailureIds.length &&
    failureIds.every((id, i) => heldFailureIds[i] === id)
  ) {
    return;
  }
  heldCount = count;
  heldFailureIds = failureIds;
  publish();
}

/**
 * Expand a short window's stack to {@link VISIBLE_TOASTS} (#8766), as its
 * "+N more" row does; it collapses again by itself once the stack is empty.
 */
export function setStackExpanded(next: boolean): void {
  if (next === expanded) return;
  expanded = next;
  publish();
}

/**
 * How many toasts the stack shows at once ({@link stackCapacityFor}, set by the
 * toast hub): {@link VISIBLE_TOASTS}, one in a short window until expanded, or
 * one while it is docked over a dialog or pinned above a form.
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

/** The ids of the failures and warnings held back right now (#8878). */
export function getStackHeldFailureIds(): readonly (string | number)[] {
  return heldFailureIds;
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
