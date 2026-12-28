/**
 * What an automation row and its tooltip say (#5818, slice 6). All **pure**.
 * The row shows the name, the user's description and state markers only
 * (#5757); how it is launched, what it types first, its last run and its tags
 * are tooltip lines.
 */
import { rowTooltip, tagsLine } from "@/utils/rowTooltip";
import {
  stepKindLabel,
  stepSummary,
  triggerKindLabel,
} from "@/components/AutomationEditor/stepMeta";
import { macroPreviewLines } from "@/components/AutomationEditor/keysFormat";
import { t, tf } from "@/i18n/catalog";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import type { AutomationRunOrigin } from "@/types/generated/AutomationRunOrigin";
import type { AutomationTrigger } from "@/types/generated/AutomationTrigger";
import type { ScheduleView } from "@/types/schedule";
import { formatDayTime, formatRelativeTime } from "@/utils/formatters";
import { automationRunTargets } from "./historyFormat";
import { triggerBlocked } from "@/utils/triggerBlocked";
import { joinWords } from "@/utils/joinWords";
import { formatHotkeyForDisplay } from "@/services/keybindings";

/** How many bound connection names a trigger lists before collapsing to "+N". */
const MAX_SUMMARY_CONNECTIONS = 2;

/** Resolves a saved connection id to its name. */
export type ConnectionName = (connectionId: string) => string | undefined;

/** Triggers that run an automation by themselves once a bound session acts. */
type SessionTrigger = Exclude<AutomationTrigger, { kind: "hotkey" }>;

/** A trigger of a kind this build knows; one a newer build wrote never fires. */
function isSessionTrigger(trigger: AutomationTrigger): trigger is SessionTrigger {
  switch (trigger.kind) {
    case "on-connect":
    case "on-disconnect":
    case "on-output-match":
      return true;
    default:
      return false;
  }
}

/**
 * The automation's automatic triggers (#5635): the ones that run it, and may
 * type into a terminal, without the user starting it. A trigger bound to no
 * connection never fires, so it does not count; a hotkey is the user.
 */
export function automaticTriggers(automation: Automation): SessionTrigger[] {
  return boundTriggers(automation.triggers);
}

function boundTriggers(triggers: readonly AutomationTrigger[]): SessionTrigger[] {
  return triggers.filter(
    (trigger): trigger is SessionTrigger =>
      isSessionTrigger(trigger) && trigger.connectionIds.length > 0
  );
}

/** Whether the triggers may fire; an absent flag means on (#5674). */
export function triggersArmed(automation: Automation): boolean {
  return automation.triggersEnabled !== false;
}

/** The keys its hotkey triggers name, as stored. */
export function hotkeyBindings(triggers: readonly AutomationTrigger[]): string[] {
  return triggers.flatMap((t) => (t.kind === "hotkey" && t.binding.trim() ? [t.binding] : []));
}

/**
 * The keys its hotkey triggers name, as every key is shown (#9776):
 * "Option+Shift+Cmd+K" on macOS, never "Cmd" for the Windows key.
 */
function hotkeyTexts(triggers: readonly AutomationTrigger[]): string[] {
  return hotkeyBindings(triggers).map((binding) => formatHotkeyForDisplay(binding));
}

/**
 * The hotkeys that start the automation now, in display words (#9776): none
 * while its triggers are off. The palette row and the shortcut lists show them.
 */
export function automationHotkeyTexts(automation: Automation): string[] {
  return triggersArmed(automation) ? hotkeyTexts(automation.triggers ?? []) : [];
}

/** The bound connections' names, the first few listed and the rest counted. */
function connectionList(ids: string[], connectionName: ConnectionName): string {
  const names = ids.map((id) => connectionName(id) ?? t("automation.deletedConnection"));
  const shown = names.slice(0, MAX_SUMMARY_CONNECTIONS).join(", ");
  const rest = names.length - MAX_SUMMARY_CONNECTIONS;
  return rest > 0 ? `${shown} +${rest}` : shown;
}

/**
 * How the automation is launched and what it watches (#5635), e.g.
 * `On output match · prod`; `Manual` without a trigger.
 */
export function triggerSummary(automation: Automation, connectionName: ConnectionName): string {
  const watched = new Set<AutomationTrigger>(automaticTriggers(automation));
  const parts: string[] = [];
  for (const trigger of automation.triggers) {
    if (trigger.kind === "hotkey") {
      const keys = formatHotkeyForDisplay(trigger.binding);
      if (keys) parts.push(`${triggerKindLabel("hotkey")} ${keys}`);
    } else if (watched.has(trigger)) {
      parts.push(
        `${triggerKindLabel(trigger.kind)} · ${connectionList(trigger.connectionIds, connectionName)}`
      );
    }
  }
  return parts.length > 0 ? parts.join("; ") : triggerKindLabel("manual");
}

/** Where a trigger of this kind watches, in the row's words. */
const TRIGGER_PHRASE = {
  "on-connect": "automation.trigger.onConnect",
  "on-disconnect": "automation.trigger.onDisconnect",
  "on-output-match": "automation.trigger.onOutputMatch",
} as const;

