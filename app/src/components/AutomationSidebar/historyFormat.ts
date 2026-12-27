/**
 * Pure formatting helpers of the one Automation history panel (#5818, slice 9).
 * Every run record, whether it came from a macro playback, a workflow run or
 * the migration, reads the same way: one set of origin labels, one status
 * wording, one way to name the terminals it ran on.
 */
import type { StatusTone } from "@/components/ui";
import { stepKindLabel, stepSummary } from "@/components/AutomationEditor/stepText";
import { t, tf } from "@/i18n/catalog";
import { isMacroShaped } from "@/store/slices/automationViews";
import type { AttemptSummary } from "@/components/Schedules/scheduleStatus";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import type { AutomationRunOrigin } from "@/types/generated/AutomationRunOrigin";
import type { AutomationRunStatus } from "@/types/generated/AutomationRunStatus";
import { formatDayTime, formatElapsed, formatTimeOfDay } from "@/utils/formatters";
import { compareNames } from "@/utils/locale";
import { typedProgress } from "@/utils/runProgress";
import { describeFailedRun } from "./runFailureText";
import {
  automationStepAt,
  failedRunChoice,
  failedRunWays,
  failedStepPath,
  stepPathNumber,
  type FailedRunWay,
  type FailedStep,
} from "@/store/slices/automationRunActions";
import { MIDDLE_TRUNCATION_TAIL_CHARS } from "@/utils/middleTruncation";

/**
 * Who or what started a run; a schedule by its name. A run by hand that a
 * schedule's attempt links came from its Run now… (#9564): you, and the
 * schedule.
 */
export function automationRunStarter(origin: AutomationRunOrigin, schedule?: string): string {
  switch (origin) {
    case "manual":
      return schedule === undefined
        ? t("automationHistory.origin.you")
        : tf("automationHistory.origin.youFromSchedule", { name: schedule });
    case "palette":
      return t("automationHistory.origin.you");
    case "hotkey":
      return t("automationHistory.origin.hotkey");
    case "on-connect":
    case "on-disconnect":
    case "on-output-match":
      return t("automationHistory.origin.trigger");
    case "scheduled":
      return schedule === undefined
        ? t("automationHistory.origin.schedule")
        : tf("automationHistory.origin.scheduleNamed", { name: schedule });
    case "run-by-automation":
      return t("automationHistory.origin.automation");
  }
}

/**
 * The detail that tells two runs with the same origin label apart (where it
 * started from, which trigger fired), or `null` when the label says it all.
 */
export function automationRunOriginDetail(origin: AutomationRunOrigin): string | null {
  switch (origin) {
    case "palette":
      return t("automationHistory.via.palette");
    case "on-connect":
      return t("automationHistory.via.onConnect");
    case "on-disconnect":
      return t("automationHistory.via.onDisconnect");
    case "on-output-match":
      return t("automationHistory.via.onOutputMatch");
    default:
      return null;
  }
}

/**
 * How a run was started, as the last part of its row's line (#6259, #6318):
 * "by you", "from palette", "by History caller", ... Every run has one, in the
 * full list and filtered, so the same run reads the same in both, and a run by
 * hand reads apart from a nested one without opening it. `schedule` is the
 * name of the schedule that started it, when known; a run by hand with one
 * came from that schedule's Run now… and names it too (#9564).
 */
export function automationRunTrigger(
  run: Pick<AutomationRun, "origin" | "startedByName">,
  schedule?: string
): string {
  switch (run.origin) {
    case "manual":
      return schedule === undefined
        ? t("automationHistory.tag.you")
        : tf("automationHistory.tag.youFromSchedule", { name: schedule });
    case "palette":
      return t("automationHistory.tag.palette");
    case "hotkey":
      return t("automationHistory.tag.hotkey");
    case "on-connect":
      return t("automationHistory.tag.onConnect");
    case "on-disconnect":
      return t("automationHistory.tag.onDisconnect");
    case "on-output-match":
      return t("automationHistory.tag.onOutputMatch");
    case "scheduled":
      return schedule === undefined
        ? t("automationHistory.tag.schedule")
        : tf("automationHistory.tag.scheduleNamed", { name: schedule });
    case "run-by-automation":
      return run.startedByName
        ? tf("automationHistory.tag.automationNamed", { name: run.startedByName })
        : t("automationHistory.tag.automation");
  }
}

