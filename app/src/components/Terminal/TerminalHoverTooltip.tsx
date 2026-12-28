import { useEffect, useState } from "react";
import { TOOLTIP_DELAY_MS, Tooltip } from "@/components/ui/Tooltip";
import { useTerminalHoverTipStore } from "@/services/terminalHoverTip";
import { clock } from "@/utils/clock";

/** Props of {@link TerminalHoverTooltip}. */
export interface TerminalHoverTooltipProps {
  /** How long a hover rests before the tooltip opens (ms); the app's tooltip delay by default. */
  delayMs?: number;
}

/** Whether a menu is open, which a tooltip never covers. */
function menuOpen(): boolean {
  return document.querySelector('[role="menu"][data-state="open"]') !== null;
}

/**
 * The terminal's hover tooltip (#9861): what the hovered link, command mark or
 * automation badge in terminal output says ("https://… · Cmd+click to open",
 * "Command failed · exit code 2 · 1.2s"), in the shared, themed Tooltip.
 *
 * Mounted once in the app; the terminals report the tip through
 * `services/terminalHoverTip`. The tooltip hangs off an empty, fixed anchor
 * over the hovered spot that takes neither the pointer nor the focus, so the
 * terminal keeps every click (Cmd/Ctrl+click opens the link) and every key.
 * It opens after the app's tooltip delay, and closes when the link is left,
 * the terminal scrolls, or the user clicks or presses Escape.
 */
export function TerminalHoverTooltip({ delayMs = TOOLTIP_DELAY_MS }: TerminalHoverTooltipProps) {
  const tip = useTerminalHoverTipStore((s) => s.tip);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setOpen(false);
    if (!tip) return;
    if (delayMs <= 0) {
      if (!menuOpen()) setOpen(true);
      return;
    }
    const timer = clock.setTimeout(() => {
      if (!menuOpen()) setOpen(true);
    }, delayMs);
    return () => clock.clearTimeout(timer);
  }, [tip, delayMs]);

  const handleOpenChange = (next: boolean) => {
    if (!next) setOpen(false);
  };

  if (!tip) return null;
  const { left, top, width, height } = tip.anchor;
  return (
    <Tooltip
      content={tip.text}
      side="top"
      open={open}
      onOpenChange={handleOpenChange}
      data-testid="terminal-hover-tooltip"
    >
      <span
        aria-hidden="true"
        data-testid="terminal-hover-anchor"
        style={{ position: "fixed", left, top, width, height, pointerEvents: "none" }}
      />
    </Tooltip>
  );
}
