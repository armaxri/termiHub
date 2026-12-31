import { create } from "zustand";
import { useAppStore } from "@/store/appStore";
import { useMonitorDownAlerts } from "./monitorDownAlerts";

interface MonitorShowRequest {
  /** The monitor whose checks the page is asked to show, until it takes it. */
  showId: string | null;
  /** The page is asked to open its New monitor form, until it takes it. */
  newForm: boolean;
  /**
   * The Monitors folder a new monitor goes into (a folder's "New monitor",
   * #9935), until the form's Save and start takes it; `null` for the top.
   */
  newFolderId: string | null;
  request: (id: string) => void;
  requestNew: (folderId?: string | null) => void;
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
  newFolderId: null,
  request: (id) => set({ showId: id, newForm: false, newFolderId: null }),
  requestNew: (folderId = null) => set({ showId: null, newForm: true, newFolderId: folderId }),
  clear: () => set({ showId: null, newForm: false }),
}));

/** Open the HTTP monitor page (its one tab) showing monitor `id`'s checks. */
export function openMonitor(id: string): void {
  // Opened: its down marker has been seen (#6829).
  useMonitorDownAlerts.getState().clear(id);
  useMonitorShowRequest.getState().request(id);
  useAppStore.getState().openNetworkDiagnosticTab("http-monitor");
}

/**
 * Open the HTTP monitor page (its one tab) on the New monitor form; the new
 * monitor goes into `folderId` when given (a folder's "New monitor", #9935).
 */
export function openNewMonitor(folderId: string | null = null): void {
  useMonitorShowRequest.getState().requestNew(folderId);
  useAppStore.getState().openNetworkDiagnosticTab("http-monitor");
}

/** The folder the next new monitor goes into, taken once (#9935). */
export function takeNewMonitorFolder(): string | null {
  const { newFolderId } = useMonitorShowRequest.getState();
  if (newFolderId !== null) useMonitorShowRequest.setState({ newFolderId: null });
  return newFolderId;
}
