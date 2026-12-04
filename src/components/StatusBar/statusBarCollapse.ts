/**
 * How the status bar makes room (#6390): a pure layout decision, so the
 * priorities and stages can be tested without a browser.
 *
 * Every item contributes up to two steps: its short form (an icon only, or a
 * label cut shorter) and moving into the "+N" overflow popover. All steps sit
 * in one order fixed by the items' ranks, never by the width; the bar takes
 * the shortest run of steps from the start of that order that makes the items
 * fit. So a wider window always takes a prefix of what a narrower one takes,
 * and never shows any item less.
 */

/** Which side of the bar a slot sits on; each side spaces its own items. */
export type StatusBarSide = "left" | "right";

/** One present status item, as measured. */
export interface CollapseSlot {
  id: string;
  /** When it moves into the popover: higher stays longer. */
  priority: number;
  /**
   * When it takes its short form; defaults to `priority`. Never later than
   * `priority`. Items with the same rank take a step together.
   */
  compactPriority?: number;
  side: StatusBarSide;
  /** Width in its full form. */
  full: number;
  /** Width in its short form, or `null` when it has none. */
  compact: number | null;
}

/** What {@link computeStatusBarCollapse} lays out. */
export interface CollapseInput {
  /** Present items, in bar order. */
  slots: readonly CollapseSlot[];
  /** Room for both sides' items, in px. */
  available: number;
  /** The space between two items on one side, in px. */
  gap: number;
  /** Width of the "+N" button, which sits at the end of the left side. */
  overflowWidth: number;
}

/** Which items show their short form, and which go into the popover, in bar order. */
export interface CollapseResult {
  compact: string[];
  hidden: string[];
}

/** One step of making room: these items take their short form, or leave. */
export interface CollapseStep {
  ids: string[];
  kind: "compact" | "hide";
}

/**
 * Every step, in the order they are taken: lowest rank first, an item's short
 * form before its leaving. Items that share a rank take that step together, so
 * like items (the neutral counts) always look alike.
 */
export function collapseSteps(slots: readonly CollapseSlot[]): CollapseStep[] {
  const steps: { rank: number; kind: CollapseStep["kind"]; id: string }[] = [];
  for (const slot of slots) {
    if (slot.compact !== null && slot.compact < slot.full) {
      const rank = Math.min(slot.compactPriority ?? slot.priority, slot.priority);
      steps.push({ rank, kind: "compact", id: slot.id });
    }
    steps.push({ rank: slot.priority, kind: "hide", id: slot.id });
  }
  // Compact before hide on equal rank.
  const order = (kind: CollapseStep["kind"]) => (kind === "compact" ? 0 : 1);
  steps.sort((a, b) => a.rank - b.rank || order(a.kind) - order(b.kind));
  const grouped: (CollapseStep & { rank: number })[] = [];
  for (const { rank, kind, id } of steps) {
    const last = grouped[grouped.length - 1];
    if (last && last.rank === rank && last.kind === kind) last.ids.push(id);
    else grouped.push({ rank, kind, ids: [id] });
  }
  return grouped.map(({ ids, kind }) => ({ ids, kind }));
}

function sideWidth(widths: number[], gap: number): number {
  if (widths.length === 0) return 0;
  return widths.reduce((sum, w) => sum + w, 0) + gap * (widths.length - 1);
}

/** The width the bar needs with these items compact and hidden. */
export function requiredWidth(
  input: CollapseInput,
  compact: ReadonlySet<string>,
  hidden: ReadonlySet<string>
): number {
  const width = (slot: CollapseSlot) =>
    compact.has(slot.id) && slot.compact !== null ? slot.compact : slot.full;
  const shown = input.slots.filter((slot) => !hidden.has(slot.id));
  const left = shown.filter((slot) => slot.side === "left").map(width);
  const right = shown.filter((slot) => slot.side === "right").map(width);
  if (hidden.size > 0) left.push(input.overflowWidth);
  return sideWidth(left, input.gap) + sideWidth(right, input.gap);
}

/** Decide which items collapse so the bar's items fit in `available`. */
export function computeStatusBarCollapse(input: CollapseInput): CollapseResult {
  const compact = new Set<string>();
  const hidden = new Set<string>();
  const fits = () => requiredWidth(input, compact, hidden) <= input.available;
  for (const step of collapseSteps(input.slots)) {
    if (fits()) break;
    for (const id of step.ids) {
      if (step.kind === "compact") {
        compact.add(id);
      } else {
        hidden.add(id);
        compact.delete(id);
      }
    }
  }
  const ids = input.slots.map((slot) => slot.id);
  return {
    compact: ids.filter((id) => compact.has(id)),
    hidden: ids.filter((id) => hidden.has(id)),
  };
}
