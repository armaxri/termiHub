/**
 * Serial line control for serial tabs (#6753): send a BREAK, set DTR / RTS
 * and pulse DTR to reset a board — on a direct port, or on one on a remote
 * agent's host (#6761).
 *
 * The backend is the source of truth for the line levels; this store mirrors
 * them per session so the "…" menu, the terminal context menu and the palette
 * all show the same DTR / RTS ticks. Each action writes a marker into the
 * tab's scrollback ("— break sent 12:04:31 —"), styled like the drop markers.
 */
import { create } from "zustand";
import { getSerialLineState, serialLineControl } from "@/services/api";
import { toast } from "@/components/ui";
import { formatClock } from "@/components/Terminal/dropCopy";
import { t, tf } from "@/i18n/catalog";
import { readConfigString } from "@/utils/connectionConfigFields";
import type { SerialLineAction } from "@/types/generated/SerialLineAction";
import type { SerialLineState } from "@/types/generated/SerialLineState";
import type { TerminalTab } from "@/types/terminal";
import { forgetWithSession } from "@/store/departedState";

/** How long "Send break" holds the line (ms), as the backend's default. */
export const BREAK_MS = 300;
/** How long "Pulse DTR" drops DTR (ms), as the backend's default. */
export const DTR_PULSE_MS = 100;

/** Window event that writes a note line into a terminal's scrollback. */
export const TERMINAL_NOTE_EVENT = "termihub:terminal-note";

/** Detail of {@link TERMINAL_NOTE_EVENT}. */
export interface TerminalNoteDetail {
  tabId: string;
  text: string;
}

interface SerialLineStore {
  /** Line levels per session id, once known. */
  states: Record<string, SerialLineState>;
  setState: (sessionId: string, state: SerialLineState | null) => void;
}

/** Per-session line levels of the open serial tabs. */
export const useSerialLineStore = create<SerialLineStore>((set) => ({
  states: {},
  setState: (sessionId, state) =>
    set((s) => {
      const states = { ...s.states };
      if (state) states[sessionId] = state;
      else delete states[sessionId];
      return { states };
    }),
}));

/** A connected terminal tab with its session. */
type SessionTab = TerminalTab & { sessionId: string };

/**
 * Where a connected serial terminal's port is: `"direct"` on this machine,
 * `"agent"` on a remote agent's host (#6761), `null` for any other tab.
 */
export function serialTabKind(tab: TerminalTab | null | undefined): "direct" | "agent" | null {
  if (!tab || tab.contentType !== "terminal" || !tab.sessionId) return null;
  if (tab.config.type === "serial") return "direct";
  if (
    tab.config.type === "remote-session" &&
    readConfigString(tab.config, "sessionType") === "serial"
  ) {
    return "agent";
  }
  return null;
}

/**
 * Whether a tab is a connected serial terminal offered line control. A direct
 * serial tab always is; an agent-hosted one (#6761) only once its agent has
 * reported the line levels — an older agent never does, so its tab keeps the
 * menus without the serial section. Pass the store's `states` from a
 * subscription to re-render when they arrive.
 */
export function isSerialTerminalTab(
  tab: TerminalTab | null | undefined,
  states: Record<string, SerialLineState> = useSerialLineStore.getState().states
): tab is SessionTab {
  switch (serialTabKind(tab)) {
    case "direct":
      return true;
    case "agent":
      return !!states[(tab as SessionTab).sessionId];
    default:
      return false;
  }
}

/** Agent sessions already asked for their line levels (#6761). */
const probedAgentSessions = new Set<string>();

/**
 * Ask an agent-hosted serial tab's agent for its line levels once per
 * session, so its menus can offer the serial section (#6761). A direct tab
 * and an already-asked session are left alone; an agent that cannot answer
 * leaves the section hidden.
 */
export function probeAgentSerialLine(tab: TerminalTab | null | undefined): void {
  if (serialTabKind(tab) !== "agent") return;
  const { sessionId } = tab as SessionTab;
  if (probedAgentSessions.has(sessionId)) return;
  probedAgentSessions.add(sessionId);
  void refreshSerialLineState(sessionId);
}