/** What starts an automation by itself while its triggers are on, and what does not while off. */
export interface TriggerState {
  on: boolean;
  /** Something can start it now. */
  effective: boolean;
  /** The whole sentence. */
  text: string;
  /**
   * Set when the text is the one-line form ("Triggers off · Hotkey F9"): how
   * many characters at its end name the triggers. The row keeps those whole
   * (#6249) and wraps the line between words when it is narrow (#6431).
   */
  triggersLength?: number;
  /**
   * The automation cannot run at all (#6448): the line names its triggers
   * without repeating why ("Blocked" and the reason stand above it), and the
   * line warns that they cannot start it (#6492).
   */
  blocked?: boolean;
}

/** What can start it by itself, in words: "hotkey F8", "connecting to prod". */
export function triggerPhrases(
  triggers: readonly AutomationTrigger[],
  connectionName: ConnectionName
): string[] {
  return [
    ...hotkeyTexts(triggers).map((keys) => tf("automation.trigger.hotkey", { keys })),
    ...boundTriggers(triggers).map((trigger) =>
      tf(TRIGGER_PHRASE[trigger.kind], {
        connections: connectionList(trigger.connectionIds, connectionName),
      })
    ),
  ];
}

/** What {@link triggerState} needs besides the automation. */
export interface TriggerStateContext {
  connectionName: ConnectionName;
  resolve: (id: string) => Automation | undefined;
  /** The automation cannot run at all. */
  blocked?: boolean;
}

/**
 * The row's trigger line (#6026): which hotkey and what else starts it, or, while its
 * triggers are off, what does not start it any more. A trigger that can never start it
 * is not among them, and says why. `null` when nothing could: no trigger, or
 * only ones without keys or connections.
 */
export function triggerState(
  automation: Automation,
  { connectionName, resolve, blocked = false }: TriggerStateContext
): TriggerState | null {
  if (triggerPhrases(automation.triggers, connectionName).length === 0) return null;
  const on = triggersArmed(automation);
  const broken = new Map<AutomationTrigger, string>();
  for (const trigger of boundTriggers(automation.triggers)) {
    const reason = triggerBlocked(trigger, automation, resolve, connectionName);
    if (reason !== null) broken.set(trigger, reason);
  }
  const working = triggerPhrases(
    automation.triggers.filter((trigger) => !broken.has(trigger)),
    connectionName
  );
  if (working.length === 0) {
    const reason = joinWords([...new Set(broken.values())]);
    const none = tf("automation.triggers.none", { reason });
    return blocked
      ? { on, effective: false, blocked: true, text: none }
      : { on, effective: false, text: none };
  }
  // One short line, the trigger named as the import dialog names it ("Hotkey
  // F9"); that it still runs by hand is the switch's tooltip (#6183, files-3).
  const named = (list: string) => list.charAt(0).toUpperCase() + list.slice(1);
  const text = on
    ? tf("automation.triggers.on", { triggers: named(working.join(", ")) })
    : tf("automation.triggers.off", { triggers: named(joinWords(working)) });
  const list = named(on ? working.join(", ") : joinWords(working));
  if (blocked) {
    // It cannot run: the row says so above, once (#6448). The line keeps what
    // would start it, and says that it does not now.
    const line = on ? tf("automation.triggers.blocked", { triggers: list }) : text;
    return { on, effective: false, blocked: true, text: line, triggersLength: list.length };
  }
  if (!on || broken.size === 0) {
    return { on, effective: on, text, triggersLength: text.endsWith(list) ? list.length : 0 };
  }
  const notes = [...broken].map(([trigger, reason]) =>
    tf("automation.startBlocked.row", { trigger: triggerKindLabel(trigger.kind), reason })
  );
  return { on, effective: true, text: [`${text}.`, ...notes].join(" ") };
}

/**
 * When a schedule runs it next (#6026), over every schedule of it that is on and can
 * run, or why none will; `null` without one that is on. `triggersOff` says
 * that the schedule goes on although the triggers do not.
 */
export function nextScheduledRun(
  automationId: string,
  schedules: readonly ScheduleView[],
  paused: boolean,
  blockedShort: (schedule: ScheduleView) => string | null,
  triggersOff = false,
  now?: Date
): string | null {
  const on = schedules.filter((s) => s.enabled && s.action.automationId === automationId);
  if (on.length === 0) return null;
  if (paused) return t("automation.schedule.paused");
  const able = on.filter((s) => blockedShort(s) === null);
  if (able.length === 0) {
    return tf("automation.schedule.blocked", { reason: blockedShort(on[0]) ?? "" });
  }
  const next = able.flatMap((s) => (s.nextRunAt ? [s.nextRunAt] : [])).sort(byTime)[0];
  if (next === undefined) return t("automation.schedule.on");
  const when = formatDayTime(next, now);
  if (able.length > 1) return tf("automation.schedule.nextOf", { when, count: able.length });
  return tf(triggersOff ? "automation.schedule.still" : "automation.schedule.next", { when });
}

