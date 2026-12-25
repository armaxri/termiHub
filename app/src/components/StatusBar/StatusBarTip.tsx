import { cloneElement, type ReactElement, type ReactNode } from "react";
import { Tooltip, TooltipLines } from "@/components/ui";
import { besideBox, type RowTooltipPlacement } from "@/components/ui/rowTooltipPlacement";

/** The "N more" popover (StatusBarOverflow.tsx), where hidden items are listed. */
const OVERFLOW_PANEL_SELECTOR = ".status-bar__overflow-panel";

/**
 * Where a status-bar tooltip opens (#8756): above the item in the bar, but
 * beside the whole "N more" popover for an item listed in it, so the tooltip
 * never lies on the rows above or below it, the way a list row's does.
 */
export function statusBarTipPlacement(trigger: HTMLElement): RowTooltipPlacement | null {
  const panel = trigger.closest<HTMLElement>(OVERFLOW_PANEL_SELECTOR);
  if (!panel) return null;
  return besideBox(panel.getBoundingClientRect(), trigger.getBoundingClientRect());
}

/** Props for {@link StatusBarTip}. */
export interface StatusBarTipProps {
  /**
   * The hover text. A string with line breaks shows one line each, the first
   * as the lead. Empty, `null` or `undefined` shows no tooltip.
   */
  content: ReactNode | null | undefined;
  /** The one element the tooltip describes. */
  children: ReactElement;
}

/**
 * The one tooltip of the status bar (#8716): the shared {@link Tooltip}, above
 * the bar, or beside the "N more" popover for an item listed there (#8756). Every status-bar item explains itself through this, never a native
 * `title=`, so every tooltip looks the same and opens after the same delay.
 * A tooltip is not an accessible name: a trigger whose name is only in the
 * tooltip keeps its own `aria-label`. A text tooltip is also left on the
 * element as `data-tooltip`, where the system harness reads it without
 * hovering.
 */
export function StatusBarTip({ content, children }: StatusBarTipProps): ReactElement {
  if (content === null || content === undefined || content === "") return children;
  const body =
    typeof content === "string" && content.includes("\n") ? (
      <TooltipLines lines={content.split("\n").filter((line) => line.trim() !== "")} />
    ) : (
      content
    );
  const trigger =
    typeof content === "string" ? cloneElement(children, { "data-tooltip": content }) : children;
  return (
    <Tooltip content={body} side="top" placeAt={statusBarTipPlacement}>
      {trigger}
    </Tooltip>
  );
}
