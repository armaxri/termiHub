import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDownUp, Minus } from "lucide-react";
import { Button, Tooltip, toast, TOAST_AVOID_PROPS } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useProjectedTransfers } from "@/store/useProjectedTransfers";
import { useTransferControls } from "@/hooks/useTransferControls";
import { frontendLog } from "@/utils/frontendLog";
import { transferCancel, transferRetry } from "@/services/api";
import {
  formatThroughput,
  isTerminalTransferState,
  summarizeQueueThroughput,
  type TransferEntry,
} from "@/types/transfer";
import { formatElapsed } from "@/utils/formatters";
import { TransferEntryRow, transferPermanentFailureHint } from "./TransferEntry";
import { panelSummaryParts } from "./transferSummary";
import { TransferSummaryParts } from "./TransferSummaryParts";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import "./TransferQueue.css";
import { clock } from "@/utils/clock";

/**
 * Where a row sorts in the panel (#6599): running work first, then what waits
 * to run, then what needs the user (failed, cancelled), then what is done. The
 * list is capped in height, so the transfer still moving — and its Pause and
 * Cancel — must never be the row pushed out of view by failed rows above it.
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

/** The rows in display order: by {@link ROW_ORDER}, otherwise in queue order. */
export function sortTransferRows(entries: TransferEntry[]): TransferEntry[] {
  // Array.prototype.sort is stable, so rows of one group keep their queue order.
  return [...entries].sort((a, b) => (ROW_ORDER[a.state] ?? 0) - (ROW_ORDER[b.state] ?? 0));
}

/**
 * How many rows of `list` end below its visible area (#6599). The list scrolls,
 * but overlay scrollbars do not show it, so the panel says how many rows are
 * out of view.
 */
export function countRowsBelow(list: Element): number {
  const bottom = list.getBoundingClientRect().bottom;
  let hidden = 0;
  for (const row of Array.from(list.children)) {
    const box = row.getBoundingClientRect();
    if (box.height > 0 && box.bottom > bottom + 1) hidden++;
  }
  return hidden;
}

/** Track {@link countRowsBelow} for the list as it scrolls, resizes or changes. */
function useRowsBelow(list: HTMLElement | null, rows: unknown): number {
  const [hidden, setHidden] = useState(0);
  useLayoutEffect(() => {
    if (!list) {
      setHidden(0);
      return;
    }
    const measure = () => setHidden(countRowsBelow(list));
    measure();
    list.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(list);
    for (const row of Array.from(list.children)) observer?.observe(row);
    return () => {
      list.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [list, rows]);
  return hidden;
}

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
 */
function useAutoCollapse(
  entries: TransferEntry[],
  minimized: boolean,
  setMinimized: (minimized: boolean) => void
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
      handledSignature.current = signature;
      autoCollapsed.current = true;
      setMinimized(true);
    }, TRANSFER_PANEL_AUTO_COLLAPSE_MS);
    return () => clock.clearTimeout(timer);
  }, [signature, minimized, setMinimized]);
}

/**
 * The connection-type-agnostic Transfer Queue panel (#1337), docked above the
 * status bar. Shows one {@link TransferEntryRow} per transfer with per-row
 * controls, a header summary + Minimize, and a footer with Retry failed (shown
 * once two or more transfers failed and a retry may fix one; it counts only
 * those, #8312, #8393), Clear finished (drops done, failed
 * and cancelled rows, #8312) and Cancel All (shown only while something can be
 * cancelled, #5625). It is the
 * one place transfers are listed; the file browser only links here (#5625).
 *
 * Renders nothing when the queue is empty or minimized — the minimized state is
 * surfaced by the status-bar `TransferQueueIndicator` instead.
 */
export function TransferQueue() {
  // Render from the authoritative `transfers` region (#2229).
  const { queue: transferQueue, minimized } = useProjectedTransfers();
  const removeTransfer = useAppStore((s) => s.removeTransfer);
  const clearFinished = useAppStore((s) => s.clearFinished);
  const setMinimized = useAppStore((s) => s.setTransferQueueMinimized);

  const entries = useMemo(() => Object.values(transferQueue), [transferQueue]);
  const rows = useMemo(() => sortTransferRows(entries), [entries]);
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const hiddenBelow = useRowsBelow(list, rows);
  const summary = useMemo(() => panelSummaryParts(entries), [entries]);
  const throughput = useMemo(() => summarizeQueueThroughput(entries), [entries]);

  // The per-row control handlers are shared with the file-browser footer so both
  // surfaces drive one control language with honest
  // feedback (success only on a real state change, info on a no-op, error toast
  // on rejection). See {@link useTransferControls}.
  const { handlePause, handleResume, handleCancel, handleRetry } = useTransferControls();

  useAutoCollapse(entries, minimized, setMinimized);

  const handleCancelAll = async () => {
    const pending = entries.filter((e) => !isTerminalTransferState(e.state));
    if (pending.length === 0) return;
    const results = await Promise.allSettled(pending.map((e) => transferCancel(e.id)));
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed > 0) {
      frontendLog("transfer_queue", `cancelAll: ${failed}/${pending.length} cancels failed`);
      const reason = results.find(
        (r): r is PromiseRejectedResult => r.status === "rejected"
      )?.reason;
      toast.failure({
        title: `Couldn't cancel ${failed} transfer${failed === 1 ? "" : "s"}`,
        reason,
        retry: () => void handleCancelAll(),
      });
    }
  };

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

  return (
    // A named region landmark (#6596): screen-reader landmark navigation and the
    // F6 region cycle both reach it.
    <section
      className="transfer-queue"
      aria-label="Transfers"
      data-testid="transfer-queue"
      {...TOAST_AVOID_PROPS}
    >
      <div className="transfer-queue__header">
        <ArrowDownUp size={ICON_SIZE.xs} />
        <span className="transfer-queue__title">Transfers</span>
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
              onClick={() => setMinimized(true)}
            />
          </Tooltip>
        </div>
      </div>

      <div
        ref={setList}
        className="transfer-queue__list"
        role="list"
        data-testid="transfer-queue-list"
      >
        {rows.map((entry) => (
          <div key={entry.id} role="listitem">
            <TransferEntryRow
              entry={entry}
              onPause={handlePause}
              onResume={handleResume}
              onCancel={handleCancel}
              onRetry={handleRetry}
              onRemove={removeTransfer}
            />
          </div>
        ))}
      </div>

      <div className="transfer-queue__footer">
        {hiddenBelow > 0 && (
          // Visual only: the list itself tells a screen reader how many rows it has.
          <span
            className="transfer-queue__more"
            aria-hidden="true"
            data-testid="transfer-queue-more"
          >
            {hiddenBelow} more below
          </span>
        )}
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
        <Tooltip content="Remove every transfer that is no longer running from the list" side="top">
          <Button
            variant="secondary"
            size="sm"
            disabled={!hasFinished}
            data-testid="transfer-clear-finished"
            onClick={() => clearFinished()}
          >
            Clear finished
          </Button>
        </Tooltip>
        {hasPending && (
          <Button
            variant="secondary"
            size="sm"
            icon={<MEANING_ICONS.stop size={ICON_SIZE.sm} />}
            data-testid="transfer-cancel-all"
            onClick={handleCancelAll}
          >
            Cancel all
          </Button>
        )}
      </div>
    </section>
  );
}
