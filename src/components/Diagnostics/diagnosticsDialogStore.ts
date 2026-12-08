/**
 * UI state for the diagnostics dialogs (OBS-010): the "Export diagnostics"
 * dialog and the crash-report viewer. Kept in its own tiny store rather than the
 * app store — it is transient, per-window UI state that several entry points
 * (the settings menu, General settings, the crash notice) open.
 */

import { create } from "zustand";
import type { DiagnosticsExportResult } from "@/types/diagnostics";

/**
 * Called once the export dialog closes: with the result when a zip was saved,
 * `null` when the user closed it without saving (#7020).
 */
export type DiagnosticsExportDone = (result: DiagnosticsExportResult | null) => void;

/** A crash report on a remote agent, opened in the viewer (#3593). */
export interface ViewedAgentReport {
  agentId: string;
  name: string;
}

interface DiagnosticsDialogState {
  /** Whether the "Export diagnostics" dialog is open. */
  exportOpen: boolean;
  /** File name of the crash report being viewed, or `null` when closed. */
  viewedReport: string | null;
  /** Remote agent crash report being viewed, or `null` (#3593). */
  viewedAgentReport: ViewedAgentReport | null;
  /**
   * Who opened the export and wants to hear how it ended, or `null`. Report a
   * problem uses it to come back after the export (#7020).
   */
  onExportDone: DiagnosticsExportDone | null;
  /** Open or close the export dialog. Closing it tells {@link onExportDone} nothing was saved. */
  setExportOpen: (open: boolean) => void;
  /** Close the export dialog and tell {@link onExportDone} how it ended. */
  finishExport: (result: DiagnosticsExportResult | null) => void;
  /** Open the viewer on a report (`null` closes it). */
  setViewedReport: (name: string | null) => void;
  /** Open the viewer on a remote agent's report (`null` closes it). */
  setViewedAgentReport: (report: ViewedAgentReport | null) => void;
}

export const useDiagnosticsDialogStore = create<DiagnosticsDialogState>((set, get) => ({
  exportOpen: false,
  viewedReport: null,
  viewedAgentReport: null,
  onExportDone: null,
  setExportOpen: (exportOpen) => {
    if (exportOpen) set({ exportOpen });
    else get().finishExport(null);
  },
  finishExport: (result) => {
    const done = get().onExportDone;
    set({ exportOpen: false, onExportDone: null });
    done?.(result);
  },
  setViewedReport: (viewedReport) => set({ viewedReport, viewedAgentReport: null }),
  setViewedAgentReport: (viewedAgentReport) => set({ viewedAgentReport, viewedReport: null }),
}));

/**
 * Open the "Export diagnostics" dialog from anywhere (menus, settings). Pass
 * `onDone` to hear how it ended, e.g. to return to Report a problem (#7020).
 */
export function openDiagnosticsExport(onDone?: DiagnosticsExportDone): void {
  useDiagnosticsDialogStore.setState({ exportOpen: true, onExportDone: onDone ?? null });
}
