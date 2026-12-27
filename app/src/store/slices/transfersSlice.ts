import { StateCreator } from "zustand";

import { dispatchTransferIntentBestEffort } from "@/store/transfersBridge";

import type { AppState } from "../appStore";

/**
 * SFTP transfer domain slice — a cut of the appStore god-module split,
 * following the first slice PR #2880.
 *
 * It holds the **Transfer Queue panel** mutations ({@link TransfersSlice.removeTransfer},
 * {@link TransfersSlice.clearFinished}, {@link TransfersSlice.setTransferQueueMinimized}).
 * Since #2229 the shared `transfers` projection region is authoritative — the
 * backend folds the live progress stream into it at the source (#2387) — so every
 * transfer view (the panel, Open connections, the status bar) reads its rows via
 * `useProjectedTransfers()`, and these panel-only actions dispatch reliable client
 * `transfer.*` intents against that region. `appStore` holds no transfer state.
 */
export interface TransfersSlice {
  /**
   * The **Transfer Queue panel** slice (rows keyed by `transferId` + the
   * panel-minimized flag) is no longer held in `appStore`. Since #2229 the shared
   * `transfers` projection region is authoritative — the backend folds the live
   * `transfer-progress` stream into it at the source (#2387) — so the panel reads
   * the rows via {@link import("../useProjectedTransfers").useProjectedTransfers}
   * and the panel-only mutations below dispatch client `transfer.*` intents
   * against that region.
   *
   * Remove a single queue row (per-row Remove control) via `transfer.remove`.
   */
  removeTransfer: (id: string) => void;
  /**
   * Remove every finished row (footer Clear finished, #8312) via
   * `transfer.clearFinished`: completed, failed and cancelled. Queued, active
   * and paused rows stay.
   */
  clearFinished: () => void;
  /**
   * Collapse/expand the panel to/from its status-bar indicator via
   * `transfer.setMinimized`.
   */
  setTransferQueueMinimized: (minimized: boolean) => void;
}

export const createTransfersSlice: StateCreator<AppState, [], [], TransfersSlice> = () => ({
  // --- Transfer Queue panel mutations (#1337, region-authoritative #2229) ---
  //
  // The Transfer Queue panel state lives in the shared, authoritative
  // `transfers` projection region — the backend folds the live progress stream
  // into it at the source (#2387). These panel-only actions have no live-engine
  // data source, so they are reliable client `transfer.*` intents against that
  // region (dispatch is best-effort: a bridge hiccup is swallowed and logged,
  // never thrown out of a UI action). `appStore` holds no queue state.

  removeTransfer: (id: string) => {
    dispatchTransferIntentBestEffort("transfer.remove", { id });
  },

  clearFinished: () => {
    dispatchTransferIntentBestEffort("transfer.clearFinished", {});
  },

  setTransferQueueMinimized: (minimized: boolean) => {
    dispatchTransferIntentBestEffort("transfer.setMinimized", { minimized });
  },
});
