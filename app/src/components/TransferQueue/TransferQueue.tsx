import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ArrowDownUp, Minus, Pause, Play } from "lucide-react";
import { Button, MoreBelow, Tooltip, toast, TOAST_AVOID_PROPS } from "@/components/ui";
import { useRowsBelow } from "@/hooks/useRowsBelow";
import { useAppStore } from "@/store/appStore";
import { useProjectedTransfers } from "@/store/useProjectedTransfers";
import { frontendLog } from "@/utils/frontendLog";
import { transferRetry } from "@/services/api";
import {
  formatThroughput,
  isTerminalTransferState,
  summarizeQueueThroughput,
  type TransferEntry,
} from "@/types/transfer";
import { formatElapsed } from "@/utils/formatters";
import { panelSummaryParts } from "./transferSummary";
import { TransferSummaryParts } from "./TransferSummaryParts";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { t } from "@/i18n/catalog";
import "./TransferQueue.css";
import { clock } from "@/utils/clock";
import { useTransferHosts } from "./useTransferHosts";
import { retryableFailedRows, transferListRows } from "./transferRowOrder";
import { TransferRows } from "./TransferRows";
import {
  pausableTransfers,
  pauseAllTransfers,
  resumableTransfers,
  resumeAllTransfers,
} from "./cancelPendingTransfers";
import { useCancelAllConfirm } from "./useCancelAllConfirm";
import { useDiscardPartialConfirm } from "./useDiscardPartialConfirm";
import { focusTransferIndicatorWhenShown } from "./TransferQueueIndicator";

// The row order is shared with every transfer list (#9287).
export { retryableFailedRows, sortQueueRows, sortTransferRows } from "./transferRowOrder";

/**
 * How long the panel keeps showing a finished queue ("done") before it collapses
 * into the status-bar indicator (#5625).
 */
export const TRANSFER_PANEL_AUTO_COLLAPSE_MS = 3000;

/**
 * Collapse the panel once its work is done (#5625): a moment after every
 * transfer has **completed**, the panel minimizes into the status-bar indicator
 * so it stops taking room from the terminal. Failed or cancelled rows keep it
 * open — they need the user's attention.
 *
 * The collapse is the panel's own, not the user's, so it is undone the same way:
 * when a new transfer starts after an auto-collapse, the panel comes back. A panel
 * the user minimized stays minimized. Each finished set of transfers collapses at
 * most once, so a user who reopens it from the indicator to look at the rows is
 * not shut out again.
 *
 * It never collapses while focus is in the panel (#9404): that would drop a
 * keyboard user's focus on the page. The collapse waits until focus leaves,
 * then counts its moment again from there.
 */
function useAutoCollapse(
  entries: TransferEntry[],
  minimized: boolean,
  setMinimized: (minimized: boolean) => void,
  panel: RefObject<HTMLElement | null>,
  focusInside: boolean
) {
  const handledSignature = useRef<string | null>(null);
  const autoCollapsed = useRef(false);

  const allCompleted = entries.length > 0 && entries.every((e) => e.state === "completed");
  const hasPending = entries.some((e) => !isTerminalTransferState(e.state));
  const signature = allCompleted
    ? entries
        .map((e) => e.id)
        .sort()
        .join("\n")
    : null;

  useEffect(() => {
    if (!minimized) {
      // Shown again (by the user or below): the next collapse is a fresh one.
      autoCollapsed.current = false;
    } else if (hasPending && autoCollapsed.current) {
      autoCollapsed.current = false;
      setMinimized(false);
    }
  }, [hasPending, minimized, setMinimized]);

  useEffect(() => {
    if (signature === null) return;
    if (minimized) {
      // Already out of the way: this finished set needs no collapse.
      handledSignature.current = signature;
      return;
    }
    if (handledSignature.current === signature) return;
    const timer = clock.setTimeout(() => {
      // Focus in the panel: wait until it leaves (this effect runs again).
      if (panel.current?.contains(document.activeElement)) return;
      handledSignature.current = signature;
      autoCollapsed.current = true;
      setMinimized(true);
    }, TRANSFER_PANEL_AUTO_COLLAPSE_MS);
    return () => clock.clearTimeout(timer);
  }, [signature, minimized, setMinimized, panel, focusInside]);
}

