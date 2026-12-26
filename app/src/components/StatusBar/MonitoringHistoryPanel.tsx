import { useMemo } from "react";
import { LineChart } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { EmptyState } from "@/components/ui/EmptyState";
import type { MonitorHistories } from "@/store/useMonitorHistory";
import { DEFAULT_MONITORING_INTERVAL_MS } from "@/types/monitoring";
import { MetricHistoryChart } from "./MetricHistoryChart";
import {
  buildMetricBlocks,
  formatBlockStats,
  formatHistorySpan,
  hasTrend,
  windowLength,
  type MetricBlock,
} from "./monitoringHistoryModel";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./StatusBar.css";

/** Props for {@link MonitoringHistoryPanel}. */
export interface MonitoringHistoryPanelProps {
  /** Whether the panel is open (controlled). */
  open: boolean;
  /** Called with the next open state (Radix fires `false` on ESC / close / scrim click). */
  onOpenChange: (open: boolean) => void;
  /** Host label shown in the panel title, or `null` when unknown. */
  host: string | null;
  /** Rolling per-metric history for the active monitor. */
  histories: MonitorHistories;
  /** The filesystem the Disk chart measures (#9209); unknown reads as `/`. */
  diskMount?: string | null;
  /** The refresh interval the samples are taken at, in ms (#9207). */
  intervalMs?: number;
}

/** Chart height (px) for a panel metric — taller than the dropdown sparkline. */
const PANEL_CHART_HEIGHT = 64;

/** Whether a block has its one reading so far: a dot, no line yet (#8343). */
function isSingleReading(block: MetricBlock): boolean {
  return block.hasData && !hasTrend(block.values);
}

/**
 * The note for metrics with one reading, said once above the list (#8441).
 * When every metric is in that state it speaks for all of them; otherwise it
 * points at the dots.
 */
export function singleReadingNote(allSingle: boolean): string {
  return allSingle
    ? "One reading so far. The charts start with the next one."
    : "A dot is one reading so far. Its chart starts with the next one.";
}

/**
 * A dedicated monitoring history panel. Renders small time-series
 * charts for the active host's key metrics — CPU, memory, swap (when present),
 * and network throughput (down/up) — over the client-side rolling window
 * reconstructed by {@link import("@/store/useMonitorHistory").useMonitorHistory}.
 *
 * Composed from the shared {@link Modal} and {@link MetricHistoryChart} (the shared
 * {@link import("./MetricSparkline").MetricSparkline} with a scale, axis and read-out).
 * Each metric renders its chart only once it has two real samples; a metric with
 * one reading marks it as a dot (#8343), and one note above the list says the
 * line starts with the next (#8441) rather than once per metric; and a
 * just-connected (or fully idle) monitor shows a loading empty-state instead of
 * broken charts. The window's span ("Last 3 min · every 2 s") follows the
 * refresh rate, each header gives latest, peak and average, and each chart
 * states its scale and reads out a point on hover or with the arrow keys (#9207).
 */
export function MonitoringHistoryPanel({
  open,
  onOpenChange,
  host,
  histories,
  diskMount = null,
  intervalMs = DEFAULT_MONITORING_INTERVAL_MS,
}: MonitoringHistoryPanelProps) {
  const blocks = useMemo(() => buildMetricBlocks(histories, diskMount), [histories, diskMount]);
  const anyData = blocks.some((b) => b.hasData);
  const withData = blocks.filter((b) => b.hasData);
  const singles = withData.filter(isSingleReading);
  const span = formatHistorySpan(windowLength(blocks), intervalMs);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={host ? `Monitoring history — ${host}` : "Monitoring history"}
      description={`Time-series charts of the active host's system metrics. ${span}.`}
      size="lg"
      data-testid="monitoring-history-panel"
    >
      {!anyData ? (
        <EmptyState
          loading
          title="Collecting metrics…"
          description="History appears once the monitor has reported a few samples."
          data-testid="monitoring-history-empty"
        />
      ) : (
        <div className="monitoring-history">
          <div className="monitoring-history__span" data-testid="monitoring-history-span">
            {span}
          </div>
          {singles.length > 0 && (
            <div
              className="monitoring-history__note"
              role="status"
              data-testid="monitoring-history-single-note"
            >
              <span className="monitoring-history__dot" aria-hidden="true" />
              {singleReadingNote(singles.length === withData.length)}
            </div>
          )}
          {blocks.map((block) => (
            <div
              key={block.key}
              className="monitoring-history__block"
              data-testid={`monitoring-history-${block.key}`}
            >
              <div className="monitoring-history__header">
                <span className="monitoring-history__label">{block.label}</span>
                <span className="monitoring-history__value">{formatBlockStats(block)}</span>
              </div>
              {isSingleReading(block) ? (
                // The note above says what the dot means; the row keeps the dot.
                <div
                  className="monitoring-history__pending"
                  role="img"
                  aria-label={`${block.label}: one reading so far`}
                  data-testid={`monitoring-history-${block.key}-single`}
                >
                  <span className="monitoring-history__dot" aria-hidden="true" />
                </div>
              ) : block.hasData ? (
                <MetricHistoryChart
                  block={block}
                  intervalMs={intervalMs}
                  height={PANEL_CHART_HEIGHT}
                />
              ) : (
                <div className="monitoring-history__pending" role="status">
                  <LineChart size={ICON_SIZE.sm} aria-hidden="true" />
                  Waiting for data…
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
