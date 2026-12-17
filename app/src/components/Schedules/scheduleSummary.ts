import { t, tf, type MessageId } from "@/i18n/catalog";
import type { ScheduleInput, ScheduleRule, ScheduleTargets } from "@/types/schedule";
import { formatDayTime } from "@/utils/formatters";
import type { StillNeededField } from "@/components/ui/stillNeeded";
import type { ScheduleFormValues, TargetNames } from "./scheduleForm";

/** Connection ids without blanks and repeats, as the backend compares them. */
function comparable(targets: ScheduleTargets): string {
  if (targets.kind !== "connections") return JSON.stringify(targets);
  const ids = [...new Set(targets.connectionIds.filter((id) => id.trim() !== ""))];
  return JSON.stringify({ kind: targets.kind, ids });
}

/**
 * Whether saving `next` over `stored` switches the schedule off until its hosts
 * are confirmed again: it runs something else, elsewhere, or newly connects.
 * Mirrors `ScheduleManager::save`.
 */
export function needsNewConfirmation(stored: ScheduleInput, next: ScheduleInput): boolean {
  return (
    stored.action.automationId !== next.action.automationId ||
    comparable(stored.targets) !== comparable(next.targets) ||
    (next.connectIfNeeded === true && stored.connectIfNeeded !== true)
  );
}

/** Where a link of the still-needed line goes: a field, or one of these. */
export const STILL_NEEDED_KEY = {
  /** The minutes or the local time, whichever the rule shows. */
  when: "when",
  /** The picked automation may not run here (experimental features off). */
  pick: "pick",
  /** Every chosen connection was deleted. */
  targets: "targets",
} as const;

/** What {@link scheduleStillNeeded} reads besides the form's errors. */
export interface ScheduleStillNeededInput {
  /** The form's errors, by field. */
  errors: Partial<Record<keyof ScheduleFormValues, string>>;
  /** The picked automation may not run on a schedule here. */
  pickRefused: boolean;
  /** Only deleted connections are chosen, and that was changed. */
  targetsRefused: boolean;
}

/**
 * What still keeps the schedule from being saved, in form order, for the
 * shared "Still needed: …" line (#8085): each key is where its link goes, a
 * form field or a {@link STILL_NEEDED_KEY}.
 */
export function scheduleStillNeeded({
  errors,
  pickRefused,
  targetsRefused,
}: ScheduleStillNeededInput): StillNeededField[] {
  const fields: StillNeededField[] = [];
  const add = (key: string, labelKey: MessageId) => fields.push({ key, label: t(labelKey) });
  if (errors.name) add("name", "server.editor.missing.name");
  if (errors.automationId) add("automationId", "schedule.missing.automationId");
  if (pickRefused) add(STILL_NEEDED_KEY.pick, "schedule.missing.pick");
  if (errors.connectionIds) add("connectionIds", "schedule.missing.connectionIds");
  if (targetsRefused) add(STILL_NEEDED_KEY.targets, "schedule.missing.targets");
  if (errors.groupId) add("groupId", "schedule.missing.groupId");
  if (errors.ifClosed) add("ifClosed", "schedule.missing.ifClosed");
  if (errors.everyMinutes || errors.time) add(STILL_NEEDED_KEY.when, "schedule.missing.when");
  if (errors.days) add("days", "schedule.missing.days");
  if (errors.description) add("description", "schedule.missing.description");
  return fields;
}

/** What {@link scheduleSummary} needs to know. */
export interface ScheduleSummaryInput {
  /** ISO time of the next run, or `null` while unknown. */
  next: string | null;
  rule: ScheduleRule;
  targets: TargetNames;
  /** The automation itself will not run; its field says why. */
  cannotRun: boolean;
  /**
   * Something still keeps it from being saved: the shared still-needed line
   * says what ({@link scheduleStillNeeded}), so nothing here talks of a run.
   */
  incomplete: boolean;
  ifClosed: ScheduleFormValues["ifClosed"];
  /** The stored schedule is on. */
  isOn: boolean;
  /** Saving switches it off. */
  switchesOff: boolean;
  paused: boolean;
}

/**
 * What will happen once this is saved, in short sentences (#6024). While it
 * cannot be saved, only that the automation cannot run, if so.
 */
export function scheduleSummary(s: ScheduleSummaryInput): string[] {
  const lines: string[] = [];
  const staysOn = s.isOn && !s.switchesOff;
  if (s.incomplete) {
    if (s.cannotRun) lines.push(t("schedule.summary.cannot"));
    return lines;
  }
  if (s.cannotRun) {
    lines.push(t("schedule.summary.cannot"));
  } else if (s.next !== null) {
    // An interval counts from the moment the schedule is switched on.
    const fromSwitch = s.rule.kind === "interval" && !staysOn;
    const when =
      s.rule.kind === "interval" && !staysOn
        ? tf(
            s.rule.everyMinutes === 1
              ? "schedule.summary.afterMinute"
              : "schedule.summary.afterMinutes",
            { count: s.rule.everyMinutes }
          )
        : formatDayTime(s.next);
    if (s.targets.gone) {
      lines.push(
        `${tf("schedule.blocked", { reason: s.targets.gone })} ${t("schedule.summary.repair")}`
      );
    } else {
      // Off is off: the next run is only what would happen then.
      const key = fromSwitch
        ? "schedule.summary.nextAfter"
        : !staysOn
          ? "schedule.summary.whenOn"
          : s.paused
            ? "schedule.summary.next"
            : "schedule.summary.onNext";
      lines.push(tf(key, { when, targets: s.targets.label }));
    }
  }
  if (s.ifClosed === "skip") lines.push(t("schedule.summary.skips"));
  if (s.switchesOff) lines.push(t("schedule.summary.switchesOff"));
  else if (!s.isOn && s.next === null) lines.push(t("schedule.summary.off"));
  else if (s.paused) lines.push(t("schedule.summary.paused"));
  return lines;
}
