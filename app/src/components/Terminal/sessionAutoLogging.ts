/**
 * Auto-start of per-session output logging (#1960), split out of
 * `Terminal.tsx` so it can be tested on its own (#7132).
 */
import { sessionLoggingStart } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

/**
 * Auto-start per-session output logging when the connection opts in (#1960).
 *
 * Reads the per-connection `logToFile` / `logTimestamps` terminal options and,
 * when enabled, starts logging to the default `<connection>-<timestamp>.log`
 * location. Best-effort: a failure is logged but never blocks establishment,
 * and the toolbar toggle remains available regardless.
 */
export async function pushSessionLogging(tabId: string, sessionId: string): Promise<void> {
  const options = useAppStore.getState().tabTerminalOptions[tabId];
  if (!options?.logToFile) return;
  try {
    await sessionLoggingStart(sessionId, undefined, options.logTimestamps ?? false);
  } catch (e) {
    frontendLog("terminal", `failed to start session logging for ${sessionId}: ${errorMessage(e)}`);
  }
}
