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
   * `priority`. Ties keep the item that comes first in the bar.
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

/** One step of making room. */
export interface CollapseStep {
  id: string;
  kind: "compact" | "hide";
}

/**
 * Every step, in the order they are taken: lowest rank first; on a tie the
 * later item in the bar first, and an item's short form before its hiding.
 */
export function collapseSteps(slots: readonly CollapseSlot[]): CollapseStep[] {
  const steps: { step: CollapseStep; rank: number; index: number; kind: number }[] = [];
  slots.forEach((slot, index) => {
    if (slot.compact !== null && slot.compact < slot.full) {
      const rank = Math.min(slot.compactPriority ?? slot.priority, slot.priority);
      steps.push({ step: { id: slot.id, kind: "compact" }, rank, index, kind: 0 });
    }
    steps.push({ step: { id: slot.id, kind: "hide" }, rank: slot.priority, index, kind: 1 });
  });
  return steps
    .sort((a, b) => a.rank - b.rank || b.index - a.index || a.kind - b.kind)
    .map(({ step }) => step);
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
    if (step.kind === "compact") {
      compact.add(step.id);
    } else {
      hidden.add(step.id);
      compact.delete(step.id);
    }
  }
  const ids = input.slots.map((slot) => slot.id);
  return {
    compact: ids.filter((id) => compact.has(id)),
    hidden: ids.filter((id) => hidden.has(id)),
  };
}
