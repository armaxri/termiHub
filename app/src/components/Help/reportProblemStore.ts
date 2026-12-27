/**
 * Whether the Report a problem dialog (#6900) is open. A tiny store of its own,
 * like the diagnostics dialogs, so the gear menu, the palette and About open it.
 * It also remembers the diagnostics zip saved from inside the dialog (#7020),
 * so the dialog can name it and offer Show in folder when the user returns,
 * and the crash a crash screen opened it for (#9372), which the report includes.
 */

import { create } from "zustand";
import type { CrashDetails } from "@/utils/crashDetails";

/** A diagnostics zip saved from the Report a problem flow (#7020). */
export interface SavedDiagnosticsExport {
  /** Where the zip was written. */
  path: string;
  /** Number of files in it. */
  fileCount: number;
}

interface ReportProblemState {
  /** Whether the dialog is open. */
  open: boolean;
  /** The zip saved during this report, or `null` when none was. */
  savedExport: SavedDiagnosticsExport | null;
  /** The crash the report is about, when a crash screen opened it (#9372). */
  crash: CrashDetails | null;
  /** Open or close the dialog. */
  setOpen: (open: boolean) => void;
  /** Remember (or forget) the zip saved during this report. */
  setSavedExport: (saved: SavedDiagnosticsExport | null) => void;
}

export const useReportProblemStore = create<ReportProblemState>((set) => ({
  open: false,
  savedExport: null,
  crash: null,
  setOpen: (open) => set({ open }),
  setSavedExport: (savedExport) => set({ savedExport }),
}));

/** Open the Report a problem dialog from anywhere, for a new report. */
export function openReportProblem(): void {
  useReportProblemStore.setState({ open: true, savedExport: null, crash: null });
}

/**
 * Open the Report a problem dialog from a crash screen, for a report about
 * that crash (#9372): the report includes its redacted error.
 *
 * @param crash - The crash the screen shows.
 */
export function openCrashReport(crash: CrashDetails): void {
  useReportProblemStore.setState({ open: true, savedExport: null, crash });
}
