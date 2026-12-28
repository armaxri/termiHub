import { useEffect } from "react";
import { useAppStore } from "@/store/appStore";
import { onTransferProgress, onSessionOwnershipChanged } from "@/services/events";
import { toast } from "@/components/ui";
import { LOCAL_TRANSFER_SESSION, transferRetry, type TransferProgress } from "@/services/api";
import {
  claimGroupedTerminal,
  isBatchTransfer,
  onTransferGroupSettled,
} from "@/hooks/batchTransferToasts";
import {
  failureRetryAdvice,
  reportSettledGroup,
  terminalFailureReason,
  transferHostOf,
  transferVerbs,
} from "@/hooks/transferGroupToast";
import { announce } from "@/services/announcer";
import { subscribeGuarded } from "@/hooks/useTauriListener";
import { isTransferSummaryHosted } from "@/components/TransferQueue/transferSummaryVisibility";
import { revealDownload, revealDownloadLabel } from "@/components/TransferQueue/revealDownload";
import { currentTransfersView } from "@/store/transfersBridge";
import { clock } from "@/utils/clock";
import { showTransfers } from "@/utils/connectionFileActions";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { transferHostPhrase } from "@/utils/transferHost";

/**
 * Raise the single terminal-phase toast for a settled transfer (#1286).
 *
 * This event path is the **sole owner** of the terminal success/error toast, so
 * a transfer — however it was initiated (file-browser download/upload/paste, or
 * a background transfer that never went through `runTransfer`) — produces
 * exactly one terminal toast. The file-browser `runTransfer` helper only shows a
 * pending toast and dismisses it, deferring the terminal toast here (see
 * `useFileSystem.ts`).
 *
 * - `done`      → `toast.success` ("Downloaded …" / "Uploaded …"; "Copied …"
 *   for a queued local copy).
 * - `error`     → `toast.failure` ("Couldn't download “a.txt” from deploy@build
 *   (SFTP)", naming the host as the Transfers row does, #8810) with the backend
 *   `message` as the reason, a Retry that re-queues the transfer (#7098) and
 *   a Show transfers link. A cause the row says Retry won't help (#8961) gets
 *   no Retry: the toast shows the row's hint and Show transfers instead (#9743).
 * - `cancelled` → stay quiet: the user initiated the cancel, and the Cancel
 *   button already raises its own "Transfer cancelled" confirmation
 *   (`FileBrowser`/`OpenConnectionsModal`), so toasting the `cancelled` phase
 *   here would double up. The in-flight row simply disappears from the
 *   Transfers UI.
 *
 * A transfer that belongs to a graphical-session upload batch stays quiet
 * too: that batch raises one summary toast for the whole drop (#4348). So
 * does a file of a folder copy or a multi-file batch (#9403): the group
 * reports once, when it settled (`reportSettledGroup`), and the panel row
 * carries its progress meanwhile.
 *
 * A finished transfer whose session's summary line is on screen (the file
 * browser's "1 done" line, #5859) stays quiet as well: that line already
 * says it, so the toast would only be a second copy; it is announced to
 * screen readers instead (#9403), as the line is no live region. A failure
 * still toasts.
 * The check is whether that session's file browser is on screen, not whether
 * the line has rendered the row yet: the "done" event and the `transfers`
 * region update arrive in either order, and the line reports the transfer
 * either way (#7425).
 *
 * A finished download whose destination the row recorded offers "Reveal in
 * Finder" (worded per platform) on its toast (#5834).
 */
function toastTerminalPhase(progress: TransferProgress, mayHoldBack = true): void {
  const { phase, direction, fileName } = progress;
  if (phase !== "done" && phase !== "error" && phase !== "cancelled") return;
  if (isBatchTransfer(progress)) return;
  // One report per folder copy or multi-file batch (#9403): its files never toast.
  const inGroupRow = !!currentTransfersView().queue[progress.transferId]?.group;
  const holdBack = mayHoldBack ? () => toastTerminalPhase(progress, false) : null;
  if (claimGroupedTerminal(progress, inGroupRow, holdBack)) return;
  const { verb, done } = transferVerbs(progress.sessionId, direction);
  if (phase === "done") {
    if (isTransferSummaryHosted(progress.sessionId)) {
      // The summary line says it on screen; tell a screen reader too (#9403).
      announce(`${fileName} ${done.toLowerCase()}`);
      return;
    }
    const localPath =
      direction === "download" && progress.sessionId !== LOCAL_TRANSFER_SESSION
        ? currentTransfersView().queue[progress.transferId]?.localPath
        : undefined;
    // toast-policy: background — the transfer finished while no summary of it was on screen
    toast.success(`${done} ${fileName}`, {
      testId: "transfer-done-toast",
      ...(localPath
        ? { link: { label: revealDownloadLabel(), onClick: () => revealDownload(localPath) } }
        : {}),
    });
  } else if (phase === "error") {
    // Name the host with the label the Transfers row shows (#8810).
    const host = transferHostOf(progress.sessionId);
    // A typed cause is worded like the row says it (#9130); the engine's own
    // words are the reason only when the cause is unknown.
    const reason = terminalFailureReason(progress, host);
    const title = `Couldn't ${verb} \u201c${fileName}\u201d${transferHostPhrase(verb, host)}`;
    // The row keeps the leftover-partial note and Remove (#9743).
    const show = {
      label: "Show transfers",
      onClick: showTransfers,
      testId: "transfer-error-toast-show",
    };
    const advice = failureRetryAdvice(progress);
    if (advice.kind === "fix-first") {
      // The row says Retry won't help: the toast says what must change first (#9743).
      toast.failure({
        title,
        reason,
        next: advice.hint,
        action: show,
        testId: "transfer-error-toast",
      });
      return;
    }
    // The queue keeps the failed row, so Retry re-queues it (#7098).
    toast.failure({
      title,
      reason,
      retry: () => retryFailedTransfer(progress.transferId),
      retryTestId: "transfer-error-toast-retry",
      link: show,
      testId: "transfer-error-toast",
    });
  }
  // `cancelled` and `transferring` intentionally emit no toast.
}

