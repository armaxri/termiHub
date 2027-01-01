import { StateCreator } from "zustand";

import {
  clearScheduleHistory as apiClearScheduleHistory,
  deleteSchedule as apiDeleteSchedule,
  listSchedules as apiListSchedules,
  reorderSchedules as apiReorderSchedules,
  runScheduleNow as apiRunScheduleNow,
  saveSchedule as apiSaveSchedule,
  setScheduleEnabled as apiSetScheduleEnabled,
  setSchedulesPaused as apiSetSchedulesPaused,
} from "@/services/scheduleApi";
import type { ScheduleAction, ScheduleInput, ScheduleView, SchedulerState } from "@/types/schedule";
import { newId } from "@/services/transport/ids";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

import { reorderAndPersist } from "@/store/listReorder";
import type { AppState } from "../appStore";

/**
 * Scheduled automations: the frontend mirror of the
 * backend scheduler's state. The backend is authoritative — every action goes
 * through a command and then adopts the returned state; `schedules-changed`
 * events (a run settled, a next run moved) trigger {@link loadSchedules}.
 */
export interface SchedulesSlice {
  /** Every schedule with its live state (next run, running, last result). */
  schedules: ScheduleView[];
  /** The global pause switch. */
  schedulesPaused: boolean;
  /** The first load has finished, whether it found anything or not (#6350). */
  schedulesLoaded: boolean;
  /** Re-fetch the scheduler state from the backend. */
  loadSchedules: () => Promise<void>;
  /** Add or update a schedule (new ones are stored disabled). */
  saveSchedule: (input: ScheduleInput) => Promise<ScheduleView>;
  /** Delete a schedule. */
  deleteSchedule: (scheduleId: string) => Promise<void>;
  /** Move a schedule in the user's order and store it (#7906). */
  reorderSchedules: (oldIndex: number, newIndex: number) => Promise<void>;
  /**
   * Enable/disable a schedule. The first enable must pass `confirmed` (the
   * user confirmed the target hosts), otherwise the backend refuses.
   */
  setScheduleEnabled: (
    scheduleId: string,
    enabled: boolean,
    confirmed: boolean
  ) => Promise<ScheduleView>;
  /** Clear the recorded attempts of these schedules; the last result stays. */
  clearScheduleHistory: (scheduleIds: string[]) => Promise<void>;
  /** Pause or resume all schedules. */
  setSchedulesPaused: (paused: boolean) => Promise<void>;
  /**
   * Run a schedule now (#9551), as its row's "Run now…" asks: the backend
   * fires it to the windows and records it as a manual run.
   */
  runScheduleNow: (scheduleId: string) => Promise<void>;
  /**
   * Save a copy named "Copy of …" right after it (#9551). The backend stores
   * the copy switched off and unconfirmed, so it asks the first-on
   * confirmation again. Resolves to the copy.
   */
  duplicateSchedule: (scheduleId: string) => Promise<ScheduleView | null>;
  /**
   * The open schedule editor: an existing schedule (`scheduleId`) or a new one,
   * optionally pre-targeting an automation. `null` when closed.
   */
  scheduleEditor: ScheduleEditorState | null;
  /** Open the schedule editor (from the schedules list or an automation row). */
  openScheduleEditor: (opts?: ScheduleEditorState) => void;
  /** Close the schedule editor. */
  closeScheduleEditor: () => void;
}

/** What the schedule editor is editing. */
export interface ScheduleEditorState {
  /** The schedule to edit; absent for a new schedule. */
  scheduleId?: string;
  /** For a new schedule: the automation to pre-select. */
  action?: ScheduleAction;
  /** Start at the connections, to repair them. */
  startAtConnections?: boolean;
  /** The id a new schedule is saved under (minted when the editor opens). */
  draftId?: string;
  /**
   * Opened from the automation editor (#7044): the schedule editor takes its
   * place rather than opening over it. The automation editor hides with its
   * unsaved draft, and comes back when this one closes, with the focus on the
   * control named here (its `data-testid`).
   */
  fromAutomationEditor?: { openerTestId: string };
}

/** How often a load re-reads a list a local write changed while it was in flight. */
const MAX_STALE_LOAD_RETRIES = 3;

