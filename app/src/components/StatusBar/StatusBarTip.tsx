import { cloneElement, type ReactElement, type ReactNode } from "react";
import { Tooltip, TooltipLines } from "@/components/ui";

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
 * the bar. Every status-bar item explains itself through this, never a native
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
    <Tooltip content={body} side="top">
      {trigger}
    </Tooltip>
  );
}
