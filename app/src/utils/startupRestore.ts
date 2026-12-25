/**
 * What the startup restore did with the tabs from last time, and whether the
 * last run ended in a crash (#8573). App startup records the restore outcome;
 * the crash notice records the crash. The crash notice then says what happened
 * to the tabs, and the "Reopen your tabs" prompt says the crash was why they
 * closed. Kept in its own tiny store rather than the app store: it is set once
 * per start and read by two surfaces.
 */

import { create } from "zustand";

/** What startup did with the tabs from last time. */
export type StartupRestore =
  /** Restore mode "always": the tabs were reopened. */
  | { kind: "reopened"; tabCount: number }
  /** Restore mode "ask": the "Reopen your tabs" prompt is up. */
  | { kind: "asked"; tabCount: number }
  /** Restore mode "never": tabs were stored, but not reopened. */
  | { kind: "notReopened"; tabCount: number }
  /** Nothing to reopen (no stored tabs, or a workspace opened instead). */
  | { kind: "none" };

interface StartupRestoreState {
  /** The startup restore outcome, or `null` while startup is still deciding. */
  outcome: StartupRestore | null;
  /** Whether termiHub quit unexpectedly last time (a new local crash report). */
  crashedLastTime: boolean;
  /** Record what startup did with the tabs. */
  setOutcome: (outcome: StartupRestore) => void;
  /** Record whether the last run crashed. */
  setCrashedLastTime: (crashed: boolean) => void;
}

export const useStartupRestoreStore = create<StartupRestoreState>((set) => ({
  outcome: null,
  crashedLastTime: false,
  setOutcome: (outcome) => set({ outcome }),
  setCrashedLastTime: (crashedLastTime) => set({ crashedLastTime }),
}));
