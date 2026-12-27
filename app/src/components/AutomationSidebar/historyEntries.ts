/**
 * The one History (#5818, #6024): every recorded run, plus the scheduled times
 * at which nothing ran (missed, skipped, failed to start). A schedule keeps
 * those itself, so without them a night without a run would leave no trace here.
 * All **pure**.
 */
import type { StatusTone } from "@/components/ui";
import {
  attemptLabel,
  attemptTone,
  summarizeAttempt,
  type AttemptSummary,
} from "@/components/Schedules/scheduleStatus";
import { t, tf } from "@/i18n/catalog";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import type { ScheduleView } from "@/types/schedule";
import {
  automationRunRowOutcome,
  automationRunRowTone,
  automationRunTone,
  historyRowTime,
} from "./historyFormat";

/** What the schedule that started a run says about it. */
export interface RunSchedule {
  name: string;
  /** Targets the run left out, or `null`. */
  leftOut: string | null;
}

/** A scheduled time at which nothing ran. */
export interface ScheduleGap {
  /** Stable key. */
  id: string;
  automationId: string;
  automationName: string;
  scheduleId: string;
  scheduleName: string;
  /** ISO time it was recorded: its place in the list. */
  at: string;
  summary: AttemptSummary;
}

/** One entry of the History. */
export type HistoryEntry =
  | {
      kind: "run";
      run: AutomationRun;
      schedule?: RunSchedule;
      /** How deep it sits under the run that started it, when that one is shown (#6342). */
      depth?: number;
    }
  | { kind: "gap"; gap: ScheduleGap };

/** The schedule of each run a schedule started, by run id. */
export function schedulesOfRuns(schedules: readonly ScheduleView[]): Map<string, RunSchedule> {
  const out = new Map<string, RunSchedule>();
  for (const schedule of schedules) {
    for (const attempt of schedule.history ?? []) {
      const summary = summarizeAttempt(attempt);
      const leftOut = summary.kind === "partly" ? summary.reason : null;
      for (const id of attempt.runIds ?? []) out.set(id, { name: schedule.name, leftOut });
    }
  }
  return out;
}

function time(iso: string): number {
  return Date.parse(iso) || 0;
}

/**
 * The scheduled times at which nothing ran, newest first. An attempt that left
 * run records is not one: its runs are in the list already.
 */
export function scheduleGaps(
  schedules: readonly ScheduleView[],
  names: ReadonlyMap<string, string>
): ScheduleGap[] {
  const gaps = schedules.flatMap((schedule) =>
    (schedule.history ?? [])
      .filter((a) => (a.runIds ?? []).length === 0 && a.outcome !== "completed")
      .map((attempt, index) => {
        const { automationId } = schedule.action;
        return {
          id: `${schedule.id}:${attempt.at}:${index}`,
          automationId,
          automationName: names.get(automationId) ?? t("schedule.action.deleted"),
          scheduleId: schedule.id,
          scheduleName: schedule.name,
          at: attempt.at,
          summary: summarizeAttempt(attempt),
        };
      })
  );
  return gaps.sort((a, b) => time(b.at) - time(a.at));
}

/** Runs (in the order given, newest first) and gaps in one newest-first list. */
export function mergeHistory(
  runs: readonly AutomationRun[],
  gaps: readonly ScheduleGap[],
  schedules: ReadonlyMap<string, RunSchedule>
): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  let next = 0;
  for (const run of runs) {
    while (next < gaps.length && time(gaps[next].at) > time(run.endedAt)) {
      out.push({ kind: "gap", gap: gaps[next] });
      next += 1;
    }
    out.push({ kind: "run", run, schedule: schedules.get(run.id) });
  }
  for (; next < gaps.length; next += 1) out.push({ kind: "gap", gap: gaps[next] });
  return nestCalledRuns(out);
}

/**
 * A run another run started sits directly under its caller, one step in
 * (#6342, history-1), instead of as a sibling somewhere in the list. Runs whose
 * caller is not in the list stay where their time puts them. Order among a
 * caller's runs, and of everything else, is kept.
 */
export function nestCalledRuns(entries: readonly HistoryEntry[]): HistoryEntry[] {
  const shown = new Set(entries.flatMap((e) => (e.kind === "run" ? [e.run.id] : [])));
  const children = new Map<string, HistoryEntry[]>();
  const top: HistoryEntry[] = [];
  for (const entry of entries) {
    const parent = entry.kind === "run" ? entry.run.startedByRunId : undefined;
    if (entry.kind === "run" && parent && parent !== entry.run.id && shown.has(parent)) {
      const list = children.get(parent) ?? [];
      list.push(entry);
      children.set(parent, list);
    } else {
      top.push(entry);
    }
  }
  if (children.size === 0) return [...entries];
  const out: HistoryEntry[] = [];
  const placed = new Set<string>();
  const place = (entry: HistoryEntry, depth: number) => {
    if (entry.kind !== "run") {
      out.push(entry);
      return;
    }
    if (placed.has(entry.run.id)) return;
    placed.add(entry.run.id);
    out.push(depth > 0 ? { ...entry, depth } : entry);
    for (const child of children.get(entry.run.id) ?? []) place(child, depth + 1);
  };
  for (const entry of top) place(entry, 0);
  // A cycle of callers has no top: its runs still show, from the first one in it.
  for (const entry of entries)
    if (entry.kind === "run" && !placed.has(entry.run.id)) place(entry, 0);
  return out;
}

/**
 * The runs and scheduled times at which nothing ran that failed after `since`
 * (epoch ms): what the closed History counts as unseen (#6448) and the
 * Automations badge counts (#9496).
 */
