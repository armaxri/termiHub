import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";

/**
 * Where an agent holds the Remote agents section's one Tab stop (#8593): on
 * its header row, inside its own connections tree, or nowhere.
 */
export type AgentSectionStop = "header" | "tree" | null;

/** The section's roving state: which row of which agent is the Tab stop. */
interface AgentSectionState {
  /** The agent and part the user last focused, or `null` (the first header). */
  active: { agentId: string; part: "header" | "tree" } | null;
  /** The agents the section shows, in order. */
  agentIds: readonly string[];
  /** The agents whose connections tree has rows right now. */
  treeRows: ReadonlySet<string>;
}

/**
 * The Remote agents section's roving tabindex (#8593): the section is one
 * tree with one Tab stop, as the saved-connections tree is. Each agent asks
 * only whether it holds the stop, so moving focus re-renders the two agents
 * it moves between, not every agent.
 */
export interface AgentSectionRoving {
  subscribe: (listener: () => void) => () => void;
  /** Where `agentId` holds the stop. */
  stopFor: (agentId: string) => AgentSectionStop;
  /** Focus reached the agent's header row or a row of its tree. */
  setActive: (agentId: string, part: "header" | "tree") => void;
  /** The section's agents, in the order it shows them. */
  setAgents: (agentIds: readonly string[]) => void;
  /** Whether the agent's connections tree shows rows (connected and expanded). */
  setTreeRows: (agentId: string, hasRows: boolean) => void;
}

/** Where the stop is, from the state: a stale choice falls back to a header. */
function resolveStop(state: AgentSectionState, agentId: string): AgentSectionStop {
  const { active, agentIds, treeRows } = state;
  if (active && agentIds.includes(active.agentId)) {
    if (active.agentId !== agentId) return null;
    // A tree that lost its rows (collapsed, disconnected) hands the stop back
    // to its agent's header, so the section never loses its Tab stop.
    return active.part === "tree" && treeRows.has(agentId) ? "tree" : "header";
  }
  return agentIds[0] === agentId ? "header" : null;
}

/** A new section roving store; the Connections list holds one. */
export function createAgentSectionRoving(): AgentSectionRoving {
  let state: AgentSectionState = { active: null, agentIds: [], treeRows: new Set() };
  const listeners = new Set<() => void>();
  const update = (next: AgentSectionState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stopFor: (agentId) => resolveStop(state, agentId),
    setActive(agentId, part) {
      if (state.active?.agentId === agentId && state.active.part === part) return;
      update({ ...state, active: { agentId, part } });
    },
    setAgents(agentIds) {
      const same =
        agentIds.length === state.agentIds.length &&
        agentIds.every((id, i) => id === state.agentIds[i]);
      if (!same) update({ ...state, agentIds: [...agentIds] });
    },
    setTreeRows(agentId, hasRows) {
      if (state.treeRows.has(agentId) === hasRows) return;
      const treeRows = new Set(state.treeRows);
      if (hasRows) treeRows.add(agentId);
      else treeRows.delete(agentId);
      update({ ...state, treeRows });
    },
  };
}

/** The section's roving store; `null` outside the Connections list. */
export const AgentSectionRovingContext = createContext<AgentSectionRoving | null>(null);

/** What an agent node reads of the section's roving tabindex. */
export interface AgentSectionStopView {
  /**
   * Where the agent holds the stop. Outside a section (an agent rendered on
   * its own) its header is always a stop and its tree keeps its own.
   */
  stop: AgentSectionStop;
  /** Whether the agent is inside a section that owns the roving tabindex. */
  inSection: boolean;
  setActive: (part: "header" | "tree") => void;
  setTreeRows: (hasRows: boolean) => void;
}

const NO_SUBSCRIBE = () => () => {};

/** The agent's part of the Remote agents section's one Tab stop (#8593). */
export function useAgentSectionStop(agentId: string): AgentSectionStopView {
  const roving = useContext(AgentSectionRovingContext);
  const stop = useSyncExternalStore<AgentSectionStop>(
    roving ? roving.subscribe : NO_SUBSCRIBE,
    () => (roving ? roving.stopFor(agentId) : "header")
  );
  const setActive = useCallback(
    (part: "header" | "tree") => roving?.setActive(agentId, part),
    [roving, agentId]
  );
  const setTreeRows = useCallback(
    (hasRows: boolean) => roving?.setTreeRows(agentId, hasRows),
    [roving, agentId]
  );
  return useMemo(
    () => ({ stop, inSection: roving !== null, setActive, setTreeRows }),
    [stop, roving, setActive, setTreeRows]
  );
}
