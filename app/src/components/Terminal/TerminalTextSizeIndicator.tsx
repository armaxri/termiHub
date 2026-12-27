import { useEffect, useRef, useState } from "react";
import { useAppStore } from "@/store/appStore";
import {
  effectiveTerminalTextSize,
  terminalTextSizeLimit,
  type TerminalTextSizeLimit,
} from "@/services/terminalTextSize";
import { getActionAccelerator } from "@/services/keybindings";
import { t, tf } from "@/i18n/catalog";
import { clock } from "@/utils/clock";
import "./TerminalTextSizeIndicator.css";

/** How long the level stays up after the last press. */
export const TERMINAL_TEXT_SIZE_INDICATOR_MS = 1200;

interface TerminalTextSizeIndicatorProps {
  tabId: string;
}

interface ShownLevel {
  size: number;
  /** The end of the 8-32 px range the size sits at (#9460): a press there changes nothing. */
  limit: TerminalTextSizeLimit | null;
  /** The reset shortcut, while the size differs from the setting's (#8498). */
  resetAccelerator: string | null;
}

/**
 * The terminal text size level ("Text 15 px"), shown briefly in the terminal's
 * corner stack on every Cmd/Ctrl + = / - / 0 press (#6754). While the size
 * differs from the setting's it names the reset shortcut ("Ctrl+0 resets",
 * #8498). At a limit of the range it says so ("Text 32 px · largest", #9460),
 * so a press there that changes nothing is not mistaken for one that did.
 * It does not take focus or block the terminal, and a screen reader
 * hears it as a status.
 */
export function TerminalTextSizeIndicator({ tabId }: TerminalTextSizeIndicatorProps) {
  const notice = useAppStore((s) => s.tabTextSizeNotice[tabId] ?? 0);
  const [level, setLevel] = useState<ShownLevel | null>(null);
  const shownNotice = useRef(notice);

  useEffect(() => {
    if (notice === shownNotice.current) return;
    shownNotice.current = notice;
    const overridden = useAppStore.getState().tabTextSize[tabId] != null;
    const size = effectiveTerminalTextSize(tabId);
    setLevel({
      size,
      limit: terminalTextSizeLimit(size),
      resetAccelerator: overridden ? getActionAccelerator("reset-terminal-text") : null,
    });
    const timer = clock.setTimeout(() => setLevel(null), TERMINAL_TEXT_SIZE_INDICATOR_MS);
    return () => clock.clearTimeout(timer);
  }, [notice, tabId]);

  if (level === null) return null;
  return (
    <div
      className="terminal-text-size-indicator"
      role="status"
      data-testid="terminal-text-size-indicator"
    >
      {tf("terminal.textSize.level", { size: level.size })}
      {level.limit && (
        <span
          className="terminal-text-size-indicator__hint"
          data-testid="terminal-text-size-limit-hint"
        >
          {" · "}
          {t(
            level.limit === "largest" ? "terminal.textSize.largest" : "terminal.textSize.smallest"
          )}
        </span>
      )}
      {level.resetAccelerator && (
        <span
          className="terminal-text-size-indicator__hint"
          data-testid="terminal-text-size-reset-hint"
        >
          {" · "}
          {tf("terminal.textSize.resetHint", { accelerator: level.resetAccelerator })}
        </span>
      )}
    </div>
  );
}
