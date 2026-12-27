import type { TransferEntry } from "@/types/transfer";
import type { TransferQueueRow } from "@/components/TransferQueue/transferGroups";
import { transferListRows } from "@/components/TransferQueue/transferRowOrder";

/**
 * The transfers Open connections lists (#9406): every row that is still going
 * on or needs a look. That is running, paused (also waiting for the link),
 * queued and failed rows. Done and cancelled rows are not open work, so the
 * Transfers panel alone keeps them.
 *
 * The rows are the panel's own (`transferListRows`): a folder copy is one
 * folder row, and the rows that need a look come first. The choice is made
 * per row, so a folder copy with files still to go keeps its finished files
 * in its totals.
 */
export function openTransferRows(entries: readonly TransferEntry[]): TransferQueueRow[] {
  return transferListRows(entries).filter(
    (row) => row.entry.state !== "completed" && row.entry.state !== "cancelled"
  );
}

/** The transfers behind `rows`: a folder row's files, a file row itself. */
export function transfersOfRows(rows: readonly TransferQueueRow[]): TransferEntry[] {
  return rows.flatMap((row) => (row.kind === "group" ? row.members : [row.entry]));
}
