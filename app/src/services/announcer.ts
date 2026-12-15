/**
 * The app-level screen reader announcer service (#6595).
 *
 * One visually hidden polite region and one assertive region are mounted once
 * in `App.tsx` (`ui/Announcer`). Code that learns about a change the user
 * cannot see — a background tab's session ended, an agent dropped or came back
 * — calls {@link announce} (or {@link enqueueAnnouncement} for a groupable
 * item), and the announcer speaks it. It never shows a toast and never changes
 * anything visible.
 *
 * Bursts are coalesced: every announcement raised within
 * {@link ANNOUNCE_COALESCE_MS} of the first one is folded into a single
 * sentence, so ten tabs dropping at once is one utterance ("10 background tabs
 * disconnected: …"), not ten. A composed sentence identical to one spoken in
 * the last {@link ANNOUNCE_REPEAT_SUPPRESS_MS} is dropped, so a flapping link
 * does not repeat itself.
 *
 * Callers own the "would anyone else say this?" rule: announce only what no
 * visible overlay, toast or dialog already says (see `statusAnnouncements`).
 */
import type { LiveRegionPoliteness } from "@/components/ui/LiveRegion";
import { clock, type TimerHandle } from "@/utils/clock";

/** How long a burst is collected before it is spoken as one sentence. */
export const ANNOUNCE_COALESCE_MS = 1000;
/** How long an identical sentence is suppressed after it was spoken. */
export const ANNOUNCE_REPEAT_SUPPRESS_MS = 10_000;
/** How many names a grouped announcement lists before "and N more". */
const MAX_LISTED_NAMES = 3;

/** One pending announcement. */
export interface AnnouncementItem {
  /** The full sentence when spoken on its own (no trailing period needed). */
  text: string;
  politeness: LiveRegionPoliteness;
  /**
   * Deduplication key: a later item with the same key in the same burst
   * replaces the earlier one (an agent that drops and comes back within the
   * burst is spoken once, in its latest state). Defaults to the text.
   */
  key?: string;
  /**
   * Makes the item groupable: items of one burst with the same `noun` and
   * `verb` fold into one sentence listing their names ("3 background tabs
   * disconnected: web, db and api").
   */
  group?: {
    /** Singular noun for the folded sentence, e.g. "background tab". */
    noun: string;
    /** What happened, e.g. "disconnected". */
    verb: string;
    /** The item's name in the folded list, e.g. the tab title. */
    name: string;
  };
}

/** A composed announcement ready to be written into a live region. */
export interface ComposedAnnouncement {
  message: string;
  politeness: LiveRegionPoliteness;
}

type AnnouncementListener = (announcement: ComposedAnnouncement) => void;

const listeners = new Set<AnnouncementListener>();
let pending: AnnouncementItem[] = [];
let flushTimer: TimerHandle | undefined;
/** Sentence → when it was last spoken, for repeat suppression. */
const recentlySpoken = new Map<string, number>();

/** Drop a trailing period so sentences can be joined uniformly. */
function stripPeriod(text: string): string {
  return text.trim().replace(/[.]+$/, "");
}

/** "a", "a and b", "a, b and c", "a, b, c and 2 more". */
function listNames(names: string[]): string {
  if (names.length <= MAX_LISTED_NAMES) {
    if (names.length === 1) return names[0];
    return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  }
  const rest = names.length - MAX_LISTED_NAMES;
  return `${names.slice(0, MAX_LISTED_NAMES).join(", ")} and ${rest} more`;
}

/**
 * Fold one burst of items into a single sentence (pure).
 *
 * Items are deduplicated by key (the latest wins, at the position of the
 * first), groupable items with the same noun and verb are folded into one
 * clause, and the result is assertive when any item is. Returns `null` for an
 * empty burst.
 */
export function composeAnnouncements(items: AnnouncementItem[]): ComposedAnnouncement | null {
  const byKey = new Map<string, AnnouncementItem>();
  for (const item of items) {
    const key = item.key ?? item.text;
    // Delete first so a replaced item moves to its latest position: the
    // sentence then ends on the newest news.
    byKey.delete(key);
    byKey.set(key, item);
  }
  const unique = [...byKey.values()];
  if (unique.length === 0) return null;

  const clauses: string[] = [];
  const groups = new Map<string, { index: number; items: AnnouncementItem[] }>();
  for (const item of unique) {
    if (!item.group) {
      clauses.push(stripPeriod(item.text));
      continue;
    }
    const groupKey = `${item.group.noun}\u0000${item.group.verb}`;
    const existing = groups.get(groupKey);
    if (existing) {
      existing.items.push(item);
    } else {
      groups.set(groupKey, { index: clauses.length, items: [item] });
      clauses.push(""); // placeholder, filled below
    }
  }
  for (const { index, items: grouped } of groups.values()) {
    if (grouped.length === 1) {
      clauses[index] = stripPeriod(grouped[0].text);
      continue;
    }
    const { noun, verb } = grouped[0].group!;
    const names = grouped.map((i) => i.group!.name);
    clauses[index] = `${grouped.length} ${noun}s ${verb}: ${listNames(names)}`;
  }

  const politeness: LiveRegionPoliteness = unique.some((i) => i.politeness === "assertive")
    ? "assertive"
    : "polite";
  return { message: `${clauses.join(". ")}.`, politeness };
}

/** Speak everything collected in the current burst. */
function flush(): void {
  flushTimer = undefined;
  const burst = pending;
  pending = [];
  const composed = composeAnnouncements(burst);
  if (!composed) return;
  const now = clock.now();
  for (const [sentence, at] of recentlySpoken) {
    if (now - at >= ANNOUNCE_REPEAT_SUPPRESS_MS) recentlySpoken.delete(sentence);
  }
  if (recentlySpoken.has(composed.message)) return;
  recentlySpoken.set(composed.message, now);
  for (const listener of listeners) listener(composed);
}

/**
 * Queue a (possibly groupable) announcement. It is spoken, folded with the
 * rest of its burst, {@link ANNOUNCE_COALESCE_MS} after the burst's first item.
 */
export function enqueueAnnouncement(item: AnnouncementItem): void {
  if (!item.text.trim()) return;
  pending.push(item);
  flushTimer ??= clock.setTimeout(flush, ANNOUNCE_COALESCE_MS);
}

/**
 * Announce `message` to screen readers through the app-level announcer.
 * `assertive` interrupts — reserve it for failures and drops the user must
 * know about; `polite` (default) waits for a pause. Nothing visible changes.
 */
export function announce(
  message: string,
  politeness: LiveRegionPoliteness = "polite",
  options: { key?: string } = {}
): void {
  enqueueAnnouncement({ text: message, politeness, key: options.key });
}

/**
 * Subscribe to composed announcements. The `ui/Announcer` regions mounted in
 * `App.tsx` are the one production subscriber. Returns an unsubscribe.
 */
export function onAnnouncement(listener: AnnouncementListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Forget pending items, timers and the repeat history (test isolation).
 *
 * @internal Test-only hook; no production code calls it.
 */
export function resetAnnouncerForTest(): void {
  if (flushTimer !== undefined) clock.clearTimeout(flushTimer);
  flushTimer = undefined;
  pending = [];
  recentlySpoken.clear();
  listeners.clear();
}
