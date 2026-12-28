import { create } from "zustand";
import { revealSidebarView } from "@/services/sidebarFocus";

/**
 * What the Services sidebar (#6028) remembers while the app runs (termiHub keeps
 * no UI state in browser storage). Which groups are closed is in the one sidebar
 * sections store (#7904).
 */
export interface ServicesView {
  /** Whether the Open connections window shows (#6028, slice 6). */
  openConnections: boolean;
  setOpenConnections: (open: boolean) => void;
  /** A Stop all that was asked for elsewhere, e.g. by a shortcut, and not taken up yet. */
  stopAllRequested: boolean;
  requestStopAll: () => void;
  takeStopAll: () => void;
}

export const useServicesView = create<ServicesView>((set) => ({
  openConnections: false,
  setOpenConnections: (open) => set({ openConnections: open }),
  stopAllRequested: false,
  requestStopAll: () => set({ stopAllRequested: true }),
  takeStopAll: () => set({ stopAllRequested: false }),
}));

/**
 * Show the Services view; a Services view that already shows stays open.
 */
export function showServicesView(): void {
  revealSidebarView("services");
}

/** Show the Services and ask its Stop all, which asks first when something is open. */
export function stopAllServices(): void {
  showServicesView();
  useServicesView.getState().requestStopAll();
}
