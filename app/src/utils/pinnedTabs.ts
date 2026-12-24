/**
 * Pinned tabs (#7060): a pinned tab sits at the start of its panel's strip, so
 * a panel's tabs are always its pinned ones first, then the rest. These helpers
 * keep that order on every move and tell the bulk-close items what they keep.
 */
import type { TerminalTab } from "@/types/terminal";
import { splitTabCounter } from "@/utils/tabTitleTruncation";

/** Whether `tab` is pinned. */
export function isPinned(tab: Pick<TerminalTab, "pinned">): boolean {
  return tab.pinned === true;
}

/** How many of `tabs` are pinned. */
export function pinnedCount(tabs: readonly Pick<TerminalTab, "pinned">[]): number {
  let n = 0;
  for (const tab of tabs) if (isPinned(tab)) n++;
  return n;
}

/**
 * The index a moved tab may take in a strip whose other tabs are `others`
 * (the strip without the moved tab): a pinned tab stays among the pinned ones,
 * an unpinned tab after them. A drag past the boundary stops at it.
 */
export function clampToPinGroup(
  others: readonly Pick<TerminalTab, "pinned">[],
  pinned: boolean,
  index: number
): number {
  const boundary = pinnedCount(others);
  const within = Math.max(0, Math.min(index, others.length));
  return pinned ? Math.min(within, boundary) : Math.max(within, boundary);
}

/** What one bulk-close item would close, and how many pinned tabs it keeps. */
export interface BulkCloseCount {
  close: number;
  keepsPinned: number;
}

/** The counts behind Close others / Close tabs to the right / Close all. */
export interface BulkCloseCounts {
  others: BulkCloseCount;
  right: BulkCloseCount;
  all: BulkCloseCount;
}

/**
 * What each bulk close does for the tab at `index` of a strip of `count` tabs
 * whose first `pinned` are pinned (the strip's order, see {@link clampToPinGroup}).
 */
export function bulkCloseCounts(
  index: number,
  count: number,
  pinned: number,
  tabPinned: boolean
): BulkCloseCounts {
  const unpinned = count - pinned;
  const othersPinned = tabPinned ? pinned - 1 : pinned;
  // Pinned tabs right of this one: only a pinned tab has any.
  const rightPinned = tabPinned ? Math.max(0, pinned - 1 - index) : 0;
  return {
    others: { close: tabPinned ? unpinned : unpinned - 1, keepsPinned: othersPinned },
    right: {
      close: tabPinned ? unpinned : Math.max(0, count - 1 - index),
      keepsPinned: rightPinned,
    },
    all: { close: unpinned, keepsPinned: pinned },
  };
}

/** The hint a bulk-close menu item shows when it leaves pinned tabs open. */
export function keepsPinnedHint(keepsPinned: number): string | null {
  return keepsPinned > 0 ? `keeps ${keepsPinned} pinned` : null;
}

/**
 * The least share of the strip the pinned tabs may take before they go
 * icon-only (#7073).
 */
export const PINNED_STRIP_SHARE = 0.5;

/**
 * The widest the pinned tabs may be in a strip `stripWidth` wide (#7073): all
 * of it but `reserve` (room for one unpinned tab), and never less than
 * {@link PINNED_STRIP_SHARE} of it. `.tab-bar__pinned`'s `max-width` is the
 * same rule in CSS.
 */
export function pinnedGroupCap(stripWidth: number, reserve: number): number {
  return Math.max(stripWidth * PINNED_STRIP_SHARE, stripWidth - reserve);
}

/**
 * Whether the pinned tabs, which need `fullWidth` pixels with their titles,
 * show icon-only in a strip `stripWidth` wide that keeps `reserve` pixels for
 * the unpinned tabs (#7073). Pinned tabs stay at the start of the strip and do
 * not scroll with the rest; past {@link pinnedGroupCap} they drop their
 * titles. If even that is too wide, the pinned group scrolls on its own.
 */
export function pinnedGroupCompact(
  fullWidth: number,
  stripWidth: number,
  reserve: number
): boolean {
  if (stripWidth <= 0 || fullWidth <= 0) return false;
  // Half a pixel of slack: sub-pixel layout must not flip the group.
  return fullWidth > pinnedGroupCap(stripWidth, reserve) + 0.5;
}

/**
 * Where an over-full pinned group comes to rest after a free scroll (wheel,
 * trackpad; #7092): the nearest tab start, as the scrolling strip does, but a
 * group scrolled to its end stays there. Its last tab is then whole, and the
 * group has no end spacer to rest at a tab start past it.
 */
export function pinnedSettleScrollLeft(
  view: { scrollLeft: number; clientWidth: number; scrollWidth: number },
  tabStarts: readonly number[]
): number {
  const end = view.scrollWidth - view.clientWidth;
  if (end <= 0 || view.scrollLeft >= end - 1) return view.scrollLeft;
  let best = view.scrollLeft;
  let distance = Infinity;
  for (const start of tabStarts) {
    const d = Math.abs(start - view.scrollLeft);
    if (d < distance) {
      best = start;
      distance = d;
    }
  }
  return Math.min(best, end);
}

