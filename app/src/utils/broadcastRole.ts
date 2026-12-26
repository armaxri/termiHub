/**
 * The one broadcast-role decision (#9114). Every broadcast cue (the tab badge,
 * the panel ring, the toolbar chip, the pane notice on a target and the
 * status-bar rows) reads a tab's role from here, so no two surfaces can
 * disagree about where typed input goes.
 *
 * Input is broadcast only from the **source** tab. Typing in any other tab, a
 * target included, reaches that one terminal. A target that is not connected
 * is skipped by the fan-out, so it has its own role.
 */

import { t, tf } from "@/i18n/catalog";
import type { BroadcastScope, ConnectionType } from "@/types/terminal";

/**
 * A tab's part in the active broadcast:
 * - `source`: what you type here is sent to every connected member.
 * - `target`: a connected member; it receives what is typed in the source.
 * - `target-offline`: a member that is not connected; the fan-out skips it.
 * - `none`: no broadcast runs, or the tab is not a member.
 */
export type BroadcastRole = "source" | "target" | "target-offline" | "none";

/** What the role decision reads: the broadcast membership plus the connected subset. */
export interface BroadcastRoleState {
  active: boolean;
  sourceTabId: string | null;
  /** Every member, the source included. */
  targetTabIds: ReadonlySet<string>;
  /** The members the fan-out reaches (`getBroadcastTargetTabIds`). */
  connectedTabIds: ReadonlySet<string>;
}

/**
 * The broadcast role of `tabId`.
 *
 * @param tabId The tab (`null` for an empty panel, which has no role).
 * @param state The broadcast membership and its connected subset.
 */
export function broadcastRoleOf(tabId: string | null, state: BroadcastRoleState): BroadcastRole {
  if (!state.active || !tabId) return "none";
  if (tabId === state.sourceTabId) return "source";
  if (!state.targetTabIds.has(tabId)) return "none";
  return state.connectedTabIds.has(tabId) ? "target" : "target-offline";
}

/** How many members the broadcast reaches: connected members of all members, source included. */
export interface BroadcastReach {
  connected: number;
  total: number;
}

/** Count the broadcast's reach (`{0, 0}` while inactive). */
export function broadcastReach(state: BroadcastRoleState): BroadcastReach {
  if (!state.active) return { connected: 0, total: 0 };
  const members = new Set(state.targetTabIds);
  if (state.sourceTabId) members.add(state.sourceTabId);
  let connected = 0;
  for (const id of members) if (state.connectedTabIds.has(id)) connected++;
  return { connected, total: members.size };
}

/** Everything a tab's broadcast badge needs to name itself. */
export interface BroadcastCue {
  role: BroadcastRole;
  /** The source tab's title, named by the target badge and the notice. */
  sourceTitle: string;
  /** The broadcast's reach, counted by the source badge. */
  reach: BroadcastReach;
}

/** "1 terminal" / "3 terminals". */
function terminalCount(n: number): string {
  return n === 1 ? t("broadcast.terminals.one") : tf("broadcast.terminals.other", { count: n });
}

/** The badge's accessible name (its tooltip says the same), or `""` for `none`. */
export function broadcastBadgeLabel(cue: BroadcastCue): string {
  switch (cue.role) {
    case "source":
      return tf("broadcast.badge.source", { terminals: terminalCount(cue.reach.connected) });
    case "target":
      return tf("broadcast.badge.target", { source: cue.sourceTitle });
    case "target-offline":
      return t("broadcast.badge.targetOffline");
    case "none":
      return "";
  }
}

/** A member row's description in the status-bar list (and any other member list). */
export function broadcastRoleDescription(role: BroadcastRole): string {
  switch (role) {
    case "source":
      return t("broadcast.row.source");
    case "target":
      return t("broadcast.row.target");
    case "target-offline":
      return t("broadcast.row.targetOffline");
    case "none":
      return "";
  }
}

/**
 * The toolbar chip's label while broadcast runs: "Broadcasting" on the source,
 * "Broadcasting from “source”" on every other tab, where typing is not broadcast.
 */
export function broadcastChipLabel(role: BroadcastRole, sourceTitle: string): string {
  return role === "source"
    ? t("terminalToolbar.chip.broadcast")
    : tf("terminalToolbar.chip.broadcastFrom", { source: sourceTitle });
}

/** The status-bar pill's tone: all reached, some not connected, none connected. */
export type BroadcastPillTone = "ok" | "partial" | "none";

/** The status-bar pill's label, tooltip and tone for a reach. */
export interface BroadcastPill {
  label: string;
  tooltip: string;
  tone: BroadcastPillTone;
}

/** Word the status-bar pill: "Broadcast (4 terminals)", "(2/4 connected)" or "(0/4 connected)". */
export function broadcastPill(reach: BroadcastReach): BroadcastPill {
  const { connected, total } = reach;
  if (connected === 0) {
    return {
      label: tf("broadcast.pill.partial", { connected, total }),
      tooltip: t("broadcast.pill.noneTooltip"),
      tone: "none",
    };
  }
  if (connected < total) {
    return {
      label: tf("broadcast.pill.partial", { connected, total }),
      tooltip: tf("broadcast.pill.partialTooltip", { connected, total }),
      tone: "partial",
    };
  }
  return {
    label: tf("broadcast.pill.all", { terminals: terminalCount(total) }),
    tooltip: t("broadcast.pill.allTooltip"),
    tone: "ok",
  };
}

/**
 * The one broadcast count of the scope dialog (#9116): connected receivers,
 * the source included, as the scope options and the Start button show it,
 * "(3)", plus "+1 not connected" when members would be skipped.
 */
export function broadcastScopeCount(reach: BroadcastReach): string {
  const offline = reach.total - reach.connected;
  return offline > 0
    ? tf("broadcast.scope.countOffline", { connected: reach.connected, offline })
    : tf("broadcast.scope.count", { connected: reach.connected });
}

/**
 * The running broadcast's scope, as the status-bar menu names it: "Scope:
 * All terminals in this tab group", "… All in this panel", or "… Custom
 * selection" (a picked or saved selection, or a derived scope after a manual
 * Add / Remove, #9165; new terminals do not join it).
 */
export function broadcastScopeLabel(scope: BroadcastScope): string {
  if (scope === "panel") return t("broadcast.activeScope.panel");
  if (scope === "custom") return t("broadcast.activeScope.custom");
  return t("broadcast.activeScope.all");
}

/** What a scope would reach if started now: `members` plus the source, from the connected set. */
export function previewBroadcastRoles(
  sourceTabId: string | null,
  members: Iterable<string>,
  connectedTabIds: ReadonlySet<string>
): BroadcastRoleState {
  return {
    active: sourceTabId !== null,
    sourceTabId,
    targetTabIds: new Set(members),
    connectedTabIds,
  };
}

/** Short, human-readable label for a terminal's connection type (SSH/local/…). */
const TYPE_LABELS: Record<string, string> = {
  ssh: "SSH",
  local: "local",
  serial: "serial",
  telnet: "telnet",
  docker: "docker",
  remote: "remote",
  "remote-session": "remote",
};

/** A broadcast member row's connection type (#9116): "SSH", "local", … */
export function broadcastTypeLabel(type: ConnectionType): string {
  return TYPE_LABELS[type] ?? String(type);
}
