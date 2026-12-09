/**
 * Which tab a network tool panel lives in (#6832), so a run can retitle its
 * tab after the target (`Ping: db1`). A panel rendered outside a tab (a unit
 * test) has no tab and reports nothing.
 */

import { createContext, useCallback, useContext } from "react";

import { useAppStore } from "@/store/appStore";
import type { RunLocation } from "@/types/tunnel";

/** The id of the tab a network tool panel renders in, or `null` outside one. */
export const NetworkToolTabContext = createContext<string | null>(null);

/**
 * A callback a panel calls when a run starts, with the run's target and an
 * optional detail (a DNS record type): the tab takes the target as its title
 * and is no longer reused by a quick action.
 */
export function useReportNetworkRun(): (target: string, detail?: string) => void {
  const tabId = useContext(NetworkToolTabContext);
  return useCallback(
    (target: string, detail?: string) => {
      if (tabId) useAppStore.getState().markNetworkToolRun(tabId, target, detail);
    },
    [tabId]
  );
}

/**
 * Where the tool tab a panel renders in runs, when the tab has a place of its
 * own (#6878): the agent a connection is saved on, or the agent a failed
 * session ran through. `undefined`: the tool's "Run on" choice.
 */
export const NetworkToolRunLocationContext = createContext<RunLocation | undefined>(undefined);

/** The tab's own run location for a panel's runs, or `undefined` (#6878). */
export function useTabRunLocation(): RunLocation | undefined {
  return useContext(NetworkToolRunLocationContext);
}
