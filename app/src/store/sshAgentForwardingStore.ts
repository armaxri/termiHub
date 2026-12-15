import { create } from "zustand";
import { getSshAgentForwarding } from "@/services/api";
import { fireAndForget } from "@/utils/frontendLog";
import { forgetWithSession } from "./departedState";
import type { SshAgentForwarding } from "@/types/generated/SshAgentForwarding";
import type { ConnectionConfig } from "@/types/terminal";
import { isSshConnectionConfig } from "@/utils/typedConnectionConfig";

/** One session's answer: its outcome (or none), and whether the notice was dismissed. */
interface SessionOutcome {
  outcome: SshAgentForwarding | null;
  dismissed: boolean;
}

interface SshAgentForwardingStore {
  /** Answers by session id; a session absent here has not been asked yet. */
  bySession: Record<string, SessionOutcome>;
}

/**
 * What became of SSH agent forwarding per session (#6966), asked of the
 * backend once per session. Runtime-only and outside the app store: a display
 * feed for the tab's "no SSH agent" notice and the SSH chip's tooltip. A
 * reconnect is a new session, so it is asked again and its notice shows again.
 */
const useSshAgentForwardingStore = create<SshAgentForwardingStore>(() => ({
  bySession: {},
}));

/** Sessions asked (or being asked) already, so a remount never asks twice. */
const asked = new Set<string>();

/** Whether a tab's config is a direct SSH connection with agent forwarding on. */
export function forwardsSshAgent(config: ConnectionConfig | null | undefined): boolean {
  return isSshConnectionConfig(config) && config.config.forwardAgent === true;
}

/** Ask the backend for `sessionId`'s agent-forwarding outcome once; a failed ask shows nothing. */
export function requestSshAgentForwarding(sessionId: string): void {
  if (asked.has(sessionId)) return;
  asked.add(sessionId);
  fireAndForget(
    getSshAgentForwarding(sessionId).then((outcome) => {
      // Answered after the session left the window: nothing shows it.
      if (!asked.has(sessionId)) return;
      useSshAgentForwardingStore.setState((s) => ({
        bySession: { ...s.bySession, [sessionId]: { outcome, dismissed: false } },
      }));
    }),
    "ask the SSH session's agent-forwarding outcome"
  );
}

/** Hide `sessionId`'s "no SSH agent" notice for the rest of the session. */
export function dismissSshAgentForwardingNotice(sessionId: string): void {
  useSshAgentForwardingStore.setState((s) => {
    const entry = s.bySession[sessionId];
    return entry && !entry.dismissed
      ? { bySession: { ...s.bySession, [sessionId]: { ...entry, dismissed: true } } }
      : s;
  });
}

/** `sessionId`'s agent-forwarding outcome once known, else `null`. */
export function useSshAgentForwarding(
  sessionId: string | null | undefined
): SshAgentForwarding | null {
  return useSshAgentForwardingStore((s) =>
    sessionId ? (s.bySession[sessionId]?.outcome ?? null) : null
  );
}

/**
 * Whether `sessionId`'s "forwarding skipped: no local agent" notice should
 * show: the backend said so and the user has not dismissed it.
 */
export function useNoLocalAgentNotice(sessionId: string | null | undefined): boolean {
  return useSshAgentForwardingStore((s) => {
    const entry = sessionId ? s.bySession[sessionId] : undefined;
    return !!entry && !entry.dismissed && entry.outcome === "noLocalAgent";
  });
}

/** Forget `sessionId`'s outcome: no tab shows the session any more (#7329). */
function forgetSshAgentForwarding(sessionId: string): void {
  asked.delete(sessionId);
  useSshAgentForwardingStore.setState((s) => {
    if (!(sessionId in s.bySession)) return s;
    const bySession = { ...s.bySession };
    delete bySession[sessionId];
    return { bySession };
  });
}

forgetWithSession(forgetSshAgentForwarding);

/** How many sessions are tracked: asked, or answered (tests). */
export function trackedSshAgentForwarding(): number {
  const { bySession } = useSshAgentForwardingStore.getState();
  return new Set([...asked, ...Object.keys(bySession)]).size;
}

/** Forget every answer; for tests. */
export function resetSshAgentForwarding(): void {
  asked.clear();
  useSshAgentForwardingStore.setState({ bySession: {} });
}
