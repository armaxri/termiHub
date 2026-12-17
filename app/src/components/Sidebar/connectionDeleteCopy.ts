import type { DeleteDescription } from "@/hooks/useUndoableDelete";
import { useAppStore } from "@/store/appStore";
import type { SavedConnection } from "@/types/connection";
import {
  automationDependentsSentence,
  findAutomationDependents,
  hasAutomationDependents,
} from "@/utils/automationDependents";
import { deleteTitleMany } from "@/utils/deleteWording";
import { findFileRouteDependents, findJumpHostDependents } from "@/utils/jumpHost";
import type { FocusTarget } from "@/utils/treeRowKeys";
import { bulkNamesList } from "./connectionSelection";

/** The saved connections one delete removes (the selection, or one row). */
export interface ConnectionDeleteTarget {
  ids: string[];
  /** Where focus goes once a keyboard-started delete removed the row. */
  focusAfter?: FocusTarget;
}

/**
 * What the delete confirmation says for `ids` (#7909). A bulk delete names
 * what goes (#6838): the first five, then "+N more". A connection others use
 * as a jump host (#941) or file-transfer route (#4194, #4380), or that
 * automations and schedules name (#7159), breaks them once the Undo window
 * ends, so the message says so. A bulk or referenced delete always asks; a
 * plain single one offers "Don't ask again".
 */
export function describeConnectionDelete(
  connections: SavedConnection[],
  ids: string[]
): DeleteDescription {
  const bulk = ids.length > 1;
  const nameOf = (id: string) => connections.find((c) => c.id === id)?.name ?? id;
  const details: string[] = [];
  if (bulk) details.push(`${bulkNamesList(ids.map(nameOf))}.`);

  const subject = bulk ? "These connections are" : "This connection is";
  const dependents = findJumpHostDependents(connections, ids);
  if (dependents.length > 0) {
    const names = dependents.map((d) => d.name).join(", ");
    details.push(
      `${subject} used as a jump host by ${dependents.length} other connection(s): ${names}.`
    );
  }
  const routeDependents = findFileRouteDependents(connections, ids);
  if (routeDependents.length > 0) {
    const names = routeDependents.map((d) => d.name).join(", ");
    const also = bulk ? "They are also" : "It is also";
    const lead = dependents.length > 0 ? also : subject;
    details.push(
      `${lead} used as the file-transfer route by ${routeDependents.length} other connection(s): ${names}.`
    );
  }
  // Read at delete time, so the rows don't re-render on automation changes.
  const { automations, schedules } = useAppStore.getState();
  const automationDependents = findAutomationDependents(automations, schedules, ids);
  const automationsReferenced = hasAutomationDependents(automationDependents);
  if (automationsReferenced) details.push(automationDependentsSentence(automationDependents, bulk));

  const referenced = dependents.length > 0 || routeDependents.length > 0 || automationsReferenced;
  return {
    name: bulk ? "" : nameOf(ids[0] ?? ""),
    title: bulk ? deleteTitleMany("connection", ids.length) : undefined,
    details,
    alwaysAsk: bulk || referenced,
  };
}