/**
 * Retry a failed transfer from its failure toast (#7098), with the same
 * feedback as the Transfers panel's Retry button: a no-op says so, a refused
 * retry gets its own failure toast.
 */
function retryFailedTransfer(transferId: string): void {
  transferRetry(transferId)
    .then((changed) => {
      // toast-policy: explains-outcome — the retry did nothing, and this says why
      if (!changed) toast.info("Retry isn't available for this transfer");
    })
    .catch((err: unknown) => {
      frontendLog("transfer_queue", `retry transfer failed: ${errorMessage(err)}`);
      toast.failure({ title: "Couldn't retry transfer", reason: err });
    });
}

/**
 * Coalesce ownership-map refreshes (#1964). `transfer-progress` events fire once
 * per chunk, so a naive refetch-per-event would spam the IPC bridge; this
 * collapses a burst into at most one refresh per window, keeping
 * {@link useAppStore}'s `sessionOwners` fresh during active transfers without
 * flooding the backend. Module-scoped because the timer is a shared imperative resource.
 */
let ownersRefreshTimer: ReturnType<typeof setTimeout> | null = null;
const OWNERS_REFRESH_DEBOUNCE_MS = 150;
function scheduleOwnersRefresh(refresh: () => void): void {
  if (ownersRefreshTimer !== null) return;
  ownersRefreshTimer = clock.setTimeout(() => {
    ownersRefreshTimer = null;
    refresh();
  }, OWNERS_REFRESH_DEBOUNCE_MS);
}

/**
 * Cancel any pending coalesced owners-refresh. Called from the hook's effect
 * cleanup so a refresh scheduled moments before unmount cannot fire after the
 * hook is gone. The timer stays module-scoped (a shared imperative
 * resource); clearing on cleanup is safe because the hook is mounted once at the
 * app root, so there is no second live instance whose pending refresh this would
 * cancel.
 */
function cancelOwnersRefresh(): void {
  if (ownersRefreshTimer !== null) {
    clock.clearTimeout(ownersRefreshTimer);
    ownersRefreshTimer = null;
  }
}

/**
 * Hook that listens for `transfer-progress` events from the backend (#1245). On
 * a terminal phase it raises the one success/error toast for the transfer
 * (#1286).
 *
 * The rows are not folded here: since #2229 the shared `transfers` projection
 * region is authoritative and the backend folds the `transfer-progress` stream
 * into it **at the source** (#2387), so every transfer view reads the rows from
 * the region diff without any client-side fold (#9440).
 *
 * It also keeps the backend `session → window` ownership map mirrored in the
 * store fresh (#1964): once on mount, and coalesced while transfers flow. That
 * lets a window learn which of its sibling windows owns a session.
 */
export function useTransferEvents(): void {
  const refreshSessionOwners = useAppStore((s) => s.refreshSessionOwners);

  useEffect(() => {
    // Each registration goes through `subscribeGuarded`: if the effect tears
    // down before a registration's promise resolves, the listener that lands
    // moments later is unlistened at once instead of leaking, and a
    // failed registration is logged (#4577).
    const disposers: Array<() => void> = [];

    // Seed the ownership map so scoping is correct from the first event, before
    // any transfer has flowed.
    void refreshSessionOwners();

    // Push path (#1985): refresh the ownership mirror the moment the backend
    // reports a claim/release/window-destroy, so a sibling window's claim is
    // reflected here immediately — no flash-then-prune waiting on the first
    // transfer-progress event. Debounced (shared coalescer) to avoid a storm
    // during multi-session restore.
    disposers.push(
      subscribeGuarded(
        () =>
          onSessionOwnershipChanged(() => {
            scheduleOwnersRefresh(() => void refreshSessionOwners());
          }),
        "transfers",
        "session ownership changes"
      )
    );

    // A folder copy or multi-file batch reports once, when it settled (#9403).
    disposers.push(onTransferGroupSettled(reportSettledGroup));

    disposers.push(
      subscribeGuarded(
        () =>
          onTransferProgress((progress) => {
            // Keep the ownership map fresh while transfers flow (coalesced) so a
            // session claimed by a sibling window is scoped out here (#1964).
            scheduleOwnersRefresh(() => void refreshSessionOwners());
            // The rows themselves are folded server-side into the authoritative
            // `transfers` region (#2229 / #2387) — no client fold here (#9440).
            toastTerminalPhase(progress);
          }),
        "transfers",
        "transfer progress"
      )
    );

    return () => {
      disposers.forEach((dispose) => dispose());
      // Drop any coalesced refresh still pending so it cannot fire post-unmount.
      cancelOwnersRefresh();
    };
  }, [refreshSessionOwners]);
}
