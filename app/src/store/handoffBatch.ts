/**
 * Sending several tabs to another window in one batch: the close dialog's
 * "Move tabs" (#1903) and the group and panel moves (#8685) share it.
 *
 * The records go out in order, so a tab that needs another one's session (a
 * remote editor, a transfer view's terminal, #4751) arrives after it. The
 * first record of a move to a new window opens the window; the rest queue for
 * it. Sending stops at the first refusal and reports how many went out, so a
 * caller can keep the moved tabs moved and offer the rest again.
 */
import { openWindow, sendHandoffToWindow } from "@/services/api";
import { newId } from "@/services/transport/ids";
import type { TerminalTab, TerminalOptions } from "@/types/terminal";
import type { HandoffGroup, MoveWindowTarget, TabHandoffRecord } from "@/types/window";
import { buildTransferAwareHandoff, pairBatchHandoffRecord } from "./windowHelpers";

/** One tab of a batch move, with what its source window releases once it left. */
export interface HandoffBatchEntry {
  tab: TerminalTab;
  record: TabHandoffRecord;
  /** The transfer session ids the source window drops (#1951). */
  transferSessionIds: string[];
}

/**
 * The hand-off records of `tabs`, in the given order, stamped as one batch so
 * the destination re-pairs a transfer view with its moved terminal (#4751).
 * Each record holds an editor's buffer by value, so the source tearing the
 * editor down afterwards cannot reach the moved copy (#4412). A whole-group
 * move passes its `group`, which every record carries so the destination
 * rebuilds the group (#8697).
 */
export function buildHandoffBatch(
  tabs: readonly TerminalTab[],
  terminalOptions: Readonly<Record<string, TerminalOptions | undefined>>,
  group?: HandoffGroup
): HandoffBatchEntry[] {
  const batchId = newId("move");
  const movingTabIds = new Set(tabs.map((tab) => tab.id));
  return tabs.map((tab) => {
    const built = buildTransferAwareHandoff(tab, terminalOptions[tab.id]);
    const record = pairBatchHandoffRecord(built.record, tab.id, batchId, movingTabIds);
    return {
      tab,
      record: group ? { ...record, tab: { ...record.tab, moveGroup: group } } : record,
      transferSessionIds: built.transferSessionIds,
    };
  });
}

/** How far a batch got. */
export interface HandoffBatchResult {
  /** How many records, from the first, the destination took. */
  sent: number;
  /** The destination window's label once known: a new window's after it opened. */
  label: string | null;
  /** The refusal that stopped the batch; `undefined` when every record went out. */
  error?: unknown;
}

/** Send `records` in order to `target`, stopping at the first refusal. */
export async function sendHandoffBatch(
  records: readonly TabHandoffRecord[],
  target: MoveWindowTarget
): Promise<HandoffBatchResult> {
  let label = target.kind === "existing" ? target.label : null;
  let sent = 0;
  try {
    for (const record of records) {
      if (label === null) {
        label = await openWindow(record, undefined, target.kind === "new" ? target.at : undefined);
      } else {
        await sendHandoffToWindow(label, record);
      }
      sent += 1;
    }
    return { sent, label };
  } catch (error) {
    return { sent, label, error };
  }
}
