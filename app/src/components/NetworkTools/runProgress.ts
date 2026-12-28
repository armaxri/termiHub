/**
 * How far a long network run is (#9210): the one count, time-left estimate and
 * footer wording that the ping sweep, port check and traceroute share.
 */

import { useCallback, useRef, useState } from "react";
import { clock } from "@/utils/clock";
import { formatElapsed } from "@/utils/formatters";
import { resolveUiLocale } from "@/utils/locale";

/** A run's progress: `done` of `total` steps, and the estimated time left. */
export interface RunProgress {
  /** Steps finished so far. */
  done: number;
  /** Steps in all; `null` while unknown (an older agent sends no total). */
  total: number | null;
  /** Estimated seconds left; `null` until enough of the run is done to tell. */
  secondsLeft: number | null;
}

/** Share of the run that must be done before a time-left estimate is shown. */
export const ESTIMATE_AFTER_FRACTION = 0.05;

const NO_PROGRESS: RunProgress = { done: 0, total: null, secondsLeft: null };

/**
 * Seconds left at the rate observed so far, or `null` when it can't be told
 * yet: no total, under {@link ESTIMATE_AFTER_FRACTION} done (an early guess is
 * wild), or already finished.
 */
export function estimateSecondsLeft(
  done: number,
  total: number | null,
  elapsedMs: number
): number | null {
  if (total == null || total <= 0 || done <= 0 || done >= total || elapsedMs <= 0) return null;
  if (done / total < ESTIMATE_AFTER_FRACTION) return null;
  const msPerStep = elapsedMs / done;
  return Math.max(1, Math.ceil(((total - done) * msPerStep) / 1000));
}

/** The controls {@link useRunProgress} hands a panel. */
export interface RunProgressControls {
  progress: RunProgress;
  /** Start counting a new run; `total` when it is already known. */
  reset: (total?: number | null) => void;
  /**
   * Record progress: `done` (`null` keeps the count; it never goes backwards)
   * and, when known, the `total`.
   */
  report: (done: number | null, total?: number | null) => void;
}

/** Count a run's progress and estimate its time left from the observed rate. */
export function useRunProgress(): RunProgressControls {
  const startedAt = useRef(0);
  const [progress, setProgress] = useState<RunProgress>(NO_PROGRESS);

  const reset = useCallback((total: number | null = null) => {
    startedAt.current = clock.now();
    setProgress({ done: 0, total, secondsLeft: null });
  }, []);

  const report = useCallback((done: number | null, total?: number | null) => {
    const elapsedMs = clock.now() - startedAt.current;
    setProgress((prev) => {
      const nextDone = done == null ? prev.done : Math.max(prev.done, done);
      const nextTotal = total ?? prev.total;
      return {
        done: nextDone,
        total: nextTotal,
        secondsLeft: estimateSecondsLeft(nextDone, nextTotal, elapsedMs),
      };
    });
  }, []);

  return { progress, reset, report };
}

/** Options for {@link runProgressText}. */
export interface RunProgressTextOptions {
  /** Say "of up to" — for a limit the run may stop short of (traceroute hops). */
  upTo?: boolean;
  /** Further facts after the count, e.g. `"3 up"`. */
  extras?: string[];
}

/**
 * The running footer: `"Swept 37 of 254 · 3 up · ~40s left"`. The total, the
 * extras and the time left each appear only when known.
 */
export function runProgressText(
  label: string,
  progress: RunProgress,
  { upTo = false, extras = [] }: RunProgressTextOptions = {}
): string {
  const locale = resolveUiLocale();
  const count =
    progress.total == null
      ? progress.done.toLocaleString(locale)
      : `${progress.done.toLocaleString(locale)} of ${upTo ? "up to " : ""}${progress.total.toLocaleString(locale)}`;
  const parts = [`${label} ${count}`, ...extras];
  if (progress.secondsLeft != null) parts.push(`~${formatElapsed(progress.secondsLeft)} left`);
  return parts.join(" · ");
}

/**
 * The one line every network tool ends a stopped run with (#9810): `"Ping
 * stopped after 3 replies"`, or `"Lookup stopped"` when there is nothing to
 * count. Neutral wording: the user stopped it, nothing failed.
 */
export function stoppedText(
  what: string,
  done?: number,
  unit?: string,
  units = unit ? `${unit}s` : ""
): string {
  if (done == null || !unit) return `${what} stopped`;
  const count = done.toLocaleString(resolveUiLocale());
  return `${what} stopped after ${count} ${done === 1 ? unit : units}`;
}