// A session no tab shows any more: forget that it was asked, and its levels
// (#7329). Session ids are never reused.
forgetWithSession((sessionId) => {
  probedAgentSessions.delete(sessionId);
  if (sessionId in useSerialLineStore.getState().states) {
    useSerialLineStore.getState().setState(sessionId, null);
  }
});

/** How many agent sessions were asked for their line levels (tests). */
export function probedAgentSerialSessions(): number {
  return probedAgentSessions.size;
}

/** Forget which agent sessions were asked (tests). */
export function resetSerialLineProbes(): void {
  probedAgentSessions.clear();
}

/** Fetch a session's line levels into the store; quietly drops a failure. */
export async function refreshSerialLineState(sessionId: string): Promise<void> {
  try {
    useSerialLineStore.getState().setState(sessionId, await getSerialLineState(sessionId));
  } catch {
    useSerialLineStore.getState().setState(sessionId, null);
  }
}

/** The scrollback marker for an action that succeeded. */
export function serialLineMarker(action: SerialLineAction, at: Date): string {
  const time = formatClock(at);
  switch (action.kind) {
    case "sendBreak":
      return tf("serialLine.marker.break", { time });
    case "pulseDtr":
      return tf("serialLine.marker.pulseDtr", { time });
    case "setDtr":
      return tf(action.on ? "serialLine.marker.dtrOn" : "serialLine.marker.dtrOff", { time });
    case "setRts":
      return tf(action.on ? "serialLine.marker.rtsOn" : "serialLine.marker.rtsOff", { time });
    case "setBaudRate":
      return tf("serialLine.marker.baudRate", { rate: String(action.baudRate), time });
  }
}

/**
 * Run one line action on a serial tab: update the shown levels and mark the
 * scrollback on success, toast on failure.
 */
export async function runSerialLineAction(
  tab: { id: string; sessionId: string },
  action: SerialLineAction
): Promise<void> {
  try {
    const state = await serialLineControl(tab.sessionId, action);
    useSerialLineStore.getState().setState(tab.sessionId, state);
    const detail: TerminalNoteDetail = {
      tabId: tab.id,
      text: serialLineMarker(action, new Date()),
    };
    window.dispatchEvent(new CustomEvent(TERMINAL_NOTE_EVENT, { detail }));
  } catch (err) {
    toast.failure({ title: t("serialLine.failed"), reason: err });
  }
}

/** The action that flips DTR from its shown level. */
export function toggleDtrAction(state: SerialLineState | undefined): SerialLineAction {
  return { kind: "setDtr", on: !(state?.dtr ?? true) };
}

/** The action that flips RTS from its shown level. */
export function toggleRtsAction(state: SerialLineState | undefined): SerialLineAction {
  return { kind: "setRts", on: !(state?.rts ?? true) };
}

/**
 * The rates the live baud switch offers (#6931), as the connection editor's
 * picker lists them (`COMMON_BAUD_RATES` in `crates/core/src/backends/serial.rs`).
 */
export const COMMON_BAUD_RATES: readonly number[] = [
  300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 74880, 115200, 230400, 250000, 460800, 500000,
  921600, 1000000, 1500000, 2000000, 3000000,
];

/** A typed custom rate as a positive whole number, or `null` when it is not one. */
export function parseBaudRate(text: string): number | null {
  const trimmed = text.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return null;
  const rate = Number(trimmed);
  return rate <= 0xffff_ffff ? rate : null;
}

/** Labels of the serial rows, shared by the menus. */
export const SERIAL_LINE_LABELS = {
  sendBreak: () => t("serialLine.sendBreak"),
  dtr: () => t("serialLine.dtr"),
  rts: () => t("serialLine.rts"),
  pulseDtr: () => t("serialLine.pulseDtr"),
  rtsFlowControlled: () => t("serialLine.rtsFlowControlled"),
};
