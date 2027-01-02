import { create } from "zustand";
import {
  sectionOpen,
  useSidebarSection,
  useSidebarSections,
} from "@/components/Sidebar/sidebarSections";
import type { HistoryOutcome } from "./historyEntries";
import { revealSidebarView } from "@/services/sidebarFocus";
import { useAppStore } from "@/store/appStore";

/** The Automations view's collapsible sections. */
export type AutomationSection = "list" | "history" | "schedules";

/**
 * Each section's id in the one sidebar sections store (#7945) and its default.
 * History and Schedules start closed, so the list of automations gets the
 * sidebar's height; whatever leads the user to a section (a row's "Recent
 * runs", the status bar's schedules, a saved schedule) opens it. The list
 * itself can be closed too (#6418), and opens again on a save.
 */
export const AUTOMATION_SECTIONS: Readonly<
  Record<AutomationSection, { id: string; defaultOpen: boolean }>
> = {
  list: { id: "automations.list", defaultOpen: true },
  history: { id: "automations.history", defaultOpen: false },
  schedules: { id: "automations.schedules", defaultOpen: false },
};

/** Whether `section` is open now, from the one sidebar sections store. */
export function automationSectionOpen(section: AutomationSection): boolean {
  const { id, defaultOpen } = AUTOMATION_SECTIONS[section];
  return sectionOpen(useSidebarSections.getState().choices, id, defaultOpen);
}

/** Whether `section` is open, as a hook that re-renders when it changes. */
export function useAutomationSectionOpen(section: AutomationSection): boolean {
  const { id, defaultOpen } = AUTOMATION_SECTIONS[section];
  return useSidebarSection(id, defaultOpen).open;
}

/** Store a choice for `section` in the one sidebar sections store. */
function storeOpen(section: AutomationSection, open: boolean): void {
  useSidebarSections.getState().setOpen(AUTOMATION_SECTIONS[section].id, open);
}

/**
 * The Automations sidebar's own session state (#5818, slice 6): what the
 * history is narrowed to, what was saved last, and the rules for opening its
 * sections. Kept in memory for the app session only (termiHub keeps no UI
 * state in browser storage). The history's outcome filter (#9308) is kept here too. Whether a section is open lives in the one
 * sidebar sections store like every other sidebar's (#7945); the actions here
 * add the Automations rules on top of it: History and Schedules open one at a
 * time, closing History marks its runs seen, and a save opens the list.
 */
export interface AutomationSectionsState {
  /** The automation the history is narrowed to; `null` shows every run. */
  historyAutomationId: string | null;
  /**
   * The outcome the history is narrowed to by its "Show only" chips (#9308);
   * `null` shows every outcome.
   */
  historyOutcome: HistoryOutcome | null;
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
   * the status bar), so it marks itself as what changed (#5860).
   */
  schedulesRevealed: number;
  /**
   * Counts the times a run's program output was asked for from elsewhere (a
   * toast's or History entry's "Show output"), so the panel comes into view
   * and takes the focus (#8584).
   */
  outputRevealed: number;
  /**
   * The run the History was asked to show (#9162): a run toast's History link
   * or a terminal's automation mark. The History opens that run's row and
   * focuses it once its list shows the run, then clears this. A run the
   * History no longer holds leaves it opened on the automation's runs.
   */
  historyReveal: { runId: string; seq: number } | null;
  /**
   * The schedule the Schedules section was asked to show (#10266): the
   * status-bar chip's "Show “…”". The section selects and focuses its row
   * once it renders, scrolled into view, then clears this.
   */
  scheduleReveal: { id: string; seq: number } | null;
  /** The Schedules section has shown the schedule it was asked for. */
  clearScheduleReveal: () => void;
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
  /** Narrow the history to one outcome, or `null` for every outcome. */
  setHistoryOutcome: (outcome: HistoryOutcome | null) => void;
  /** Open the History section on one automation's runs, at `runId` when given. */
  showHistoryOf: (automationId: string, runId?: string) => void;
  /** The History has shown the run it was asked for. */
  clearHistoryReveal: () => void;
}

