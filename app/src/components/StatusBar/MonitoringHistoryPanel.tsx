import { useEffect, useMemo, useState } from "react";
import { LineChart } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { EmptyState } from "@/components/ui/EmptyState";
import type { MonitorHistories } from "@/store/useMonitorHistory";
import { DEFAULT_MONITORING_INTERVAL_MS, type MonitorStatusReason } from "@/types/monitoring";
import { progressToneClass } from "@/components/ui/Progress";
import { clock } from "@/utils/clock";
import { MetricHistoryChart } from "./MetricHistoryChart";
import {
  isFrozenMenuState,
  MonitoringStateSummary,
  type MonitorMenuState,
} from "./MonitoringMenuState";
import { UsageThresholds } from "./MonitoringMetricRows";
import { DEFAULT_SEVERITY_THRESHOLDS, type SeverityThresholds } from "./monitoringSeverity";
import {
  blockSeverity,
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
  /** The monitor's state, as the host menu resolves it (#9341); live by default. */
  state?: MonitorMenuState;
  /** Why the monitor left live, for the state line (#9341). */
  reason?: MonitorStatusReason | null;
  /** The shared severity scale for the guides, the tints and the legend (#9341). */
  thresholds?: SeverityThresholds;
  /** When the newest reading arrived (epoch ms), to age a frozen chart (#9341). */
  lastSampleAt?: number | null;
}

/** How often a frozen chart's "2 min ago" labels are refreshed while open. */
const AGE_TICK_MS = 1000;

/**
 * How long ago a frozen monitor's newest reading arrived, re-read every second
 * while the panel is open (#9341); `null` while live, so the charts end at "now".
 */
function useSinceLastMs(
  open: boolean,
  frozen: boolean,
  lastSampleAt: number | null
): number | null {
  const [now, setNow] = useState(() => clock.now());
  const ticking = open && frozen;
  useEffect(() => {
    if (!ticking) return;
    setNow(clock.now());
    const handle = clock.setInterval(() => setNow(clock.now()), AGE_TICK_MS);
    return () => clock.clearInterval(handle);
  }, [ticking, lastSampleAt]);
  if (!frozen) return null;
  return lastSampleAt == null ? 0 : Math.max(0, now - lastSampleAt);
}

/** The header value's class: tinted with the bars' severity tone while live (#9341). */
function valueClass(block: MetricBlock, frozen: boolean, thresholds: SeverityThresholds): string {
  const base = "monitoring-history__value";
  if (frozen) return `${base} monitoring-history__value--frozen`;
  const band = blockSeverity(block, thresholds);
  // The band names the bars' tone: the same class, the same colour (#9205).
  return band === "normal"
    ? base
    : `${base} monitoring-history__value--toned ${progressToneClass(band)}`;
}

/**
 * Chart height (px) for a panel metric — taller than the dropdown sparkline,
 * so the zones above the thresholds have room to read (#9937).
 */
const PANEL_CHART_HEIGHT = 80;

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
 *
 * Percentage charts carry faint warn and critical zones at the user's
 * thresholds, their line turns amber or red inside them (#9937), the header's
 * latest value takes the bars' severity tone, and the
 * menu's "Amber from … · Red from …" legend sits under the span (#9341). A
 * frozen monitor (paused, stale, reconnecting, offline) leads with the menu's
 * own state line, draws every chart in the neutral tone, and ends its axis at
 * the last reading's age instead of "now".
 */
export function MonitoringHistoryPanel({
  open,
  onOpenChange,
  host,
  histories,
  diskMount = null,
  intervalMs = DEFAULT_MONITORING_INTERVAL_MS,
  state = "live",
  reason = null,
  thresholds = DEFAULT_SEVERITY_THRESHOLDS,
  lastSampleAt = null,
}: MonitoringHistoryPanelProps) {
  const frozen = isFrozenMenuState(state);
  const sinceLastMs = useSinceLastMs(open, frozen, lastSampleAt);
  const blocks = useMemo(() => buildMetricBlocks(histories, diskMount), [histories, diskMount]);
  const anyData = blocks.some((b) => b.hasData);
  const withData = blocks.filter((b) => b.hasData);
  const singles = withData.filter(isSingleReading);
  const span = formatHistorySpan(windowLength(blocks), intervalMs, sinceLastMs);
  const showLegend = !frozen && withData.some((b) => b.unit === "percent");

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
        <div
          className={`monitoring-history${frozen ? " monitoring-history--frozen" : ""}`}
          data-frozen={frozen ? "true" : undefined}
        >
          {state !== "live" && (
            <MonitoringStateSummary
              state={state}
              reason={reason}
              testId="monitoring-history-state"
            />
          )}
          <div className="monitoring-history__span" data-testid="monitoring-history-span">
            {span}
          </div>
          {showLegend && <UsageThresholds thresholds={thresholds} />}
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
                <span
                  className={valueClass(block, frozen, thresholds)}
                  data-testid={`monitoring-history-${block.key}-value`}
                >
                  {formatBlockStats(block)}
                </span>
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
                  thresholds={thresholds}
                  frozen={frozen}
                  sinceLastMs={sinceLastMs}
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