/** A run's trigger split for the row (#6326). */
export interface TriggerParts {
  /** The words before the name ("by ", "by schedule “", "from "); never cut. */
  before: string;
  /** The caller's or schedule's name, or the rest; the only part that may be cut. */
  name: string;
  /** Anything after the name (a closing quote); never cut. */
  after: string;
}

/**
 * {@link automationRunTrigger} split so a narrow row cuts only the name in it
 * (#6326): "by History caller ec8811fa" keeps "by " and loses the middle of
 * the name, never "by" itself. A trigger without a name keeps its first word
 * ("from") and may cut the rest ("palette").
 */
export function automationRunTriggerParts(
  run: Pick<AutomationRun, "origin" | "startedByName">,
  schedule?: string
): TriggerParts {
  const named =
    run.origin === "run-by-automation" && run.startedByName
      ? { id: "automationHistory.tag.automationNamed" as const, name: run.startedByName }
      : run.origin === "scheduled" && schedule !== undefined
        ? { id: "automationHistory.tag.scheduleNamed" as const, name: schedule }
        : run.origin === "manual" && schedule !== undefined
          ? { id: "automationHistory.tag.youFromSchedule" as const, name: schedule }
          : null;
  if (named === null) {
    // "by you", "from palette", "on output match": the first word stays.
    const text = automationRunTrigger(run, schedule);
    const space = text.indexOf(" ");
    return space < 0
      ? { before: text, name: "", after: "" }
      : { before: text.slice(0, space + 1), name: text.slice(space + 1), after: "" };
  }
  const template = t(named.id);
  const at = template.indexOf("{name}");
  return {
    before: template.slice(0, at),
    name: named.name,
    after: template.slice(at + "{name}".length),
  };
}

/**
 * When a run ended, as its row says it (#6326): a run of today by its time
 * alone, since "today" on every row said nothing and took the room the trigger
 * needs; an older one with its day, as {@link formatDayTime} writes it.
 */
export function historyRowTime(endedAt: string, now: Date = new Date(), seconds = false): string {
  const ended = new Date(endedAt);
  const today =
    !Number.isNaN(ended.getTime()) &&
    ended.getFullYear() === now.getFullYear() &&
    ended.getMonth() === now.getMonth() &&
    ended.getDate() === now.getDate();
  return today ? formatTimeOfDay(ended, seconds) : formatDayTime(endedAt, now, { seconds });
}

/**
 * The parts of a history row's line that have something to say, in order
 * (#6318): a part whose `text` is empty or only whitespace is left out, so the
 * row joins the rest with one separator each and never shows a doubled
 * "· ·" around a missing part.
 */
export function presentRowParts<T>(
  parts: readonly T[],
  text: (part: T) => string | null | undefined
): T[] {
  return parts.filter((part) => (text(part) ?? "").trim() !== "");
}

/** The words of one history clear, from the header action to the dialog's button. */
export interface ClearHistoryWords {
  /** The header action's tooltip and accessible name. */
  action: string;
  /** The confirmation's title. */
  title: string;
  /** The confirmation's message. */
  message: string;
  /** The confirmation's danger button. */
  confirm: string;
}

/**
 * The words of clearing `count` shown runs (#6318): of the automation named
 * `name`, or of every automation when `name` is `null`. Every step says the
 * same thing ("Clear runs…", "Clear 3 runs of “Deploy”?", "Clear 3
 * runs"), with how many go.
 */
