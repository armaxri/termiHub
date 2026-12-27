import { toast } from "@/components/ui";
import { transferCancel, transferPause, transferResume } from "@/services/api";
import { isTerminalTransferState, type TransferEntry } from "@/types/transfer";
import { frontendLog } from "@/utils/frontendLog";
import { countOf } from "@/utils/joinWords";

/**
 * Run one transfer control over `targets` at once. A partial failure is one
 * toast naming how many were refused, with a Retry that runs `again`; none
 * when every one took.
 */
async function runOverTransfers(
  targets: readonly TransferEntry[],
  control: (id: string) => Promise<boolean>,
  verb: string,
  again: () => void
): Promise<void> {
  if (targets.length === 0) return;
  const results = await Promise.allSettled(targets.map((e) => control(e.id)));
  const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  if (rejected.length === 0) return;
  frontendLog("transfer_queue", `${verb}All: ${rejected.length}/${targets.length} refused`);
  toast.failure({
    title: `Couldn't ${verb} ${countOf(rejected.length, "transfer")}`,
    reason: rejected[0].reason,
    retry: again,
  });
}

/**
 * Cancel every unfinished transfer of `entries`: running, paused and queued
 * alike, so a queued file does not start right after (#9406). A partial
 * failure is one toast with a Retry. `TransferBulkControls` runs it for the
 * Transfers panel and Open connections alike (#9651), so both stop the same
 * rows and ask first through `useCancelAllConfirm` when that discards real
 * work (#9599).
 */
export async function cancelPendingTransfers(entries: readonly TransferEntry[]): Promise<void> {
  const pending = entries.filter((e) => !isTerminalTransferState(e.state));
  await runOverTransfers(pending, transferCancel, "cancel", () => {
    void cancelPendingTransfers(entries);
  });
}

/**
 * The transfers of `entries` Pause all stops (#9599): the running ones and the
 * queued ones, so a queued file does not start in their place. A folder row's
 * Pause picks the same files (#9133).
 */
export function pausableTransfers(entries: readonly TransferEntry[]): TransferEntry[] {
  return entries.filter((e) => e.state === "active" || e.state === "queued");
}

/** The transfers of `entries` Resume all restarts (#9599): the paused ones. */
export function resumableTransfers(entries: readonly TransferEntry[]): TransferEntry[] {
  return entries.filter((e) => e.state === "paused");
}

/**
 * Pause every running or queued transfer of `entries` (#9599). Nothing is
 * lost: Resume all, or each row's Resume, continues where it stopped.
 */
export async function pauseAllTransfers(entries: readonly TransferEntry[]): Promise<void> {
  await runOverTransfers(pausableTransfers(entries), transferPause, "pause", () => {
    void pauseAllTransfers(entries);
  });
}

/** Resume every paused transfer of `entries` (#9599). */
export async function resumeAllTransfers(entries: readonly TransferEntry[]): Promise<void> {
  await runOverTransfers(resumableTransfers(entries), transferResume, "resume", () => {
    void resumeAllTransfers(entries);
  });
}
