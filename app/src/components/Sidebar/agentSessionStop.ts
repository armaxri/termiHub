/**
 * Stop a session running on an agent (#7124), from wherever it is listed: the
 * agent's "Active sessions" rows, "Running sessions…" and the agent's Delete.
 *
 * A background session this computer tracks (its saved connection's run state
 * is live) stops through the persistent-session path, so the sidebar dot and
 * the attached tabs follow. Any other session — ad hoc, or an orphan nobody
 * holds — is closed on the agent directly; the agent adopts an unattached
 * session first so it can end it. A session another desktop holds is left
 * alone by the agent, so it must be taken over first. `stopAgentSession` never
 * does that; only {@link endListedAgentSession} does, and only confirmed stops
 * call it (#3395 — taking over is always an explicit, confirmed user action;
 * `services/takeoverAudit.test.ts` holds this).
 */
import { closeAgentSession, takeOverAgentSession } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import type { PersistentSessionEntry } from "@/types/connection";

/** Run states in which a tracked background session is alive on the agent. */
const LIVE: ReadonlySet<PersistentSessionEntry["state"]> = new Set([
  "starting",
  "running",
  "attached",
]);

/** The parts of a listed session a stop needs. */
export interface StoppableAgentSession {
  sessionId: string;
  /** The saved connection it runs from, when the agent knows it. */
  definitionId?: string | null;
  /** Who holds it, when the list says so ("Running sessions…"). */
  holder?: "self" | "none" | "other";
}

/**
 * End `session` on `agentId`. Rejects when the agent refuses or cannot be
 * reached, so the caller can report it — on the background-session path too
 * (#7407).
 */
export async function stopAgentSession(
  agentId: string,
  session: StoppableAgentSession
): Promise<void> {
  if (session.holder !== "other" && session.definitionId) {
    const key = `${agentId}:${session.definitionId}`;
    const entry = useAppStore.getState().persistentSessions[key];
    if (entry && LIVE.has(entry.state)) {
      const failure = await useAppStore.getState().stopPersistentSession(key);
      if (failure) throw failure;
      return;
    }
  }
  await closeAgentSession(agentId, session.sessionId);
}

/**
 * End a session listed by "Running sessions…" (#7124). One another termiHub
 * holds is taken over first, so the agent lets this termiHub end it. Call this
 * only from a confirm that says it ends there too (#3395): "Stop session",
 * "Stop all" and the update strip's "Stop sessions and update now" (#7883).
 */
export async function endListedAgentSession(
  agentId: string,
  session: StoppableAgentSession
): Promise<void> {
  if (session.holder === "other") await takeOverAgentSession(agentId, session.sessionId);
  await stopAgentSession(agentId, session);
}

/**
 * Stop every session in `sessions`, all at once, with `stop` (by default
 * {@link stopAgentSession}). Resolves to the ones that could not be stopped
 * (empty when all ended).
 */
export async function stopAgentSessions<T extends StoppableAgentSession>(
  agentId: string,
  sessions: readonly T[],
  stop: (session: T) => Promise<void> = (s) => stopAgentSession(agentId, s)
): Promise<T[]> {
  const results = await Promise.allSettled(sessions.map((s) => stop(s)));
  return sessions.filter((_, i) => results[i].status === "rejected");
}
