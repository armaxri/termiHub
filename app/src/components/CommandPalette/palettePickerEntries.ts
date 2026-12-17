import type { OpenTabPlace } from "@/store/openTabPlaces";
import type { Automation } from "@/types/generated/Automation";
import type { SavedConnection } from "@/types/connection";
import { readConfigString } from "@/utils/connectionConfigFields";
import type { AgentFavoriteCandidate } from "@/utils/connectionFavorites";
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
