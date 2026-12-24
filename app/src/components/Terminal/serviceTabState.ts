/**
 * The state of a saved tunnel's or file server's editor tab (#6777).
 *
 * A service tab used to keep one static icon whether its service ran, was
 * reconnecting or had failed. It now carries the terminal tabs' state mark
 * (`STATUS_ICON`) and says the state in its accessible name, in the service's
 * own words ("Shop database, tunnel, error").
 *
 * A network tool tab shows its run the same way (#7088): running, done (until
 * its tab is shown) or failed ("Ping: db1, running").
 */
import { useAppStore } from "@/store/appStore";
import type { ServiceKindType } from "@/utils/serviceKindIcons";
import type { TerminalTab } from "@/types/terminal";
import type { TabStatus } from "@/utils/tabStatus";
import type { TunnelConfig, TunnelStats, TunnelStatus } from "@/types/tunnel";
import { t } from "@/i18n/catalog";
import { combinedPairStatus, findCompanion } from "@/utils/tunnelChain";
import type { ServerStatus } from "@/types/embeddedServer";
import {
  serverServiceState,
  serviceStateLabel,
  tunnelServiceState,
  type ServiceState,
} from "@/utils/serviceState";
import {
  useNetworkToolRunStates,
  type NetworkToolRunState,
} from "@/components/NetworkTools/networkToolRunState";

/** A service tab's state: its mark (none when stopped), word and kind. */
export interface ServiceTabState {
  /** The terminal-tab mark for the state; `undefined` draws none. */
  status: TabStatus | undefined;
  /** The service's own word for the state ("Error", "Reconnecting", …). */
  word: string;
  /**
   * What the tab edits, as read in its accessible name; `null` for a network
   * tool tab, whose title already names the tool ("Ping: db1").
   */
  kind: "tunnel" | "file server" | null;
}

/**
 * The tab vocabulary for each service state. Only running, on-its-way and
 * failed states get a mark; a stopped or waiting service, which needs nothing,
 * shows none, so a mark always means "look here".
 */
export const SERVICE_TAB_STATUS: Record<ServiceState, TabStatus | undefined> = {
  stopped: undefined,
  waiting: undefined,
  starting: "connecting",
  running: "connected",
  reconnecting: "connecting",
  stopping: "connecting",
  error: "failed",
  needsConnection: "failed",
  // Its agent is out of reach: a lost link (wifi-off, #8279), not failed.
  notReachable: "disconnected",
};

/**
 * The tab vocabulary for a network tool's run (#7088): the terminal tabs'
 * spinner while it runs, a check once it finished, the warning mark on failure.
 */
export const NETWORK_TOOL_TAB_STATUS: Record<
  NetworkToolRunState,
  { status: TabStatus; word: string }
> = {
  running: { status: "connecting", word: "Running" },
  done: { status: "finished", word: "Done" },
  failed: { status: "failed", word: "Failed" },
};

/** The raw state maps the tab reads, as kept in the app store. */
export interface ServiceStateMaps {
  /** Each tunnel's status and, while it runs, how often its target refused. */
  tunnelStates: Record<string, { status: TunnelStatus; stats?: Pick<TunnelStats, "refused"> }>;
  /** The saved tunnels, for a chained pair's hop (#8414). */
  tunnels?: readonly Pick<TunnelConfig, "id" | "companionOf">[];
  serverStates: Record<string, { status: ServerStatus }>;
  /** Each network tool tab's run state, by tab id (#7088). */
  networkToolRunStates?: Record<string, NetworkToolRunState>;
}

/** The tab fields {@link serviceTabState} reads. */
type ServiceTabFields = Pick<TerminalTab, "contentType" | "tunnelEditorMeta" | "serverEditorMeta"> &
  Partial<Pick<TerminalTab, "id">>;

/**
 * The state of `tab` when it edits a saved tunnel or file server, or is a
 * network tool tab with a run to show (#7088), else `null` (any other tab, the
 * editor of a service not saved yet, or a tool tab with nothing to show).
 */
export function serviceTabState(
  tab: ServiceTabFields,
  maps: ServiceStateMaps
): ServiceTabState | null {
  if (tab.contentType === "network-diagnostic") {
    const run = tab.id ? maps.networkToolRunStates?.[tab.id] : undefined;
    return run ? { ...NETWORK_TOOL_TAB_STATUS[run], kind: null } : null;
  }
  let state: ServiceState;
  let kind: ServiceTabState["kind"];
  if (tab.contentType === "tunnel-editor" && tab.tunnelEditorMeta?.tunnelId) {
    const id = tab.tunnelEditorMeta.tunnelId;
    state = tunnelServiceState(maps.tunnelStates[id]?.status);
    kind = "tunnel";
    const warns = state === "running" ? runningTunnelWarning(id, maps) : undefined;
    if (warns) return { status: "degraded", word: warns, kind };
  } else if (tab.contentType === "server-editor" && tab.serverEditorMeta?.serverId) {
    state = serverServiceState(maps.serverStates[tab.serverEditorMeta.serverId]?.status);
    kind = "file server";
  } else {
    return null;
  }
  return { status: SERVICE_TAB_STATUS[state], word: serviceStateLabel(state), kind };
}