export function clearHistoryWords(count: number, name: string | null): ClearHistoryWords {
  const runs =
    count === 1
      ? t("automationHistory.clear.runOne")
      : tf("automationHistory.clear.runMany", { count });
  if (name === null) {
    return {
      action: tf("automationHistory.clear.allAction", { runs }),
      title: tf("automationHistory.clear.allTitle", { runs }),
      message: tf("automationHistory.clear.allMessage", { runs }),
      confirm: tf("automationHistory.clear.allConfirm", { runs }),
    };
  }
  return {
    action: tf("automationHistory.clear.filteredAction", { runs, name }),
    title: tf("automationHistory.clear.filteredTitle", { runs, name }),
    message: tf("automationHistory.clear.filteredMessage", { runs, name }),
    confirm: tf("automationHistory.clear.filteredConfirm", { runs }),
  };
}

/**
 * The {@link StatusTone} of a run's outcome. A stopped run is the user's
 * choice, not a fault: neutral, never amber, so its stop glyph cannot read as
 * the amber Blocked mark (#8245).
 */
export function automationRunTone(status: AutomationRunStatus): StatusTone {
  switch (status) {
    case "completed":
      return "success";
    case "failed":
      return "error";
    case "cancelled":
      return "neutral";
  }
}

/** The run's outcome in words; the wire value stays `cancelled`. */
export function automationRunStatusLabel(status: AutomationRunStatus): string {
  switch (status) {
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Stopped";
  }
}

/**
 * The runs whose end reads the same to the minute as another run's (#6214):
 * their rows show seconds too, so two runs of one minute can be told apart.
 */
export function runsSharingAMinute(
  runs: readonly Pick<AutomationRun, "id" | "endedAt">[],
  now?: Date
): ReadonlySet<string> {
  const byMinute = new Map<string, string[]>();
  for (const run of runs) {
    const minute = formatDayTime(run.endedAt, now);
    if (!minute) continue;
    byMinute.set(minute, [...(byMinute.get(minute) ?? []), run.id]);
  }
  return new Set([...byMinute.values()].filter((ids) => ids.length > 1).flat());
}

/**
 * The runs told apart from another run of their automation only by their
 * terminal (#7246, #8076, #8118): one automation, started the same way, that
 * ended in the same minute on two terminals. Each such run maps to the
 * terminals its group's rows show, its own included: its row keeps the
 * terminal longest when line 2 is short of room, cut so the part where those
 * names part stays.
 */
export function runsToldApartByTarget(
  runs: readonly Pick<
    AutomationRun,
    "id" | "automationId" | "endedAt" | "origin" | "startedByName" | "targetLabel" | "targetLabels"
  >[],
  now?: Date
): ReadonlyMap<string, readonly string[]> {
  const groups = new Map<string, { id: string; target: string; shown: string }[]>();
  for (const run of runs) {
    const minute = formatDayTime(run.endedAt, now);
    if (!minute) continue;
    // Same automation, same minute, same trigger: only the terminal differs.
    const key = [run.automationId, minute, run.origin, run.startedByName ?? ""].join("\u0000");
    const target = automationRunTargets(run).join(", ");
    const shown = automationRunTargetParts(run)?.name ?? "";
    groups.set(key, [...(groups.get(key) ?? []), { id: run.id, target, shown }]);
  }
  const twins = new Map<string, readonly string[]>();
  for (const group of groups.values()) {
    if (new Set(group.map((r) => r.target)).size < 2) continue;
    // One list per group, so the rows share one sibling split (#6585).
    const shown = [...new Set(group.map((r) => r.shown).filter((name) => name !== ""))];
    for (const r of group) twins.set(r.id, shown);
  }
  return twins;
}

/** The run's duration as a compact string (`2s`, `1m 5s`); empty when unknown. */
export function automationRunDuration(run: Pick<AutomationRun, "startedAt" | "endedAt">): string {
  const ms = Date.parse(run.endedAt) - Date.parse(run.startedAt);
  if (!Number.isFinite(ms) || ms < 0) return "";
  return formatElapsed(Math.round(ms / 1000));
}

/** The terminals a run went to: every label it recorded, else none. */
export function automationRunTargets(
  run: Pick<AutomationRun, "targetLabel" | "targetLabels">
): string[] {
  if (run.targetLabels && run.targetLabels.length > 0) return run.targetLabels;
  return run.targetLabel ? [run.targetLabel] : [];
}

