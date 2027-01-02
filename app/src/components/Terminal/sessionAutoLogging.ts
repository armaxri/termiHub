/**
 * Auto-start of per-session output logging (#1960), split out of
 * `Terminal.tsx` so it can be tested on its own (#7132).
 */
import { useAppStore } from "@/store/appStore";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import { startSessionLogging } from "./sessionLoggingActions";

/**
 * Auto-start per-session output logging when the connection opts in (#1960).
 *
 * Reads the per-connection `logToFile` terminal option and, when enabled,
 * starts logging to a new `<tab title>-<timestamp>.log` in the default folder
 * (#10232), with the tab's *Timestamp each line*, and marks the tab as logging
 * (#8817). It
 * never blocks establishment, but a failure is never silent either (#10113):
 * the same failure toast as a manual start, with the reason and Try again.
 */
export async function pushSessionLogging(tabId: string, sessionId: string): Promise<void> {
  const options = useAppStore.getState().tabTerminalOptions[tabId];
  if (!options?.logToFile) return;
  const name = getAllTabsAcrossGroupTrees().find((t) => t.id === tabId)?.title || undefined;
  // Marked like a manual log (#8817): the tab mark, the chip and the stop
  // toast name the transcript, so an automatic log is never unseen.
  await startSessionLogging(sessionId, { tabId, name, announce: false });
}