export function failuresSince<R extends Pick<AutomationRun, "status" | "endedAt">>(
  runs: readonly R[],
  gaps: readonly ScheduleGap[],
  since: number
): { runs: R[]; gaps: ScheduleGap[] } {
  return {
    runs: runs.filter((r) => automationRunTone(r.status) === "error" && time(r.endedAt) > since),
    gaps: gaps.filter((g) => attemptTone(g.summary.kind) === "error" && time(g.at) > since),
  };
}

/** What the closed History says about its newest entry (#6431). */
export interface LastHistorySummary {
  /** "Last: Failed · 01:00": its outcome and time as its row writes them. */
  text: string;
  tone: StatusTone;
  /**
   * The older entries that failed since the History was last open (#6448), so
   * a completed newest run never hides an earlier failure; `0` with none.
   */
  failed: number;
}

/**
 * The closed History's line about its newest entry (#6431), a run or a
 * scheduled time at which nothing ran, and how many older ones failed unseen
 * (#6448): those that ended after `seenAt`, the last time the History was open
 * (`null`: not yet this session, so every failure counts). Runs come newest
 * first, as {@link mergeHistory} takes them; `null` with nothing to show.
 */
export function lastHistorySummary(
  runs: readonly AutomationRun[],
  gaps: readonly ScheduleGap[],
  now: Date = new Date(),
  seenAt: string | null = null
): LastHistorySummary | null {
  const run = runs[0];
  const gap = gaps[0];
  const { runs: failedRuns, gaps: failedGaps } = failuresSince(
    runs,
    gaps,
    seenAt === null ? -Infinity : time(seenAt)
  );
  if (gap && (!run || time(gap.at) > time(run.endedAt))) {
    return {
      text: tf("automationHistory.last", {
        outcome: attemptLabel(gap.summary.kind),
        time: historyRowTime(gap.summary.when, now),
      }),
      tone: attemptTone(gap.summary.kind),
      failed: failedRuns.length + failedGaps.filter((g) => g !== gap).length,
    };
  }
  if (!run) return null;
  return {
    // Its outcome as its row says and marks it: a run that completed with
    // failed steps is a warning here too (#8585).
    text: tf("automationHistory.last", {
      outcome: automationRunRowOutcome(run),
      time: historyRowTime(run.endedAt, now),
    }),
    tone: automationRunRowTone(run),
    failed: failedRuns.filter((r) => r !== run).length + failedGaps.length,
  };
}

/**
 * What the History can be narrowed to by outcome (#9308): the runs and missed
 * times that failed or warned, or the ones that were stopped.
 */
export type HistoryOutcome = "problems" | "stopped";

/** The outcomes in the order their "Show only" chips stand. */
export const HISTORY_OUTCOMES: readonly HistoryOutcome[] = ["problems", "stopped"];

/** The outcome a run counts under; `null` for one that went well. */
export function runOutcome(run: AutomationRun): HistoryOutcome | null {
  if (run.status === "cancelled") return "stopped";
  const tone = automationRunRowTone(run);
  return tone === "error" || tone === "warning" ? "problems" : null;
}

/** The outcome a scheduled time at which nothing ran counts under. */
export function gapOutcome(gap: ScheduleGap): HistoryOutcome | null {
  if (gap.summary.kind === "canceled") return "stopped";
  const tone = attemptTone(gap.summary.kind);
  return tone === "error" || tone === "warning" ? "problems" : null;
}

/**
 * The History's "Show only" chips (#9308): one per outcome that some run or
 * missed time has, with its count ("2 failed or warned", "1 stopped"), plus
 * the one in use however many it has, so it can always be pressed off.
 */
export function historyOutcomeCounts(
  runs: readonly AutomationRun[],
  gaps: readonly ScheduleGap[],
  only: HistoryOutcome | null = null
): { id: HistoryOutcome; label: string }[] {
  return HISTORY_OUTCOMES.flatMap((id) => {
    const count =
      runs.filter((r) => runOutcome(r) === id).length +
      gaps.filter((g) => gapOutcome(g) === id).length;
    if (count === 0 && only !== id) return [];
    const label =
      count === 1
        ? t(`automationHistory.counts.${id}.one`)
        : tf(`automationHistory.counts.${id}`, { count: String(count) });
    return [{ id, label }];
  });
}

/**
 * Whether `run` ended after the History was last open (#9308), so its row is
 * marked "New". Before the History was open once this session (`seenAt` is
 * `null`) nothing has a "since", so nothing is marked: every row would be.
 */
export function runUnseen(run: Pick<AutomationRun, "endedAt">, seenAt: string | null): boolean {
  return seenAt !== null && time(run.endedAt) > time(seenAt);
}

/**
 * The entry the closed History's "N new failures" leads to (#9308): the newest
 * of the failures it counts, those since the History was last open other than
 * the newest entry, which the line names itself. Its id, a run's or a missed
 * time's; `null` with none. Runs and gaps come newest first.
 */
export function newestUnseenFailure(
  runs: readonly AutomationRun[],
  gaps: readonly ScheduleGap[],
  seenAt: string | null = null
): string | null {
  const seen = seenAt === null ? -Infinity : time(seenAt);
  const entries = [
    ...runs.map((r) => ({
      id: r.id,
      at: time(r.endedAt),
      failed: automationRunTone(r.status) === "error",
    })),
    ...gaps.map((g) => ({
      id: g.id,
      at: time(g.at),
      failed: attemptTone(g.summary.kind) === "error",
    })),
  ].sort((a, b) => b.at - a.at);
  const failure = entries.slice(1).find((e) => e.failed && e.at > seen);
  return failure?.id ?? null;
}
