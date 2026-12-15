/**
 * Why each agent is reconnecting (#7125).
 *
 * The backend's `agent-state-change` event carries the cause of a dropped link
 * on its `reconnecting` state, but the agents region keeps `lastError` only for
 * a failed connect. This module remembers the cause from the event until the
 * agent leaves `reconnecting`, so the agent row can say it ("Connection timed
 * out — reconnecting…") the way a terminal tab does.
 */
import { useSyncExternalStore } from "react";

const causes = new Map<string, string>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/**
 * Record an agent's state change: a `reconnecting` state with an error keeps
 * that error as the cause; any other state (or a reconnect without a known
 * cause) forgets it.
 */
export function recordAgentReconnectCause(
  agentId: string,
  state: string,
  error?: string | null
): void {
  const cause = state === "reconnecting" ? error?.trim() : undefined;
  if (cause) {
    if (causes.get(agentId) === cause) return;
    causes.set(agentId, cause);
  } else {
    if (!causes.has(agentId)) return;
    causes.delete(agentId);
  }
  notify();
}

/** The cause of an agent's running reconnect, when the backend gave one. */
export function agentReconnectCause(agentId: string): string | undefined {
  return causes.get(agentId);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React hook: the cause of an agent's running reconnect, or `undefined`. */
export function useAgentReconnectCause(agentId: string): string | undefined {
  return useSyncExternalStore(
    subscribe,
    () => causes.get(agentId),
    () => undefined
  );
}

/** Forget every recorded cause (tests). */
export function resetAgentReconnectCauses(): void {
  causes.clear();
  notify();
}
