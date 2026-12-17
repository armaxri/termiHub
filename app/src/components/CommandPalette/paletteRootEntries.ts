import { openSessionIn, type OpenTabPlace } from "@/store/openTabPlaces";
import type { Automation } from "@/types/generated/Automation";
import type { SavedConnection } from "@/types/connection";
import type { WorkspaceSummary } from "@/types/workspace";
import { readConfigString } from "@/utils/connectionConfigFields";
import type { LocalProcessSwitches } from "@/utils/localProcessGate";
import {
  missingCalleeNotice,
  missingCalleeNoticeShort,
  runBlockedReason,
  runBlockedShort,
} from "@/utils/runBlocked";
import { paletteSettings } from "./paletteSettings";
import type { PaletteEntry } from "./paletteEntry";

/*
 * The root list's entries besides commands, services and open tabs: saved
 * connections, automations, the broadcast entry, workspaces and settings.
 */

/** Saved connections, each with its open session tab, if any (#7930). */
export function connectionEntries(
  connections: readonly SavedConnection[],
  tabPlaces: readonly OpenTabPlace[],
  activeTabGroupId: string
): PaletteEntry[] {
  return connections.map((conn) => ({
    kind: "connection",
    key: `connection:${conn.id}`,
    label: conn.name,
    host: readConfigString(conn.config, "host") ?? "",
    connection: conn,
    openTab: openSessionIn(tabPlaces, activeTabGroupId, conn.id),
  }));
}

/**
 * What else an automation is found by: the verb, and what it was called before
 * macros and workflows became automations (#5818, maintainer decision), so an old
 * habit still works. Never shown.
 */
function automationAliases({ name, tags }: Pick<Automation, "name" | "tags">): string[] {
  return [`Run automation: ${name}`, `Run macro: ${name}`, `Run workflow: ${name}`, ...tags];
}

/** Every automation, with why it cannot run, if it cannot (#5519, #6937). */
export function automationEntries(
  automations: readonly Automation[],
  localSwitches: LocalProcessSwitches
): PaletteEntry[] {
  const resolveAutomation = (id: string) => automations.find((x) => x.id === id);
  return automations.map((a) => {
    const notice = missingCalleeNotice(a, resolveAutomation);
    return {
      kind: "automation",
      key: `automation:${a.id}`,
      label: a.name,
      aliases: automationAliases(a),
      automationId: a.id,
      automation: a,
      triggersOff: a.triggers.length > 0 && a.triggersEnabled === false,
      blocked: runBlockedReason(a, resolveAutomation, localSwitches),
      blockedShort: runBlockedShort(a, resolveAutomation, localSwitches),
      notice: notice ? missingCalleeNoticeShort(notice) : null,
    };
  });
}

/**
 * "Run automation on broadcast group…" (#3430), only while broadcasting;
 * disabled when the group has no connected terminal or there is no
 * automation to pick.
 */
export function broadcastEntries(
  broadcasting: boolean,
  connectedCount: () => number,
  automationCount: number
): PaletteEntry[] {
  if (!broadcasting) return [];
  const count = connectedCount();
  const noun = count === 1 ? "terminal" : "terminals";
  return [
    {
      kind: "broadcast",
      key: "broadcast",
      label: `Run automation on broadcast group (${count} ${noun})…`,
      aliases: ["Run macro on broadcast group", "Run workflow on broadcast group"],
      available: count > 0 && automationCount > 0,
      unavailableReason:
        count === 0 ? "No connected terminals in the broadcast group" : "No automations to run",
    },
  ];
}

/** Saved workspaces, found by name or by "Launch workspace: <name>" (#5530). */
export function workspaceEntries(workspaces: readonly WorkspaceSummary[]): PaletteEntry[] {
  return workspaces.map((ws) => ({
    kind: "workspace",
    key: `workspace:${ws.id}`,
    label: ws.name,
    searchText: `Launch workspace: ${ws.name}`,
    workspaceId: ws.id,
  }));
}

/** Every setting, found by a search (#6675). */
export function settingEntries(experimental: boolean): PaletteEntry[] {
  return paletteSettings(experimental).map((setting) => ({ kind: "setting", ...setting }));
}
