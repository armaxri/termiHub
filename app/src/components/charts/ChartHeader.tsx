import type { ReactNode } from "react";
import "./charts.css";

/** Props for {@link ChartHeader}. */
export interface ChartHeaderProps {
  /** What the chart shows, on the left ("CPU", "Latency graph"). */
  label: ReactNode;
  /** The latest, peak and average, on the right (see `formatSeriesStats`). */
  stats: string;
  /** Extra classes for the stats, e.g. a severity tone. */
  statsClassName?: string;
  /** `data-testid` of the label. */
  labelTestId?: string;
  /** `data-testid` of the stats. */
  statsTestId?: string;
}

/**
 * The line over a metric chart (#10074): what it shows on the left, its
 * latest · peak · avg on the right, in the UI font. Monitoring ▸ View history
 * and the Ping / HTTP monitor charts share it, so they read the same way.
 */
export function ChartHeader({
  label,
  stats,
  statsClassName,
  labelTestId,
  statsTestId,
}: ChartHeaderProps) {
  return (
    <div className="chart-header">
      <span className="chart-header__label" data-testid={labelTestId}>
        {label}
      </span>
      <span
        className={statsClassName ? `chart-header__stats ${statsClassName}` : "chart-header__stats"}
        data-testid={statsTestId}
      >
        {stats}
      </span>
    </div>
  );
}
