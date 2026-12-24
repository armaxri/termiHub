import { useEffect } from "react";
import { clock } from "@/utils/clock";
import {
  hideTerminalLeaveHint,
  TERMINAL_LEAVE_HINT_MS,
  useTerminalLeaveHint,
} from "./terminalLeaveKeys";
import "./TerminalLeaveHint.css";

interface TerminalLeaveHintProps {
  tabId: string;
}

/**
 * The one-time "Ctrl+F6 leaves the terminal" chip (#8497), shown the first
 * time in a session a terminal takes focus from the keyboard. It sits in the
 * terminal's top-right corner, below any top notice, with the look of the text
 * size chip. It never takes focus or pointer events, and goes away when the
 * terminal loses focus or after {@link TERMINAL_LEAVE_HINT_MS}.
 *
 * It is hidden from screen readers: the terminal input's accessible
 * description already names the keys on every focus (see
 * `wireTerminalLeaveHint`), so announcing the chip too would say it twice.
 */
export function TerminalLeaveHint({ tabId }: TerminalLeaveHintProps) {
  const text = useTerminalLeaveHint(tabId);

  useEffect(() => {
    if (!text) return;
    const timer = clock.setTimeout(() => hideTerminalLeaveHint(tabId), TERMINAL_LEAVE_HINT_MS);
    return () => clock.clearTimeout(timer);
  }, [text, tabId]);

  if (!text) return null;
  return (
    <div className="terminal-leave-hint" aria-hidden="true" data-testid="terminal-leave-hint">
      {text}
    </div>
  );
}
