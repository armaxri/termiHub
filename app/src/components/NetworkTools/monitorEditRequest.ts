import { create } from "zustand";

interface MonitorEditRequest {
  /** The monitor a sidebar row asked to edit, until the page takes it. */
  editId: string | null;
  request: (id: string) => void;
  clear: () => void;
}

/**
 * "Edit" on a sidebar monitor row (#6343): the row asks, the HTTP monitor page
 * (opened by the same click) loads that monitor into its form and clears it.
 */
export const useMonitorEditRequest = create<MonitorEditRequest>((set) => ({
  editId: null,
  request: (id) => set({ editId: id }),
  clear: () => set({ editId: null }),
}));
