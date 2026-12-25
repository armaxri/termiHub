/**
 * Where a list row's name tooltip goes (#6493): beside the row, never on the
 * rows above or below it. A tooltip above or below a row lies on its
 * neighbours and hides them while the pointer moves down the list.
 */

import { toLayoutPx } from "@/utils/interfaceZoom";
import { ROW_REVEAL_CLASS } from "./rowState";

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
 * The row a name sits in: the row that holds its inline actions (the tree's
 * row wrapper, #8234), else the nearest list option, menu item or table row,
 * else the outermost box around it that is still about one row high. A box
 * just as high around the row (a row and its actions button beside it) is
 * the row too.
 *
 * The actions' row comes first: its actions may stand taller than the row
 * button beside them (a Saved row's 24px Start beside its 22px button), so
 * the height walk alone would stop at the button and put the tooltip on them.
 */
export function rowOf(name: HTMLElement): HTMLElement {
  const option = name.closest<HTMLElement>(ROW_SELECTOR);
  const reveal = name.closest<HTMLElement>(`.${ROW_REVEAL_CLASS}`);
  const marked = reveal && (!option || reveal.contains(option)) ? reveal : option;
  // A box more than this high holds more than the row.
  const limit = marked
    ? marked.getBoundingClientRect().height + 1
    : name.getBoundingClientRect().height * 3;
  let row = marked ?? name;
  for (let box = row.parentElement; box && box !== document.body; box = box.parentElement) {
    if (limit <= 1 || box.getBoundingClientRect().height > limit) break;
    row = box;
  }
  return row;
}

/**
 * Beside the row, on the side with room for a whole tooltip: right of the
 * row's end, else left of its start. A row with no room on either side (a
 * dialog as wide as the window) gets it above: it lies on the row before,
 * never on the next one the pointer moves to (Radix still flips it below a
 * row at the window's top). The offset is measured from the name, so the
 * tooltip clears the row.
 *
 * The room beside the row is compared in layout px (#8728): the tooltip's
 * 260px cap is a CSS width the interface zoom scales, so at 150 % it takes
 * 390 viewport px. The offset stays in viewport px, as floating-ui reads it.
 */
export function rowTooltipPlacement(name: HTMLElement): RowTooltipPlacement {
  return besideBox(rowOf(name).getBoundingClientRect(), name.getBoundingClientRect());
}

/**
 * {@link rowTooltipPlacement} for any box around the trigger: beside `row`,
 * clear of it, measured from the trigger's own box `own`. A popover's rows
 * (the status bar's "N more", #8756) put their tooltips beside the whole
 * popover, so no tooltip lies on the rows above or below.
 */
export function besideBox(row: DOMRect, own: DOMRect): RowTooltipPlacement {
  const width = window.innerWidth || document.documentElement.clientWidth;
  const needed = TOOLTIP_MAX_WIDTH + TOOLTIP_COLLISION_PADDING + ROW_TOOLTIP_GAP;
  if (toLayoutPx(width - row.right) >= needed) {
    return { side: "right", sideOffset: Math.max(0, row.right - own.right) + ROW_TOOLTIP_GAP };
  }
  if (toLayoutPx(row.left) >= needed) {
    return { side: "left", sideOffset: Math.max(0, own.left - row.left) + ROW_TOOLTIP_GAP };
  }
  return { side: "top", sideOffset: ROW_TOOLTIP_GAP };
}
