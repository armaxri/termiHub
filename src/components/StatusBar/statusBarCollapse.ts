/**
 * How the status bar makes room (#6390): a pure layout decision, so the
 * priorities and stages can be tested without a browser.
 *
 * Stage 1 shows items as their icon only, lowest priority first. Stage 2 moves
 * whole items into the "+N" overflow popover, lowest priority first. Once items
 * are hidden, the highest-priority icon-only items get their labels back while
 * the room allows.
 */

/** Which side of the bar a slot sits on; each side spaces its own items. */
export type StatusBarSide = "left" | "right";

/** One present status item, as measured. */
export interface CollapseSlot {
  id: string;
  /** Higher stays longer. Ties keep the item that comes first in the bar. */
  priority: number;
  side: StatusBarSide;
  /** Width with its label. */
  full: number;
  /** Width as its icon only, or `null` when it has no shorter form. */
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

/** Which items show as icons only, and which go into the popover, in bar order. */
export interface CollapseResult {
  compact: string[];
  hidden: string[];
}

/** Lowest priority first; on a tie, the later item in the bar first. */
function collapseOrder(slots: readonly CollapseSlot[]): CollapseSlot[] {
  return slots
    .map((slot, index) => ({ slot, index }))
    .sort((a, b) => a.slot.priority - b.slot.priority || b.index - a.index)
    .map(({ slot }) => slot);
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
  // Both lists in bar order.
  const ids = input.slots.map((slot) => slot.id);
  const result = (): CollapseResult => ({
    compact: ids.filter((id) => compact.has(id)),
    hidden: ids.filter((id) => hidden.has(id)),
  });
  if (fits()) return result();

  const order = collapseOrder(input.slots);
  for (const slot of order) {
    if (slot.compact === null || slot.compact >= slot.full) continue;
    compact.add(slot.id);
    if (fits()) return result();
  }
  for (const slot of order) {
    hidden.add(slot.id);
    compact.delete(slot.id);
    if (fits()) break;
  }
  // Room freed by hiding goes back to the most important labels first.
  for (const slot of [...order].reverse()) {
    if (!compact.has(slot.id)) continue;
    compact.delete(slot.id);
    if (!fits()) compact.add(slot.id);
  }
  return result();
}
