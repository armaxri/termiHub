import { useEffect, useState } from "react";

import { linkWaitingTransfers } from "@/components/SessionLink/linkWaitingTransfers";
import {
  currentTransfersView,
  ensureTransfersSubscribed,
  logTransferBridgeFallback,
  onTransfersView,
  type TransfersView,
} from "@/store/transfersBridge";
import type { TransferEntry } from "@/types/transfer";

/** The waiting rows of `sessionId` in `view`. */
function waitingIn(view: TransfersView, sessionId: string | null): TransferEntry[] {
  return linkWaitingTransfers(Object.values(view.queue), sessionId);
}

/** What the lost-link line shows of the rows: which ones, by name. */
function keyOf(rows: readonly TransferEntry[]): string {
  return rows.map((r) => `${r.id}\u0000${r.name}`).join("\u0001");
}

/**
 * The transfers of the session `sessionId` that wait for its connection
 * (#9131), read from the authoritative `transfers` region for the lost-link
 * line. Unlike `useProjectedTransfers` it re-renders only when that set
 * changes, not on every progress sample, so the file browser and the
 * transfer view's pane can hold it.
 */
export function useLinkWaitingTransfers(sessionId: string | null): readonly TransferEntry[] {
  const [rows, setRows] = useState<TransferEntry[]>(() =>
    waitingIn(currentTransfersView(), sessionId)
  );

  useEffect(() => {
    let cancelled = false;
    let key: string | null = null;
    const update = (view: TransfersView) => {
      if (cancelled) return;
      const next = waitingIn(view, sessionId);
      const nextKey = keyOf(next);
      if (nextKey === key) return;
      key = nextKey;
      setRows(next);
    };
    update(currentTransfersView());
    const unsubscribe = onTransfersView(update);
    // As `useProjectedTransfers`: a non-Tauri env may throw synchronously.
    try {
      ensureTransfersSubscribed()
        .then(() => update(currentTransfersView()))
        .catch((err) => logTransferBridgeFallback("subscribe", err));
    } catch (err) {
      logTransferBridgeFallback("subscribe", err);
    }
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [sessionId]);

  return rows;
}
