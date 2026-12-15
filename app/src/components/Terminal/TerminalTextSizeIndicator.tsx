import { useEffect, useRef, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { effectiveTerminalTextSize } from "@/services/terminalTextSize";
import { clock } from "@/utils/clock";
import "./TerminalTextSizeIndicator.css";

/** How long the level stays up after the last press. */
export const TERMINAL_TEXT_SIZE_INDICATOR_MS = 1200;

interface TerminalTextSizeIndicatorProps {
  tabId: string;
}

/**
 * The terminal text size level ("Text 15 px"), shown briefly in the terminal's
 * bottom-right corner on every Cmd/Ctrl + = / - / 0 press (#6754). It does not
 * take focus or block the terminal, and a screen reader hears it as a status.
 */
export function TerminalTextSizeIndicator({ tabId }: TerminalTextSizeIndicatorProps) {
  const notice = useAppStore((s) => s.tabTextSizeNotice[tabId] ?? 0);
  const [size, setSize] = useState<number | null>(null);
  const shownNotice = useRef(notice);

  useEffect(() => {
    if (notice === shownNotice.current) return;
    shownNotice.current = notice;
    setSize(effectiveTerminalTextSize(tabId));
    const timer = clock.setTimeout(() => setSize(null), TERMINAL_TEXT_SIZE_INDICATOR_MS);
    return () => clock.clearTimeout(timer);
  }, [notice, tabId]);

  if (size === null) return null;
  return (
    <div
      className="terminal-text-size-indicator"
      role="status"
      data-testid="terminal-text-size-indicator"
    >
      Text {size} px
    </div>
  );
}