/**
 * The connection-type-agnostic Transfer Queue panel (#1337), docked above the
 * status bar. Shows one {@link TransferEntryRow} per transfer with per-row
 * controls (a folder copy is one folder row, its files collapsed beneath it,
 * #9133), a header summary + Minimize, and a footer with Retry failed (shown
 * once two or more transfers failed and a retry may fix one; it counts only
 * those, #8312, #8393), Clear finished (drops done, failed
 * and cancelled rows, #8312) and Cancel All (shown only while something can be
 * cancelled, #5625). It is the
 * one place transfers are listed; the file browser only links here (#5625),
 * and the transfer view shows no strip of its own (#8806). Each row names its
 * host; when every row shares one, the header names it once instead (#8806).
 *
 * Renders nothing when the queue is empty or minimized — the minimized state is
 * surfaced by the status-bar `TransferQueueIndicator` instead.
 */
export function TransferQueue() {
  // Render from the authoritative `transfers` region (#2229).
  const { queue: transferQueue, minimized } = useProjectedTransfers();
  // Remove / Clear finished ask before discarding a large partial (#9200).
  const { requestRemove, requestRemoveAll, requestClearFinished, dialog } =
    useDiscardPartialConfirm(transferQueue);
  // Cancel all asks before discarding real work, as Open connections' does (#9599).
  const { requestCancelAll, dialog: cancelAllDialog } = useCancelAllConfirm();
  const setMinimized = useAppStore((s) => s.setTransferQueueMinimized);

  const entries = useMemo(() => Object.values(transferQueue), [transferQueue]);
  // A folder copy is one row, its files collapsed beneath it (#9133).
  const rows = useMemo(() => transferListRows(entries), [entries]);
  const units = useMemo(() => rows.map((row) => row.entry), [rows]);
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const hiddenBelow = useRowsBelow(list, undefined, rows);
  const summary = useMemo(() => panelSummaryParts(entries), [entries]);
  const throughput = useMemo(() => summarizeQueueThroughput(entries), [entries]);
  const { hostOf, sharedHost } = useTransferHosts(units);
  const panel = useRef<HTMLElement | null>(null);
  // Whether focus is in the panel: the auto-collapse waits for it to leave.
  const [focusInside, setFocusInside] = useState(false);

  useAutoCollapse(entries, minimized, setMinimized, panel, focusInside);

  // Minimize with focus in the panel hands it to the status-bar indicator
  // the panel collapses into (#9404), instead of dropping it on the page.
  const minimize = useCallback(() => {
    const hadFocus = panel.current?.contains(document.activeElement) ?? false;
    setMinimized(true);
    if (hadFocus) focusTransferIndicatorWhenShown();
  }, [setMinimized]);

  // The same rows Open connections' Cancel all stops (#9406).
  const handleCancelAll = () => requestCancelAll(entries);

  // Retry every failed row a retry may fix in one click (#8312, #8393); a
  // partial failure is one toast, like Cancel all. A row that says Retry won't
  // help is left alone, and cancelled rows were stopped on purpose: both keep
  // their own Retry.
  const handleRetryFailed = async () => {
    const failedRows = retryableFailedRows(entries);
    if (failedRows.length === 0) return;
    const results = await Promise.allSettled(failedRows.map((e) => transferRetry(e.id)));
    const rejected = results.filter((r) => r.status === "rejected").length;
    if (rejected > 0) {
      frontendLog("transfer_queue", `retryFailed: ${rejected}/${failedRows.length} retries failed`);
      const reason = results.find(
        (r): r is PromiseRejectedResult => r.status === "rejected"
      )?.reason;
      toast.failure({
        title: `Couldn't retry ${rejected} transfer${rejected === 1 ? "" : "s"}`,
        reason,
        retry: () => void handleRetryFailed(),
      });
    }
  };

  if (entries.length === 0 || minimized) return null;

  const failedCount = entries.filter((e) => e.state === "failed").length;
  const retryableCount = retryableFailedRows(entries).length;
  const skippedCount = failedCount - retryableCount;
  const hasFinished = entries.some((e) => isTerminalTransferState(e.state));
  const hasPending = entries.some((e) => !isTerminalTransferState(e.state));
  const canPauseAll = pausableTransfers(entries).length > 0;
  const canResumeAll = resumableTransfers(entries).length > 0;

  return (
    // A named region landmark (#6596): screen-reader landmark navigation and the
    // F6 region cycle both reach it.
    <section
      ref={panel}
      className="transfer-queue"
      aria-label="Transfers"
      data-testid="transfer-queue"
      onFocus={() => setFocusInside(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusInside(false);
      }}
      {...TOAST_AVOID_PROPS}
    >
      <div className="transfer-queue__header">
        <ArrowDownUp size={ICON_SIZE.xs} />
        <span className="transfer-queue__title">Transfers</span>
        {sharedHost && (
          <span className="transfer-queue__host" title={sharedHost}>
            <MEANING_ICONS.host size={ICON_SIZE.xs} aria-hidden="true" />
            <span className="transfer-queue__host-label" data-testid="transfer-queue-host">
              {sharedHost}
            </span>
          </span>
        )}
        <span className="transfer-queue__summary" data-testid="transfer-queue-summary">
          <TransferSummaryParts parts={summary} />
        </span>
        <div className="transfer-queue__header-actions">
          <Tooltip content="Minimize" side="top">
            <Button
              iconOnly
              variant="ghost"
              size="sm"
              aria-label="Minimize transfer panel"
              data-testid="transfer-minimize"
              icon={<Minus size={ICON_SIZE.sm} />}
              onClick={minimize}
            />
          </Tooltip>
        </div>
      </div>

      <TransferRows
        rows={rows}
        hostOf={hostOf}
        hideHost={sharedHost !== null}
        onRemove={requestRemove}
        onRemoveAll={requestRemoveAll}
        className="transfer-queue__list"
        testId="transfer-queue-list"
        listRef={setList}
      />

      <div className="transfer-queue__footer">
        <MoreBelow count={hiddenBelow} data-testid="transfer-queue-more" />
        {throughput.bytesPerSec != null && (
          <span
            className="transfer-queue__throughput"
            data-testid="transfer-queue-throughput"
            title="Combined rate of the active transfers, and the estimated time until the queue is done"
          >
            {formatThroughput(throughput.bytesPerSec)}
            {throughput.etaSeconds != null && ` · ~${formatElapsed(throughput.etaSeconds)} left`}
          </span>
        )}
        {failedCount >= 2 && retryableCount > 0 && (
          <Tooltip
            content={
              skippedCount > 0
                ? `Retry the failed transfers a retry may fix. ${skippedCount} more won't help until something changes.`
                : "Retry every failed transfer"
            }
            side="top"
          >
            <Button
              variant="secondary"
              size="sm"
              icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
              data-testid="transfer-retry-failed"
              onClick={handleRetryFailed}
            >
              Retry failed ({retryableCount})
            </Button>
          </Tooltip>
        )}
        {/* Off with a reason, never natively disabled (#9404): a cleared list
            keeps focus on the button instead of dropping it on the page. */}
        <Button
          variant="secondary"
          size="sm"
          tooltip="Remove every transfer that is no longer running from the list"
          disabledReason={hasFinished ? null : t("transfer.clearFinished.none")}
          data-testid="transfer-clear-finished"
          onClick={requestClearFinished}
        >
          Clear finished
        </Button>
        {/* The running queue's bulk controls, set apart from Clear finished
            (#9599): Pause all and Resume all keep every byte; Cancel all is
            the danger action and asks before discarding real work. */}
        {hasPending && (
          <div
            className="transfer-queue__bulk"
            role="group"
            aria-label="Running transfers"
            data-testid="transfer-queue-bulk"
          >
            {canPauseAll && (
              <Button
                variant="secondary"
                size="sm"
                icon={<Pause size={ICON_SIZE.sm} />}
                tooltip={t("transfer.pauseAll.tooltip")}
                data-testid="transfer-pause-all"
                onClick={() => pauseAllTransfers(entries)}
              >
                {t("transfer.pauseAll.label")}
              </Button>
            )}
            {canResumeAll && (
              <Button
                variant="secondary"
                size="sm"
                icon={<Play size={ICON_SIZE.sm} />}
                tooltip={t("transfer.resumeAll.tooltip")}
                data-testid="transfer-resume-all"
                onClick={() => resumeAllTransfers(entries)}
              >
                {t("transfer.resumeAll.label")}
              </Button>
            )}
            <Button
              variant="danger"
              size="sm"
              icon={<MEANING_ICONS.stop size={ICON_SIZE.sm} />}
              data-testid="transfer-cancel-all"
              onClick={handleCancelAll}
            >
              Cancel all
            </Button>
          </div>
        )}
      </div>
      {dialog}
      {cancelAllDialog}
    </section>
  );
}