/**
 * The terminal a run typed into, split for its row (#7246) like
 * {@link automationRunTriggerParts}: "on " and any "+1" stay, only the name
 * may be cut. Two runs of one automation that ended together read apart by
 * it. `null` for a record that names no terminal (an older one may not).
 */
export function automationRunTargetParts(
  run: Pick<AutomationRun, "targetLabel" | "targetLabels">
): TriggerParts | null {
  const targets = automationRunTargets(run).filter((label) => label.trim() !== "");
  if (targets.length === 0) return null;
  const more = targets.length - 1;
  const template =
    more === 0
      ? t("automationHistory.target.one")
      : tf("automationHistory.target.many", { name: "{name}", more: String(more) });
  const at = template.indexOf("{name}");
  return {
    before: template.slice(0, at),
    name: targets[0],
    after: template.slice(at + "{name}".length),
  };
}

/** {@link automationRunTargetParts} as one string, for the row's tooltip; `null` without one. */
export function automationRunTargetText(
  run: Pick<AutomationRun, "targetLabel" | "targetLabels">
): string | null {
  const parts = automationRunTargetParts(run);
  return parts ? `${parts.before}${parts.name}${parts.after}` : null;
}

/**
 * A run's outcome as its row says it (#6492): "Completed", or "Completed, 1
 * step failed" when steps failed and the run went on, never the bare "1
 * failed" that read as the whole run beside a green check.
 */
export function automationRunRowOutcome(
  run: Pick<AutomationRun, "status" | "continuedFailures">
): string {
  const failed = run.continuedFailures ?? 0;
  const status = automationRunStatusLabel(run.status);
  if (failed === 0) return status;
  if (run.status !== "completed") {
    // Short on the row, which shares a line; the details say the rest.
    return `${status} · ${failed} step${failed === 1 ? "" : "s"} failed`;
  }
  return failed === 1
    ? t("automationHistory.outcome.tolerated.one")
    : tf("automationHistory.outcome.tolerated.many", { count: String(failed) });
}

/**
 * A run's outcome on its History row's second line (#9095): a run that
 * completed with tolerated failures reads "1 step failed", short, because its
 * warning icon already says it completed and the line shares its room with the
 * time and the terminal. The row's tooltip and the details keep the whole
 * {@link automationRunRowOutcome}. Every other outcome reads as there.
 */
export function automationRunLineOutcome(
  run: Pick<AutomationRun, "status" | "continuedFailures">
): string {
  const failed = run.continuedFailures ?? 0;
  if (run.status !== "completed" || failed === 0) return automationRunRowOutcome(run);
  return failed === 1
    ? t("automationHistory.outcome.toleratedShort.one")
    : tf("automationHistory.outcome.toleratedShort.many", { count: String(failed) });
}

/**
 * The tone of a run's row (#6492): a completed run in which steps failed is a
 * warning, not a success.
 */
export function automationRunRowTone(
  run: Pick<AutomationRun, "status" | "continuedFailures">
): StatusTone {
  return run.status === "completed" && (run.continuedFailures ?? 0) > 0
    ? "warning"
    : automationRunTone(run.status);
}

/**
 * The name of the automation that started `run` (#6492): the caller's current
 * name when its run is still in the history and its automation still exists,
 * else the name the run recorded. `undefined` when neither is known.
 */
export function automationRunCallerName(
  run: Pick<AutomationRun, "startedByRunId" | "startedByName">,
  runs: ReadonlyMap<string, Pick<AutomationRun, "automationId" | "automationName">>,
  names: ReadonlyMap<string, string>
): string | undefined {
  const caller = run.startedByRunId ? runs.get(run.startedByRunId) : undefined;
  if (caller) return names.get(caller.automationId) ?? caller.automationName;
  return run.startedByName;
}

/** "1 step failed, the run went on". */
export function toleratedText(count: number): string {
  return `${count} step${count === 1 ? "" : "s"} failed, the run went on`;
}

/** The automation of a run as it is now, if it still exists. */
type RunAutomation = Pick<Automation, "steps" | "triggers" | "parameters" | "legacy"> | undefined;

