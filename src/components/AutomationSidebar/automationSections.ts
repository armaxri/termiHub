import { create } from "zustand";
import { useAppStore } from "@/store/appStore";

/**
 * Which sections under the automation list are open, and what the history is
 * narrowed to (#5818, slice 6). Kept in memory for the app session only
 * (termiHub keeps no UI state in browser storage). Both start closed, so the
 * list of automations gets the sidebar's height; whatever leads the user to a
 * section (a row's "Recent runs", the status bar's schedules, a saved schedule)
 * opens it. The list itself can be closed too (#6418), and opens again on a save.
 */
export interface AutomationSectionsState {
  /**
   * Whether the list of automations is open (#6418). Closed, it leaves its room
   * to the sections below; its header still counts the automations.
   */
  listOpen: boolean;
  /** Whether the Schedules section is open. */
  schedulesOpen: boolean;
  /** Whether the History section is open. */
  historyOpen: boolean;
  /** The automation the history is narrowed to; `null` shows every run. */
  historyAutomationId: string | null;
  /**
   * When the History was last closed after being open (ISO), or `null` when it
   * was not open yet this session: its closed summary counts the failures
   * since then as unseen (#6448).
   */
  historySeenAt: string | null;
  /**
   * The automation saved last, so its row can be marked (#5687); `seq` tells two
   * saves of the same one apart.
   */
  saved: { id: string; seq: number } | null;
  /** The schedule saved last, marked and scrolled to the same way (#6024). */
  savedSchedule: { id: string; seq: number } | null;
  /**
   * Counts the times the Schedules section was opened from elsewhere (Settings,
   * the status bar), so it marks itself as what changed (#5860, G-009).
   */
  schedulesRevealed: number;
  /** Mark a schedule's row as just saved. */
  markScheduleSaved: (scheduleId: string) => void;
  /** Mark an automation's row as just saved. */
  markSaved: (automationId: string) => void;
  /** Open or close the list of automations. */
  setListOpen: (open: boolean) => void;
  /** Open or close the Schedules section. */
  setSchedulesOpen: (open: boolean) => void;
  /** Open or close the History section. */
  setHistoryOpen: (open: boolean) => void;
  /** Narrow the history to one automation, or `null` for every run. */
  setHistoryAutomationId: (automationId: string | null) => void;
  /** Open the History section on one automation's runs. */
  showHistoryOf: (automationId: string) => void;
}

/** The session-only state of the Automations sidebar's sections. */
export const useAutomationSections = create<AutomationSectionsState>((set) => ({
  listOpen: true,
  schedulesOpen: false,
  historyOpen: false,
  historyAutomationId: null,
  historySeenAt: null,
  saved: null,
  // The saved row shows: a closed list opens on it.
  markSaved: (id) => set((s) => ({ listOpen: true, saved: { id, seq: (s.saved?.seq ?? 0) + 1 } })),
  savedSchedule: null,
  schedulesRevealed: 0,
  markScheduleSaved: (id) =>
    set((s) => ({ savedSchedule: { id, seq: (s.savedSchedule?.seq ?? 0) + 1 } })),
  setListOpen: (listOpen) => set({ listOpen }),
  // One at a time: the open one needs the room (B-034).
  setSchedulesOpen: (schedulesOpen) =>
    set((s) =>
      schedulesOpen ? { schedulesOpen, historyOpen: false, ...seenOnClose(s) } : { schedulesOpen }
    ),
  setHistoryOpen: (historyOpen) =>
    set((s) =>
      historyOpen ? { historyOpen, schedulesOpen: false } : { historyOpen, ...seenOnClose(s) }
    ),
  setHistoryAutomationId: (historyAutomationId) => set({ historyAutomationId }),
  showHistoryOf: (historyAutomationId) =>
    set({ historyOpen: true, schedulesOpen: false, historyAutomationId }),
}));

/** Closing an open History: what it showed until now has been seen (#6448). */
function seenOnClose(s: AutomationSectionsState): Partial<AutomationSectionsState> {
  return s.historyOpen ? { historySeenAt: new Date().toISOString() } : {};
}

/** Show the Automations view with its Schedules section open. */
export function showSchedulesInSidebar(): void {
  useAutomationSections.getState().setSchedulesOpen(true);
  useAutomationSections.setState((s) => ({ schedulesRevealed: s.schedulesRevealed + 1 }));
  showAutomationsView();
}

/** Show the Automations view with the History of one automation open (#6024). */
export function showHistoryInSidebar(automationId: string): void {
  useAutomationSections.getState().showHistoryOf(automationId);
  showAutomationsView();
}

/**
 * Selecting the view that already shows would close the sidebar, so that case
 * leaves it alone.
 */
function showAutomationsView(): void {
  const { sidebarView, sidebarCollapsed, setSidebarView } = useAppStore.getState();
  if (sidebarView !== "automations" || sidebarCollapsed) setSidebarView("automations");
}
