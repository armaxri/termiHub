/**
 * Which sessions' transfer summaries are on screen right now (#5859).
 *
 * The file browser's {@link import("./TransferSummaryChip").TransferSummaryChip}
 * already reports "1 transfer done" for the session it browses. A "Downloaded
 * …" toast on top of that says the same thing a second time, so the toast hub
 * skips the success toast for a session whose summary has a place on screen.
 * Each mounted chip counts once, so overlapping chips for one session (a
 * remount) keep it counted until the last one is gone.
 *
 * Two questions, two answers:
 *
 * - {@link isTransferSummaryHosted}: is a file browser of this session on
 *   screen, so its summary line is (or is about to be) the report of a
 *   finished transfer? The toast hub asks this one. It does not depend on the
 *   `transfers` region already holding the row: the `transfer-progress` "done"
 *   event and the region update race, and for a session's first quick download
 *   the event often wins. Asking "is the line rendered yet?" there raised a
 *   toast beside the line a moment later (#7425). The row always follows (the
 *   backend folds every event into the region and keeps finished rows), so the
 *   line is the one report whichever arrives first.
 * - {@link isTransferSummaryShown}: is the line rendered right now? The status
 *   bar's transfer count reads it (#5834): while every queued transfer is
 *   already summarised in a file browser, the count would only repeat that
 *   line, so it hides. {@link useTransferSummariesVersion} re-renders it when a
 *   summary appears or goes away.
 */
import { useSyncExternalStore } from "react";

const shown = new Map<string, number>();
const hosted = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version += 1;
  listeners.forEach((listener) => listener());
}

/** Count `sessionId` once in `counts`; the returned undo releases it once. */
function count(counts: Map<string, number>, sessionId: string, notify: boolean): () => void {
  const wasCounted = counts.has(sessionId);
  counts.set(sessionId, (counts.get(sessionId) ?? 0) + 1);
  if (notify && !wasCounted) changed();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (counts.get(sessionId) ?? 1) - 1;
    if (left > 0) {
      counts.set(sessionId, left);
    } else {
      counts.delete(sessionId);
      if (notify) changed();
    }
  };
}

/** Mark `sessionId`'s transfer summary as rendered on screen. Returns the undo. */
export function showTransferSummary(sessionId: string): () => void {
  return count(shown, sessionId, true);
}

/** Whether a transfer summary for `sessionId` is rendered on screen. */
export function isTransferSummaryShown(sessionId: string): boolean {
  return shown.has(sessionId);
}

/**
 * Mark that the place `sessionId`'s transfer summary appears in (its file
 * browser) is on screen, whether or not the line has a row to show yet
 * (#7425). Returns the undo.
 */
export function hostTransferSummary(sessionId: string): () => void {
  return count(hosted, sessionId, false);
}

/**
 * Whether `sessionId`'s transfer summary line reports its finished transfers:
 * its file browser is on screen, so the line shows them as soon as the
 * `transfers` region has the row, if it does not already (#7425).
 */
export function isTransferSummaryHosted(sessionId: string): boolean {
  return hosted.has(sessionId) || shown.has(sessionId);
}

/**
 * Subscribe a component to summaries appearing and going away. Returns a number
 * that changes on each such change; read {@link isTransferSummaryShown} after it.
 */
export function useTransferSummariesVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version
  );
}

/** Forget every shown and hosted summary (tests). */
export function resetTransferSummaries(): void {
  shown.clear();
  hosted.clear();
  changed();
}
