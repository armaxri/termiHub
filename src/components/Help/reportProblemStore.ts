/**
 * Whether the Report a problem dialog (#6900) is open. A tiny store of its own,
 * like the diagnostics dialogs, so the gear menu, the palette and About open it.
 */

import { create } from "zustand";

interface ReportProblemState {
  /** Whether the dialog is open. */
  open: boolean;
  /** Open or close the dialog. */
  setOpen: (open: boolean) => void;
}

export const useReportProblemStore = create<ReportProblemState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

/** Open the Report a problem dialog from anywhere. */
export function openReportProblem(): void {
  useReportProblemStore.getState().setOpen(true);
}
