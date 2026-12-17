import { StateCreator } from "zustand";

import type { AppState } from "../appStore";
import type { HttpMonitorState } from "@/types/network";
import { networkHttpMonitorReorder } from "@/services/networkApi";
import { reorderAndPersist } from "@/store/listReorder";

/**
 * HTTP monitors domain slice (extracted under #2077 via #2300): the list of
 * running network HTTP monitors that the Network Tools sidebar keeps in sync
 * as the single source of truth, plus its replace-all setter. Extracted
 * verbatim from the monolithic root store as a behavior-preserving Zustand
 * slice — the setter still receives the shared `set` typed against the full
 * {@link AppState}, so the public store shape and behavior are unchanged. The
 * tab-opening `openNetworkDiagnosticTab` action deliberately stays in the tab
 * domain. Mirrors the SSH tunnel slice (#2077) and the embedded-server /
 * macros / plugins / session-history / zoom / command-palette slices
 * (#2113/#2114/#2115/#2299/#2300).
 */

export interface HttpMonitorsSlice {
  /** Running network HTTP monitors (populated by NetworkToolsSidebar on open). */
  httpMonitors: HttpMonitorState[];
  /** Replace the full list of HTTP monitors. */
  setHttpMonitors: (monitors: HttpMonitorState[]) => void;
  /**
   * Move a monitor in the user's order (#7977), as every list with a user
   * order does (#7906): shown at once, then stored; put back on failure.
   */
  reorderHttpMonitors: (oldIndex: number, newIndex: number) => Promise<void>;
}

/** A monitor as the shared reorder sees it: by its config's id. */
interface MonitorItem {
  id: string;
  monitor: HttpMonitorState;
}

export const createHttpMonitorsSlice: StateCreator<AppState, [], [], HttpMonitorsSlice> = (
  set,
  get
) => ({
  httpMonitors: [],
  setHttpMonitors: (monitors) => set({ httpMonitors: monitors }),
  reorderHttpMonitors: (oldIndex, newIndex) =>
    reorderAndPersist<MonitorItem>(
      {
        current: () => get().httpMonitors.map((monitor) => ({ id: monitor.config.id, monitor })),
        apply: (items) => set({ httpMonitors: items.map((item) => item.monitor) }),
        persist: networkHttpMonitorReorder,
        thing: "monitor",
      },
      { oldIndex, newIndex }
    ),
});
