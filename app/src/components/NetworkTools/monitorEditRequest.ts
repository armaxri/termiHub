import { create } from "zustand";

/** What the page's form does with the asked-for monitor. */
export type MonitorEditKind = "edit" | "repair";

interface MonitorEditRequest {
  /** The monitor a sidebar row asked to edit, until the page takes it. */
  editId: string | null;
  /** Edit it, or set it up again where its machine cannot be read (#7955). */
  kind: MonitorEditKind;
  request: (id: string, kind?: MonitorEditKind) => void;
  clear: () => void;
}

/**
 * "Edit" on a sidebar monitor row (#6343), or its "Set it up again" (#7955):
 * the row asks, the HTTP monitor page (opened by the same click) loads that
 * monitor into its form and clears it.
 */
export const useMonitorEditRequest = create<MonitorEditRequest>((set) => ({
  editId: null,
  kind: "edit",
  request: (id, kind = "edit") => set({ editId: id, kind }),
  clear: () => set({ editId: null, kind: "edit" }),
}));
