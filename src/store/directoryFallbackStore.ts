import { create } from "zustand";
import { getDirectoryFallback } from "@/services/api";
import { fireAndForget } from "@/utils/frontendLog";
import type { DirectoryFallback } from "@/types/generated/DirectoryFallback";

/** One session's answer: its fallback (or none), and whether the strip was dismissed. */
interface SessionFallback {
  fallback: DirectoryFallback | null;
  dismissed: boolean;
}

interface DirectoryFallbackStore {
  /** Answers by session id; a session absent here has not been asked yet. */
  bySession: Record<string, SessionFallback>;
}

/**
 * Local shells that started in home because their starting directory is
 * missing (#6757), asked of the backend once per session. Runtime-only and
 * outside the app store: a display feed for the tab's strip. A reconnect is a
 * new session, so it is asked again and its strip shows again.
 */
export const useDirectoryFallbackStore = create<DirectoryFallbackStore>(() => ({
  bySession: {},
}));

/** Sessions asked (or being asked) already, so a remount never asks twice. */
const asked = new Set<string>();

/** Ask the backend for `sessionId`'s fallback once; a failed ask shows nothing. */
export function requestDirectoryFallback(sessionId: string): void {
  if (asked.has(sessionId)) return;
  asked.add(sessionId);
  fireAndForget(
    getDirectoryFallback(sessionId).then((fallback) => {
      useDirectoryFallbackStore.setState((s) => ({
        bySession: { ...s.bySession, [sessionId]: { fallback, dismissed: false } },
      }));
    }),
    "ask the local shell's directory fallback"
  );
}

/** Hide `sessionId`'s strip for the rest of the session. */
export function dismissDirectoryFallback(sessionId: string): void {
  useDirectoryFallbackStore.setState((s) => {
    const entry = s.bySession[sessionId];
    return entry && !entry.dismissed
      ? { bySession: { ...s.bySession, [sessionId]: { ...entry, dismissed: true } } }
      : s;
  });
}

/** `sessionId`'s fallback while its strip should show, else `null`. */
export function useDirectoryFallback(
  sessionId: string | null | undefined
): DirectoryFallback | null {
  return useDirectoryFallbackStore((s) => {
    const entry = sessionId ? s.bySession[sessionId] : undefined;
    return entry && !entry.dismissed ? entry.fallback : null;
  });
}

/** Forget every answer; for tests. */
export function resetDirectoryFallbacks(): void {
  asked.clear();
  useDirectoryFallbackStore.setState({ bySession: {} });
}