/**
 * Whether the run counted what was typed (keys and pastes), not steps: the
 * automation only types. Its numbers mean nothing to a user then.
 */
function countsTyped(run: Pick<AutomationRun, "total">, automation: RunAutomation): boolean {
  return (
    automation !== undefined &&
    isMacroShaped(automation as Automation) &&
    run.total !== automation.steps.length
  );
}

/** How far the run got, e.g. "3 of 4 steps". */
export function automationRunProgress(
  run: Pick<AutomationRun, "stepsCompleted" | "total">,
  automation?: RunAutomation
): string {
  if (countsTyped(run, automation)) {
    return typedProgress(run.stepsCompleted, run.total);
  }
  return `${run.stepsCompleted} of ${run.total} step${run.total === 1 ? "" : "s"}`;
}

/**
 * How the run ended and where, e.g. `Failed at step 2 of 5 (Run command: make)`.
 * The step is named only while the automation has not changed since: another step
 * may stand there now.
 */
export function automationRunOutcome(run: AutomationRun, automation?: Automation): string {
  const status = automationRunStatusLabel(run.status);
  const tolerated = run.continuedFailures ? ` · ${toleratedText(run.continuedFailures)}` : "";
  if (run.status !== "failed") return status + tolerated;
  if (countsTyped(run, automation)) {
    return `${status}, ${automationRunProgress(run, automation)}${tolerated}`;
  }
  if (run.failedStepIndex === undefined) return status + tolerated;
  const unchanged = automation && Date.parse(automation.updatedAt) <= Date.parse(run.startedAt);
  // Inside a conditional or loop, the step in it (#8326): "step 3.2".
  const path = unchanged
    ? failedStepPath(automation.steps, run.failedStepIndex, run.failedStepPath)
    : undefined;
  const at = `${status} at step ${path ? stepPathNumber(path) : run.failedStepIndex + 1} of ${run.total}`;
  const step = unchanged && path ? automationStepAt(automation.steps, path) : undefined;
  const what = step ? [stepKindLabel(step.kind), stepSummary(step)].filter(Boolean).join(": ") : "";
  return `${at}${what ? ` (${what})` : ""}${tolerated}`;
}

/**
 * The step a failed run stopped at, for "Edit step N" to open the editor on
 * (#8295), nested steps included (#8326), with why as its note. Only while the automation has not changed
 * since the run: another step may stand there now.
 */
export function failedStepOf(run: AutomationRun, automation?: Automation): FailedStep | undefined {
  if (run.status !== "failed" || run.failedStepIndex === undefined || !automation) return undefined;
  if (Date.parse(automation.updatedAt) > Date.parse(run.startedAt)) return undefined;
  // The step inside a conditional or loop when the run recorded it (#8326).
  const path = failedStepPath(automation.steps, run.failedStepIndex, run.failedStepPath);
  if (path === undefined) return undefined;
  const note = describeFailedRun(run)?.reason;
  return { path, ...(note ? { note } : {}) };
}

/**
 * The ways on a History run offers, its editor and another run, in order
 * (#9303). A failed run leads with the same one its toast does
 * ({@link failedRunWays}): **Run again…** when running it again can help,
 * else its editor at the failed step. Any other run leads with its editor.
 */
export function historyRunWays(
  run: Pick<AutomationRun, "status" | "error" | "failure">
): readonly [FailedRunWay, FailedRunWay] {
  if (run.status !== "failed") return ["edit", "again"];
  return failedRunWays(failedRunChoice([describeFailedRun(run)]).again);
}

/**
 * Why a run ended, as a sentence, or `null` when it says nothing. A failed run
 * is worded from its failure kind (#7158); one recorded before that, and a
 * stopped run, by its stored text.
 */
export function whyRunEnded(
  run: Pick<AutomationRun, "status" | "error" | "failure">
): string | null {
  if (run.status === "failed") return describeFailedRun(run)?.reason ?? null;
  return run.error ? run.error[0].toUpperCase() + run.error.slice(1) : null;
}

