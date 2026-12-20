import React from "react";
import "./ui.css";

/**
 * The fill colour of a bar: `accent` for plain progress and a normal reading,
 * `success` for finished work, `warning` and `critical` for a high reading or
 * a paused or failed job, `neutral` for work the user stopped (a cancelled
 * transfer is a choice, not a fault, #8316). Every tone reaches 3:1 on the track in every built-in
 * theme (`themes/barTrackContrast.test.ts`).
 */
export type ProgressTone = "accent" | "success" | "warning" | "critical" | "neutral";

/**
 * The class that gives an element a tone's fill colour (as `--ui-progress-fill`).
 * A legend swatch uses it to show exactly the colour of the bars it explains.
 */
export function progressToneClass(tone: ProgressTone): string {
  return `ui-progress--${tone}`;
}

/**
 * Props for the shared {@link Progress} primitive — the one token-driven bar
 * of the app (#8079).
 */
export interface ProgressProps {
  /** Current value (ignored when {@link indeterminate} or `max <= 0`). */
  value?: number;
  /** Maximum value. Defaults to `100`; `max <= 0` renders indeterminate. */
  max?: number;
  /** Force the indeterminate (unknown-total) animation. Ignored for a meter. */
  indeterminate?: boolean;
  /**
   * `progress` (default): work moving towards done, ARIA `progressbar`.
   * `meter`: a reading within a known range (CPU, disk), ARIA `meter`; never
   * indeterminate.
   */
  kind?: "progress" | "meter";
  /** The fill colour; defaults to `accent`. */
  tone?: ProgressTone;
  /** `horizontal` (default) fills by width; `vertical` fills by height from the bottom. */
  orientation?: "horizontal" | "vertical";
  /** Accessible label describing what is progressing or measured. */
  label?: string;
  /** Hover text for the bar. */
  title?: string;
  /** Extra class for layout (size) tweaks at the call site; never colours. */
  className?: string;
  /** Test id on the bar element (the one carrying the role). */
  "data-testid"?: string;
}

/**
 * The single shared bar primitive. Renders a determinate fill (`value / max`)
 * or, when {@link ProgressProps.indeterminate} is set (or `max <= 0`), an
 * animated indeterminate sweep. The track has a `--border-input` boundary, so
 * a low value still reads as a part of a visible whole (#8079). All colours,
 * radii and motion come from design tokens; the sweep is disabled under
 * `prefers-reduced-motion`.
 *
 * Uses the ARIA `progressbar` or `meter` role directly (a few-line accessible
 * div beats pulling in a dependency for a bar this simple); omitting
 * `aria-valuenow` in indeterminate mode is the correct signal for "unknown
 * progress".
 */
export function Progress({
  value = 0,
  max = 100,
  indeterminate = false,
  kind = "progress",
  tone = "accent",
  orientation = "horizontal",
  label,
  title,
  className,
  "data-testid": testId,
}: ProgressProps): React.ReactElement {
  const isMeter = kind === "meter";
  const isIndeterminate = !isMeter && (indeterminate || max <= 0);
  const isVertical = orientation === "vertical";
  const clamped = Math.min(Math.max(value, 0), Math.max(max, 0));
  const pct = isIndeterminate || max <= 0 ? 0 : (clamped / max) * 100;

  const classes = [
    "ui-progress",
    progressToneClass(tone),
    isVertical ? "ui-progress--vertical" : "",
    isIndeterminate ? "ui-progress--indeterminate" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={classes}
      role={isMeter ? "meter" : "progressbar"}
      aria-label={label}
      aria-orientation={isVertical ? "vertical" : undefined}
      aria-valuemin={isIndeterminate ? undefined : 0}
      aria-valuemax={isIndeterminate ? undefined : max}
      aria-valuenow={isIndeterminate ? undefined : Math.round(clamped)}
      title={title}
      data-testid={testId}
    >
      <div
        className={
          isIndeterminate ? "ui-progress__fill motion-essential-spinner" : "ui-progress__fill"
        }
        style={
          isIndeterminate ? undefined : isVertical ? { height: `${pct}%` } : { width: `${pct}%` }
        }
      />
    </div>
  );
}
