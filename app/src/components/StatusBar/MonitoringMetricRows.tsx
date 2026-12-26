import { formatRate } from "@/utils/formatters";
import { MetricSparkline } from "./MetricSparkline";
import { Progress, progressToneClass } from "@/components/ui/Progress";
import { severityTone, useSeverityThresholds, type SeverityThresholds } from "./monitoringSeverity";
import { alignBlockStarts, latestValue, type MetricBlock } from "./monitoringHistoryModel";

/** Inline sparkline geometry for a compact metric row (#5628). */
const ROW_SPARK_WIDTH = 72;
const ROW_SPARK_HEIGHT = 14;

/** Props for {@link MonitoringMetricRows}. */
export interface MonitoringMetricRowsProps {
  /** The metric blocks to show; blocks without a real sample are skipped. */
  blocks: MetricBlock[];
  /**
   * The numbers are frozen (stale, reconnecting, paused, offline; #8334): the
   * rows are dimmed, the bars drop their threshold tones and the rate
   * sparklines drop the live accent (#8441), so frozen values never read as live.
   */
  frozen?: boolean;
}

/** The last-known value of a block, formatted for its unit. */
function blockValueLabel(block: MetricBlock): string {
  const latest = latestValue(block.values);
  if (latest == null) return "—";
  return block.unit === "percent" ? `${latest.toFixed(0)}%` : formatRate(latest) || "0 B/s";
}

/**
 * A percentage as a usage bar filled to its latest value (#6183, states-3): it
 * reads from the first sample, where a row-sized sparkline drew the same flat
 * rule for every value. It takes the status-bar chips' tones (#9205).
 */
function UsageBar({
  block,
  frozen,
  thresholds,
}: {
  block: MetricBlock;
  frozen: boolean;
  thresholds: SeverityThresholds;
}) {
  const value = latestValue(block.values) ?? 0;
  return (
    <Progress
      kind="meter"
      className="monitoring-menu__usage"
      value={value}
      tone={frozen ? "neutral" : severityTone(value, thresholds)}
      label={`${block.label} usage`}
    />
  );
}

/**
 * One compact row per metric in the host menu (#5628): label, a usage bar for
 * a percentage or an inline mini-sparkline for a rate, and the latest value. Replaces the stacked full-width charts,
 * which made the menu ~700 px tall; the larger charts stay in View history. The
 * lines share one start so they read on one time axis (#5840).
 */
export function MonitoringMetricRows({ blocks, frozen = false }: MonitoringMetricRowsProps) {
  const thresholds = useSeverityThresholds();
  // One shared start column for every line (#5840): rate metrics prime a sample late.
  const shown = alignBlockStarts(blocks.filter((b) => b.hasData));
  if (shown.length === 0) return null;
  const hasBars = shown.some((b) => b.unit === "percent");
  return (
    <>
      <div
        className={`monitoring-menu__metrics${frozen ? " monitoring-menu__metrics--frozen" : ""}`}
        data-testid="monitoring-sparklines"
        data-frozen={frozen ? "true" : undefined}
      >
        {shown.map((block) => (
          <div
            key={block.key}
            className="monitoring-menu__metric"
            data-testid={`monitoring-metric-${block.key}`}
          >
            <span className="monitoring-menu__label">{block.label}</span>
            {block.unit === "percent" ? (
              <UsageBar block={block} frozen={frozen} thresholds={thresholds} />
            ) : (
              <MetricSparkline
                values={block.values}
                min={block.min}
                max={block.max}
                width={ROW_SPARK_WIDTH}
                height={ROW_SPARK_HEIGHT}
                ariaLabel={`${block.label} history`}
                frozen={frozen}
              />
            )}
            <span className="monitoring-menu__value">{blockValueLabel(block)}</span>
          </div>
        ))}
      </div>
      {hasBars && !frozen && <UsageThresholds thresholds={thresholds} />}
    </>
  );
}

/**
 * What the bars' colours mean (#6734): the review could not tell when a bar
 * turns amber or red. Stated once, under the bars, with the colours themselves.
 * It names the live scale (#9205), the one the status-bar chips use too.
 */
export function UsageThresholds({ thresholds }: { thresholds: SeverityThresholds }) {
  return (
    <div className="monitoring-menu__thresholds" data-testid="monitoring-thresholds">
      <span className="monitoring-menu__threshold">
        <span
          className={`monitoring-menu__swatch ${progressToneClass("warning")}`}
          aria-hidden="true"
        />
        Amber from {thresholds.warning}%
      </span>
      <span className="monitoring-menu__threshold">
        <span
          className={`monitoring-menu__swatch ${progressToneClass("critical")}`}
          aria-hidden="true"
        />
        Red from {thresholds.critical}%
      </span>
    </div>
  );
}