/**
 * What a running tunnel's tab warns of (#8414), as its row's warning mark does:
 * its target refuses connections, or its chained pair does not work on this
 * computer. `undefined` when it simply runs.
 */
function runningTunnelWarning(id: string, maps: ServiceStateMaps): string | undefined {
  if ((maps.tunnelStates[id]?.stats?.refused ?? 0) > 0) return t("service.tab.targetRefused");
  const hop = maps.tunnels?.find((tunnel) => tunnel.companionOf === id);
  if (!hop) return undefined;
  const pair = combinedPairStatus(
    "connected",
    maps.tunnelStates[hop.id]?.status ?? "disconnected",
    true
  );
  return pair === "degraded" ? t("service.tab.notHere") : undefined;
}

/** The tab's accessible name: its title, what it edits and the state. */
export function serviceTabLabel(title: string, state: ServiceTabState): string {
  const kind = state.kind ? `${state.kind}, ` : "";
  return `${title}, ${kind}${state.word.toLowerCase()}`;
}

/**
 * Every service's raw state, live from the app store, for a caller that asks
 * {@link serviceTabState} about many tabs (the tab strip and its list, #6784).
 */
export function useServiceStateMaps(): ServiceStateMaps {
  const tunnelStates = useAppStore((s) => s.tunnelStates);
  const tunnels = useAppStore((s) => s.tunnels);
  const serverStates = useAppStore((s) => s.embeddedServerStates);
  const networkToolRunStates = useNetworkToolRunStates((s) => s.states);
  return { tunnelStates, tunnels, serverStates, networkToolRunStates };
}

/** {@link serviceTabState} of `tab`, live from the app store. */
export function useServiceTabState(tab: ServiceTabFields): ServiceTabState | null {
  const tunnelId = tab.contentType === "tunnel-editor" ? tab.tunnelEditorMeta?.tunnelId : null;
  const serverId = tab.contentType === "server-editor" ? tab.serverEditorMeta?.serverId : null;
  // Select only this tab's status, so other services' changes do not re-render it.
  const tunnelStatus = useAppStore((s) =>
    tunnelId ? s.tunnelStates[tunnelId]?.status : undefined
  );
  // What its row warns of while it runs (#8414): refusals and its hop's status.
  const tunnelRefused = useAppStore((s) =>
    tunnelId ? s.tunnelStates[tunnelId]?.stats?.refused : undefined
  );
  const hopId = useAppStore((s) => (tunnelId ? findCompanion(s.tunnels, tunnelId)?.id : undefined));
  const hopStatus = useAppStore((s) => (hopId ? s.tunnelStates[hopId]?.status : undefined));
  const serverStatus = useAppStore((s) =>
    serverId ? s.embeddedServerStates[serverId]?.status : undefined
  );
  const toolTabId = tab.contentType === "network-diagnostic" ? tab.id : undefined;
  const toolRun = useNetworkToolRunStates((s) => (toolTabId ? s.states[toolTabId] : undefined));
  return serviceTabState(tab, {
    networkToolRunStates: toolTabId && toolRun ? { [toolTabId]: toolRun } : {},
    tunnelStates: {
      ...(tunnelId && tunnelStatus
        ? { [tunnelId]: { status: tunnelStatus, stats: { refused: tunnelRefused } } }
        : {}),
      ...(hopId && hopStatus ? { [hopId]: { status: hopStatus } } : {}),
    },
    tunnels: tunnelId && hopId ? [{ id: hopId, companionOf: tunnelId }] : [],
    serverStates: serverId && serverStatus ? { [serverId]: { status: serverStatus } } : {},
  });
}

/**
 * The kind of service a tunnel's or file server's editor tab edits (#8198), so
 * the tab draws the glyph its row and New ▾ entry draw: the kind chosen for a
 * new one, else the saved service's, live from the app store.
 */
export function useServiceTabKind(tab: ServiceTabFields): ServiceKindType | undefined {
  const tunnelId = tab.contentType === "tunnel-editor" ? tab.tunnelEditorMeta?.tunnelId : null;
  const serverId = tab.contentType === "server-editor" ? tab.serverEditorMeta?.serverId : null;
  const saved = useAppStore((s) =>
    tunnelId
      ? s.tunnels.find((t) => t.id === tunnelId)?.tunnelType.type
      : serverId
        ? s.embeddedServers.find((e) => e.id === serverId)?.serverType
        : undefined
  );
  if (tab.contentType === "tunnel-editor") return saved ?? tab.tunnelEditorMeta?.tunnelType;
  if (tab.contentType === "server-editor") return saved ?? tab.serverEditorMeta?.serverType;
  return undefined;
}
