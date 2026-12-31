import type { OpenTabPlace } from "@/store/openTabPlaces";
import type { Automation } from "@/types/generated/Automation";
import type { SavedConnection } from "@/types/connection";
import { readConfigString } from "@/utils/connectionConfigFields";
import type { AgentFavoriteCandidate } from "@/utils/connectionFavorites";
import { AppWindow, Layers, Plus } from "lucide-react";
import type { TabGroupChoice, TabGroupMoveTarget } from "@/utils/tabGroupMove";
import type { MoveWindowTarget, WindowInfo } from "@/types/window";
import { buildWindowPickerEntries, windowPickerHint } from "@/utils/windowPicker";
import type { PaletteEntry } from "./paletteEntry";

/*
 * The entries of the palette's sub-pickers (#3430, #7099, #7230, #7930), and
 * the open tabs the root list shares with "Go to tab…".
 */

/** Open tabs (#7930), the one the user is on last: going there does nothing. */
export function tabEntries(
  tabPlaces: readonly OpenTabPlace[],
  connections: readonly SavedConnection[]
): PaletteEntry[] {
  return [...tabPlaces.filter((p) => !p.current), ...tabPlaces.filter((p) => p.current)].map(
    (place) => {
      const connectionName = connections.find((c) => c.id === place.tab.connectionId)?.name;
      return {
        kind: "tab",
        key: `tab:${place.tab.id}`,
        label: place.title,
        aliases: connectionName && connectionName !== place.title ? [connectionName] : [],
        place,
      };
    }
  );
}

/** "Run automation on broadcast group": every automation, to pick one. */
export function broadcastPickEntries(automations: readonly Automation[]): PaletteEntry[] {
  return automations.map((a) => ({
    kind: "broadcast-pick",
    key: `broadcast-pick:${a.id}`,
    label: a.name,
    automationId: a.id,
  }));
}

/**
 * "Toggle favorite…": saved connections, then those saved on remote agents
 * with the agent's name (#7237); starred first, so the ones to remove are at
 * hand (#7230).
 */
export function favoritePickEntries(
  connections: readonly SavedConnection[],
  agentCandidates: readonly AgentFavoriteCandidate[]
): PaletteEntry[] {
  const picks: { starred: boolean; entry: PaletteEntry }[] = [
    ...connections.map((conn) => ({
      starred: conn.favorite === true,
      entry: {
        kind: "connection" as const,
        key: `favorite:${conn.id}`,
        label: conn.name,
        host: readConfigString(conn.config, "host") ?? "",
        connection: conn,
      },
    })),
    ...agentCandidates.map((candidate) => ({
      starred: candidate.starred,
      entry: {
        kind: "agent-favorite" as const,
        key: `favorite:${candidate.key}`,
        label: candidate.details.name,
        agentName: candidate.agent.name,
        agentId: candidate.agent.id,
        definitionId: candidate.definitionId,
        details: candidate.details,
        starred: candidate.starred,
      },
    })),
  ];
  return picks.sort((a, b) => Number(b.starred) - Number(a.starred)).map((pick) => pick.entry);
}

/** "Browse files on…": the saved connections that browse files (#7099). */
export function browseFilesEntries(browsable: readonly SavedConnection[]): PaletteEntry[] {
  return browsable.map((conn) => ({
    kind: "connection",
    key: `browse-files:${conn.id}`,
    label: conn.name,
    host: readConfigString(conn.config, "host") ?? "",
    connection: conn,
  }));
}

/**
 * A window picker's rows (#8698, #9476): a new window, then every other open
 * window by its name and hint, as the "Move … to window ▸" submenus list them.
 * `prefix` keys the rows ("move-all-tabs:new", "move-tab:win-3").
 */
function windowTargetEntries(
  prefix: string,
  windows: readonly WindowInfo[],
  currentWindowLabel: string,
  move: (target: MoveWindowTarget) => void
): PaletteEntry[] {
  const others = buildWindowPickerEntries(windows, currentWindowLabel).filter(
    (entry) => !entry.isCurrent
  );
  return [
    {
      kind: "command",
      key: `${prefix}:new`,
      label: "New window",
      accelerator: null,
      available: true,
      aliases: [],
      icon: Plus,
      run: () => move({ kind: "new" }),
    },
    ...others.map(
      (entry): PaletteEntry => ({
        kind: "command",
        key: `${prefix}:${entry.label}`,
        label: entry.name,
        accelerator: null,
        available: true,
        aliases: entry.activeTabTitle ? [entry.activeTabTitle] : [],
        icon: AppWindow,
        description: windowPickerHint(entry) ?? undefined,
        run: () => move({ kind: "existing", label: entry.label }),
      })
    ),
  ];
}

/** "Move all tabs to window…" (#8698): where this window's tabs go. */
export function moveAllTabsEntries(
  windows: readonly WindowInfo[],
  currentWindowLabel: string,
  move: (target: MoveWindowTarget) => void
): PaletteEntry[] {
  return windowTargetEntries("move-all-tabs", windows, currentWindowLabel, move);
}

/** "Move tab to window…" (#9476): where the active tab goes. */
export function moveTabEntries(
  windows: readonly WindowInfo[],
  currentWindowLabel: string,
  move: (target: MoveWindowTarget) => void
): PaletteEntry[] {
  return windowTargetEntries("move-tab", windows, currentWindowLabel, move);
}

/**
 * "Move tab to tab group…" (#9418): the window's other tab groups by name,
 * then "New tab group"; the tab menu's "Move to ▸" lists the same groups (#9916).
 */
export function moveTabToGroupEntries(
  groups: readonly TabGroupChoice[],
  move: (target: TabGroupMoveTarget) => void
): PaletteEntry[] {
  return [
    ...groups.map(
      (group): PaletteEntry => ({
        kind: "command",
        key: `move-tab-to-group:${group.id}`,
        label: group.name,
        accelerator: null,
        available: true,
        aliases: [],
        icon: Layers,
        run: () => move({ kind: "existing", groupId: group.id }),
      })
    ),
    {
      kind: "command",
      key: "move-tab-to-group:new",
      label: "New tab group",
      accelerator: null,
      available: true,
      aliases: [],
      icon: Plus,
      run: () => move({ kind: "new" }),
    },
  ];
}
