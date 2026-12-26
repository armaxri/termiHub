/**
 * Asks an agent's row to run one of its own actions (#8516): the command
 * palette names the agent and the action, and the row runs it with its own
 * handlers, so its failure state, toasts and dialogs (Update agent…, Set up
 * agent…) are the ones the row's hover action and menu give. The palette
 * shows the agent's row first, so the row is there to take the request.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { clock } from "@/utils/clock";
import { showRemoteAgent } from "../showRemoteAgent";
import type { AgentRowActionKind } from "./agentRowAction";

/** What the row is asked to do: a header action, or its menu's Disconnect. */
export type AgentRowRequestKind = AgentRowActionKind | "disconnect";

/** One request, for one agent's row. */
export interface AgentRowRequest {
  agentId: string;
  kind: AgentRowRequestKind;
  /** When it was asked (`clock.now()`). */
  at: number;
}

/**
 * How long a request waits for its row. A row that does not show by then (a
 * sidebar filter hides it) never runs it later, out of the blue.
 */
export const AGENT_ROW_REQUEST_TTL_MS = 3000;

interface AgentRowRequestState {
  pending: AgentRowRequest | null;
  /** Forget `request`, if it is still the pending one. */
  take: (request: AgentRowRequest) => void;
}

export const useAgentRowRequests = create<AgentRowRequestState>((set) => ({
  pending: null,
  take: (request) => set((s) => (s.pending === request ? { pending: null } : s)),
}));

/** Show the agent's row and ask it to run `kind` there. */
export function requestAgentRowAction(agentId: string, kind: AgentRowRequestKind): void {
  useAgentRowRequests.setState({ pending: { agentId, kind, at: clock.now() } });
  showRemoteAgent(agentId);
}

/**
 * The agent row's side: run a request made for `agentId` with `run`, once.
 * A request older than {@link AGENT_ROW_REQUEST_TTL_MS} is dropped.
 */
export function useAgentRowRequest(
  agentId: string,
  run: (kind: AgentRowRequestKind) => void
): void {
  const pending = useAgentRowRequests((s) => (s.pending?.agentId === agentId ? s.pending : null));
  useEffect(() => {
    if (!pending) return;
    useAgentRowRequests.getState().take(pending);
    if (clock.now() - pending.at > AGENT_ROW_REQUEST_TTL_MS) return;
    run(pending.kind);
  }, [pending, run]);
}
