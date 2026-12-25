import { create } from "zustand";

interface SessionLoggingStore {
  /** The sessions writing their output to a file now (#1960). */
  sessions: ReadonlySet<string>;
  /** Record whether `sessionId` logs; a no-op when that is already known. */
  setLogging: (sessionId: string, logging: boolean) => void;
}

/**
 * Which sessions log their output (#1960), shared by the terminal toolbar that
 * toggles it and the command palette that names the toggle by it (#8734). The
 * backend is the source of truth; the toolbar syncs the active session.
 */
export const useSessionLoggingStore = create<SessionLoggingStore>((set) => ({
  sessions: new Set(),
  setLogging: (sessionId, logging) =>
    set((s) => {
      if (s.sessions.has(sessionId) === logging) return s;
      const sessions = new Set(s.sessions);
      if (logging) sessions.add(sessionId);
      else sessions.delete(sessionId);
      return { sessions };
    }),
}));
