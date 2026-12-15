import type { AppState } from "./appStore";
import { collectLiveTabs } from "./layoutHelpers";
import { readConfigString } from "@/utils/connectionConfigFields";

/**
 * The live desktop sessions of `agentId`'s open terminal tabs, by tab id
 * (#5960): the tabs whose connection runs through that agent and that
 * hold a session right now.
 */
export function agentTabSessions(
  state: AppState,
  agentId: string
): Array<{ tabId: string; sessionId: string }> {
  return agentTerminalTabs(state, agentId)
    .filter((tab) => !!tab.sessionId)
    .map((tab) => ({ tabId: tab.id, sessionId: tab.sessionId as string }));
}

/**
 * The ids of `agentId`'s open terminal tabs that hold no session right now
 * (#7452): ended, or not connected yet. A tab a user agent Disconnect ended
 * still shows the agent session it parked, which the agent runs on.
 */
export function agentSessionlessTabIds(state: AppState, agentId: string): string[] {
  return agentTerminalTabs(state, agentId)
    .filter((tab) => !tab.sessionId)
    .map((tab) => tab.id);
}

function agentTerminalTabs(state: AppState, agentId: string) {
  return collectLiveTabs(state).filter(
    (tab) => tab.contentType === "terminal" && readConfigString(tab.config, "agentId") === agentId
  );
}
