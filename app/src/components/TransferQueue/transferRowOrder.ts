import type { TransferEntry } from "@/types/transfer";
import { problemsFirstKeys } from "@/components/OpenConnections/serviceRowOrder";
import { transferNeedsLook, transferPermanentFailureHint } from "./TransferEntry";
import { groupTransferRows, type TransferQueueRow } from "./transferGroups";

/**
 * Where a row sorts in a transfer list after the rows that need a look
 * (#6599, #8474): running work, then what waits to run, then what the user
 * stopped, then what is done. The list is capped in height, so the transfer
 * still moving, and its Pause and Cancel, sorts above every settled row.
 */
const ROW_ORDER: Record<TransferEntry["state"], number> = {
  active: 0,
  paused: 0,
  queued: 1,
  failed: 2,
  cancelled: 2,
  completed: 3,
};

/**
 * The failed rows a retry may fix (#8393): every failed row but those whose
 * reason says "Retry won't help" (see {@link transferPermanentFailureHint}).
 * "Retry failed" retries and counts only these.
 */
export function retryableFailedRows(entries: TransferEntry[]): TransferEntry[] {
  return entries.filter((e) => e.state === "failed" && transferPermanentFailureHint(e) === null);
}

/**
 * The rows in display order (#8474): the ones that need a look first (a failed
 * row, a pause that waits on credentials; {@link transferNeedsLook}), as Open
 * connections lists its problems first (#8420, {@link problemsFirstKeys}), so
 * the header's "1 failed" is never a row hidden below "N more below". The rest
 * by {@link ROW_ORDER}, otherwise in queue order.
 */
export function sortTransferRows(entries: TransferEntry[]): TransferEntry[] {
  // Array.prototype.sort is stable, so rows of one group keep their queue order.
  const byState = [...entries].sort(
    (a, b) => (ROW_ORDER[a.state] ?? 0) - (ROW_ORDER[b.state] ?? 0)
  );
  const byId = new Map(byState.map((e) => [e.id, e]));
  return problemsFirstKeys(
    byState.map((e) => ({ key: e.id, child: false, problem: transferNeedsLook(e) }))
  ).map((id) => byId.get(id)!);
}

/**
 * The list rows in display order (#9133): a folder copy sorts by its folder
 * row, as one transfer, see {@link sortTransferRows}.
 */
export function sortQueueRows(rows: readonly TransferQueueRow[]): TransferQueueRow[] {
  const byId = new Map(rows.map((row) => [row.entry.id, row]));
  return sortTransferRows(rows.map((row) => row.entry)).map((e) => byId.get(e.id)!);
}

/**
 * The rows of a transfer list (#9287): a folder copy folded into one folder
 * row (#9133), the rows that need a look first (#8474). The Transfers panel
 * and the remote desktop's Files popover both list `entries` this way.
 */
export function transferListRows(entries: readonly TransferEntry[]): TransferQueueRow[] {
  return sortQueueRows(groupTransferRows(entries));
}
