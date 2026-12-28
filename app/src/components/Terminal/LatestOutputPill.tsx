import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import { Button } from "@/components/ui";
import { announce } from "@/services/announcer";
import { withActionAccelerator } from "@/services/keybindings";
import { useEffectiveSettings } from "@/services/workspaceSettings";
import { t, tf } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useTerminalRegistry } from "./TerminalRegistry";
import {
  formatNewLineCount,
  LATEST_OUTPUT_HIDDEN,
  trackLatestOutput,
  type LatestOutputState,
  type LatestOutputTracker,
} from "./latestOutputTracker";
import "./LatestOutputPill.css";

/** Window event that scrolls a tab's terminal to its latest output (#6752). */
export const SCROLL_TO_LATEST_EVENT = "termihub:scroll-to-latest-output";

/**
 * Follow the tab's live xterm — re-attaching when a reconnect registers a fresh
 * one (#5620) — and report whether output arrived below a scrolled-up viewport.
 */
function useLatestOutput(tabId: string): {
  state: LatestOutputState;
  jumpToLatest: () => void;
} {
  const { getTerminalHandles, onRegister } = useTerminalRegistry();
  const [state, setState] = useState<LatestOutputState>(LATEST_OUTPUT_HIDDEN);
  const trackerRef = useRef<LatestOutputTracker | null>(null);

  useEffect(() => {
    let tracked: unknown = null;
    const attach = () => {
      const xterm = getTerminalHandles(tabId)?.xterm;
      if (!xterm || xterm === tracked) return;
      trackerRef.current?.dispose();
      tracked = xterm;
      setState(LATEST_OUTPUT_HIDDEN);
      trackerRef.current = trackLatestOutput(xterm, setState);
    };
    attach();
    const stopListening = onRegister(tabId, attach);
    return () => {
      stopListening();
      trackerRef.current?.dispose();
      trackerRef.current = null;
    };
  }, [tabId, getTerminalHandles, onRegister]);

  const jumpToLatest = useCallback(() => {
    if (trackerRef.current) {
      trackerRef.current.jumpToLatest();
    } else {
      getTerminalHandles(tabId)?.xterm.scrollToBottom();
    }
  }, [tabId, getTerminalHandles]);

  return { state, jumpToLatest };
}

interface LatestOutputPillProps {
  tabId: string;
}

/**
 * "↓ Latest output" pill (#6752): shown at the bottom-right of a terminal while
 * the user is scrolled up and new output arrived below. Clicking it, or the
 * "Scroll to latest output" shortcut / palette command, scrolls to the bottom,
 * which hides it. A mouse click never takes focus from the terminal; activated
 * from the keyboard, focus goes back to the terminal as the pill leaves.
 */
export function LatestOutputPill({ tabId }: LatestOutputPillProps) {
  const { state, jumpToLatest } = useLatestOutput(tabId);
  const { focusTerminal } = useTerminalRegistry();
  const screenReaderMode = useEffectiveSettings().screenReaderMode === true;
  const buttonRef = useRef<HTMLButtonElement>(null);

  // Once per scrolled-up period: the pill stays shown until the user is back
  // at the bottom, so its rising edge is the period's first new output.
  useEffect(() => {
    if (state.visible && screenReaderMode) announce(t("terminal.latestOutput.announce"));
  }, [state.visible, screenReaderMode]);

  // The shortcut and the palette command reach the pill through the window.
  useEffect(() => {
    const onScrollToLatest = (e: Event) => {
      if ((e as CustomEvent<{ tabId?: string }>).detail?.tabId === tabId) jumpToLatest();
    };
    window.addEventListener(SCROLL_TO_LATEST_EVENT, onScrollToLatest);
    return () => window.removeEventListener(SCROLL_TO_LATEST_EVENT, onScrollToLatest);
  }, [tabId, jumpToLatest]);

  const handleMouseDown = (e: React.MouseEvent) => {
    // Keep focus (and the caret) in the terminal.
    e.preventDefault();
  };

  const handleClick = () => {
    const hadFocus = document.activeElement === buttonRef.current;
    jumpToLatest();
    if (hadFocus) focusTerminal(tabId);
  };

  if (!state.visible) return null;

  const count = formatNewLineCount(state.newLines);
  const countText =
    state.newLines === 1
      ? t("terminal.latestOutput.oneNewLine")
      : tf("terminal.latestOutput.newLines", { count });
  const label = withActionAccelerator(
    tf("terminal.latestOutput.ariaLabel", { lines: countText }),
    "scroll-to-latest-output"
  );

  return (
    <Button
      ref={buttonRef}
      variant="secondary"
      size="xs"
      className="terminal-latest-output"
      data-testid={`terminal-latest-output-${tabId}`}
      icon={<ArrowDown size={ICON_SIZE.sm} aria-hidden />}
      // No tooltip (#9861): it would only repeat the visible label; the key
      // is in the accessible name.
      aria-label={label}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
    >
      {t("terminal.latestOutput.label")}
      <span className="terminal-latest-output__count" aria-hidden>
        {countText}
      </span>
    </Button>
  );
}
