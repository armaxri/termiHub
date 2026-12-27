/**
 * "Send break" for the tabs that can send one (#9546): a serial tab holds its
 * line in BREAK (#6753); a telnet tab sends `IAC BRK`, which a console server
 * passes on to its serial port as a BREAK. One action, one menu row and one
 * binding (`serial-send-break`) serve both.
 */
import { sendTelnetBreak } from "@/services/api";
import { toast } from "@/components/ui";
import { formatClock } from "@/components/Terminal/dropCopy";
import { t, tf } from "@/i18n/catalog";
import {
  BREAK_MS,
  isSerialTerminalTab,
  runSerialLineAction,
  TERMINAL_NOTE_EVENT,
  type TerminalNoteDetail,
} from "@/services/serialLine";
import type { SerialLineState } from "@/types/generated/SerialLineState";
import type { TerminalTab } from "@/types/terminal";

/** A terminal tab and its session. */
export interface BreakTab {
  id: string;
  sessionId: string;
}

/** What a break goes through: a serial line or a telnet connection. */
export type BreakProtocol = "serial" | "telnet";

/** A tab that can send a break, and how. */
export interface BreakTarget {
  protocol: BreakProtocol;
  tab: BreakTab;
}

/**
 * Whether a tab is a connected, direct telnet terminal. A telnet session on a
 * remote agent is not: the agent cannot send a telnet break yet, so its tab
 * keeps the menus without the row.
 */
export function isTelnetTerminalTab(
  tab: TerminalTab | null | undefined
): tab is TerminalTab & { sessionId: string } {
  return !!tab && tab.contentType === "terminal" && !!tab.sessionId && tab.config.type === "telnet";
}

/**
 * The break target of a tab: its serial line, or its telnet connection;
 * `null` for any other tab. Pass the serial store's `states` from a
 * subscription to re-render when an agent reports its line levels.
 */
export function breakTargetOf(
  tab: TerminalTab | null | undefined,
  serialStates?: Record<string, SerialLineState>
): BreakTarget | null {
  if (isSerialTerminalTab(tab, serialStates)) {
    return { protocol: "serial", tab: { id: tab.id, sessionId: tab.sessionId } };
  }
  if (isTelnetTerminalTab(tab)) {
    return { protocol: "telnet", tab: { id: tab.id, sessionId: tab.sessionId } };
  }
  return null;
}

/**
 * Send a break: on a serial tab through its line control, on a telnet tab as
 * `IAC BRK`. Either way the scrollback gets the "— break sent 12:04:31 —"
 * marker on success, and a failure toasts.
 */
export async function runSendBreak({ protocol, tab }: BreakTarget): Promise<void> {
  if (protocol === "serial") {
    await runSerialLineAction(tab, { kind: "sendBreak", durationMs: BREAK_MS });
    return;
  }
  try {
    await sendTelnetBreak(tab.sessionId);
    const detail: TerminalNoteDetail = {
      tabId: tab.id,
      text: tf("serialLine.marker.break", { time: formatClock(new Date()) }),
    };
    window.dispatchEvent(new CustomEvent(TERMINAL_NOTE_EVENT, { detail }));
  } catch (err) {
    toast.failure({ title: t("sendBreak.failed"), reason: err });
  }
}
