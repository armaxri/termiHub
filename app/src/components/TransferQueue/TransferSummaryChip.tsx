import { useEffect } from "react";
import { ArrowDownUp, FolderOpen } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useProjectedTransfers } from "@/store/useProjectedTransfers";
import { isTerminalTransferState } from "@/types/transfer";
import { getBasename } from "@/utils/paths";
import { hostTransferSummary, showTransferSummary } from "./transferSummaryVisibility";
import { latestRevealableDownload, revealDownload, revealDownloadLabel } from "./revealDownload";
import { countTransfers, shortSummaryParts } from "./transferSummary";
import { TransferSummaryParts } from "./TransferSummaryParts";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./TransferQueue.css";

/** Props for {@link TransferSummaryChip}. */
export interface TransferSummaryChipProps {
  /** The session whose transfers are summarised; `null` renders nothing. */
  sessionId: string | null;
}

/**
 * The file browser's one-line pointer to the Transfers panel (#5625).
 *
 * Transfers are listed in one place, the docked Transfers panel. The sidebar
 * used to repeat that list for the browsed session, which squeezed the file
 * list; it now shows only this summary of the session's transfers (read from
 * the same authoritative `transfers` region), and clicking it opens the panel.
 *
 * It is the one place a finished transfer is reported (#5834): the "Downloaded
 * …" toast and the status-bar count stay away while it is on screen. Once
 * nothing is running, the download that just finished offers "Reveal in Finder"
 * (worded per platform) beside the line.
 *
 * It says what the status bar and the panel header say (#9405): "1
 * transferring · 1 waiting for reconnect", never calling a paused or waiting
 * transfer running; a waiting one turns the line amber. A failure shows beside
 * the running count ("2 transferring · 1 failed", #8310), with the failure
 * glyph, and the tooltip says how many failed.
 */
export function TransferSummaryChip({ sessionId }: TransferSummaryChipProps) {
  const { queue } = useProjectedTransfers();
  const setMinimized = useAppStore((s) => s.setTransferQueueMinimized);
  const entries = sessionId ? Object.values(queue).filter((t) => t.sessionId === sessionId) : [];
  const visible = sessionId !== null && entries.length > 0;

  // The file browser of this session is on screen, so this line is where its
  // finished transfers are reported, even before the `transfers` region holds
  // the row: the "done" event can arrive first, and the "Downloaded …" toast
  // must stay away then too (#7425).
  useEffect(() => (sessionId ? hostTransferSummary(sessionId) : undefined), [sessionId]);

  // While this line is on screen it is the session's transfer feedback: the
  // "Downloaded …" toast and the status-bar count stay away (#5859).
  useEffect(
    () => (visible && sessionId ? showTransferSummary(sessionId) : undefined),
    [visible, sessionId]
  );

  if (!visible) return null;

  const pending = entries.some((e) => !isTerminalTransferState(e.state));
  const failedCount = entries.filter((e) => e.state === "failed").length;
  const waiting = countTransfers(entries).waiting > 0;
  const tone = waiting ? "warning" : pending ? "pending" : failedCount > 0 ? "failed" : "settled";
  const tooltip =
    failedCount > 0
      ? `Show in the transfers panel (${failedCount} failed)`
      : "Show in the transfers panel";
  const revealPath = pending ? null : (latestRevealableDownload(entries)?.localPath ?? null);
  const revealName = revealPath ? getBasename(revealPath) : "";
  const revealLabel = revealDownloadLabel();

  return (
    <div className="transfer-summary-chip__bar">
      <Tooltip content={tooltip} side="top">
        <button
          type="button"
          className={`transfer-summary-chip transfer-summary-chip--${tone}`}
          data-testid="file-browser-transfer-summary"
          onClick={() => setMinimized(false)}
        >
          <ArrowDownUp size={ICON_SIZE.xs} aria-hidden="true" />
          <span className="transfer-summary-chip__label">
            <TransferSummaryParts parts={shortSummaryParts(entries)} />
          </span>
        </button>
      </Tooltip>
      {revealPath && (
        <Tooltip content={`${revealLabel}: ${revealName}`} side="top">
          <Button
            variant="ghost"
            size="xs"
            className="transfer-summary-chip__reveal"
            data-testid="file-browser-transfer-reveal"
            aria-label={`${revealLabel}: ${revealName}`}
            icon={<FolderOpen size={ICON_SIZE.xs} aria-hidden="true" />}
            onClick={() => revealDownload(revealPath)}
          >
            {revealLabel}
          </Button>
        </Tooltip>
      )}
    </div>
  );
}
