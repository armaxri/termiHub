/**
 * Which open tabs can back the dual-pane transfer view's remote pane
 * (#3558): connected, non-local terminal / file-browser tabs whose
 * connection type (or, for an agent session, the agent's session type) has the
 * file-browser capability and whose connection (or agent, #9472) did not opt
 * out of it, plus remote-desktop tabs whose file route is ready (#9290),
 * paired with the route's side channel as **Browse remote files** is.
 */

import type { ConnectionTypeInfo } from "@/services/api";
import { agentFeatureEnabled, type AgentFeatureSource } from "@/utils/agentFeatures";
import { findAgentConnectionType } from "@/utils/agentSessionType";
import type { TabContent } from "@/types/terminal";
import type { FileSideChannel } from "@/types/generated/FileSideChannel";
import { readConfigString } from "@/utils/connectionConfigFields";
import { getTabDisplayTitle } from "@/utils/editorTabTitle";
import { fileBrowserHost } from "@/utils/fileBrowserHost";
import { resolveFeatureEnabled } from "@/utils/featureFlags";

/** One selectable remote for the transfer view. */
export interface TransferRemoteOption {
  /** The tab owning the session. */
  tabId: string;
  /**
   * The option's label in the remote picker: the tab strip's display title
   * (`web-01 (2)` for a twin, #9290), and for a remote desktop the file
   * route (`desk.example · SFTP`).
   */
  title: string;
  /**
   * The line under the label: whose files the pane browses (`user@host
   * (SFTP)`, the route's account), and the tab's kind when a terminal and a
   * file browser of one connection would read the same. `null` when unknown.
   */
  hint: string | null;
  /** The session the pane lists: the tab's own, or the desktop's graphical session. */
  sessionId: string;
  /** Whether the pane lists the tab's session or a remote desktop's file route. */
  kind: "session" | "remote-desktop";
  /** The remote desktop's file route, for a `remote-desktop` option. */
  route?: TransferDesktopRoute;
}

/** A remote desktop's ready file route (#9290): the side channel and its start folder. */
export interface TransferDesktopRoute {
  channel: FileSideChannel;
  /** The route's default folder, where the pane opens. */
  defaultDir: string;
}

/** The part of a remote agent the capability check needs. */
export interface TransferRemoteAgent extends AgentFeatureSource {
  id: string;
  capabilities?: { connectionTypes?: ConnectionTypeInfo[] } | null;
}

const LOCAL_TYPES = new Set(["local", "wsl"]);

function supportsFileBrowser(typeId: string, types: ConnectionTypeInfo[]): boolean {
  return types.find((t) => t.typeId === typeId)?.capabilities.fileBrowser ?? false;
}

function isBrowsableRemote(
  tab: TabContent,
  types: ConnectionTypeInfo[],
  agents: TransferRemoteAgent[]
): boolean {
  if (tab.contentType !== "terminal" && tab.contentType !== "file-browser") return false;
  if (LOCAL_TYPES.has(tab.connectionType)) return false;
  if (!resolveFeatureEnabled(tab.config, "enableFileBrowser", true)) return false;
  if (tab.connectionType === "remote-session") {
    const agentId = readConfigString(tab.config, "agentId");
    const sessionType = readConfigString(tab.config, "sessionType") ?? "local";
    const agent = agents.find((a) => a.id === agentId);
    // The agent's own File browser switch (#9472).
    if (!agentFeatureEnabled(agent, "fileBrowser")) return false;
    // Alias-aware: an agent shell tab says `shell`, the registry `local`.
    const agentTypes = agent?.capabilities?.connectionTypes ?? [];
    return findAgentConnectionType(agentTypes, sessionType)?.capabilities.fileBrowser ?? false;
  }
  return supportsFileBrowser(tab.connectionType, types);
}

/** `user@host`, or the host alone when the account is unknown. */
function routeAccount(channel: FileSideChannel): string {
  return channel.user ? `${channel.user}@${channel.host}` : channel.host;
}

/** The carrier a route's label names: `SFTP` or `agent`. */
function routeCarrier(channel: FileSideChannel): string {
  return channel.kind === "agent" ? "agent" : "SFTP";
}

/** The word a session tab's kind adds when twins would otherwise read the same. */
const KIND_WORDS: Partial<Record<TabContent["contentType"], string>> = {
  terminal: "terminal",
  "file-browser": "file browser",
};

/**
 * The connected tabs that can back the remote pane, in the given order.
 * `desktopRoutes` holds the ready file routes of remote-desktop tabs, by tab
 * id; a remote desktop without one is not listed.
 */
export function transferRemoteOptions(
  tabs: TabContent[],
  types: ConnectionTypeInfo[],
  agents: TransferRemoteAgent[],
  desktopRoutes: Readonly<Record<string, TransferDesktopRoute>> = {}
): TransferRemoteOption[] {
  const options = tabs.flatMap((t): TransferRemoteOption[] => {
    if (!t.sessionId) return [];
    const title = getTabDisplayTitle(t, tabs);
    if (t.contentType === "remote-desktop") {
      const route = desktopRoutes[t.id];
      if (!route) return [];
      return [
        {
          tabId: t.id,
          title: `${title} · ${routeCarrier(route.channel)}`,
          hint: routeAccount(route.channel),
          sessionId: t.sessionId,
          kind: "remote-desktop",
          route,
        },
      ];
    }
    if (!isBrowsableRemote(t, types, agents)) return [];
    // A hostless tab's host label is its own title: no second line then.
    const host = fileBrowserHost("session", t)?.label ?? null;
    return [
      {
        tabId: t.id,
        title,
        hint: host === t.title ? null : host,
        sessionId: t.sessionId,
        kind: "session",
      },
    ];
  });
  // A terminal and a file browser of one connection share a title and host:
  // name the tab's kind so the two rows still differ.
  return options.map((o) => {
    const twin = options.some(
      (other) => other !== o && other.title === o.title && other.hint === o.hint
    );
    const word = KIND_WORDS[tabs.find((t) => t.id === o.tabId)?.contentType ?? "terminal"];
    if (!twin || o.kind !== "session" || !word) return o;
    return { ...o, hint: o.hint ? `${o.hint} · ${word}` : word };
  });
}
