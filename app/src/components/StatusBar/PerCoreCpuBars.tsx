import { Progress } from "@/components/ui/Progress";
import { severityTone, useSeverityThresholds } from "./monitoringSeverity";
import { StatusBarTip } from "./StatusBarTip";

interface PerCoreCpuBarsProps {
  /**
   * Per-logical-core CPU usage percentage (0–100), one entry per core in core
   * order. When empty the component renders nothing — a non-Linux SSH remote or
   * an older agent supplies no per-core data (#3178).
   */
  values: number[];
  /** The numbers are frozen (#8334): dimmed, neutral bars instead of severity tones. */
  frozen?: boolean;
}

/**
 * Compact per-core CPU mini-bars for the monitoring dropdown (#3178).
 *
 * Renders one vertical bar per core, its height encoding that core's usage and
 * its colour the severity band, so a many-core host shows its load distribution
 * at a glance without enlarging the dropdown. Renders `null` when no per-core
 * data is available, leaving hosts without it unaffected.
 */
export function PerCoreCpuBars({ values, frozen = false }: PerCoreCpuBarsProps) {
  const thresholds = useSeverityThresholds();
  if (values.length === 0) return null;
  return (
    <div
      className={`monitoring-menu__cores${frozen ? " monitoring-menu__cores--frozen" : ""}`}
      data-testid="monitoring-per-core"
      data-frozen={frozen ? "true" : undefined}
    >
      <div className="monitoring-menu__spark-header">
        <span className="monitoring-menu__label">Cores</span>
        <span className="monitoring-menu__value">{values.length}</span>
      </div>
      <div className="monitoring-menu__cores-grid">
        {values.map((pct, i) => (
          <StatusBarTip content={`Core ${i}: ${pct.toFixed(0)}%`}>
            <div key={i} className="monitoring-menu__core" data-testid={`monitoring-core-${i}`}>
              <Progress
                kind="meter"
                orientation="vertical"
                className="monitoring-menu__core-bar"
                value={pct}
                tone={frozen ? "neutral" : severityTone(pct, thresholds)}
                label={`Core ${i} usage`}
              />
            </div>
          </StatusBarTip>
        ))}
      </div>
    </div>
  );
}