export const createSchedulesSlice: StateCreator<AppState, [], [], SchedulesSlice> = (set, get) => {
  /**
   * Counts local writes to the list and their backend round trips. A load
   * whose reply was read before such a write landed would put the old list
   * back: a copy the Duplicate just moved next to its original jumped back to
   * the end when a `schedules-changed` reload crossed its reorder.
   */
  let writes = 0;
  const wrote = () => {
    writes += 1;
  };
  /** Order writes the backend has not stored yet (the list shows them already). */
  const storing = new Set<Promise<void>>();

  /** Replace one schedule in the list with a fresh view from the backend. */
  const adopt = (view: ScheduleView) => {
    wrote();
    set((state) => {
      const exists = state.schedules.some((s) => s.id === view.id);
      return {
        schedules: exists
          ? state.schedules.map((s) => (s.id === view.id ? view : s))
          : [...state.schedules, view],
      };
    });
  };

  return {
    schedules: [],
    schedulesPaused: false,
    schedulesLoaded: false,

    loadSchedules: async () => {
      try {
        let state: SchedulerState;
        for (let attempt = 0; ; attempt++) {
          const seen = writes;
          state = await apiListSchedules();
          const unstored = [...storing];
          // A write crossed the read, or one is still being stored: the reply
          // may predate it, so read again once it has landed.
          if ((seen === writes && unstored.length === 0) || attempt >= MAX_STALE_LOAD_RETRIES) {
            break;
          }
          await Promise.allSettled(unstored);
        }
        set({ schedules: state.schedules, schedulesPaused: state.paused });
      } catch (err) {
        frontendLog("schedules", `Failed to load schedules: ${errorMessage(err)}`);
      } finally {
        set({ schedulesLoaded: true });
      }
    },

    saveSchedule: async (input) => {
      const view = await apiSaveSchedule(input);
      adopt(view);
      return view;
    },

    deleteSchedule: async (scheduleId) => {
      await apiDeleteSchedule(scheduleId);
      wrote();
      set((state) => ({ schedules: state.schedules.filter((s) => s.id !== scheduleId) }));
    },

    reorderSchedules: (oldIndex, newIndex) =>
      reorderAndPersist(
        {
          current: () => get().schedules,
          apply: (schedules) => {
            wrote();
            set({ schedules });
          },
          persist: async (ids) => {
            const stored = apiReorderSchedules(ids);
            storing.add(stored);
            try {
              await stored;
            } finally {
              storing.delete(stored);
              // A load read before the backend stored the order still has the old one.
              wrote();
            }
          },
          thing: "schedule",
        },
        { oldIndex, newIndex }
      ),

    setScheduleEnabled: async (scheduleId, enabled, confirmed) => {
      const view = await apiSetScheduleEnabled(scheduleId, enabled, confirmed);
      adopt(view);
      return view;
    },

    clearScheduleHistory: async (scheduleIds) => {
      await apiClearScheduleHistory(scheduleIds);
      wrote();
      set((state) => ({
        schedules: state.schedules.map((s) =>
          scheduleIds.includes(s.id) ? { ...s, history: [] } : s
        ),
      }));
    },

    setSchedulesPaused: async (paused) => {
      const state = await apiSetSchedulesPaused(paused);
      set({ schedules: state.schedules, schedulesPaused: state.paused });
    },

    runScheduleNow: async (scheduleId) => {
      await apiRunScheduleNow(scheduleId);
      // The fire marks it running: show it at once, not on the next load.
      await get().loadSchedules();
    },

    duplicateSchedule: async (scheduleId) => {
      const original = get().schedules.find((s) => s.id === scheduleId);
      if (!original) return null;
      const view = await apiSaveSchedule({
        id: newId("schedule"),
        name: `Copy of ${original.name}`,
        description: original.description,
        action: structuredClone(original.action),
        targets: structuredClone(original.targets),
        rule: structuredClone(original.rule),
        missedRuns: original.missedRuns,
        connectIfNeeded: original.connectIfNeeded,
      });
      adopt(view);
      // Right after the original, as a copied connection or automation lands.
      const list = get().schedules;
      const from = list.findIndex((s) => s.id === view.id);
      const to = list.findIndex((s) => s.id === scheduleId) + 1;
      if (from >= 0 && to > 0 && from !== to) await get().reorderSchedules(from, to);
      return view;
    },

    scheduleEditor: null,
    openScheduleEditor: (opts) =>
      set({
        scheduleEditor: { ...opts, draftId: opts?.scheduleId ?? newId("schedule") },
      }),
    closeScheduleEditor: () => set({ scheduleEditor: null }),
  };
};
