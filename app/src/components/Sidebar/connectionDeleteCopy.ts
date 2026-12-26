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
import { countOf, joinWordsCapped, quoteName } from "@/utils/joinWords";
import type { WorkspaceSummary } from "@/types/workspace";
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
 * automations and schedules name (#7159), or that saved workspaces open
 * (#8957), breaks them once the Undo window ends, so the message says so.
 * A bulk or referenced delete always asks; a plain single one offers "Don't
 * ask again".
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
    details.push(`${subject} used as a jump host by ${otherConnections(dependents)}.`);
  }
  const routeDependents = findFileRouteDependents(connections, ids);
  if (routeDependents.length > 0) {
    const also = bulk ? "They are also" : "It is also";
    const lead = dependents.length > 0 ? also : subject;
    details.push(
      `${lead} used as the file-transfer route by ${otherConnections(routeDependents)}.`
    );
  }
  // Read at delete time, so the rows don't re-render on automation changes.
  const { automations, schedules, workspaces } = useAppStore.getState();
  const automationDependents = findAutomationDependents(automations, schedules, ids);
  const automationsReferenced = hasAutomationDependents(automationDependents);
  if (automationsReferenced) details.push(automationDependentsSentence(automationDependents, bulk));
  const workspaceSentence = workspaceDependentsSentence(workspaces, ids, bulk);
  if (workspaceSentence) details.push(workspaceSentence);

  const referenced =
    dependents.length > 0 ||
    routeDependents.length > 0 ||
    automationsReferenced ||
    workspaceSentence !== null;
  return {
    name: bulk ? "" : nameOf(ids[0] ?? ""),
    title: bulk ? deleteTitleMany("connection", ids.length) : undefined,
    details,
    alwaysAsk: bulk || referenced,
  };
}

/**
 * The connections that use a deleted one, as its confirm names them (#9022):
 * `1 other connection: “app”`, `5 other connections: “a”, “b” and 3 more`.
 * The count says one or many in plain words, and the names are capped the way
 * every bulk confirm caps them ({@link joinWordsCapped}).
 */
function otherConnections(dependents: readonly { name: string }[]): string {
  const names = joinWordsCapped(dependents.map((d) => quoteName(d.name)));
  return `${countOf(dependents.length, "other connection")}: ${names}`;
}

/**
 * The delete confirm's sentence about the saved workspaces that open one of
 * `ids` (#8957): "Workspace “Release night” opens it." Their tabs then show as
 * a deleted connection's placeholder. `null` when no workspace opens them.
 */
export function workspaceDependentsSentence(
  workspaces: readonly WorkspaceSummary[],
  ids: readonly string[],
  bulk: boolean
): string | null {
  const using = workspaces.filter((w) => w.connectionRefs?.some((ref) => ids.includes(ref)));
  if (using.length === 0) return null;
  const names = joinWordsCapped(using.map((w) => quoteName(w.name)));
  const one = using.length === 1;
  return `${one ? "Workspace" : "Workspaces"} ${names} ${one ? "opens" : "open"} ${bulk ? "them" : "it"}.`;
}
