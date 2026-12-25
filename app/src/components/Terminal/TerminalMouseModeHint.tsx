import { useEffect } from "react";
import { clock } from "@/utils/clock";
import {
  hideTerminalMouseModeHint,
  TERMINAL_MOUSE_MODE_HINT_MS,
  useTerminalMouseModeHint,
} from "./terminalMouseMode";
import "./TerminalMouseModeHint.css";

interface TerminalMouseModeHintProps {
  tabId: string;
}

/**
 * The one-time "this program uses the mouse" chip (#8831), shown in the
 * terminal's corner stack the first time a program in the tab turns mouse
 * reporting on. It names the platform's selection modifier and the
 * Shift+right-click menu. It never takes focus or pointer events, so typing
 * and clicking go on as before, and it goes away after
 * {@link TERMINAL_MOUSE_MODE_HINT_MS}. A screen reader hears it as a status.
 */
export function TerminalMouseModeHint({ tabId }: TerminalMouseModeHintProps) {
  const text = useTerminalMouseModeHint(tabId);

  useEffect(() => {
    if (!text) return;
    const timer = clock.setTimeout(
      () => hideTerminalMouseModeHint(tabId),
      TERMINAL_MOUSE_MODE_HINT_MS
    );
    return () => clock.clearTimeout(timer);
  }, [text, tabId]);

  if (!text) return null;
  return (
    <div className="terminal-mouse-mode-hint" role="status" data-testid="terminal-mouse-mode-hint">
      {text}
    </div>
  );
}
