import { useAppStore } from "@/store/appStore";
import { useSessionLoggingStore } from "@/store/sessionLoggingState";
import type { TerminalTab } from "@/types/terminal";
import { loggingRow, recordRow } from "./sessionActionRows";
import { startSessionLogging, stopSessionLogging } from "./sessionLoggingActions";
import { TabMenuEntries, type TabMenuEntry } from "./terminalTabMenuItems";

/** What a terminal's logging and recording rows are built from. */
export interface TerminalSessionMenuState {
  /** The tab holds a live terminal session, so logging and recording can start. */
  live: boolean;
  /** The tab's session logs its output. */
  logging: boolean;
  /** Where a recording runs: in this tab, in another one, or nowhere. */
  recording: "here" | "elsewhere" | null;
  /** The tab's title, for "Start recording in <tab>". */
  title: string;
}

/** The actions the rows run, on the menu's own tab. */
export interface TerminalSessionMenuActions {
  onToggleLogging: () => void;
  onToggleRecording: () => void;
}

/**
 * The logging and recording rows of a terminal's menus (#9750), in the
 * toolbar's "…" menu's words and keys (`sessionActionRows`): the "Log session
 * output" check row, then "Start recording in <tab>", or "Stop recording" on
 * the recorded tab. Nothing starts on a tab without a live session, and no
 * record row is offered while another tab is recorded; a running log or
 * recording can always be stopped.
 */
export function terminalSessionMenuEntries(
  state: TerminalSessionMenuState,
  actions: TerminalSessionMenuActions
): TabMenuEntry[] {
  const entries: TabMenuEntry[] = [];
  if (state.live || state.logging) {
    entries.push({
      kind: "check",
      testId: "tab-context-logging",
      ...loggingRow(state.logging),
      onSelect: actions.onToggleLogging,
    });
  }
  if (state.recording === "here") {
    entries.push({
      kind: "item",
      testId: "tab-context-stop-recording",
      ...recordRow(true, state.title),
      onSelect: actions.onToggleRecording,
    });
  } else if (state.recording === null && state.live) {
    entries.push({
      kind: "item",
      testId: "tab-context-record",
      ...recordRow(false, state.title),
      onSelect: actions.onToggleRecording,
    });
  }
  return entries;
}

/** Props for {@link TerminalSessionMenuItems}. */
export interface TerminalSessionMenuItemsProps {
  /** The terminal tab the menu is for. */
  tab: Pick<TerminalTab, "id" | "sessionId" | "title">;
  /** The tab holds a live session. */
  live: boolean;
}

/**
 * The logging and recording rows of one terminal (#9750), rendered inside its
 * open tab or in-terminal menu. They act on that tab, not the active one:
 * logging starts or stops for its session, a recording starts in it.
 */
export function TerminalSessionMenuItems({ tab, live }: TerminalSessionMenuItemsProps) {
  const sessionId = tab.sessionId ?? null;
  const logging = useSessionLoggingStore((s) => sessionId !== null && s.sessions.has(sessionId));
  const recordedTabId = useAppStore((s) => s.recording?.tabId ?? null);
  const recording = recordedTabId === null ? null : recordedTabId === tab.id ? "here" : "elsewhere";
  const entries = terminalSessionMenuEntries(
    { live: live && sessionId !== null, logging, recording, title: tab.title || "Terminal" },
    {
      onToggleLogging: () => {
        if (sessionId === null) return;
        void (logging
          ? stopSessionLogging(sessionId)
          : startSessionLogging(sessionId, { tabId: tab.id, name: tab.title }));
      },
      onToggleRecording: () => {
        const store = useAppStore.getState();
        if (store.recording) store.stopRecording();
        else store.startRecording({ tabId: tab.id });
      },
    }
  );
  return <TabMenuEntries entries={entries} />;
}
