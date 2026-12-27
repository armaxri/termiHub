/**
 * "Send break" for the tabs that can send one (#9546): a serial tab holds its
 * line in BREAK (#6753); a telnet tab sends `IAC BRK`, which a console server
 * passes on to its serial port as a BREAK. One action, one menu row and one
 * binding (`serial-send-break`) serve both. A telnet tab's "Are you there"
 * (`IAC AYT`, #9570) goes the same way as its break: one telnet command path.
 */
import { useSyncExternalStore } from "react";
import { sendTelnetCommand } from "@/services/api";
import { currentAgentsView, onAgentsView } from "@/store/agentsBridge";
import { toast } from "@/components/ui";
import { formatClock } from "@/components/Terminal/dropCopy";
import { t, tf, type MessageId } from "@/i18n/catalog";
import {
  BREAK_MS,
  isSerialTerminalTab,
  runSerialLineAction,
  TERMINAL_NOTE_EVENT,
  type TerminalNoteDetail,
} from "@/services/serialLine";
import type { SerialLineState } from "@/types/generated/SerialLineState";
import type { TelnetCommand } from "@/types/generated/TelnetCommand";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";
import { readConfigString } from "@/utils/connectionConfigFields";

/** What the telnet check reads of an agent: its id and capabilities. */
export type BreakAgent = Pick<RemoteAgentDefinition, "id" | "capabilities">;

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
 * Whether a tab is a connected telnet terminal that can send telnet commands
 * (break, Are you there): a direct telnet tab always; an agent-hosted one
 * (#9568) only while its agent advertises `telnetCommands` — an older agent
 * cannot send them, so its tab keeps the menus without the rows. Pass the agents from a subscription to
 * re-render when an agent connects or is updated.
 */
export function isTelnetTerminalTab(
  tab: TerminalTab | null | undefined,
  agents: readonly BreakAgent[] = currentAgentsView().remoteAgents
): tab is TerminalTab & { sessionId: string } {
  if (!tab || tab.contentType !== "terminal" || !tab.sessionId) return false;
  if (tab.config.type === "telnet") return true;
  if (
    tab.config.type !== "remote-session" ||
    readConfigString(tab.config, "sessionType") !== "telnet"
  ) {
    return false;
  }
  const agentId = readConfigString(tab.config, "agentId");
  return agents.find((a) => a.id === agentId)?.capabilities?.telnetCommands === true;
}

/**
 * The remote agents, re-rendering when the agents view changes, for
 * {@link isTelnetTerminalTab}: an agent that connects or is updated may start
 * offering the telnet commands (#9568).
 */
export function useBreakAgents(): readonly BreakAgent[] {
  return useSyncExternalStore(onAgentsView, currentAgentsView).remoteAgents;
}

/**
 * The break target of a tab: its serial line, or its telnet connection;
 * `null` for any other tab. Pass the serial store's `states` and the agents
 * from a subscription to re-render when an agent reports its line levels or
 * its capabilities.
 */
export function breakTargetOf(
  tab: TerminalTab | null | undefined,
  serialStates?: Record<string, SerialLineState>,
  agents?: readonly BreakAgent[]
): BreakTarget | null {
  if (isSerialTerminalTab(tab, serialStates)) {
    return { protocol: "serial", tab: { id: tab.id, sessionId: tab.sessionId } };
  }
  if (isTelnetTerminalTab(tab, agents)) {
    return { protocol: "telnet", tab: { id: tab.id, sessionId: tab.sessionId } };
  }
  return null;
}

/** Each telnet command's scrollback marker and failure title. */
const TELNET_COMMAND_TEXT: Record<TelnetCommand, { marker: MessageId; failed: MessageId }> = {
  break: { marker: "serialLine.marker.break", failed: "sendBreak.failed" },
  areYouThere: { marker: "telnetAyt.marker", failed: "telnetAyt.failed" },
};

/**
 * Send a telnet command on a telnet tab: `IAC BRK` (#9546) or `IAC AYT`
 * (#9570). The scrollback gets its marker on success ("— break sent 12:04:31
 * —"), and a failure toasts.
 */
export async function runTelnetCommand(tab: BreakTab, command: TelnetCommand): Promise<void> {
  const text = TELNET_COMMAND_TEXT[command];
  try {
    await sendTelnetCommand(tab.sessionId, command);
    const detail: TerminalNoteDetail = {
      tabId: tab.id,
      text: tf(text.marker, { time: formatClock(new Date()) }),
    };
    window.dispatchEvent(new CustomEvent(TERMINAL_NOTE_EVENT, { detail }));
  } catch (err) {
    toast.failure({ title: t(text.failed), reason: err });
  }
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
  await runTelnetCommand(tab, "break");
}
