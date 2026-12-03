import { ExportIcon } from "@/components/ui/transferIcons";
import { StopCircle } from "lucide-react";
import { Button, EmptyState } from "@/components/ui";
import type { HttpCheckResult } from "@/types/network";
import { resolveUiLocale } from "@/utils/locale";
import { LatencyChart } from "./LatencyChart";
import { tf } from "@/i18n/catalog";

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
  /** Stop the displayed monitor; offered only while it runs (#6341). */
  onStop?: () => Promise<void>;
}

/**
 * The HTTP monitor panel's check view of one saved monitor: its name with Stop
 * while it runs, the response-time chart, summary stats and the most recent
 * checks. The checks come from the persisted history (#3462) plus live ones,
 * so they survive a stop/resume and an app restart. Before any check has a
 * response time the chart area says so instead of drawing an empty axis (#6341).
 */
export function HttpMonitorChecks({
  history,
  intervalMs,
  onExport,
  title,
  onStop,
}: HttpMonitorChecksProps) {
  const latencyPoints = history.map((r) => r.latencyMs ?? null);
  const withLatency = history.filter((r) => r.latencyMs != null);

  return (
    <>
      <div className="ui-section-label network-panel__section-title network-panel__section-title--with-action">
        <span className="network-panel__displayed-title" data-testid="http-monitor-displayed-title">
          {tf("monitor.checks.title", { name: title })}
        </span>
        {onStop && (
          <Button
            variant="danger"
            size="sm"
            icon={<StopCircle size={ICON_SIZE.sm} />}
            pendingLabel="Stopping…"
            errorToast={false}
            onClick={onStop}
            data-testid="http-monitor-stop"
          >
            Stop
          </Button>
        )}
      </div>
      <div className="network-panel__chart-section" data-testid="http-monitor-chart">
        <span className="network-panel__chart-title">Response time</span>
        {withLatency.length > 0 ? (
          <LatencyChart points={latencyPoints} intervalMs={intervalMs} />
        ) : (
          <EmptyState
            variant="panel"
            title={history.length === 0 ? "No checks yet" : "No successful checks yet"}
            description="The response time shows here once a check gets an answer."
            data-testid="http-monitor-chart-empty"
          />
        )}
      </div>
      {history.length > 0 && <HttpMonitorCheckList history={history} onExport={onExport} />}
    </>
  );
}

interface HttpMonitorCheckListProps {
  history: HttpCheckResult[];
  onExport: () => Promise<void>;
}

/** The summary counts and the newest checks, with Export. */
function HttpMonitorCheckList({ history, onExport }: HttpMonitorCheckListProps) {
  const successCount = history.filter((r) => r.ok).length;
  const lossPercent = ((history.length - successCount) / history.length) * 100;
  const withLatency = history.filter((r) => r.latencyMs != null);
  const avgMs =
    withLatency.length > 0
      ? withLatency.reduce((a, r) => a + (r.latencyMs ?? 0), 0) / withLatency.length
      : null;
  return (
    <>
      <div className="network-panel__stats" data-testid="http-monitor-stats">
        <span>
          Checks: {history.length} · Success: {successCount} · Loss: {lossPercent.toFixed(1)}%
        </span>
        {avgMs != null && <span>Avg response: {avgMs.toFixed(0)}ms</span>}
        {/* Counts only: the last check is the first row of Recent checks, and
            a failure's reason is said by the monitor's entry below (#6327). */}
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
                <tr
                  key={r.timestampMs}
                  className={r.ok ? "" : "network-panel__row--error"}
                  data-testid={`http-monitor-entry-${i}`}
                >
                  <td>{new Date(r.timestampMs).toLocaleTimeString(resolveUiLocale())}</td>
                  <td>{r.statusCode ?? "—"}</td>
                  <td>{r.latencyMs != null ? `${r.latencyMs}ms` : "—"}</td>
                  <td>{r.ok ? "OK" : (r.error ?? "Failed")}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
