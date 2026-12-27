/**
 * The transfers running through a pane-owned session's file route (#9557): a
 * remote desktop's Files route (`useRemoteDesktopFiles`) and a file
 * browser's session queue each file as a Transfers-panel row keyed by the
 * tab's session, so the close flows read them from the same `transfers`
 * region the panel shows, counted as the panel counts them (a folder copy is
 * one, `transferUnits`).
 */
import { currentTransfersView } from "@/store/transfersBridge";
import { transferUnits } from "@/components/TransferQueue/transferGroups";
import { paneSessionTransferPhrase } from "@/utils/paneSessionCloseCopy";
import { paneSessionKind } from "@/utils/tabLiveSession";
import type { TerminalTab } from "@/types/terminal";
import type { TransferEntry } from "@/types/transfer";

/**
 * The transfers of `sessionId` that a close would stop: running or queued,
 * a folder copy once. A paused or finished one is left out.
 */
export function runningSessionTransfers(
  queue: Readonly<Record<string, TransferEntry>>,
  sessionId: string | null | undefined
): TransferEntry[] {
  if (!sessionId) return [];
  const rows = Object.values(queue).filter((e) => e.sessionId === sessionId);
  return transferUnits(rows).filter((u) => u.state === "active" || u.state === "queued");
}

/**
 * What closing `tab` stops of the transfers running through its pane's file
 * route, as the confirms word it (`paneSessionTransferPhrase`), or `null`
 * for a tab whose pane does not own its session or that runs none.
 */
export function paneTransferOf(
  tab: Pick<TerminalTab, "contentType" | "sessionId">,
  queue: Readonly<Record<string, TransferEntry>> = currentTransfersView().queue
): string | null {
  if (!paneSessionKind(tab.contentType)) return null;
  return paneSessionTransferPhrase(runningSessionTransfers(queue, tab.sessionId));
}

/**
 * {@link paneTransferOf} as the field a close confirm request or a loss-list
 * row carries (`paneTransfer`): empty when nothing runs, so it spreads in.
 */
export function withPaneTransfer(tab: Pick<TerminalTab, "contentType" | "sessionId">): {
  paneTransfer?: string;
} {
  const transfer = paneTransferOf(tab);
  return transfer ? { paneTransfer: transfer } : {};
}
