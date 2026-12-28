import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import { LOCAL_TRANSFER_SESSION, transferRetry, type TransferProgress } from "@/services/api";
import type { TransferGroupReport } from "@/hooks/batchTransferToasts";
import { isTransferSummaryHosted } from "@/components/TransferQueue/transferSummaryVisibility";
import { announce } from "@/services/announcer";
import { showTransfers } from "@/utils/connectionFileActions";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { countOf } from "@/utils/joinWords";
import { displayAddress } from "@/utils/rawPath";
import { transferHostLabels, type TransferVerb } from "@/utils/transferHost";
import {
  describeTransferFailure,
  transferRetryAdvice,
  type TransferRetryAdvice,
} from "@/utils/transferFailure";

/**
 * The one report of a grouped copy (#9403): a folder copy (#9133) or a
 * multi-file batch (#9402) toasts once, when it settled, instead of once per
 * file. The Transfers panel row carries its progress meanwhile.
 */

/** How a transfer's toasts name what it did. */
export interface TransferVerbs {
  /** "download", "upload" or "copy", as a "Couldn't …" title reads it. */
  verb: TransferVerb;
  /** "Downloaded", "Uploaded" or "Copied". */
  done: string;
}

/** The verbs of a transfer on `sessionId` in `direction`; a queued local copy copies (#3567). */
export function transferVerbs(sessionId: string, direction: string): TransferVerbs {
  if (sessionId === LOCAL_TRANSFER_SESSION) return { verb: "copy", done: "Copied" };
  return direction === "download"
    ? { verb: "download", done: "Downloaded" }
    : { verb: "upload", done: "Uploaded" };
}

/** The host label of `sessionId`, as the Transfers row shows it (#8810). */
export function transferHostOf(sessionId: string): string | undefined {
  return transferHostLabels(Object.values(useAppStore.getState().tabContent)).get(sessionId);
}

/**
 * Why a transfer failed, in its row's words when the cause is typed (#9130);
 * the engine's own words otherwise.
 */
export function terminalFailureReason(
  progress: TransferProgress,
  host: string | undefined
): string | undefined {
  const { message, direction, fileName } = progress;
  if (message && progress.code) {
    return describeTransferFailure(
      {
        direction,
        name: fileName,
        error: message,
        errorCode: progress.code,
        errorSide: progress.side,
      },
      { host, localCopy: progress.sessionId === LOCAL_TRANSFER_SESSION }
    ).title;
  }
  return message ?? undefined;
}

/**
 * What Retry can do for a failed transfer event (#9743): the rule its
 * Transfers row reads ({@link transferRetryAdvice}), so a toast never offers a
 * Retry the row says won't help.
 */
export function failureRetryAdvice(progress: TransferProgress): TransferRetryAdvice {
  return transferRetryAdvice({ error: progress.message, errorCode: progress.code });
}

/**
 * Retry the failed files of a group from its toast, with the feedback of the
 * panel's group Retry: a retry that changed nothing says so, a refused one
 * gets its own failure toast.
 */
function retryFailedFiles(ids: readonly string[]): void {
  void Promise.allSettled(ids.map((id) => transferRetry(id))).then((results) => {
    const refused = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (refused) {
      frontendLog("transfer_queue", `retry failed files: ${errorMessage(refused.reason)}`);
      toast.failure({ title: "Couldn't retry the failed files", reason: refused.reason });
      return;
    }
    const changed = results.some((r) => r.status === "fulfilled" && r.value);
    // toast-policy: explains-outcome — the retry did nothing, and this says why
    if (!changed) toast.info("Retry isn't available for these transfers");
  });
}

/**
 * Report a settled group once (#9403):
 * - every started file landed: "Downloaded 40 files to ~/Downloads"; a
 *   cancelled file makes it "Downloaded 3 of 5 files to …";
 * - a file failed: "Couldn't upload 12 files to /srv/app", why the first one
 *   failed, how many landed, with **Retry failed (N)** over the files a retry
 *   may fix and **Show transfers**; when none can (#9743), the row's "Retry
 *   won't help until …" hint instead, and Show transfers as its button;
 * - nothing landed and nothing failed (the user cancelled it): quiet.
 *
 * A group that landed while its session's summary line is on screen (#5859)
 * is announced to screen readers instead of toasted.
 */
export function reportSettledGroup(report: TransferGroupReport): void {
  const { group, sessionId, direction, files } = report;
  const { verb, done: doneWord } = transferVerbs(sessionId, direction);
  const done = files.filter((f) => f.outcome === "done").length;
  const failed = files.filter((f) => f.outcome === "failed");
  // A folder copy may stop before every planned file started (#9215).
  const total = Math.max(group.totalFiles ?? 0, files.length);
  const where = displayAddress(group.destination);
  const show = { label: "Show transfers", onClick: showTransfers, testId: "transfer-group-show" };
  if (failed.length > 0) {
    const first = failed[0].progress;
    const reason = first ? terminalFailureReason(first, transferHostOf(sessionId)) : undefined;
    const landed = `${doneWord} ${done} of ${countOf(total, "file")}.`;
    // Retry failed retries and counts only the files a retry may fix, as the
    // panel's Retry failed (N) does (#8393, #9743).
    const advice = failed.map((f) => (f.progress ? failureRetryAdvice(f.progress) : undefined));
    const ids = failed.filter((_, i) => advice[i]?.kind !== "fix-first").map((f) => f.transferId);
    const title = `Couldn't ${verb} ${countOf(failed.length, "file")} to ${where}`;
    if (ids.length === 0) {
      // No failed file can be fixed by a retry: say what must change first.
      const firstAdvice = advice[0];
      const hint = firstAdvice?.kind === "fix-first" ? ` ${firstAdvice.hint}` : "";
      toast.failure({
        title,
        reason,
        next: `${landed}${hint}`,
        action: show,
        testId: "transfer-group-failed-toast",
      });
      return;
    }
    toast.failure({
      title,
      reason,
      next: landed,
      action: {
        label: `Retry failed (${ids.length})`,
        onClick: () => retryFailedFiles(ids),
        testId: "transfer-group-retry",
      },
      link: show,
      testId: "transfer-group-failed-toast",
    });
    return;
  }
  if (done === 0) return;
  const count = done === total ? countOf(done, "file") : `${done} of ${countOf(total, "file")}`;
  const message = `${doneWord} ${count} to ${where}`;
  if (isTransferSummaryHosted(sessionId)) {
    // The summary line says it on screen; tell a screen reader too.
    announce(message);
    return;
  }
  // toast-policy: background — the copy finished while no summary of it was on screen
  toast.success(message, { link: show, testId: "transfer-group-done-toast" });
}
