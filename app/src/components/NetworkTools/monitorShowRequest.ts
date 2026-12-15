import { create } from "zustand";
import { useAppStore } from "@/store/appStore";
import { useMonitorDownAlerts } from "./monitorDownAlerts";

interface MonitorShowRequest {
  /** The monitor whose checks the page is asked to show, until it takes it. */
  showId: string | null;
  /** The page is asked to open its New monitor form, until it takes it. */
  newForm: boolean;
  request: (id: string) => void;
  requestNew: () => void;
  clear: () => void;
}

/**
 * "Open" on a monitor (#6830): a sidebar row, its context menu or a down
 * alert asks, and the HTTP monitor page shows that monitor's checks and
 * clears the request. "New monitor" asks the page to open its form instead.
 */
export const useMonitorShowRequest = create<MonitorShowRequest>((set) => ({
  showId: null,
  newForm: false,
  request: (id) => set({ showId: id, newForm: false }),
  requestNew: () => set({ showId: null, newForm: true }),
  clear: () => set({ showId: null, newForm: false }),
}));

/** Open the HTTP monitor page (its one tab) showing monitor `id`'s checks. */
export function openMonitor(id: string): void {
  // Opened: its down marker has been seen (#6829).
  useMonitorDownAlerts.getState().clear(id);
  useMonitorShowRequest.getState().request(id);
  useAppStore.getState().openNetworkDiagnosticTab("http-monitor");
}

/** Open the HTTP monitor page (its one tab) on the New monitor form. */
export function openNewMonitor(): void {
  useMonitorShowRequest.getState().requestNew();
  useAppStore.getState().openNetworkDiagnosticTab("http-monitor");
}
