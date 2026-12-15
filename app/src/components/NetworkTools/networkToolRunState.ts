/**
 * A network tool tab's run state (#7088): whether its run is going, finished
 * or failed, so the tab strip can show it while the user looks elsewhere. An
 * endless ping used to run unseen in a background tab.
 *
 * Each panel reports its run status ({@link useReportNetworkRunState}); the
 * tab draws the terminal tabs' state mark from it (`serviceTabState`). A run
 * that finishes keeps its "done" mark only until its tab is shown, so a
 * background result is noticed and a seen one draws nothing. A failed run keeps
 * its mark until the next run, like a failed terminal.
 */

import { useContext, useEffect } from "react";
import { create } from "zustand";

import type { DiagnosticStatus } from "@/types/network";
import { NetworkToolTabContext } from "./networkToolTab";

/** What a tool tab shows of its run: going, finished and not yet seen, or failed. */
export type NetworkToolRunState = "running" | "done" | "failed";

interface NetworkToolRunStates {
  /** Each tool tab's run state, by tab id; a tab with none is absent. */
  states: Record<string, NetworkToolRunState>;
  /** Set (or with `null`, clear) the run state of tab `tabId`. */
  setState: (tabId: string, state: NetworkToolRunState | null) => void;
  /** The tab was shown: a finished run's mark has been seen and goes. */
  markSeen: (tabId: string) => void;
}

export const useNetworkToolRunStates = create<NetworkToolRunStates>((set) => ({
  states: {},
  setState: (tabId, state) =>
    set((s) => {
      if ((s.states[tabId] ?? null) === state) return s;
      const states = { ...s.states };
      if (state) states[tabId] = state;
      else delete states[tabId];
      return { states };
    }),
  markSeen: (tabId) =>
    set((s) => {
      if (s.states[tabId] !== "done") return s;
      const states = { ...s.states };
      delete states[tabId];
      return { states };
    }),
}));

/**
 * The tab run state for a panel's run status: a canceled run was stopped by
 * the user, who needs no mark for it; an idle panel has none either.
 */
export function networkToolRunState(status: DiagnosticStatus): NetworkToolRunState | null {
  switch (status) {
    case "running":
      return "running";
    case "completed":
      return "done";
    case "error":
      return "failed";
    default:
      return null;
  }
}

/**
 * Report a panel's run status to the tab it renders in. A panel outside a tab
 * (a unit test) reports nothing. The tab's state goes with the panel, so a
 * closed tab leaves none behind.
 */
export function useReportNetworkRunState(status: DiagnosticStatus): void {
  const tabId = useContext(NetworkToolTabContext);
  const state = networkToolRunState(status);
  useEffect(() => {
    if (tabId) useNetworkToolRunStates.getState().setState(tabId, state);
  }, [tabId, state]);
  useEffect(() => {
    if (!tabId) return;
    return () => useNetworkToolRunStates.getState().setState(tabId, null);
  }, [tabId]);
}
