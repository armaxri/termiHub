import { ExportIcon } from "@/components/ui/transferIcons";
import type { ReactNode } from "react";
import { Button, EmptyState } from "@/components/ui";
import type { HttpCheckResult } from "@/types/network";
import { resolveUiLocale } from "@/utils/locale";
import { LatencyChart } from "./LatencyChart";
import { ResultStateBadge } from "./ResultStateBadge";
import { t, tf } from "@/i18n/catalog";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** How many of the newest checks the "Recent Checks" table lists. */
const TABLE_ROWS = 20;

interface HttpMonitorChecksProps {
  /** The displayed monitor's checks, oldest first (stored + live). */
  history: HttpCheckResult[];
  /** The monitor's real check interval, for the chart's x axis. */
  intervalMs?: number;
  /** Export the monitor's full stored history as CSV. */
  onExport: () => Promise<void>;
  /** The displayed monitor's name (or URL), heading its checks (#6341). */
  title: string;
  /**
   * The page title names the monitor already (#9971): the heading says only
   * "Checks", its name kept for screen readers.
   */
  pageNamesIt?: boolean;
  /** The displayed monitor's state, beside its name (#9093). */
  state?: ReactNode;
  /** What can be done with the displayed monitor, on its header (#7955). */
  actions?: ReactNode;
  /** Why it does not check, or why its last check failed, under its header. */
  reason?: ReactNode;
}

/**
 * The HTTP monitor panel's check view of one saved monitor: "Checks", with its
 * name when the page title does not name it (#9971), and its state (#9093) with what can be done with it (#7955), the response-time chart, summary stats and the most recent
 * checks. The checks come from the persisted history (#3462) plus live ones,
 * so they survive a stop/resume and an app restart. Before any check has a
 * response time the chart area says so instead of drawing an empty axis (#6341).
 */
export function HttpMonitorChecks({
  history,
  intervalMs,
  onExport,
  title,
  pageNamesIt = false,
  state,
  actions,
  reason,
}: HttpMonitorChecksProps) {
  const latencyPoints = history.map((r) => r.latencyMs ?? null);
  // A check that answered with the wrong status (a 503) still has a response
  // time, so the chart marks it failed rather than drawing it like a good one (#8437).
  const failedPoints = history.map((r) => !r.ok);
  const withLatency = history.filter((r) => r.latencyMs != null);

  return (
    <>
      <div className="ui-section-label network-panel__section-title network-panel__section-title--with-action">
        <span className="network-panel__open-title">
          <span data-testid="http-monitor-displayed-title">
            {pageNamesIt ? (
              <>
                <span data-testid="http-monitor-checks-heading">{t("monitor.checks.heading")}</span>
                <span className="ui-visually-hidden">
                  {tf("monitor.checks.headingName", { name: title })}
                </span>
              </>
            ) : (
              <span data-testid="http-monitor-checks-heading">
                {tf("monitor.checks.title", { name: title })}
              </span>
            )}
          </span>
          {state}
        </span>
        {actions}
      </div>
      {reason}
      <div className="network-panel__chart-section" data-testid="http-monitor-chart">
        {withLatency.length > 0 ? (
          <LatencyChart
            points={latencyPoints}
            failed={failedPoints}
            intervalMs={intervalMs}
            valueLabel="Response time"
            dropLabel="No response"
            failedLabel="Failed check"
          />
        ) : (
          <>
            <span className="network-panel__chart-title">Response time</span>
            <EmptyState
              variant="panel"
              title={history.length === 0 ? "No checks yet" : "No successful checks yet"}
              description="The response time shows here once a check gets an answer."
              data-testid="http-monitor-chart-empty"
            />
          </>
        )}
      </div>
      {history.length > 0 && <HttpMonitorCheckList history={history} onExport={onExport} />}
    </>
  );
}

/**
 * A check's Result words: `OK`, or why it failed (`Failed: 503`, or the
 * transport's reason when there was no response at all).
 */
function checkResultLabel(r: HttpCheckResult): string {
  if (r.ok) return "OK";
  if (r.error) return r.error;
  return r.statusCode != null ? `Failed: ${r.statusCode}` : "Failed";
}

/** The failed share as a percentage with at most one decimal ("50%", "33.3%"). */
function failedPercent(failed: number, total: number): string {
  return `${Number(((failed / total) * 100).toFixed(1))}%`;
}

/** The check counts in words: "6 checks · 3 succeeded · 3 failed (50%)" (#10074). */
function httpCheckCounts(total: number, succeeded: number, failed: number): string {
  const checks = total === 1 ? "1 check" : `${total} checks`;
  return `${checks} · ${succeeded} succeeded · ${failed} failed (${failedPercent(failed, total)})`;
}

interface HttpMonitorCheckListProps {
  history: HttpCheckResult[];
  onExport: () => Promise<void>;
}

/** The summary counts and the newest checks, with Export. */
function HttpMonitorCheckList({ history, onExport }: HttpMonitorCheckListProps) {
  const successCount = history.filter((r) => r.ok).length;
  const failedCount = history.length - successCount;
  return (
    <>
      <div className="network-panel__stats" data-testid="http-monitor-stats">
        <span>
          {/* HTTP words, not ping's "Loss" (#8340), said as words, not key=value
              (#10074). The average response is on the chart's header. */}
          {httpCheckCounts(history.length, successCount, failedCount)}
        </span>
        {/* Counts only: the last check is the first row of Recent checks, and
            a failure's reason is said under the monitor's header (#6327, #7955). */}
      </div>

      <div className="ui-section-label network-panel__section-title network-panel__section-title--with-action">
        <span>Recent checks</span>
        <Button
          variant="secondary"
          size="sm"
          icon={<ExportIcon size={ICON_SIZE.sm} />}
          onClick={onExport}
          data-testid="http-monitor-export"
        >
          Export
        </Button>
      </div>
      <div className="network-panel__table-wrapper" data-testid="http-monitor-history">
        <table className="network-panel__table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Status</th>
              <th>Response</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {[...history]
              .reverse()
              .slice(0, TABLE_ROWS)
              .map((r, i) => (
                <tr key={r.timestampMs} data-testid={`http-monitor-entry-${i}`}>
                  <td>{new Date(r.timestampMs).toLocaleTimeString(resolveUiLocale())}</td>
                  <td>{r.statusCode ?? "—"}</td>
                  <td>{r.latencyMs != null ? `${r.latencyMs}ms` : "—"}</td>
                  <td>
                    {/* The shared state cell of the network tables (#8339, #8437). */}
                    <ResultStateBadge state={r.ok ? "ok" : "failed"} label={checkResultLabel(r)} />
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