/** The session-only state of the Automations sidebar, beside its sections. */
export const useAutomationSections = create<AutomationSectionsState>((set) => ({
  historyAutomationId: null,
  historyOutcome: null,
  historySeenAt: null,
  saved: null,
  markSaved: (id) => {
    // The saved row shows: a closed list opens on it.
    storeOpen("list", true);
    set((s) => ({ saved: { id, seq: (s.saved?.seq ?? 0) + 1 } }));
  },
  savedSchedule: null,
  schedulesRevealed: 0,
  outputRevealed: 0,
  historyReveal: null,
  scheduleReveal: null,
  clearScheduleReveal: () => set({ scheduleReveal: null }),
  markScheduleSaved: (id) =>
    set((s) => ({ savedSchedule: { id, seq: (s.savedSchedule?.seq ?? 0) + 1 } })),
  setListOpen: (open) => storeOpen("list", open),
  // One at a time: the open one needs the room.
  setSchedulesOpen: (open) => {
    if (open) closeHistory(set);
    storeOpen("schedules", open);
  },
  setHistoryOpen: (open) => {
    if (open) storeOpen("schedules", false);
    else closeHistory(set);
    storeOpen("history", open);
  },
  setHistoryAutomationId: (historyAutomationId) => set({ historyAutomationId }),
  setHistoryOutcome: (historyOutcome) => set({ historyOutcome }),
  showHistoryOf: (historyAutomationId, runId) => {
    storeOpen("schedules", false);
    storeOpen("history", true);
    // An automation's runs, every outcome of them: its "Recent runs" are all.
    set((s) => ({
      historyAutomationId,
      historyOutcome: null,
      historyReveal: runId ? { runId, seq: (s.historyReveal?.seq ?? 0) + 1 } : null,
    }));
  },
  clearHistoryReveal: () => set({ historyReveal: null }),
}));

/** Close the History; if it was open, what it showed has been seen (#6448). */
function closeHistory(set: (partial: Partial<AutomationSectionsState>) => void): void {
  if (automationSectionOpen("history")) set({ historySeenAt: new Date().toISOString() });
  // A run asked for and not shown yet is not shown on a later opening.
  set({ historyReveal: null });
  storeOpen("history", false);
}

/** Show the Automations view with its Schedules section open. */
export function showSchedulesInSidebar(): void {
  useAutomationSections.getState().setSchedulesOpen(true);
  useAutomationSections.setState((s) => ({ schedulesRevealed: s.schedulesRevealed + 1 }));
  showAutomationsView();
}

/**
 * Show one schedule (#10266): the Automations view, with the sidebar shown
 * and the Schedules section opened, the schedule's row selected, focused and
 * scrolled into view, where its reason line is. The status-bar chip's menu
 * uses it, as the Services chip uses `showService` and the Plugins chip
 * `showPlugin`. The automation search never hides a schedule, so there is
 * no filter to clear.
 */
export function showSchedule(scheduleId: string): void {
  const { layoutConfig, updateLayoutConfig } = useAppStore.getState();
  if (!layoutConfig.sidebarVisible) updateLayoutConfig({ sidebarVisible: true });
  useAutomationSections.getState().setSchedulesOpen(true);
  useAutomationSections.setState((s) => ({
    scheduleReveal: { id: scheduleId, seq: (s.scheduleReveal?.seq ?? 0) + 1 },
  }));
  showAutomationsView();
}

/** Show the Automations view with the output panel of a run's program in view (#8584). */
export function showRunOutputInSidebar(): void {
  showAutomationsView();
  useAutomationSections.setState((s) => ({ outputRevealed: s.outputRevealed + 1 }));
}

/**
 * Show the Automations view with the History of one automation open (#6024);
 * with `runId`, scrolled to that run, its row opened and focused (#9162).
 */
export function showHistoryInSidebar(automationId: string, runId?: string): void {
  useAutomationSections.getState().showHistoryOf(automationId, runId);
  showAutomationsView();
}

/**
 * Show the Automations view (the status bar's Automations chip, #9552); one
 * that already shows stays open.
 */
export function showAutomationsView(): void {
  revealSidebarView("automations");
}
