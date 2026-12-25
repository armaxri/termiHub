import { useEffect, useState } from "react";
import { agentSessionIds } from "@/services/api";
import { agentSessionlessTabIds, agentTabSessions } from "@/store/agentHostedSessions";
import { useAppStore } from "@/store/appStore";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

/** The open tabs showing one of an agent's sessions (#5960, #7452). */
export interface AgentSessionTabs {
  /** The tab showing each agent session, keyed by the agent's session id. */
  open: ReadonlyMap<string, string>;
  /**
   * The agent session ids among `open` whose tab is disconnected: a user
   * agent Disconnect ended it while the agent runs the session on, and the
   * tab's Reconnect resumes it.
   */
  disconnected: ReadonlySet<string>;
}

const NO_TABS: AgentSessionTabs = { open: new Map(), disconnected: new Set() };

/**
 * The open tabs showing one of `agentId`'s sessions, keyed by the agent's own
 * session id (#5960): "Active sessions" marks those rows and activating one
 * focuses its tab. The tabs know only their desktop session ids, so the
 * backend maps them; a tab with no session is mapped by its tab id to the
 * session an agent Disconnect left running, and marked disconnected, so the
 * row and the tab tell the same story (#7452). `refreshKey` (the listed
 * sessions) asks again when the agent's list changes.
 */
export function useAgentSessionTabs(agentId: string, refreshKey: unknown): AgentSessionTabs {
  // A string, so the selector is stable while the agent's tabs stay the same.
  const key = useAppStore((s) =>
    JSON.stringify({
      live: agentTabSessions(s, agentId),
      sessionless: agentSessionlessTabIds(s, agentId),
    })
  );
  const [tabs, setTabs] = useState<AgentSessionTabs>(NO_TABS);

  useEffect(() => {
    const { live, sessionless } = JSON.parse(key) as {
      live: Array<{ tabId: string; sessionId: string }>;
      sessionless: string[];
    };
    if (live.length === 0 && sessionless.length === 0) {
      setTabs(NO_TABS);
      return;
    }
    let cancelled = false;
    Promise.resolve()
      .then(() =>
        agentSessionIds(
          live.map((p) => p.sessionId),
          sessionless
        )
      )
      .then((ids) => {
        if (cancelled) return;
        const open = new Map<string, string>();
        const disconnected = new Set<string>();
        for (const { tabId, sessionId } of live) {
          const agentSessionId = ids[sessionId];
          if (agentSessionId) open.set(agentSessionId, tabId);
        }
        for (const tabId of sessionless) {
          const agentSessionId = ids[tabId];
          // A live tab on the same session wins over a disconnected one.
          if (!agentSessionId || open.has(agentSessionId)) continue;
          open.set(agentSessionId, tabId);
          disconnected.add(agentSessionId);
        }
        setTabs({ open, disconnected });
      })
      .catch((err: unknown) => {
        frontendLog("agent_node", `open-tab sessions of ${agentId}: ${errorMessage(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, key, refreshKey]);

  return tabs;
}
