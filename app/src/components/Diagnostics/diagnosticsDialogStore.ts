/**
 * UI state for the diagnostics dialogs: the "Export diagnostics"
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
   * The agent whose crash-report list the viewer shows, or `null` (#9170). A
   * report opened from that list returns to it when closed.
   */
  viewedAgentReportsOf: string | null;
  /**
   * Whether the viewer shows this computer's crash-report list (#10198). A
   * report opened from that list returns to it when closed.
   */
  viewedLocalReports: boolean;
  /**
   * Who opened the export and wants to hear how it ended, or `null`. Report a
   * problem uses it to come back after the export (#7020).
   */
  onExportDone: DiagnosticsExportDone | null;
  /** Open or close the export dialog. Closing it tells {@link onExportDone} nothing was saved. */
  setExportOpen: (open: boolean) => void;
  /** Close the export dialog and tell {@link onExportDone} how it ended. */
  finishExport: (result: DiagnosticsExportResult | null) => void;
  /**
   * Open the viewer on a local report (`null` closes the viewer, lists too). A
   * report opened while this computer's list is open keeps the list to return to.
   */
  setViewedReport: (name: string | null) => void;
  /**
   * Open the viewer on a remote agent's report. `null` closes it, back to the
   * agent's list when the report was opened from there.
   */
  setViewedAgentReport: (report: ViewedAgentReport | null) => void;
  /** Open the viewer on an agent's list of crash reports (`null` closes it, #9170). */
  setViewedAgentReportsOf: (agentId: string | null) => void;
  /** Open the viewer on this computer's list of crash reports (`false` closes it, #10198). */
  setViewedLocalReports: (open: boolean) => void;
}

export const useDiagnosticsDialogStore = create<DiagnosticsDialogState>((set, get) => ({
  exportOpen: false,
  viewedReport: null,
  viewedAgentReport: null,
  viewedAgentReportsOf: null,
  viewedLocalReports: false,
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
  setViewedReport: (viewedReport) =>
    set((s) => ({
      viewedReport,
      viewedAgentReport: null,
      viewedAgentReportsOf: null,
      viewedLocalReports: viewedReport !== null && s.viewedLocalReports,
    })),
  setViewedAgentReport: (viewedAgentReport) =>
    set((s) => ({
      viewedAgentReport,
      viewedReport: null,
      viewedLocalReports: false,
      // A report of another agent leaves this agent's list behind.
      viewedAgentReportsOf:
        viewedAgentReport && viewedAgentReport.agentId !== s.viewedAgentReportsOf
          ? null
          : s.viewedAgentReportsOf,
    })),
  setViewedAgentReportsOf: (viewedAgentReportsOf) =>
    set({
      viewedAgentReportsOf,
      viewedAgentReport: null,
      viewedReport: null,
      viewedLocalReports: false,
    }),
  setViewedLocalReports: (viewedLocalReports) =>
    set({
      viewedLocalReports,
      viewedReport: null,
      viewedAgentReport: null,
      viewedAgentReportsOf: null,
    }),
}));

/**
 * Open an agent's crash reports (#9170): the agent menu's and the palette's
 * "Crash reports…", so a report stays reachable after its one-time notice.
 */
export function openAgentCrashReports(agentId: string): void {
  useDiagnosticsDialogStore.getState().setViewedAgentReportsOf(agentId);
}

/**
 * Open this computer's crash reports (#10198): the gear menu's Help group's and
 * the palette's "Crash reports…", and Settings' Show all, so every report
 * termiHub keeps is reachable, as an agent's are (#9170).
 */
export function openLocalCrashReports(): void {
  useDiagnosticsDialogStore.getState().setViewedLocalReports(true);
}

/**
 * Open the "Export diagnostics" dialog from anywhere (menus, settings). Pass
 * `onDone` to hear how it ended, e.g. to return to Report a problem (#7020).
 */
export function openDiagnosticsExport(onDone?: DiagnosticsExportDone): void {
  useDiagnosticsDialogStore.setState({ exportOpen: true, onExportDone: onDone ?? null });
}
