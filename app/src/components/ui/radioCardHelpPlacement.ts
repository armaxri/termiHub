/**
 * Where a choice card's help opens when the cards stack (#8878). A row of
 * cards too narrow for them side by side stacks them as full-width rows
 * (#8764); help opened above or below a card there lies on the card next to
 * it and hides the option being compared (against #6036).
 */

import {
  besideBox,
  ROW_TOOLTIP_GAP,
  type RowTooltipPlacement,
  type TooltipSide,
} from "./rowTooltipPlacement";

/** The class every card of the `cards` variant carries (ui.css). */
const CARD_CLASS = "ui-radio-card";

/**
 * Where `card`'s help opens, measured as it opens, or null to keep `side`.
 * While another card of its group sits above or below it, the help goes
 * where no other card is: beside the column when the window has room for it
 * there, else above the first card or below the last. Cards side by side,
 * and a group that already puts its help beside the cards (`left`/`right`),
 * keep their side. A middle card with no room beside it keeps its side too.
 */
export function radioCardHelpPlacement(
  card: HTMLElement,
  side: TooltipSide
): RowTooltipPlacement | null {
  if (side === "left" || side === "right") return null;
  const group = card.parentElement;
  if (!group) return null;
  const own = card.getBoundingClientRect();
  const column = Array.from(group.children)
    .filter((el): el is HTMLElement => el !== card && el.classList.contains(CARD_CLASS))
    .map((el) => el.getBoundingClientRect())
    .filter((b) => b.left < own.right && own.left < b.right);
  const above = column.some((b) => b.bottom <= own.top + 1);
  const below = column.some((b) => b.top >= own.bottom - 1);
  if (!above && !below) return null;
  // Beside the column lies on no card, whatever the room above or below
  // (a first card at the top of the editor would flip its help onto the
  // cards below it).
  const beside = besideBox(own, own);
  if (beside.side !== "top") return beside;
  if (!above) return { side: "top", sideOffset: ROW_TOOLTIP_GAP };
  if (!below) return { side: "bottom", sideOffset: ROW_TOOLTIP_GAP };
  return null;
}
