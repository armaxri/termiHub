/**
 * Start, stop and watch session logging (#1960, #8816, #8817), shared by the
 * terminal toolbar, the tab strip's mark and context menu, and the watcher
 * that reports a failing transcript as it happens.
 */
import { toast } from "@/components/ui";
import type { ToastAction } from "@/components/ui/Toast/toast";
import { sessionLoggingStart, sessionLoggingStatus, sessionLoggingStop } from "@/services/api";
import {
  transcriptName,
  useSessionLoggingStore,
  type SessionLogInfo,
} from "@/store/sessionLoggingState";
import type { SessionLogStatus } from "@/types/generated/SessionLogStatus";
import { quoteName } from "@/utils/joinWords";
import { fileManagerActionLabel } from "@/utils/platform";
import { showFileInFolder } from "@/utils/showFileInFolder";
import { openEditorFile } from "@/utils/showTabInWindow";

/** "Reveal in Finder" (worded per platform) for the transcript at `path`. */
function showInFolderAction(path: string, testId: string): ToastAction {
  return {
    label: fileManagerActionLabel(),
    onClick: () => void showFileInFolder(path, transcriptName(path)),
    testId,
  };
}

/** Start logging `sessionId` to a timestamped file in the default folder. */
export async function startSessionLogging(sessionId: string): Promise<void> {
  try {
    const path = await sessionLoggingStart(sessionId, undefined, true);
    useSessionLoggingStore.getState().setStatus(sessionId, { path });
    // toast-policy: no-in-place-surface — names the log file on disk, with the way to it
    toast.success(`Logging this session to ${quoteName(transcriptName(path))}`, {
      description: path,
      action: showInFolderAction(path, "session-log-started-show"),
      testId: "session-log-started",
    });
  } catch (e) {
    toast.failure({ title: `Couldn't start logging`, reason: e });
  }
}

/**
 * Stop logging `sessionId` (#8816): the toast names the saved transcript and
 * offers Show in folder and Open (in termiHub's editor), so the file can be
 * found after the chip has gone.
 */
export async function stopSessionLogging(sessionId: string): Promise<void> {
  try {
    const path = await sessionLoggingStop(sessionId);
    useSessionLoggingStore.getState().setLogging(sessionId, false);
    if (!path) return;
    // toast-policy: no-in-place-surface — names the saved log file on disk
    toast.success(`Saved the session log ${quoteName(transcriptName(path))}`, {
      description: path,
      action: {
        label: "Open",
        // Goes to the log's open editor, in any tab group or window (#9257).
        onClick: () => void openEditorFile(path, false),
        testId: "session-log-saved-open",
      },
      // Show in folder leads somewhere: the link, not the decline slot (#9110).
      link: showInFolderAction(path, "session-log-saved-show"),
      testId: "session-log-saved",
    });
  } catch (e) {
    toast.failure({ title: `Couldn't stop logging`, reason: e });
  }
}

/**
 * Record what the backend reports for `sessionId` (#8817). A transcript that
 * starts failing (disk full, file gone) is reported once, when it starts; it
 * is reported again only after writes recovered and failed anew.
 */
export function applySessionLogStatus(sessionId: string, status: SessionLogStatus | null): void {
  const store = useSessionLoggingStore.getState();
  const before = store.info.get(sessionId)?.writeError;
  const next: SessionLogInfo | null = status
    ? { path: status.path, writeError: status.writeError ?? undefined }
    : null;
  store.setStatus(sessionId, next);
  if (next?.writeError && !before) {
    toast.failure({
      title: `Couldn't write the session log ${quoteName(transcriptName(next.path))}`,
      reason: next.writeError,
      next: `Output since then is missing from ${next.path}.`,
      id: `session-log-write-error-${sessionId}`,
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
