/**
 * Start, stop and watch session logging (#1960, #8816, #8817), shared by the
 * terminal toolbar, the tab strip's mark and context menu, and the watcher
 * that reports a failing transcript as it happens.
 */
import { toast } from "@/components/ui";
import { sessionLoggingStart, sessionLoggingStatus, sessionLoggingStop } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import {
  transcriptName,
  useSessionLoggingStore,
  type SessionLogInfo,
} from "@/store/sessionLoggingState";
import type { SessionLogStatus } from "@/types/generated/SessionLogStatus";
import { clock } from "@/utils/clock";
import { formatTimeOfDay } from "@/utils/formatters";
import { quoteName } from "@/utils/joinWords";
import { revealFileLink, toastSavedFile } from "@/utils/savedFileToast";

/**
 * The one toast id of `sessionId`'s log (#10113): its start, start failure,
 * write failure and stop toasts replace each other, so the stack never holds
 * a "Logging" beside a "Saved" and never contradicts the chip.
 */
export function sessionLogToastId(sessionId: string): string {
  return `session-log-${sessionId}`;
}

// The shared saved-file toast moved to utils (#10200); kept here for callers.
export { revealFileLink, toastSavedFile, type SavedFileToast } from "@/utils/savedFileToast";

/** How {@link startSessionLogging} starts a log. */
export interface StartSessionLoggingOptions {
  /** The session's tab: its *Timestamp each line* option applies (#10113). */
  tabId?: string;
  /**
   * The terminal's name, the tab's title: it names the transcript (#10232)
   * and the failure title ("Couldn't start logging “web”").
   */
  name?: string;
  /**
   * Announce the start with a toast (default). An automatic start on connect
   * only marks the tab (#8817); a failure is always said (#10113).
   */
  announce?: boolean;
}

/**
 * What the transcript is called after (#10232): the tab's title, else the
 * name of the saved connection the tab was opened from. `undefined` leaves it
 * to the backend, which uses the session's built title.
 */
export function transcriptBaseName(name: string | undefined, tabId?: string): string | undefined {
  const title = name?.trim();
  if (title) return title;
  if (!tabId) return undefined;
  const connectionId = getAllTabsAcrossGroupTrees().find((t) => t.id === tabId)?.connectionId;
  if (!connectionId) return undefined;
  const saved = currentConnectionsView().connections.find((c) => c.id === connectionId);
  return saved?.name.trim() || undefined;
}

/**
 * Start logging `sessionId` to a new timestamped file in the default folder,
 * named after the tab (#10232), with each line timestamped when the tab's
 * option says so, the same for a manual and an automatic start (#10113). A
 * failure names the terminal and the reason and offers Try again.
 */
export async function startSessionLogging(
  sessionId: string,
  options: StartSessionLoggingOptions = {}
): Promise<void> {
  const { tabId, name, announce = true } = options;
  const timestamps =
    (tabId && useAppStore.getState().tabTerminalOptions[tabId]?.logTimestamps) ?? false;
  const id = sessionLogToastId(sessionId);
  try {
    const path = await sessionLoggingStart(
      sessionId,
      undefined,
      timestamps === true,
      transcriptBaseName(name, tabId)
    );
    useSessionLoggingStore.getState().setStatus(sessionId, { path });
    if (!announce) return;
    // toast-policy: no-in-place-surface — names the log file on disk, with the way to it
    toast.success(`Logging this session to ${quoteName(transcriptName(path))}`, {
      description: path,
      link: revealFileLink(path, "session-log-started-show"),
      id,
      testId: "session-log-started",
    });
  } catch (e) {
    toast.failure({
      title: name ? `Couldn't start logging ${quoteName(name)}` : "Couldn't start logging",
      reason: e,
      // Trying again is safe: nothing was started. A success replaces this toast.
      retry: () => void startSessionLogging(sessionId, { ...options, announce: true }),
      retryTestId: "session-log-start-retry",
      id,
      testId: "session-log-start-failed",
    });
  }
}

/** The stop toast's title: a transcript with a gap is never a plain "Saved" (#10113). */
function savedTitle(path: string, known: SessionLogInfo | undefined): string {
  const saved = `Saved the session log ${quoteName(transcriptName(path))}`;
  if (known?.missingSince !== undefined) {
    return `${saved}, with output missing from ${formatTimeOfDay(known.missingSince)}`;
  }
  return known?.writeError ? `${saved}, with output missing` : saved;
}

/**
 * Stop logging `sessionId` (#8816): the toast names the saved transcript and
 * offers Open and the file-manager link, so the file can be found after the
 * chip has gone. A transcript that missed output says so in the warning tone
 * (#10113). It replaces the session's earlier log toasts.
 */
export async function stopSessionLogging(sessionId: string): Promise<void> {
  const known = useSessionLoggingStore.getState().info.get(sessionId);
  const id = sessionLogToastId(sessionId);
  try {
    const path = await sessionLoggingStop(sessionId);
    useSessionLoggingStore.getState().setLogging(sessionId, false);
    if (!path) return;
    const gap = known?.writeError !== undefined || known?.missingSince !== undefined;
    toastSavedFile({
      title: savedTitle(path, known),
      path,
      tone: gap ? "warning" : "success",
      id,
      testId: "session-log-saved",
    });
  } catch (e) {
    toast.failure({ title: `Couldn't stop logging`, reason: e, id });
  }
}

/**
 * Record what the backend reports for `sessionId` (#8817). A transcript that
 * starts failing (disk full, file gone) is reported once, when it starts; it
 * is reported again only after writes recovered and failed anew. When it
 * first failed is kept, so the stop can say where the gap starts (#10113).
 */
export function applySessionLogStatus(sessionId: string, status: SessionLogStatus | null): void {
  const store = useSessionLoggingStore.getState();
  const known = store.info.get(sessionId);
  const before = known?.writeError;
  const writeError = status?.writeError ?? undefined;
  const sameLog = known?.path === status?.path;
  const missingSince =
    (sameLog ? known?.missingSince : undefined) ?? (writeError ? clock.now() : undefined);
  const next: SessionLogInfo | null = status
    ? { path: status.path, writeError, missingSince }
    : null;
  store.setStatus(sessionId, next);
  if (next?.writeError && !before) {
    toast.failure({
      title: `Couldn't write the session log ${quoteName(transcriptName(next.path))}`,
      reason: next.writeError,
      next: `Output since then is missing from ${next.path}.`,
      action: {
        label: "Stop logging",
        onClick: () => void stopSessionLogging(sessionId),
        testId: "session-log-write-failed-stop",
      },
      link: revealFileLink(next.path, "session-log-write-failed-show"),
      id: sessionLogToastId(sessionId),
      testId: "session-log-write-failed",
    });
  }
}

/** Re-query the backend for every session known to log (#8817). */
export async function refreshLoggingSessions(): Promise<void> {
  const ids = [...useSessionLoggingStore.getState().sessions];
  await Promise.all(
    ids.map(async (sid) => {
      const status = await sessionLoggingStatus(sid);
      // Stopped meanwhile by the user: a late answer must not mark it again.
      if (!useSessionLoggingStore.getState().sessions.has(sid)) return;
      applySessionLogStatus(sid, status);
    })
  );
}
