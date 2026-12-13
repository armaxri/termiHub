/**
 * Whether each connected agent's saved connections have loaded since its latest
 * connect (#7453).
 *
 * The `agents` region keeps an agent's definitions and folders as plain lists, so
 * an empty list reads the same before the once-per-connect refresh has returned
 * and after it returned nothing. The agent row needs the difference: it must not
 * say "No connections yet" (and offer New connection) while the list is still on
 * its way, or the user may think their connections are gone, or create duplicates.
 *
 * This is per-window presentation state, like the agent-failure marks
 * ({@link import("../components/Sidebar/agentAttention")}). The connect
 * transition marks an agent `loading`; the refresh marks it `loaded` or `failed`.
 */

import { create } from "zustand";

import { clock } from "@/utils/clock";
import { currentAgentsView, onAgentsView, type AgentsView } from "@/store/agentsBridge";

/** Where an agent's saved-connection list stands since its latest connect. */
export type AgentListLoad = "loading" | "loaded" | "failed";

interface AgentListLoads {
  /** Each tracked agent's list state, by agent id. */
  loads: Record<string, AgentListLoad>;
}

/** The per-agent list states; read through {@link useAgentListLoad}. */
const useAgentListLoads = create<AgentListLoads>(() => ({ loads: {} }));

/**
 * How long a loaded list may take to reach the region's view before the row stops
 * waiting for it. The refresh writes the region through an intent whose diff comes
 * back on its own; this only bounds a diff that never arrives.
 */
const VIEW_WAIT_MS = 5_000;

/** Pending waits for a loaded list to reach the view, by agent id. */
const viewWaits = new Map<string, () => void>();

function setLoad(agentId: string, load: AgentListLoad): void {
  const { loads } = useAgentListLoads.getState();
  if (loads[agentId] !== load) {
    useAgentListLoads.setState({ loads: { ...loads, [agentId]: load } });
  }
}

function cancelViewWait(agentId: string): void {
  viewWaits.get(agentId)?.();
  viewWaits.delete(agentId);
}

/** Whether the view shows any saved definition or folder for the agent. */
function viewHasEntries(view: AgentsView, agentId: string): boolean {
  return (
    (view.agentDefinitions[agentId]?.length ?? 0) > 0 ||
    (view.agentFolders[agentId]?.length ?? 0) > 0
  );
}

/** The agent's list state, or `undefined` when no connect was seen for it. */
export function agentListLoad(agentId: string): AgentListLoad | undefined {
  return useAgentListLoads.getState().loads[agentId];
}

/** React hook: the agent's list state, re-rendering when it changes. */
export function useAgentListLoad(agentId: string): AgentListLoad | undefined {
  return useAgentListLoads((s) => s.loads[agentId]);
}

/** The agent just connected: its saved connections are on their way. */
export function markAgentListLoading(agentId: string): void {
  cancelViewWait(agentId);
  setLoad(agentId, "loading");
}

/**
 * The refresh returned `entries` saved definitions and folders. With none, or once
 * the region's view shows them, the list counts as loaded. Until then the row
 * keeps saying it is loading, so it never flashes "No connections yet" between the
 * reply and the region update.
 */
export function markAgentListLoaded(agentId: string, entries: number): void {
  cancelViewWait(agentId);
  if (entries === 0 || viewHasEntries(currentAgentsView(), agentId)) {
    setLoad(agentId, "loaded");
    return;
  }
  const finish = () => {
    cancelViewWait(agentId);
    setLoad(agentId, "loaded");
  };
  const unsubscribe = onAgentsView((view) => {
    if (viewHasEntries(view, agentId)) finish();
  });
  const timer = clock.setTimeout(finish, VIEW_WAIT_MS);
  viewWaits.set(agentId, () => {
    unsubscribe();
    clock.clearTimeout(timer);
  });
}

/**
 * The refresh failed. Only a list that never loaded counts as failed: a later
 * refresh that fails leaves the list the row already shows.
 */
export function markAgentListFailed(agentId: string): void {
  if (agentListLoad(agentId) !== "loading") return;
  cancelViewWait(agentId);
  setLoad(agentId, "failed");
}

/** Forget every tracked agent (tests only). */
export function resetAgentListLoadsForTest(): void {
  for (const agentId of [...viewWaits.keys()]) cancelViewWait(agentId);
  useAgentListLoads.setState({ loads: {} });
}
