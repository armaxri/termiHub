/**
 * The state of a saved tunnel's or file server's editor tab (#6777).
 *
 * A service tab used to keep one static icon whether its service ran, was
 * reconnecting or had failed. It now carries the terminal tabs' state mark
 * (`STATUS_ICON`) and says the state in its accessible name, in the service's
 * own words ("Shop database, tunnel, error").
 */
import { useAppStore } from "@/store/appStore";
import type { TerminalTab } from "@/types/terminal";
import type { TabStatus } from "@/utils/tabStatus";
import type { TunnelStatus } from "@/types/tunnel";
import type { ServerStatus } from "@/types/embeddedServer";
import {
  serverServiceState,
  serviceStateLabel,
  tunnelServiceState,
  type ServiceState,
} from "@/utils/serviceState";

/** A service tab's state: its mark (none when stopped), word and kind. */
export interface ServiceTabState {
  /** The terminal-tab mark for the state; `undefined` draws none. */
  status: TabStatus | undefined;
  /** The service's own word for the state ("Error", "Reconnecting", …). */
  word: string;
  /** What the tab edits, as read in its accessible name. */
  kind: "tunnel" | "file server";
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
  // Its agent is gone: unplugged, not failed.
  notReachable: "disconnected",
};

/** The raw state maps the tab reads, as kept in the app store. */
export interface ServiceStateMaps {
  tunnelStates: Record<string, { status: TunnelStatus }>;
  serverStates: Record<string, { status: ServerStatus }>;
}

/**
 * The state of `tab` when it edits a saved tunnel or file server, else `null`
 * (any other tab, or the editor of a service not saved yet).
 */
export function serviceTabState(
  tab: Pick<TerminalTab, "contentType" | "tunnelEditorMeta" | "serverEditorMeta">,
  maps: ServiceStateMaps
): ServiceTabState | null {
  let state: ServiceState;
  let kind: ServiceTabState["kind"];
  if (tab.contentType === "tunnel-editor" && tab.tunnelEditorMeta?.tunnelId) {
    state = tunnelServiceState(maps.tunnelStates[tab.tunnelEditorMeta.tunnelId]?.status);
    kind = "tunnel";
  } else if (tab.contentType === "server-editor" && tab.serverEditorMeta?.serverId) {
    state = serverServiceState(maps.serverStates[tab.serverEditorMeta.serverId]?.status);
    kind = "file server";
  } else {
    return null;
  }
  return { status: SERVICE_TAB_STATUS[state], word: serviceStateLabel(state), kind };
}

/** The tab's accessible name: its title, what it edits and the state. */
export function serviceTabLabel(title: string, state: ServiceTabState): string {
  return `${title}, ${state.kind}, ${state.word.toLowerCase()}`;
}

/**
 * Every service's raw state, live from the app store, for a caller that asks
 * {@link serviceTabState} about many tabs (the tab strip and its list, #6784).
 */
export function useServiceStateMaps(): ServiceStateMaps {
  const tunnelStates = useAppStore((s) => s.tunnelStates);
  const serverStates = useAppStore((s) => s.embeddedServerStates);
  return { tunnelStates, serverStates };
}

/** {@link serviceTabState} of `tab`, live from the app store. */
export function useServiceTabState(
  tab: Pick<TerminalTab, "contentType" | "tunnelEditorMeta" | "serverEditorMeta">
): ServiceTabState | null {
  const tunnelId = tab.contentType === "tunnel-editor" ? tab.tunnelEditorMeta?.tunnelId : null;
  const serverId = tab.contentType === "server-editor" ? tab.serverEditorMeta?.serverId : null;
  // Select only this tab's status, so other services' changes do not re-render it.
  const tunnelStatus = useAppStore((s) =>
    tunnelId ? s.tunnelStates[tunnelId]?.status : undefined
  );
  const serverStatus = useAppStore((s) =>
    serverId ? s.embeddedServerStates[serverId]?.status : undefined
  );
  return serviceTabState(tab, {
    tunnelStates: tunnelId && tunnelStatus ? { [tunnelId]: { status: tunnelStatus } } : {},
    serverStates: serverId && serverStatus ? { [serverId]: { status: serverStatus } } : {},
  });
}
