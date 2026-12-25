/**
 * Which activity-bar items fit (#8762). The bar is a column of square items;
 * at the smallest window, with the Transfers panel open or at a large
 * interface size, it is shorter than its items. The items that do not fit
 * move into one "More views" item above the gear, the way the status bar moves
 * its items into "N more" (#6390). The gear itself always stays in the bar.
 */

/** The roving key of the Log viewer item, below the views. */
export const LOGS_ITEM_KEY = "logs";

/**
 * The order the items move into "More views", first to go first. The Log
 * viewer goes first: the gear menu also opens it. Views the user reaches least
 * often follow; File browser goes last. Connections is never listed: it is
 * always in the bar, like the active view.
 */
export const ACTIVITY_BAR_COLLAPSE_ORDER: readonly string[] = [
  LOGS_ITEM_KEY,
  "plugins",
  "network-tools",
  "recent-sessions",
  "automations",
  "workspaces",
  "services",
  "files",
];

/** Inputs of {@link computeActivityBarOverflow}, lengths in layout px. */
export interface ActivityBarOverflowInput {
  /** The items that may collapse and the pinned ones, in bar order (not the gear). */
  keys: readonly string[];
  /** The bar's length (its height, or its width when horizontal); `null` before layout. */
  available: number | null;
  /** The length of one item along the bar. */
  itemSize: number;
  /** Items that never move into "More views": Connections and the active view. */
  pinned: readonly string[];
}

/** Result of {@link computeActivityBarOverflow}: both lists in bar order. */
export interface ActivityBarOverflow {
  shown: string[];
  hidden: string[];
}

/** Sub-pixel rounding must not move an item out of a bar it fits. */
const SLACK = 0.5;

/** An unranked item (a view added later) goes before the ranked ones. */
function collapseRank(key: string): number {
  const index = ACTIVITY_BAR_COLLAPSE_ORDER.indexOf(key);
  return index < 0 ? -1 : index;
}

/**
 * Splits the bar's items into the ones shown and the ones behind "More
 * views". All fit: none hidden. Otherwise the bar keeps room for the gear and
 * "More views" and hides items in {@link ACTIVITY_BAR_COLLAPSE_ORDER} until
 * the rest fit. Pinned items stay even when the bar is too short for them.
 * An unknown length (`null`, no layout as in jsdom) shows every item.
 */
export function computeActivityBarOverflow({
  keys,
  available,
  itemSize,
  pinned,
}: ActivityBarOverflowInput): ActivityBarOverflow {
  const all = [...keys];
  if (available === null || !(itemSize > 0)) return { shown: all, hidden: [] };
  const slots = Math.floor((available + SLACK) / itemSize);
  // The gear takes a slot of its own.
  if (all.length + 1 <= slots) return { shown: all, hidden: [] };
  // The gear and "More views" take two.
  const capacity = Math.max(0, slots - 2);
  const candidates = all
    .filter((key) => !pinned.includes(key))
    .sort((a, b) => collapseRank(a) - collapseRank(b));
  const hidden = new Set<string>();
  for (const key of candidates) {
    if (all.length - hidden.size <= capacity) break;
    hidden.add(key);
  }
  return {
    shown: all.filter((key) => !hidden.has(key)),
    hidden: all.filter((key) => hidden.has(key)),
  };
}

/** The "More views" item's name: "2 more views: Plugins, Log viewer". */
export function moreViewsLabel(labels: readonly string[]): string {
  const n = labels.length;
  return `${n} more view${n === 1 ? "" : "s"}: ${labels.join(", ")}`;
}
