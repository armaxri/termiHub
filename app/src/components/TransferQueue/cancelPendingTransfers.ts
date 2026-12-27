import { toast } from "@/components/ui";
import { transferCancel } from "@/services/api";
import { isTerminalTransferState, type TransferEntry } from "@/types/transfer";
import { frontendLog } from "@/utils/frontendLog";

/**
 * Cancel every unfinished transfer of `entries`: running, paused and queued
 * alike, so a queued file does not start right after (#9406). A partial
 * failure is one toast with a Retry. The Transfers panel's Cancel all and
 * Open connections' Cancel all both run it, so they stop the same rows.
 */
export async function cancelPendingTransfers(entries: readonly TransferEntry[]): Promise<void> {
  const pending = entries.filter((e) => !isTerminalTransferState(e.state));
  if (pending.length === 0) return;
  const results = await Promise.allSettled(pending.map((e) => transferCancel(e.id)));
  const failed = results.filter((r) => r.status === "rejected").length;
  if (failed === 0) return;
  frontendLog("transfer_queue", `cancelAll: ${failed}/${pending.length} cancels failed`);
  const reason = results.find((r): r is PromiseRejectedResult => r.status === "rejected")?.reason;
  toast.failure({
    title: `Couldn't cancel ${failed} transfer${failed === 1 ? "" : "s"}`,
    reason,
    retry: () => void cancelPendingTransfers(entries),
  });
}