/**
 * The ids the "N more" tab list counts (#6393): the pinned tabs an over-full
 * pinned group scrolls away (#7092), then the unpinned ones out of view, in
 * strip order.
 */
export function tabsOutOfView(
  pinnedHidden: readonly string[],
  unpinnedHidden: readonly string[]
): readonly string[] {
  return pinnedHidden.length === 0 ? unpinnedHidden : [...pinnedHidden, ...unpinnedHidden];
}

/** How many leading characters a compact pinned tab's stem keeps (#8364). */
export const PINNED_STEM_LEAD_CHARS = 3;

/** How many characters of a name's last part a stem adds at most (#8364). */
const PINNED_STEM_TAIL_CHARS = 3;

/** How many leading characters a single-word stem grows to before it takes the end. */
const PINNED_STEM_LONG_LEAD_CHARS = 5;

const STEM_ELLIPSIS = "\u2026";
/** What splits a name into parts: spaces and the usual host/path separators. */
const STEM_SEPARATOR = /[\s\-_.:/@·]+/u;
const STEM_DIGITS = /\p{N}+$/u;

/** Case-insensitive `startsWith`. */
function startsWithCi(text: string, prefix: string): boolean {
  return text.toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase());
}

/** A name's parts, without empty ones. */
function stemParts(name: string): string[] {
  return name.split(STEM_SEPARATOR).filter((part) => part.length > 0);
}

/** The first `n` code points of `text`. */
function leadOf(text: string, n: number): string {
  return Array.from(text).slice(0, n).join("");
}

/**
 * The short label a compact pinned tab shows beside its icon (#8364), so a
 * crowded strip's pinned tabs are not all the same `>_`. It is cut the way a
 * narrow tab cuts its title: the start of the name (up to
 * {@link PINNED_STEM_LEAD_CHARS} characters of its first part, `api`, `bui`),
 * and when another tab starts the same way, the shortest end that tells it
 * apart after a "…" (`db…pr` beside `db…re`, `node…3`, `pin…12`). A trailing
 * number is kept whole. Twin titles keep their duplicate counter (`bas 2`).
 * `others` are the panel's other tab titles.
 */
export function pinnedTabStem(title: string, others: readonly string[]): string {
  const { name: rawName, counter } = splitTabCounter(title);
  const name = rawName.trim();
  const otherNames = others.map((other) => splitTabCounter(other).name.trim());
  const parts = stemParts(name);
  const first = parts[0] ?? name;
  const lead = leadOf(first, PINNED_STEM_LEAD_CHARS) || leadOf(name, PINNED_STEM_LEAD_CHARS);
  const withCounter = (stem: string) => {
    const twin = otherNames.some((other) => other.toLocaleLowerCase() === name.toLocaleLowerCase());
    const number = counter.trim().replace(/[()]/gu, "");
    return twin && number ? `${stem} ${number}` : stem;
  };
  const rivals = otherNames.filter(
    (other) => other.toLocaleLowerCase() !== name.toLocaleLowerCase() && startsWithCi(other, lead)
  );
  if (rivals.length === 0) return withCounter(lead);

  const last = parts.length > 1 ? parts[parts.length - 1] : "";
  const digits = STEM_DIGITS.exec(name)?.[0];
  // A trailing number tells numbered tabs apart, kept whole (`pin…12`).
  if (digits && !rivals.some((other) => STEM_DIGITS.exec(other)?.[0] === digits)) {
    // One word keeps its start up to the number (`node…3`).
    const wordLength = Array.from(name).length - Array.from(digits).length;
    const head =
      parts.length > 1
        ? lead
        : leadOf(name, Math.min(PINNED_STEM_LONG_LEAD_CHARS, Math.max(wordLength, 1)));
    return withCounter(`${head}${STEM_ELLIPSIS}${digits}`);
  }
  // A name of several parts: the start of its last part (`db…pr`).
  if (last) {
    const lastChars = Array.from(last);
    for (
      let n = Math.min(2, lastChars.length);
      n <= Math.min(PINNED_STEM_TAIL_CHARS, lastChars.length);
      n++
    ) {
      const tail = lastChars.slice(0, n).join("");
      const clash = rivals.some((other) => {
        const otherParts = stemParts(other);
        return otherParts.length > 1 && startsWithCi(otherParts[otherParts.length - 1], tail);
      });
      if (!clash) return withCounter(`${lead}${STEM_ELLIPSIS}${tail}`);
    }
  }
  // One word: a longer start, if that tells it apart (`monit`), else its end.
  const longLead = leadOf(name, PINNED_STEM_LONG_LEAD_CHARS);
  if (!rivals.some((other) => startsWithCi(other, longLead))) return withCounter(longLead);
  const end = Array.from(name).slice(-2).join("");
  return withCounter(`${lead}${STEM_ELLIPSIS}${end}`);
}
