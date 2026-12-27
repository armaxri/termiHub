import { useEffect } from "react";
import { Shortcut } from "@/components/ui/KeyCap";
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
  const shown = useTerminalLeaveHint(tabId);
  const up = shown !== null;

  useEffect(() => {
    if (!up) return;
    const timer = clock.setTimeout(() => hideTerminalLeaveHint(tabId), TERMINAL_LEAVE_HINT_MS);
    return () => clock.clearTimeout(timer);
  }, [up, tabId]);

  if (!shown) return null;
  // The key inside the line is a key cap (#9413); the rest stays text.
  const at = shown.text.indexOf(shown.key);
  return (
    <div className="terminal-leave-hint" aria-hidden="true" data-testid="terminal-leave-hint">
      {at < 0 ? (
        shown.text
      ) : (
        <>
          {shown.text.slice(0, at)}
          <Shortcut keys={shown.key} />
          {shown.text.slice(at + shown.key.length)}
        </>
      )}
    </div>
  );
}
