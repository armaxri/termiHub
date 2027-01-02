import { create } from "zustand";
import { getBasename } from "@/utils/paths";

/** The transcript's file name, as the toasts, the chip and the tab mark name it. */
export function transcriptName(path: string): string {
  return getBasename(path) || path;
}

/** What is known about one session's transcript (#8816, #8817). */
export interface SessionLogInfo {
  /** Absolute path of the transcript file. */
  path: string;
  /**
   * Why the latest write to the transcript failed (disk full, file gone), or
   * `undefined` while writes succeed. Output after a failure is missing.
   */
  writeError?: string;
  /**
   * When writes to the transcript first failed (epoch ms), kept after writes
   * recover (#10113): output printed meanwhile is missing from the file, so
   * the stop toast says the saved log has a gap.
   */
  missingSince?: number;
}

interface SessionLoggingStore {
  /** The sessions writing their output to a file now (#1960). */
  sessions: ReadonlySet<string>;
  /**
   * The transcript of each logging session whose file is known (#8816): the
   * chip, the tab mark and the stop toast name it. A session can be in
   * `sessions` before its file is known (a status query still on its way).
   */
  info: ReadonlyMap<string, SessionLogInfo>;
  /** Record whether `sessionId` logs; a no-op when that is already known. */
  setLogging: (sessionId: string, logging: boolean) => void;
  /**
   * Record what the backend reports for `sessionId` (#8817): its transcript
   * and write error while logging, `null` once it no longer logs.
   */
  setStatus: (sessionId: string, status: SessionLogInfo | null) => void;
}

/** `info` without `sessionId`, or `info` itself when it has none. */
function without(
  info: ReadonlyMap<string, SessionLogInfo>,
  sessionId: string
): ReadonlyMap<string, SessionLogInfo> {
  if (!info.has(sessionId)) return info;
  const next = new Map(info);
  next.delete(sessionId);
  return next;
}

/**
 * Which sessions log their output (#1960), shared by the terminal toolbar that
 * toggles it, the command palette that names the toggle by it (#8734) and the
 * tab strip that marks every logging tab (#8817). The backend is the source of
 * truth; `useSessionLogWatch` keeps this in step with it.
 */
export const useSessionLoggingStore = create<SessionLoggingStore>((set) => ({
  sessions: new Set(),
  info: new Map(),
  setLogging: (sessionId, logging) =>
    set((s) => {
      if (s.sessions.has(sessionId) === logging) return s;
      const sessions = new Set(s.sessions);
      if (logging) sessions.add(sessionId);
      else sessions.delete(sessionId);
      return { sessions, info: logging ? s.info : without(s.info, sessionId) };
    }),
  setStatus: (sessionId, status) =>
    set((s) => {
      if (status === null) {
        if (!s.sessions.has(sessionId) && !s.info.has(sessionId)) return s;
        const sessions = new Set(s.sessions);
        sessions.delete(sessionId);
        return { sessions, info: without(s.info, sessionId) };
      }
      const known = s.info.get(sessionId);
      const same =
        s.sessions.has(sessionId) &&
        known?.path === status.path &&
        known?.writeError === status.writeError &&
        known?.missingSince === status.missingSince;
      if (same) return s;
      const sessions = s.sessions.has(sessionId) ? s.sessions : new Set(s.sessions).add(sessionId);
      const info = new Map(s.info);
      info.set(sessionId, {
        path: status.path,
        writeError: status.writeError,
        missingSince: status.missingSince,
      });
      return { sessions, info };
    }),
}));
