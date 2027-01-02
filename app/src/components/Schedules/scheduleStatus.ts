/**
 * What a schedule's row and the History say about it (#6024): its state, its
 * next run, and how the last run ended and why. All **pure**.
 */
import type { StatusTone } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import type { ScheduleRunResult, ScheduleView } from "@/types/schedule";
import { formatDayTime } from "@/utils/formatters";

/**
 * A schedule's state, named first on its row. One that cannot run (`blocked`)
 * names no next run: nothing would happen then.
 */
export function scheduleState(
  s: ScheduleView,
  paused: boolean,
  blocked: boolean,
  now?: Date
): string {
  if (!s.enabled) return t(s.confirmedAt ? "schedule.state.off" : "schedule.state.neverOn");
  if (s.running) return t("schedule.state.running");
  if (paused) return t("schedule.state.paused");
  if (blocked) return t("schedule.state.on");
  return s.nextRunAt
    ? tf("schedule.state.next", { when: formatDayTime(s.nextRunAt, now) })
    : t("schedule.state.none");
}

/** How an attempt ended, finer than its stored outcome. */
export type AttemptKind = "completed" | "partly" | "failed" | "canceled" | "skipped" | "missed";

/** What an attempt says: how it ended, why, and when it ran or was due. */
export interface AttemptSummary {
  kind: AttemptKind;
  /** The reason in full, or `null` when there is nothing to explain. */
  reason: string | null;
  /** ISO time it ran, was skipped, or was due. */
  when: string;
}

/** Before #6024 a missed run's message held its due time, in local time. */
const OLD_MISSED = /^Missed the run due at (\d{4}-\d\d-\d\d) (\d\d:\d\d) \((.+)\)$/;
/** A run that left some targets out says so in parentheses after the count. */
const PARTLY = /^Ran on \d+ terminals? \((.+)\)$/;
/** Before #6024 a failure's count came before its reason. */
const OLD_FAILED = /^Ran on \d+ terminals?: (.+)$/;

/** Read what a recorded attempt says, also one an older version wrote. */
export function summarizeAttempt(result: ScheduleRunResult): AttemptSummary {
  const message = result.message?.trim() || null;
  const when = result.startedAt ?? result.at;
  switch (result.outcome) {
    case "completed": {
      const left = message ? PARTLY.exec(message)?.[1] : undefined;
      return left
        ? { kind: "partly", reason: left, when }
        : { kind: "completed", reason: null, when };
    }
    case "failed":
      return { kind: "failed", reason: message?.replace(OLD_FAILED, "$1") ?? null, when };
    case "cancelled":
      return { kind: "canceled", reason: null, when };
    case "skipped": {
      if (result.missedDueAt) return { kind: "missed", reason: message, when: result.missedDueAt };
      const old = message ? OLD_MISSED.exec(message) : null;
      if (old) {
        const due = new Date(`${old[1]}T${old[2]}`);
        return { kind: "missed", reason: old[3], when: due.toISOString() };
      }
      return { kind: "skipped", reason: message?.replace(/^Skipped: /, "") ?? null, when };
    }
  }
}

/** "Last run failed: … (yesterday 02:00)". */
export function lastRunText(summary: AttemptSummary, now?: Date): string {
  return tf(`schedule.last.${summary.kind}`, {
    when: formatDayTime(summary.when, now),
    reason: summary.reason ?? t("schedule.last.unknownReason"),
  });
}

/** The outcome in a word or two, e.g. "Missed". */
export function attemptLabel(kind: AttemptKind): string {
  return t(`schedule.outcome.${kind}`);
}

/** The {@link StatusTone} of how an attempt ended. */
export function attemptTone(kind: AttemptKind): StatusTone {
  switch (kind) {
    case "completed":
      return "success";
    case "failed":
      return "error";
    case "partly":
    case "canceled":
    case "skipped":
    case "missed":
      return "warning";
  }
}

/**
 * Whether the last run of a schedule that is on is something the user should
 * know: it failed, or did not (fully) happen.
 */
export function lastRunAttention(s: ScheduleView): "error" | "warning" | null {
  if (!s.enabled || !s.lastResult) return null;
  const { kind } = summarizeAttempt(s.lastResult);
  if (kind === "failed") return "error";
  return kind === "skipped" || kind === "missed" || kind === "partly" ? "warning" : null;
}

/** "1 failed, 1 not run": both, or the one hides the other. `""` without any. */
export function concernText(failed: number, notRun: number): string {
  return [failed > 0 ? `${failed} failed` : "", notRun > 0 ? `${notRun} not run` : ""]
    .filter(Boolean)
    .join(", ");
}

/** The schedule that runs next, as the status bar names it (#8586). */
export interface NextScheduledRun {
  name: string;
  /** ISO time of the run. */
  at: string;
  /** Where it runs: the connections' names, or the group's. */
  targets: string;
}

/**
 * The schedule among `schedules` whose next run comes first, or `null` when
 * none has one. The caller passes only those that can run.
 */
export function earliestNextRun<T extends Pick<ScheduleView, "nextRunAt">>(
  schedules: readonly T[]
): T | null {
  let first: T | null = null;
  let firstAt = Number.POSITIVE_INFINITY;
  for (const s of schedules) {
    const at = s.nextRunAt ? Date.parse(s.nextRunAt) : Number.NaN;
    if (!Number.isNaN(at) && at < firstAt) {
      first = s;
      firstAt = at;
    }
  }
  return first;
}

/** A schedule that is on whose last run needs a look, as the status bar names it. */
export interface ScheduleConcern {
  /** The schedule's id, so the chip's menu can show its row (#10266). */
  id: string;
  name: string;
  kind: AttemptKind;
  /** ISO time it ran, or was due. */
  when: string;
  tone: "error" | "warning";
}

/**
 * The schedules behind the status bar's "1 failed, 1 not run" (#8586), the
 * failures first, from the same {@link lastRunAttention} that counts them.
 */
export function scheduleConcerns(on: readonly ScheduleView[]): ScheduleConcern[] {
  const concerns = on.flatMap((s): ScheduleConcern[] => {
    const tone = lastRunAttention(s);
    if (!tone || !s.lastResult) return [];
    const { kind, when } = summarizeAttempt(s.lastResult);
    return [{ id: s.id, name: s.name, kind, when, tone }];
  });
  return [
    ...concerns.filter((c) => c.tone === "error"),
    ...concerns.filter((c) => c.tone === "warning"),
  ];
}

/**
 * What the status-bar chip says beyond its count (#8586): what runs next, and
 * which schedules failed or did not run. "Next: “Nightly” tomorrow 02:00 on
 * Build Box." The time and the targets are written as the editor's footer
 * writes them ({@link formatDayTime}, the targets' label).
 */
export function scheduleChipDetails(
  next: NextScheduledRun | null,
  concerns: readonly ScheduleConcern[],
  now?: Date
): string[] {
  return [
    ...(next
      ? [
          tf("schedule.chip.next", {
            name: next.name,
            when: formatDayTime(next.at, now),
            targets: next.targets,
          }),
        ]
      : []),
    ...concerns.map((c) =>
      tf("schedule.chip.attempt", {
        outcome: attemptLabel(c.kind),
        name: c.name,
        when: formatDayTime(c.when, now),
      })
    ),
  ];
}
