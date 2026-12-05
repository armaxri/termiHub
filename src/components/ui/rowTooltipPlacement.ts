/**
 * Where a list row's name tooltip goes (#6493): beside the row, never on the
 * rows above or below it. A tooltip above or below a row lies on its
 * neighbours and hides them while the pointer moves down the list.
 */

/** The side of its trigger a tooltip is drawn on. */
export type TooltipSide = "top" | "right" | "bottom" | "left";

/** The side and the gap a row's tooltip opens with. */
export interface RowTooltipPlacement {
  side: TooltipSide;
  sideOffset: number;
}

/** Gap in px between the row's edge and its tooltip. */
export const ROW_TOOLTIP_GAP = 6;

/**
 * The widest a tooltip is drawn (`.ui-tooltip__content` in ui.css) plus the
 * room the tooltip keeps from the window edge (its collision padding).
 */
export const TOOLTIP_MAX_WIDTH = 260;
export const TOOLTIP_COLLISION_PADDING = 8;

/** What a row is, when it says so: a list option, a menu item, a table row. */
const ROW_SELECTOR = [
  "[role=option]",
  "[role=menuitem]",
  "[role=menuitemradio]",
  "[role=menuitemcheckbox]",
  "[role=row]",
  "[role=treeitem]",
  "[role=listitem]",
  "li",
  "tr",
].join(",");

/**
 * The row a name sits in: the nearest list option, menu item or table row,
 * else the outermost box around it that is still about one row high.
 */
export function rowOf(name: HTMLElement): HTMLElement {
  const marked = name.closest<HTMLElement>(ROW_SELECTOR);
  if (marked) return marked;
  const height = name.getBoundingClientRect().height;
  let row = name;
  for (let box = name.parentElement; box && box !== document.body; box = box.parentElement) {
    // A box more than about three names high holds more than this row.
    if (height > 0 && box.getBoundingClientRect().height > height * 3) break;
    row = box;
  }
  return row;
}

/**
 * Beside the row, on the side with room for a whole tooltip: right of the
 * row's end, else left of its start. A row with no room on either side (a
 * dialog as wide as the window) gets it above or below, where there is more
 * room. The offset is measured from the name, so the tooltip clears the row.
 */
export function rowTooltipPlacement(name: HTMLElement): RowTooltipPlacement {
  const row = rowOf(name).getBoundingClientRect();
  const own = name.getBoundingClientRect();
  const width = window.innerWidth || document.documentElement.clientWidth;
  const height = window.innerHeight || document.documentElement.clientHeight;
  const needed = TOOLTIP_MAX_WIDTH + TOOLTIP_COLLISION_PADDING + ROW_TOOLTIP_GAP;
  if (width - row.right >= needed) {
    return { side: "right", sideOffset: Math.max(0, row.right - own.right) + ROW_TOOLTIP_GAP };
  }
  if (row.left >= needed) {
    return { side: "left", sideOffset: Math.max(0, own.left - row.left) + ROW_TOOLTIP_GAP };
  }
  return { side: own.top >= height - own.bottom ? "top" : "bottom", sideOffset: ROW_TOOLTIP_GAP };
}