function byTime(a: string, b: string): number {
  return (Date.parse(a) || 0) - (Date.parse(b) || 0);
}

/** What the automation does first, as tooltip lines. */
/** The typed lines a macro's tooltip previews (#8199): a few, on one line. */
const TOOLTIP_PREVIEW_LINES = 3;

function firstStepLine(automation: Automation): string | null {
  const [first] = automation.steps;
  if (!first) return null;
  if (first.kind === "type-keys") {
    const lines = macroPreviewLines(
      automation.steps.flatMap((step) => (step.kind === "type-keys" ? step.chunks : []))
    );
    if (lines.length === 0) return null;
    const shown = lines.slice(0, TOOLTIP_PREVIEW_LINES).join(" · ");
    return `${t("macro.tooltip.types")} ${shown}${lines.length > TOOLTIP_PREVIEW_LINES ? " …" : ""}`;
  }
  // A nested automation is named by the library, which this has not got.
  if (first.kind === "run-automation") return null;
  const more = automation.steps.length - 1;
  const line = `${stepKindLabel(first.kind)}: ${stepSummary(first)}`;
  return more > 0 ? tf("automation.tooltip.moreSteps", { line, count: more }) : line;
}

/** What the row knows besides the automation itself, for its tooltip. */
export interface AutomationRowTooltipInput {
  /** What its one mark says (running, failed, cannot run, Off), or nothing. */
  state?: string | null;
  /** Where its runs are and how far, while it runs ("in web-1, 75 % typed"). */
  progress?: string | null;
  /** Its triggers in words ("Triggers on · …"), when something could start it. */
  triggers?: string | null;
  /** When a schedule runs it next. */
  nextRun?: string | null;
  /** Its most recent run. */
  lastRun?: AutomationRun;
  /** Why it cannot run, or what needs a look, when its mark says something else. */
  notes?: readonly (string | null | undefined | false)[];
}

/**
 * The row's tooltip lines under its name (#5757, #8199), the shared recipe:
 * what its mark says once (with how far its run is, and what else keeps it
 * from running), then its description with its tags, how it is launched and
 * when it runs next, what it does first, and when and where it last ran.
 */
export function automationRowTooltip(
  automation: Automation,
  connectionName: ConnectionName,
  { state, progress, triggers, nextRun, lastRun, notes = [] }: AutomationRowTooltipInput = {}
): string[] {
  let last: string | null = null;
  if (lastRun) {
    const when = formatRelativeTime(lastRun.endedAt);
    const targets = automationRunTargets(lastRun);
    const count = lastRun.targetCount ?? targets.length;
    const target = targets.length === 1 ? targets[0] : `${count} terminal${count === 1 ? "" : "s"}`;
    last =
      count > 0
        ? tf("macro.tooltip.lastRun", { when, target })
        : tf("automation.tooltip.lastRun", { when });
  }
  return rowTooltip({
    state: [state, progress, ...notes].filter(Boolean).join(" · "),
    facts: [
      [automation.description?.trim(), tagsLine(automation.tags)].filter(Boolean).join(" · "),
      [triggers ?? triggerSummary(automation, connectionName), nextRun].filter(Boolean).join(" · "),
      firstStepLine(automation),
      last,
    ],
  });
}

/** Runs the user did not start by hand, so they did not see them fail. */
const UNATTENDED_ORIGINS: ReadonlySet<AutomationRunOrigin> = new Set([
  "on-connect",
  "on-disconnect",
  "on-output-match",
  "scheduled",
]);

/** What the run history says about one automation. */
export interface AutomationRunSummary {
  /** Its most recent run. */
  last: AutomationRun;
  /**
   * The row's Failed marker: the last run failed, or the last one nobody watched
   * did, and nothing has completed since.
   */
  failed: boolean;
  /** The run behind the Failed marker, whose words its reason line says (#9304). */
  failedRun?: AutomationRun;
}

/**
 * Summarize the history per automation. Picks by `endedAt`, so the result does
 * not depend on the order the history arrives in.
 */
export function summarizeRuns(runs: readonly AutomationRun[]): Map<string, AutomationRunSummary> {
  const ended = (run: AutomationRun) => Date.parse(run.endedAt) || 0;
  const byId = new Map<string, AutomationRun[]>();
  for (const run of runs) {
    const list = byId.get(run.automationId);
    if (list) list.push(run);
    else byId.set(run.automationId, [run]);
  }
  const out = new Map<string, AutomationRunSummary>();
  for (const [id, list] of byId) {
    const newestFirst = [...list].sort((a, b) => ended(b) - ended(a));
    const unattended = newestFirst.find((r) => UNATTENDED_ORIGINS.has(r.origin));
    const completed = newestFirst.find((r) => r.status === "completed");
    const failedRun = [newestFirst[0], unattended].find(
      (r) => r?.status === "failed" && (completed === undefined || ended(completed) < ended(r))
    );
    out.set(id, {
      last: newestFirst[0],
      failed: failedRun !== undefined,
      ...(failedRun ? { failedRun } : {}),
    });
  }
  return out;
}
