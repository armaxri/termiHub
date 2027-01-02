/**
 * Whether the Report a problem dialog (#6900) is open. A tiny store of its own,
 * like the diagnostics dialogs, so the gear menu, the palette and About open it.
 * It also remembers the diagnostics zip saved from inside the dialog (#7020),
 * so the dialog can name it and offer Show in folder when the user returns,
 * and the crash a crash screen (#9372) or the crash report viewer (#10197)
 * opened it for, which the report includes.
 */

import { create } from "zustand";
import type { ReportedCrash } from "@/utils/crashDetails";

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
  /**
   * The crash the report is about, when a crash screen (#9372) or the crash
   * report viewer (#10197) opened it.
   */
  crash: ReportedCrash | null;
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
 * Open the Report a problem dialog for a report about a crash: from a crash
 * screen (#9372), the report includes its redacted error; from the crash
 * report viewer (#10197), a redacted summary of the saved report.
 *
 * @param crash - The crash the screen or viewer shows.
 */
export function openCrashReport(crash: ReportedCrash): void {
  useReportProblemStore.setState({ open: true, savedExport: null, crash });
}
