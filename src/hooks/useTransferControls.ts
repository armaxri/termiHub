import { useCallback, useMemo } from "react";

import { toast } from "@/components/ui";
import { transferCancel, transferPause, transferResume, transferRetry } from "@/services/api";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";

/**
 * The transfer-control action handlers shared by every surface that offers
 * per-transfer controls — the docked {@link import("@/components/TransferQueue").TransferQueue}
 * panel and the file-browser footer (UX-020: one control language, not two).
 *
 * Each handler drives a backend transfer command and gives honest feedback
 * (audit FEC-004 / UX-016): the command resolves `true` only when the transfer
 * really changed state, which the transfer's row then shows in place; a `false`
 * resolution is a silent backend no-op — for example an unknown or
 * already-finished id — and surfaces an *info* toast.
 * A rejection surfaces an error toast rather than failing silently.
 */
export interface TransferControlHandlers {
  /** Pause an active transfer. */
  handlePause: (id: string) => Promise<void>;
  /** Resume a paused transfer. */
  handleResume: (id: string) => Promise<void>;
  /** Cancel a queued/active/paused transfer. */
  handleCancel: (id: string) => Promise<void>;
  /** Retry a failed/cancelled transfer. */
  handleRetry: (id: string) => Promise<void>;
}

/** Log a failed transfer control. */
function failed(control: string, err: unknown): void {
  frontendLog("transfer_queue", `${control} transfer failed: ${errorMessage(err)}`);
}

/**
 * Build the shared {@link TransferControlHandlers}. Extracted from the Transfer
 * Queue panel so the file-browser footer drives the identical control contract
 * (same commands, same no-op/error toasts) instead of a divergent set
 * (UX-020).
 */
export function useTransferControls(): TransferControlHandlers {
  const runControl = useCallback(
    async (action: () => Promise<boolean>, noop: string, fail: (err: unknown) => void) => {
      try {
        const changed = await action();
        // A change shows in the transfer's own row (#5859); a no-op does not.
        // toast-policy: explains-outcome — the control did nothing, and this says why
        if (!changed) toast.info(noop);
      } catch (err) {
        fail(err);
      }
    },
    []
  );

  // Each failure toast keeps its literal "Couldn't …" title at the call, so the
  // error toast guard can read it (#7012).
  return useMemo(
    () => ({
      handlePause: (id: string) =>
        runControl(
          () => transferPause(id),
          "Pause isn't available for this transfer",
          (err) => {
            failed("pause", err);
            toast.failure({ title: "Couldn't pause transfer", reason: err });
          }
        ),
      handleResume: (id: string) =>
        runControl(
          () => transferResume(id),
          "Resume isn't available for this transfer",
          (err) => {
            failed("resume", err);
            toast.failure({ title: "Couldn't resume transfer", reason: err });
          }
        ),
      handleCancel: (id: string) =>
        runControl(
          () => transferCancel(id),
          "Transfer already finished",
          (err) => {
            failed("cancel", err);
            toast.failure({ title: "Couldn't cancel transfer", reason: err });
          }
        ),
      handleRetry: (id: string) =>
        runControl(
          () => transferRetry(id),
          "Retry isn't available for this transfer",
          (err) => {
            failed("retry", err);
            toast.failure({ title: "Couldn't retry transfer", reason: err });
          }
        ),
    }),
    [runControl]
  );
}
