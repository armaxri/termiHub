/**
 * Store side of "Edit N connections…" (#7231): save a bulk edit through the
 * existing `updateConnection` action, one connection after another, and offer
 * one Undo for the whole change.
 *
 * What changes is planned by {@link planBulkEdit}; this module writes it,
 * confirms the new settings as the user's own (like an editor save, #6065) and
 * reports the outcome — how many changed, which were skipped and why — in a
 * single toast whose Undo puts every changed field back.
 */
import { toast } from "@/components/ui";
import { confirmOnceSaved } from "@/services/savedConnectionTrust";
import { useAppStore } from "@/store/appStore";
import { currentConnectionsView } from "@/store/connectionsBridge";
import type { SavedConnection } from "@/types/connection";
import {
  planBulkEdit,
  revertBulkEdit,
  skippedSummary,
  type BulkEditChanges,
  type BulkEditUpdate,
} from "@/utils/bulkEditConnections";
import { frontendLog } from "@/utils/frontendLog";
import { showUndoToast } from "@/utils/undoableDelete";

/** What a bulk edit did, for the caller and its tests. */
export interface BulkEditResult {
  /** The connections saved with the change. */
  saved: BulkEditUpdate[];
  /** How many saves failed (each already toasted by `updateConnection`). */
  failed: number;
  /** The skipped connections' summary, or `""`. */
  skipped: string;
}

/** Save each connection in turn; the ones that landed, and how many failed. */
async function saveAll(
  connections: readonly SavedConnection[]
): Promise<{ landed: number[]; failed: number }> {
  const { updateConnection } = useAppStore.getState();
  const landed: number[] = [];
  let failed = 0;
  for (const [i, connection] of connections.entries()) {
    const persistedId = updateConnection(connection);
    // What it runs is the user's own now, as after an editor save (#6065).
    void confirmOnceSaved(persistedId, connection.config);
    if ((await persistedId) === null) failed += 1;
    else landed.push(i);
  }
  return { landed, failed };
}

function plural(n: number): string {
  return `${n} connection${n === 1 ? "" : "s"}`;
}

/** Put back the fields `changes` touched on the connections `saved` changed. */
async function undoBulkEdit(saved: BulkEditUpdate[], changes: BulkEditChanges): Promise<void> {
  const current = currentConnectionsView().connections;
  const reverts = saved.flatMap(({ before }) => {
    const now = current.find((c) => c.id === before.id);
    return now ? [revertBulkEdit(now, before, changes)] : [];
  });
  frontendLog("connection_sync", `bulkEdit undo: ${reverts.length} connection(s)`);
  // A failed save is toasted by `updateConnection`, naming the connection.
  await saveAll(reverts);
}

/**
 * Apply `changes` to the saved connections `connectionIds` (#7231). Only the
 * changed fields are written; the username and jump host only on SSH
 * connections. Shows one result toast with Undo, naming what was skipped.
 */
export async function applyBulkConnectionEdit(
  connectionIds: readonly string[],
  changes: BulkEditChanges
): Promise<BulkEditResult> {
  const ids = new Set(connectionIds);
  const targets = currentConnectionsView().connections.filter((c) => ids.has(c.id));
  const plan = planBulkEdit(targets, changes);
  const skipped = skippedSummary(plan.skipped);
  frontendLog(
    "connection_sync",
    `bulkEdit: ${plan.updates.length} to save, ${plan.skipped.length} skipped`
  );
  const { landed, failed } = await saveAll(plan.updates.map((u) => u.after));
  const saved = landed.map((i) => plan.updates[i]);
  if (saved.length > 0) {
    showUndoToast(`Changed ${plural(saved.length)}${skipped ? `. ${skipped}` : ""}`, {
      testId: "bulk-edit-undo-toast",
      onUndo: () => void undoBulkEdit(saved, changes),
    });
  } else if (failed === 0) {
    // toast-policy: explains-outcome — nothing was saved, so the tree shows no change
    toast.info(
      plan.skipped.length > 0
        ? `Nothing changed. ${skipped}`
        : "Nothing changed: the connections already had these values",
      { testId: "bulk-edit-noop-toast" }
    );
  }
  return { saved, failed, skipped };
}
