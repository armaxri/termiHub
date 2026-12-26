import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownUp, Minus } from "lucide-react";
import { Button, MoreBelow, Tooltip, toast, TOAST_AVOID_PROPS } from "@/components/ui";
import { useRowsBelow } from "@/hooks/useRowsBelow";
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
import {
  failureReasonText,
  TransferEntryRow,
  transferNeedsLook,
  useTransferSiblingNames,
  transferPermanentFailureHint,
} from "./TransferEntry";
import { problemsFirstKeys } from "@/components/OpenConnections/serviceRowOrder";
import { panelSummaryParts } from "./transferSummary";
import { TransferSummaryParts } from "./TransferSummaryParts";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import "./TransferQueue.css";
import { clock } from "@/utils/clock";
import { useTransferHosts } from "./useTransferHosts";
import {
  groupFailureText,
  groupLeftoverText,
  groupStatusLabel,
  groupTransferRows,
  type TransferGroupRow,
  type TransferQueueRow,
} from "./transferGroups";
import { useTransferGroupControls } from "./useTransferGroupControls";
import { failureLeftoverText } from "./transferLeftover";
import { useDiscardPartialConfirm } from "./useDiscardPartialConfirm";

/**
 * Where a row sorts in the panel after the rows that need a look (#6599,
 * #8474): running work, then what waits to run, then what the user stopped,
 * then what is done. The list is capped in height, so the transfer still
 * moving, and its Pause and Cancel, sorts above every settled row.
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
 * The panel rows in display order (#9133): a folder copy sorts by its folder
 * row, as one transfer, see {@link sortTransferRows}.
 */
export function sortQueueRows(rows: readonly TransferQueueRow[]): TransferQueueRow[] {
  const byId = new Map(rows.map((row) => [row.entry.id, row]));
  return sortTransferRows(rows.map((row) => row.entry)).map((e) => byId.get(e.id)!);
}

/** The id of the element holding a folder row's file rows. */
function filesIdOf(row: TransferGroupRow): string {
  return `transfer-files-${row.group.id}`;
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
  const setMinimized = useAppStore((s) => s.setTransferQueueMinimized);

  const entries = useMemo(() => Object.values(transferQueue), [transferQueue]);
  // A folder copy is one row, its files collapsed beneath it (#9133).
  const rows = useMemo(() => sortQueueRows(groupTransferRows(entries)), [entries]);
  const units = useMemo(() => rows.map((row) => row.entry), [rows]);
  const groups = useMemo(() => rows.flatMap((row) => (row.kind === "group" ? [row] : [])), [rows]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const toggleGroup = useCallback(
    (groupId: string) =>
      setExpanded((open) => {
        const next = new Set(open);
        if (!next.delete(groupId)) next.add(groupId);
        return next;
      }),
    []
  );
  const siblingNames = useTransferSiblingNames(units);
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const hiddenBelow = useRowsBelow(list, undefined, rows);
  const summary = useMemo(() => panelSummaryParts(entries), [entries]);
  const throughput = useMemo(() => summarizeQueueThroughput(entries), [entries]);
  const { hostOf, sharedHost } = useTransferHosts(units);

  // The per-row control handlers are shared with the file-browser footer so both
  // surfaces drive one control language with honest
  // feedback (success only on a real state change, info on a no-op, error toast
  // on rejection). See {@link useTransferControls}.
  const { handlePause, handleResume, handleCancel, handleRetry } = useTransferControls();
  const groupControls = useTransferGroupControls(groups, requestRemoveAll);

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
        {rows.map((row) => {
          const fileRow = (entry: TransferEntry, names: readonly string[]) => (
            <TransferEntryRow
              entry={entry}
              siblingNames={names}
              host={hostOf(entry.sessionId)}
              hideHost={sharedHost !== null}
              onPause={handlePause}
              onResume={handleResume}
              onCancel={handleCancel}
              onRetry={handleRetry}
              onRemove={requestRemove}
            />
          );
          if (row.kind === "file") {
            return (
              <div key={row.entry.id} role="listitem" className="transfer-queue__item">
                {fileRow(row.entry, siblingNames)}
              </div>
            );
          }
          const open = expanded.has(row.group.id);
          const host = hostOf(row.entry.sessionId);
          return (
            <div
              key={row.entry.id}
              role="listitem"
              className="transfer-queue__item"
              data-testid="transfer-folder"
            >
              <TransferEntryRow
                entry={row.entry}
                siblingNames={siblingNames}
                host={host}
                hideHost={sharedHost !== null}
                onPause={groupControls.handlePause}
                onResume={groupControls.handleResume}
                onCancel={groupControls.handleCancel}
                onRetry={groupControls.handleRetry}
                onRemove={groupControls.handleRemove}
                folder={{
                  status: groupStatusLabel(row),
                  reason: groupFailureText(row, (e) => failureReasonText(e, hostOf(e.sessionId))),
                  leftover: groupLeftoverText(row, failureLeftoverText),
                  expanded: open,
                  onToggle: () => toggleGroup(row.group.id),
                  filesId: filesIdOf(row),
                }}
              />
              {open && (
                <div
                  id={filesIdOf(row)}
                  role="list"
                  aria-label={`Files of ${row.group.name}`}
                  className="transfer-queue__files"
                  data-testid="transfer-folder-files"
                >
                  {sortTransferRows(row.members).map((member) => (
                    <div
                      key={member.id}
                      role="listitem"
                      className="transfer-queue__item transfer-queue__item--file"
                    >
                      {fileRow(member, siblingNames)}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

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
        <Tooltip content="Remove every transfer that is no longer running from the list" side="top">
          <Button
            variant="secondary"
            size="sm"
            disabled={!hasFinished}
            data-testid="transfer-clear-finished"
            onClick={requestClearFinished}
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
      {dialog}
    </section>
  );
}
