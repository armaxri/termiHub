/**
 * What runs on a saved connection (#7159): the automations whose triggers name
 * it, and the schedules that run on it. An automation or a schedule names its
 * connections, but a connection shows nothing of this by itself, so deleting
 * one silently stops them. These helpers back the delete confirm and the
 * "When it connects" line on the connection's row and in its editor.
 */

import type { Automation } from "@/types/generated/Automation";
import type { ScheduleView } from "@/types/schedule";

/** A named automation or schedule that refers to a connection. */
export interface NamedDependent {
  id: string;
  name: string;
}

/** The automations and schedules that name any of a set of connections. */
export interface AutomationDependents {
  /** Automations with an On connect, On disconnect or output-match trigger on one of them. */
  automations: NamedDependent[];
  /** Schedules whose targets name one of them. */
  schedules: NamedDependent[];
}

/** How many names a sentence lists before "+N more". */
const NAMES_SHOWN = 5;

/** The connection ids an automation's triggers name. */
function triggerConnectionIds(automation: Pick<Automation, "triggers">): string[] {
  return automation.triggers.flatMap((trigger) =>
    "connectionIds" in trigger ? trigger.connectionIds : []
  );
}

/**
 * Find the automations whose triggers name any of `connectionIds`, and the
 * schedules that run on any of them. A schedule aimed at a broadcast group is
 * not listed: the group stays, and the schedule runs on its other members.
 */
export function findAutomationDependents(
  automations: readonly Pick<Automation, "id" | "name" | "triggers">[],
  schedules: readonly Pick<ScheduleView, "id" | "name" | "targets">[],
  connectionIds: readonly string[]
): AutomationDependents {
  const targets = new Set(connectionIds);
  const names = (rows: readonly NamedDependent[]) => rows.map(({ id, name }) => ({ id, name }));
  return {
    automations: names(
      automations.filter((a) => triggerConnectionIds(a).some((id) => targets.has(id)))
    ),
    schedules: names(
      schedules.filter(
        (s) =>
          s.targets.kind === "connections" && s.targets.connectionIds.some((id) => targets.has(id))
      )
    ),
  };
}

/** Whether anything runs on the connections. */
export function hasAutomationDependents(dependents: AutomationDependents): boolean {
  return dependents.automations.length > 0 || dependents.schedules.length > 0;
}

/** Quoted names, the first few, then "+N more". */
function quotedNames(rows: readonly NamedDependent[]): string {
  const shown = rows.slice(0, NAMES_SHOWN).map((row) => `“${row.name}”`);
  const rest = rows.length - shown.length;
  return rest > 0 ? `${shown.join(", ")} +${rest} more` : shown.join(", ");
}

/** "the automation “A”" or "the automations “A”, “B”". */
function namedGroup(rows: readonly NamedDependent[], one: string, many: string): string {
  return `the ${rows.length === 1 ? one : many} ${quotedNames(rows)}`;
}

/**
 * The delete confirm's sentence about what stops (#7159): "The automation
 * “Nightly cleanup” and the schedule “Copy to the archive” run on it, and will
 * stop doing so." `bulk` says "them" for several connections. Empty when
 * nothing runs on them.
 */
export function automationDependentsSentence(
  dependents: AutomationDependents,
  bulk: boolean
): string {
  const parts: string[] = [];
  if (dependents.automations.length > 0) {
    parts.push(namedGroup(dependents.automations, "automation", "automations"));
  }
  if (dependents.schedules.length > 0) {
    parts.push(namedGroup(dependents.schedules, "schedule", "schedules"));
  }
  if (parts.length === 0) return "";
  const subject = parts.join(" and ");
  const count = dependents.automations.length + dependents.schedules.length;
  const verb = count === 1 ? "runs" : "run";
  const sentence = `${subject} ${verb} on ${bulk ? "them" : "it"}, and will stop doing so.`;
  return sentence[0].toUpperCase() + sentence.slice(1);
}

/**
 * The armed automations that run when this connection connects: an On
 * connect trigger names it and the Armed switch is on. In store order.
 */
export function connectAutomations<T extends Pick<Automation, "triggers" | "triggersEnabled">>(
  automations: readonly T[],
  connectionId: string
): T[] {
  return automations.filter(
    (a) =>
      a.triggersEnabled !== false &&
      a.triggers.some(
        (trigger) => trigger.kind === "on-connect" && trigger.connectionIds.includes(connectionId)
      )
  );
}

/**
 * The row tooltip's line (#7159): "When it connects: runs “Nightly cleanup”",
 * or `null` when nothing runs on connect.
 */
export function connectAutomationsLine(
  automations: readonly Pick<Automation, "id" | "name" | "triggers" | "triggersEnabled">[],
  connectionId: string
): string | null {
  const running = connectAutomations(automations, connectionId);
  return running.length === 0 ? null : `When it connects: runs ${quotedNames(running)}`;
}
