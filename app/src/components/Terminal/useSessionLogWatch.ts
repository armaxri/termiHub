import { useEffect } from "react";
import { useSessionLoggingStore } from "@/store/sessionLoggingState";
import { clock } from "@/utils/clock";
import { errorMessage } from "@/utils/errorMessage";
import { frontendWarn } from "@/utils/frontendLog";
import { refreshLoggingSessions } from "./sessionLoggingActions";

/** How often the logging sessions are re-queried while any logs (ms). */
export const SESSION_LOG_WATCH_INTERVAL_MS = 2000;

/**
 * Keep every logging session's state in step with the backend while any logs
 * (#8817): a transcript that stops being written (disk full, file deleted) is
 * reported within a couple of seconds, on whichever tab the user is, and a
 * session whose logging ended with it loses its tab mark. Idle while nothing
 * logs.
 */
export function useSessionLogWatch(): void {
  const anyLogging = useSessionLoggingStore((s) => s.sessions.size > 0);
  useEffect(() => {
    if (!anyLogging) return;
    let inFlight = false;
    const timer = clock.setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      refreshLoggingSessions()
        .catch((err: unknown) => {
          // Only the logging marks may be stale; nothing the user did failed.
          frontendWarn("terminal_view", `session logging watch failed: ${errorMessage(err)}`);
        })
        .finally(() => {
          inFlight = false;
        });
    }, SESSION_LOG_WATCH_INTERVAL_MS);
    return () => clock.clearInterval(timer);
  }, [anyLogging]);
}