/** What to do about a failed run, or `null` when its reason says it already. */
export function nextStepAfter(
  run: Pick<AutomationRun, "status" | "error" | "failure">
): string | null {
  if (run.status !== "failed") return null;
  return describeFailedRun(run)?.next ?? null;
}

/** What to do about a scheduled time at which nothing ran, or `null`. */
export function nextStepAfterGap(gap: Pick<AttemptSummary, "kind" | "reason">): string | null {
  if (gap.kind === "missed") return t("schedule.next.missed");
  const closed = t("schedule.skip.noneOpen");
  return gap.kind === "skipped" && gap.reason?.startsWith(closed)
    ? t("schedule.next.closed")
    : null;
}

/** The runs of one automation (`null`: every run), in the order given. */
export function runsOfAutomation(
  runs: readonly AutomationRun[],
  automationId: string | null
): AutomationRun[] {
  return automationId ? runs.filter((r) => r.automationId === automationId) : [...runs];
}

/** One choice of the "filter by automation" select. */
export interface AutomationFilterOption {
  /** The automation id. */
  value: string;
  /** Its current name, else the name of its newest run. */
  label: string;
}

/**
 * The automations the history can be narrowed to: every automation with at
 * least one entry (a deleted one too, by the name its newest run recorded),
 * sorted by name. `names` maps ids to current names, so a renamed automation
 * shows its new name.
 */
export function automationFilterOptions(
  runs: readonly Pick<AutomationRun, "automationId" | "automationName">[],
  names: ReadonlyMap<string, string>
): AutomationFilterOption[] {
  const seen = new Map<string, string>();
  for (const run of runs) {
    if (!seen.has(run.automationId)) {
      seen.set(run.automationId, names.get(run.automationId) ?? run.automationName);
    }
  }
  return [...seen]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => compareNames(a.label, b.label));
}

/** How many characters, from the start or the end, tell `name` apart from all `others`. */
function uniqueAffixLength(name: string[], others: string[][], fromEnd: boolean): number {
  const affix = (chars: string[], k: number) =>
    (fromEnd ? chars.slice(Math.max(0, chars.length - k)) : chars.slice(0, k)).join("\u0000");
  for (let k = 1; k <= name.length; k++) {
    const mine = affix(name, k);
    if (others.every((o) => o.length < k || affix(o, k) !== mine)) return k;
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * How many end characters of each name stay visible when it is cut (#6247,
 * history-2): the part that tells it apart from the other names in the list
 * must survive the cut. Names that differ at their end (`History macro
 * be18cb12`, `History macro 4f0a77c3`) keep their last `tail` characters;
 * names that share their end but differ sooner from the start (`History
 * macro 7a71e1b1`, `History caller 7a71e1b1`) are cut at their end (`0`), so
 * the word that differs stays; and a name that differs only deeper inside keeps
 * enough of its end to reach that difference.
 */
export function distinguishingTailLengths(
  names: readonly string[],
  tail: number = MIDDLE_TRUNCATION_TAIL_CHARS
): ReadonlyMap<string, number> {
  const distinct = [...new Set(names)];
  const chars = distinct.map((n) => Array.from(n));
  const result = new Map<string, number>();
  distinct.forEach((name, i) => {
    const others = chars.filter((_, j) => j !== i);
    const fromEnd = uniqueAffixLength(chars[i], others, true);
    if (fromEnd <= tail) {
      result.set(name, tail);
      return;
    }
    const fromStart = uniqueAffixLength(chars[i], others, false);
    if (fromStart <= fromEnd) result.set(name, 0);
    else result.set(name, Number.isFinite(fromEnd) ? fromEnd : 0);
  });
  return result;
}

/**
 * How long the run took, said as such (#6247, history-3): `took 5s`, `took
 * under 1s`; empty when unknown.
 */
export function automationRunTook(run: Pick<AutomationRun, "startedAt" | "endedAt">): string {
  const ms = Date.parse(run.endedAt) - Date.parse(run.startedAt);
  if (!Number.isFinite(ms) || ms < 0) return "";
  return ms < 1000 ? "took under 1s" : `took ${formatElapsed(Math.round(ms / 1000))}`;
}
