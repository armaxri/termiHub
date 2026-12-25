import { showTabInWindow } from "@/utils/showTabInWindow";
import { Fragment, useEffect, useState, useCallback, useMemo, useRef } from "react";
import { ServiceRemedies } from "@/components/ServiceActivity/ServiceRemedies";
import { serviceFails, serviceLeadStep, type ServiceModel } from "@/utils/serviceModel";
import { failingGlyph } from "@/components/Sidebar/wordMark";
import { useServiceEntries } from "@/components/ServicesSidebar/useServiceEntries";
import { useServiceLifecycleConfirm } from "@/hooks/useServiceLifecycleConfirm";
import { serviceTrafficLine } from "@/utils/serviceTraffic";
import {
  AppWindow,
  ArrowDownUp,
  Check,
  Download,
  HardDrive,
  Loader2,
  MonitorCog,
  MonitorStop,
  Package,
  Pause,
  Play,
  Power,
  Server,
  Terminal,
  Timer,
  Upload,
} from "lucide-react";
import { ConnectionTypeIcon } from "@/utils/connectionIcons";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { NETWORK_TOOL_ICON } from "@/components/NetworkTools/networkToolIcon";
import { ServiceKindGlyph } from "@/components/ServiceListItem/ServiceKindGlyph";
import {
  Modal,
  Button,
  Tooltip,
  Progress,
  ConfirmDialog,
  EmptyState,
  toast,
  useModalPortalContainer,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItemIndicator,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  StopIcon,
} from "@/components/ui";
import { formatBytes } from "@/utils/formatters";
import {
  resolveTunnelHost,
  isAgentHost,
  tunnelHostBadge,
  tunnelHostMachine,
} from "@/utils/tunnelHost";
import {
  isServiceActive,
  serverServiceState,
  serviceReason,
  serviceStateLabel,
  tunnelServiceState,
} from "@/utils/serviceState";
import { findCompanion, isCompanion, orderTunnelRows } from "@/utils/tunnelChain";
import { lookRank, standaloneServiceNames } from "@/utils/serviceRows";
import { connectionStateLabel } from "@/utils/statusLabel";
import { inKeyOrder, problemsFirstKeys } from "./serviceRowOrder";
import type { TransferState } from "@/types/connection";
import type { MonitoringEntry } from "@/types/monitoring";
import { monitorOfflineLabel, monitorOfflineReasonText } from "@/utils/monitorStatusReason";
import { MONITORING_INTERVAL_OPTIONS, DEFAULT_MONITORING_INTERVAL_MS } from "@/types/monitoring";
import { useAppStore } from "@/store/appStore";
import {
  groupRenderTree,
  useActiveTabGroupId,
  useLayoutRenderTree,
  useLayoutTabGroups,
} from "@/store/layoutSelectors";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useProjectedMonitors } from "@/store/useProjectedMonitors";
import { MonitorRunLocation } from "./MonitorRunLocation";
import { useProjectedSessionLifecycleMaps } from "@/store/useSessionLifecycle";
import { getAllLeaves } from "@/utils/panelTree";
import {
  listLocalSessions,
  listAgentSessions,
  closeTerminal,
  closeAgentSession,
  cancelConnecting,
  cancelConnectAgent,
  pruneDeadAgents,
  xServerStatus,
  xServerStop,
  listSessionOwners,
  LocalSessionInfo,
  AgentSessionInfo,
} from "@/services/api";
import {
  networkHttpMonitorStop,
  networkHttpMonitorStopAll,
  networkHttpMonitorList,
} from "@/services/networkApi";
import { frontendError, frontendLog } from "@/utils/frontendLog";
import { t, tf } from "@/i18n/catalog";
import { XServerStatusReport } from "@/types/xserver";
import { hostChoice } from "@/utils/hostChoice";
import { PROTOCOL_LABELS } from "@/types/embeddedServer";
import { resolveAgentUpdateState } from "@/utils/agentVersion";
import { useDesktopVersion } from "@/hooks/useDesktopVersion";
import { useWindowInfo } from "@/hooks/useWindowInfo";
import { windowDisplayName } from "@/utils/windowPicker";
import { AgentVersionBadge } from "@/components/AgentVersionBadge/AgentVersionBadge";
import { XServerSetupDialog } from "./XServerSetupDialog";
import { X11ForwardingChip } from "./X11ForwardingChip";
import { ConfirmStopSessionDialog } from "@/components/Sidebar/ConfirmStopSessionDialog";
import {
  ConfirmAgentShutdownDialog,
  type PendingAgentShutdown,
} from "@/components/Sidebar/ConfirmAgentShutdownDialog";
import { readAgentShutdownImpact, toastAgentShutdown } from "@/components/Sidebar/agentShutdown";
import { errorMessage } from "@/utils/errorMessage";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./OpenConnectionsModal.css";
import { CutName } from "@/components/ui/TruncatedText";
import { quoteName } from "@/utils/joinWords";

/** An HTTP monitor draws the HTTP monitor tool's glyph, as in Network tools (#8202). */
const HttpMonitorIcon = NETWORK_TOOL_ICON["http-monitor"];

interface OpenConnectionsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface AgentSessionsState {
  [agentId: string]: AgentSessionInfo[];
}

interface ProxySessionsState {
  [agentId: string]: LocalSessionInfo[];
}

/**
 * Modal that lists every open connection across all subsystems and lets the
 * user kill individual connections or entire sections at once.
 */
export function OpenConnectionsModal({ open, onOpenChange }: OpenConnectionsModalProps) {
  // The ordered remote-agent list, sourced from the authoritative `agents` region
  // (#2226).
  const { remoteAgents } = useProjectedAgents();
  const desktopVersion = useDesktopVersion();
  // How many native windows are open. The owning-window badge/focus affordance
  // (#1926) is shown only with >1 window, so single-window users see no change —
  // mirroring the StatusBar window affordance (#1902).
  const { count: windowCount } = useWindowInfo();
  const multiWindow = windowCount > 1;
  const disconnectRemoteAgent = useAppStore((s) => s.disconnectRemoteAgent);
  const shutdownRemoteAgent = useAppStore((s) => s.shutdownRemoteAgent);
  const stopTunnel = useAppStore((s) => s.stopTunnel);
  const startTunnel = useAppStore((s) => s.startTunnel);
  const startEmbeddedServer = useAppStore((s) => s.startEmbeddedServer);
  // Focus lands on Close, never on a destructive action (#6117).
  const closeRef = useRef<HTMLButtonElement>(null);
  const tunnels = useAppStore((s) => s.tunnels);
  // What each service row says and offers, as in Services (#6028, slice 10).
  // Its rows show the address, so this computer's own is read while it is open (#6775).
  const { entries: serviceEntries } = useServiceEntries(open);
  const serviceModels = new Map(serviceEntries.map(({ model }) => [model.id, model]));
  // A hop is named after its parent in Stop all, as in the Quit dialog (#8789).
  const standaloneNames = standaloneServiceNames(serviceEntries);
  // Stop asks only when someone is connected, as in Services (#6775).
  const lifecycle = useServiceLifecycleConfirm();
  const stopService = (model: ServiceModel | undefined, run: () => Promise<void>) =>
    model ? lifecycle.request("stop", model, run) : run();
  // Retry is one of them: after the fix, when one clears the error (#7874).
  const remedies = (id: string, start: () => Promise<void>, sshConnectionId?: string) => {
    const model = serviceModels.get(id);
    return model ? (
      <ServiceRemedies
        model={model}
        sshConnectionId={sshConnectionId}
        onLeave={() => onOpenChange(false)}
        onRetry={retries(model) ? start : undefined}
      />
    ) : undefined;
  };
  // Live single source of truth for tunnel status (folded from the authoritative
  // `tunnels` projection region by the tunnel slice); the panel reads it directly
  // so it never drifts from the sidebar.
  const tunnelStates = useAppStore((s) => s.tunnelStates);
  const transfers = useAppStore((s) => s.transfers);
  const cancelTransfer = useAppStore((s) => s.cancelTransfer);
  const tabGroups = useLayoutTabGroups();
  const activeTabGroupId = useActiveTabGroupId();
  // Every monitored host with a live backend subscription (#1231);
  // each renders its own killable row. Derived from the keyed `monitors` map,
  // sourced from the authoritative `system-monitors` region (#2224).
  const { monitors } = useProjectedMonitors();
  const openMonitors = useMemo(
    () => Object.values(monitors).filter((m) => m.monitorSessionId !== null),
    [monitors]
  );
  const disconnectMonitoring = useAppStore((s) => s.disconnectMonitoring);
  const setMonitoringPaused = useAppStore((s) => s.setMonitoringPaused);
  const setMonitoringInterval = useAppStore((s) => s.setMonitoringInterval);
  const connectMonitoring = useAppStore((s) => s.connectMonitoring);
  // Live source of truth for HTTP monitors (kept current by the Network Tools
  // sidebar / check events); the panel reads it directly so it stays in sync
  // and this "kill everything" surface can see and stop the poll loops (#1147).
  const httpMonitors = useAppStore((s) => s.httpMonitors);
  const setHttpMonitors = useAppStore((s) => s.setHttpMonitors);
  const rootPanel = useLayoutRenderTree();
  // Connecting flags sourced from the authoritative `session-lifecycle` region
  // (#2205).
  const { terminalConnecting } = useProjectedSessionLifecycleMaps();
  const closeTab = useAppStore((s) => s.closeTab);
  const markSessionKilled = useAppStore((s) => s.markSessionKilled);
  const consumeSessionKilled = useAppStore((s) => s.consumeSessionKilled);
  // Embedded HTTP/FTP/TFTP servers. The Services sidebar owns the same
  // `embeddedServers` config list + keyed `embeddedServerStates` runtime map and
  // the `stopEmbeddedServer` action; the panel reads them directly (single
  // source of truth) so this "kill everything" surface can see and stop the
  // servers a user would otherwise miss here.
  const embeddedServers = useAppStore((s) => s.embeddedServers);
  const embeddedServerStates = useAppStore((s) => s.embeddedServerStates);
  const stopEmbeddedServer = useAppStore((s) => s.stopEmbeddedServer);

  // Sessions still establishing their connection (visible as connecting tabs).
  // Cancelling aborts the in-flight handshake instead of waiting it out (#952).
  const connectingTabs = getAllLeaves(rootPanel)
    .flatMap((leaf) => leaf.tabs)
    .filter((tab) => terminalConnecting[tab.id]);

  // Every tab across all tab groups (the active group is the live rootPanel, the
  // others their stored trees), walked once and reused below.
  const allTabs = tabGroups.flatMap((g) =>
    getAllLeaves(groupRenderTree(g, rootPanel, activeTabGroupId)).flatMap((leaf) => leaf.tabs)
  );

  // Session ids of spawned containers whose tab is still live (#1446): tabs
  // opened from an external `termiHub spawn` with no saved connection id. This
  // is now a FALLBACK for sessions predating the backend marker (#1466) — the
  // authoritative source is `LocalSessionInfo.spawned`, recorded on the session
  // itself so grouping survives the tab close that strips this flag.
  const spawnedTabSessionIds = new Set(
    allTabs.filter((t) => t.spawned && t.sessionId).map((t) => t.sessionId as string)
  );

  // Live in-flight SFTP transfers (#1247). The store keeps only `transferring`
  // rows; terminal-phase transfers are auto-removed, so every value here is live.
  const transferList = Object.values(transfers);

  const [localSessions, setLocalSessions] = useState<LocalSessionInfo[]>([]);
  const [proxySessions, setProxySessions] = useState<ProxySessionsState>({});
  const [agentSessions, setAgentSessions] = useState<AgentSessionsState>({});
  // Per-agent session-list failure reason (#4377). A failed list must not look
  // like "no sessions" — the agent's section renders an inline error + Retry.
  const [agentSessionErrors, setAgentSessionErrors] = useState<Record<string, string>>({});
  const [xServer, setXServer] = useState<XServerStatusReport | null>(null);
  const [xServerSetupOpen, setXServerSetupOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  // Snapshot of the backend `session_id → owning_window` map (#1900), read when
  // the panel opens. Sparse — only claimed sessions (e.g. moved between windows)
  // appear — so a session with no entry renders no window badge.
  const [sessionOwners, setSessionOwners] = useState<Record<string, string>>({});

  // A chained companion (#2597) the user asked to stop directly — held for a
  // confirm, since stopping only the companion breaks localhost while leaving the
  // agent port up. Null when idle.
  const [companionStop, setCompanionStop] = useState<{ id: string; name: string } | null>(null);

  // A persistent (background) session the user asked to stop — held for a
  // confirm, since such a session exists so that it survives (#5375). Null when idle.
  const [pendingStop, setPendingStop] = useState<{ name: string; stop: () => void } | null>(null);
  const [pendingShutdown, setPendingShutdown] = useState<
    (PendingAgentShutdown & { agentId: string }) | null
  >(null);
  const persistentSessions = useAppStore((s) => s.persistentSessions);
  const persistentSessionIds = useMemo(
    () => new Set(Object.values(persistentSessions).map((e) => e.sessionId)),
    [persistentSessions]
  );
  /**
   * Whether the session `sessionId` (or the agent definition `persistentKey`,
   * `<agentId>:<definitionId>`) is a running persistent session.
   */
  const isPersistentSession = (sessionId: string, persistentKey?: string): boolean => {
    if (persistentSessionIds.has(sessionId)) return true;
    const entry = persistentKey ? persistentSessions[persistentKey] : undefined;
    return entry?.state === "running" || entry?.state === "attached";
  };
  /** Kill handler for a row: confirms first when the row is a persistent session. */
  const guardPersistentStop =
    (name: string, persistent: boolean, stop: () => Promise<void>) => (): void => {
      if (persistent) setPendingStop({ name, stop: () => void stop() });
      else void stop();
    };

  // Split backend-local sessions: spawned containers get their own section, the
  // rest stay under "Local Sessions" (#1446). A session is spawned when the
  // backend marker says so (`s.spawned`, #1466 — authoritative, survives a tab
  // close so orphans stay visible + killable here) OR, as a fallback for
  // sessions predating the marker, when a live spawned tab still owns it. Keeps
  // spawned containers tracked separately from configured connections and avoids
  // double-listing.
  const isSpawned = (s: LocalSessionInfo) => s.spawned === true || spawnedTabSessionIds.has(s.id);
  const spawnedSessions = localSessions.filter(isSpawned);
  const plainLocalSessions = localSessions.filter((s) => !isSpawned(s));

  // Memoize so this derived list keeps a stable identity across renders where
  // `remoteAgents` is unchanged. That lets `loadData` (below) depend on it
  // honestly instead of on a hand-built joined-id key.
  const connectedAgents = useMemo(
    () => remoteAgents.filter((a) => a.connectionState === "connected"),
    [remoteAgents]
  );

  // Agents still establishing (connecting) or recovering (reconnecting) their
  // transport. Previously hidden — the panel only listed "connected" agents — so
  // a stuck connect or a failing reconnect had no visible, killable surface
  // (#1235). Connecting → cancel the in-flight handshake; reconnecting → kill the
  // backoff loop by disconnecting.
  const establishingAgents = remoteAgents.filter(
    (a) => a.connectionState === "connecting" || a.connectionState === "reconnecting"
  );

  // Every embedded server holding a port: running, or in a transitional
  // start/stop phase (mirrors the Services sidebar's "active" notion so a stuck
  // starting/stopping server stays visible + killable). Stopped/errored servers
  // hold no port, so they are omitted and the section hides when none are live.
  const runningEmbeddedServers = useMemo(
    () =>
      embeddedServers.filter((s) => {
        return isServiceActive(serverServiceState(embeddedServerStates[s.id]?.status));
      }),
    [embeddedServers, embeddedServerStates]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [locals, xServerReport, owners, ...agentSessionArrays] = await Promise.all([
        listLocalSessions(),
        withLoggedFallback(xServerStatus(), null, "open_connections", "read X server status"),
        withLoggedFallback(
          listSessionOwners(),
          {} as Record<string, string>,
          "open_connections",
          "list session owners"
        ),
        ...connectedAgents.map((a) => fetchAgentSessions(a.id)),
      ]);

      setLocalSessions(locals.filter((s) => !s.agentId));
      setXServer(xServerReport as XServerStatusReport | null);
      setSessionOwners(owners as Record<string, string>);

      const byProxy: ProxySessionsState = {};
      for (const s of locals) {
        if (s.agentId) {
          (byProxy[s.agentId] ??= []).push(s);
        }
      }
      setProxySessions(byProxy);

      const byAgent: AgentSessionsState = {};
      const errorsByAgent: Record<string, string> = {};
      connectedAgents.forEach((a, i) => {
        const result = agentSessionArrays[i] as AgentSessionsResult;
        if (result.ok) {
          byAgent[a.id] = result.sessions;
        } else {
          errorsByAgent[a.id] = result.error;
        }
      });
      setAgentSessions(byAgent);
      setAgentSessionErrors(errorsByAgent);
    } finally {
      setLoading(false);
    }
  }, [connectedAgents]);

  // Retry a single agent's session list after a failed load (#4377). Updates only
  // that agent's entries so the rest of the panel is left untouched.
  const retryAgentSessions = async (agentId: string) => {
    const result = await fetchAgentSessions(agentId);
    if (result.ok) {
      setAgentSessions((prev) => ({ ...prev, [agentId]: result.sessions }));
      setAgentSessionErrors((prev) => {
        const { [agentId]: _cleared, ...rest } = prev;
        return rest;
      });
    } else {
      setAgentSessionErrors((prev) => ({ ...prev, [agentId]: result.error }));
      toast.failure({
        title: "Couldn't list sessions",
        reason: result.error,
        retry: () => void retryAgentSessions(agentId),
      });
    }
  };

  useEffect(() => {
    if (open) {
      void loadData();
    }
    // Load once when the panel opens; `loadData` is intentionally omitted so a
    // later agent-set change does not silently re-fetch behind the open panel
    // (refresh is driven explicitly, e.g. by the prune action).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Include errored / reconnecting tunnels, not just connected/connecting: an
  // errored tunnel still holds a leaked `active_tunnels` entry + pool guards, so
  // it must be force-Stoppable from the canonical kill panel (#1240). The
  // `tunnel.stop` intent releases the leak and clears the persisted error (#1238).
  const activeTunnels = tunnels.filter((t) => {
    const state = tunnelStates[t.id];
    return state && (state.status === "error" || isServiceActive(tunnelServiceState(state.status)));
  });
  // Services list what needs a look first, as the Services view does (#8420).
  // One that runs but fails comes after them, before the rest (#8499).
  const lookOf = (id: string, failed: boolean) => {
    const model = serviceModels.get(id);
    const rank = model ? lookRank(model) : failed ? 0 : 2;
    return { problem: rank === 0, fails: rank === 1 };
  };
  const tunnelRows = orderTunnelRows(activeTunnels);
  const serviceOrder = problemsFirstKeys([
    ...tunnelRows.map(({ tunnel, parent }) => {
      const status = tunnelStates[tunnel.id]?.status;
      return {
        key: tunnel.id,
        child: !!parent,
        ...lookOf(tunnel.id, status === "error" || status === "notReachable"),
      };
    }),
    ...runningEmbeddedServers.map((s) => {
      const status = embeddedServerStates[s.id]?.status;
      return {
        key: s.id,
        child: false,
        ...lookOf(s.id, status === "error" || status === "notReachable"),
      };
    }),
  ]);

  // Only surface a live X server: a managed one that is running, or an adopted
  // external one. Absent/failed servers have nothing to list or stop.
  const showXServer =
    xServer !== null && (xServer.state === "running" || xServer.state === "adopted");
  const xServerManaged = xServer?.state === "running" && xServer.managed === true;

  // "display :N" plus, when any sessions depend on the server, "· N sessions"
  // (singular for one). Omitted entirely when there is no display to show.
  const xServerDetail = (() => {
    if (!xServer || xServer.displayNumber === undefined) return undefined;
    const base = `display :${xServer.displayNumber}`;
    const count = xServer.sessionCount ?? 0;
    if (count <= 0) return base;
    const noun = count === 1 ? "session" : "sessions";
    return `${base} · ${count} ${noun}`;
  })();

  // When no live server exists (absent/failed/unknown), offer a Set up affordance
  // instead. Suppressed while loading so the row doesn't flash before status
  // arrives. This affordance is not counted as an active connection.
  const showXServerSetup = !loading && !showXServer;

  const totalCount =
    connectingTabs.length +
    establishingAgents.length +
    localSessions.length +
    connectedAgents.length +
    Object.values(proxySessions).reduce((s, arr) => s + arr.length, 0) +
    Object.values(agentSessions).reduce((s, arr) => s + arr.length, 0) +
    activeTunnels.length +
    transferList.length +
    openMonitors.length +
    httpMonitors.length +
    runningEmbeddedServers.length +
    (showXServer ? 1 : 0);

  const handleCancelConnecting = async (tabId: string, panelId: string) => {
    // Surface a failed cancel: the in-flight handshake may still be running
    // backend-side even though we close the tab.
    try {
      await cancelConnecting(tabId);
    } catch (err) {
      frontendError(
        "open_connections",
        `Failed to cancel connecting tab ${tabId}: ${errorMessage(err)}`
      );
      toast.failure({ title: "Couldn't cancel connection", reason: err });
    }
    closeTab(tabId, panelId);
  };

  const handleCancelAllConnecting = async () => {
    const results = await Promise.allSettled(connectingTabs.map((t) => cancelConnecting(t.id)));
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed > 0) {
      results.forEach((r, i) => {
        if (r.status === "rejected") {
          frontendError(
            "open_connections",
            `Failed to cancel connecting tab ${connectingTabs[i].id}: ${r.reason}`
          );
        }
      });
      toast.failure({ title: `Couldn't cancel ${failed} connection${failed === 1 ? "" : "s"}` });
    }
    connectingTabs.forEach((t) => closeTab(t.id, t.panelId));
  };

  // Cancel/kill an establishing (connecting) or recovering (reconnecting) agent.
  // Connecting → cancel_connect_agent aborts the in-flight handshake; reconnecting
  // → disconnect ends the backoff loop (sets alive=false). The backend is the
  // single writer of connectionState, so the row clears when its event lands.
  const handleCancelEstablishingAgent = async (
    agentId: string,
    state: "connecting" | "reconnecting"
  ) => {
    try {
      if (state === "connecting") {
        await cancelConnectAgent(agentId);
      } else {
        await disconnectRemoteAgent(agentId);
      }
    } catch (err) {
      frontendLog("open_connections", `Failed to cancel agent connect: ${errorMessage(err)}`);
      toast.failure({ title: "Couldn't cancel connecting", reason: err });
    }
  };

  const handleCancelAllEstablishingAgents = async () => {
    const results = await Promise.allSettled(
      establishingAgents.map((a) =>
        a.connectionState === "connecting" ? cancelConnectAgent(a.id) : disconnectRemoteAgent(a.id)
      )
    );
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed > 0) {
      results.forEach((r, i) => {
        if (r.status === "rejected") {
          frontendError(
            "open_connections",
            `Failed to cancel establishing agent ${establishingAgents[i].id}: ${r.reason}`
          );
        }
      });
      toast.failure({ title: `Couldn't cancel ${failed} agent${failed === 1 ? "" : "s"}` });
    }
  };

  // Resolve a session's owning window into a display name (#1926). Returns null
  // when only one window is open, the session id is missing, or the session is
  // unclaimed (no ownership entry) — in all three cases the row shows no window
  // badge, so single-window users see no change.
  const resolveOwningWindow = (sessionId: string | null | undefined): OwningWindow | null => {
    if (!multiWindow || !sessionId) return null;
    const label = sessionOwners[sessionId];
    if (!label) return null;
    return { label, name: windowDisplayName(label) };
  };

  // Bring an owning window to the foreground (#1926) and show the session's tab
  // in it (#8683). The current window just shows the tab. The shared focus
  // helper reports a failure with a Retry toast (#8682).
  const handleFocusWindow = async (label: string, sessionId: string) => {
    await showTabInWindow(label, { sessionId });
  };

  const handleKillLocal = async (id: string) => {
    // Tag the kill as intentional so the terminal-exit handler suppresses the
    // "unexpected disconnect" overlay for the owning tab (#1121).
    markSessionKilled(id);
    try {
      await closeTerminal(id, true);
      setLocalSessions((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      // The session is still live — surface the failure and keep the row so the
      // user is not misled into believing a leaked session is gone, and
      // clear the stale kill marker so a later genuine drop is not misread as a
      // user kill.
      consumeSessionKilled(id);
      frontendError("open_connections", `Failed to kill local session ${id}: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't stop session",
        reason: err,
        retry: () => void handleKillLocal(id),
      });
    }
  };

  // Kill a set of backend-local sessions at once, marking each kill intentional
  // (#1121). Only rows whose kill actually succeeded are dropped — a failed kill
  // left the session live, so its row stays visible and killable.
  const killSessions = async (sessions: LocalSessionInfo[]) => {
    sessions.forEach((s) => markSessionKilled(s.id));
    const results = await Promise.allSettled(sessions.map((s) => closeTerminal(s.id, true)));
    const failedIds = new Set<string>();
    results.forEach((r, i) => {
      if (r.status === "rejected") {
        failedIds.add(sessions[i].id);
        // Still live: drop the stale intentional-kill marker.
        consumeSessionKilled(sessions[i].id);
        frontendError(
          "open_connections",
          `Failed to kill local session ${sessions[i].id}: ${r.reason}`
        );
      }
    });
    const removed = new Set(sessions.filter((s) => !failedIds.has(s.id)).map((s) => s.id));
    setLocalSessions((prev) => prev.filter((s) => !removed.has(s.id)));
    if (failedIds.size > 0) {
      toast.failure({
        title: `Couldn't stop ${failedIds.size} session${failedIds.size === 1 ? "" : "s"}`,
        retry: () => void killSessions(sessions.filter((s) => failedIds.has(s.id))),
      });
    }
  };

  const handleKillAllLocal = () => killSessions(plainLocalSessions);

  // Kill every spawned container at once (#1446).
  const handleKillAllSpawned = () => killSessions(spawnedSessions);

  // Clear the cached native-session rows for an agent once its transport is gone
  // (both teardown intents drop the transport, so the "Sessions on <agent>"
  // section must disappear together with the agent row).
  const clearAgentSessionCache = (agentId: string) => {
    setAgentSessions((prev) => {
      const next = { ...prev };
      delete next[agentId];
      return next;
    });
  };

  // Disconnect — drop the transport but leave persistent daemon-backed
  // remote sessions running so they re-list on the next connect (#1237).
  // Mirrors the agent header's Disconnect intent. The store action rejects on
  // failure and leaves the toast to us (#5278): report it once here, keep the
  // session rows (the transport is still up), and re-throw so the Button —
  // rendered with `errorToast={false}` — lands in its error state.
  const handleKillAgent = async (agentId: string) => {
    try {
      await disconnectRemoteAgent(agentId);
    } catch (err) {
      frontendError(
        "open_connections",
        `Failed to disconnect agent ${agentId}: ${errorMessage(err)}`
      );
      toast.failure({ title: "Couldn't disconnect agent", reason: err });
      throw err;
    }
    clearAgentSessionCache(agentId);
  };

  // Shut down agent (#7123): the same confirm as the sidebar, with the counts
  // of what really happens, then report what kept running.
  const confirmShutdownAgent = () => {
    const pending = pendingShutdown;
    setPendingShutdown(null);
    if (!pending) return;
    shutdownRemoteAgent(pending.agentId).then(
      () => {
        clearAgentSessionCache(pending.agentId);
        toastAgentShutdown(pending);
      },
      (err: unknown) => {
        frontendError(
          "open_connections",
          `Failed to shut down agent ${pending.agentId}: ${errorMessage(err)}`
        );
        toast.failure({
          title: tf("agent.shutdown.failed", { agent: pending.agentName }),
          reason: err,
        });
      }
    );
  };

  // Report every failed disconnect instead of rejecting on the first and
  // swallowing the rest (#4377) — same pattern as the session kill-alls.
  const handleKillAllAgents = async () => {
    const agents = connectedAgents;
    const results = await Promise.allSettled(agents.map((a) => disconnectRemoteAgent(a.id)));
    let failed = 0;
    results.forEach((r, i) => {
      if (r.status === "rejected") {
        failed++;
        frontendError(
          "open_connections",
          `Failed to disconnect agent ${agents[i].id}: ${errorMessage(r.reason)}`
        );
      }
    });
    if (failed > 0) {
      toast.failure({ title: `Couldn't disconnect ${failed} agent${failed === 1 ? "" : "s"}` });
    }
  };

  /**
   * Sweep any backend agent whose I/O task has already died (`alive=false`) but
   * whose entry lingered in the manager map. Pure resource hygiene — routing is
   * already safe (#1239).
   */
  const handlePruneDeadAgents = async () => {
    try {
      const pruned = await pruneDeadAgents();
      await loadData();
      // Pruned rows leave the list (#5859); an empty prune says why nothing changed.
      // toast-policy: explains-outcome — nothing was pruned, and this says why
      if (pruned.length === 0) toast.info("No dead agents to prune");
    } catch (err) {
      frontendLog("open_connections", `Failed to prune dead agents: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't prune dead agents",
        reason: err,
        retry: () => void handlePruneDeadAgents(),
      });
    }
  };

  const handleKillProxy = async (agentId: string, id: string) => {
    markSessionKilled(id);
    try {
      await closeTerminal(id, true);
      setProxySessions((prev) => ({
        ...prev,
        [agentId]: (prev[agentId] ?? []).filter((s) => s.id !== id),
      }));
    } catch (err) {
      // Still live: drop the stale intentional-kill marker.
      consumeSessionKilled(id);
      frontendError(
        "open_connections",
        `Failed to kill session ${id} via agent ${agentId}: ${errorMessage(err)}`
      );
      toast.failure({
        title: "Couldn't stop session",
        reason: err,
        retry: () => void handleKillProxy(agentId, id),
      });
    }
  };

  const handleKillAllProxy = async (agentId: string) => {
    const sessions = proxySessions[agentId] ?? [];
    sessions.forEach((s) => markSessionKilled(s.id));
    const results = await Promise.allSettled(sessions.map((s) => closeTerminal(s.id, true)));
    const failedIds = new Set<string>();
    results.forEach((r, i) => {
      if (r.status === "rejected") {
        failedIds.add(sessions[i].id);
        // Still live: drop the stale intentional-kill marker.
        consumeSessionKilled(sessions[i].id);
        frontendError(
          "open_connections",
          `Failed to kill session ${sessions[i].id} via agent ${agentId}: ${r.reason}`
        );
      }
    });
    // Keep only the rows whose kill failed; the successful ones are gone.
    setProxySessions((prev) => ({
      ...prev,
      [agentId]: (prev[agentId] ?? []).filter((s) => failedIds.has(s.id)),
    }));
    if (failedIds.size > 0) {
      toast.failure({
        title: `Couldn't stop ${failedIds.size} session${failedIds.size === 1 ? "" : "s"}`,
      });
    }
  };

  const handleKillAgentSession = async (agentId: string, sessionId: string) => {
    try {
      await closeAgentSession(agentId, sessionId);
      setAgentSessions((prev) => ({
        ...prev,
        [agentId]: (prev[agentId] ?? []).filter((s) => s.sessionId !== sessionId),
      }));
    } catch (err) {
      frontendError(
        "open_connections",
        `Failed to kill session ${sessionId} on agent ${agentId}: ${errorMessage(err)}`
      );
      toast.failure({
        title: "Couldn't stop session",
        reason: err,
        retry: () => void handleKillAgentSession(agentId, sessionId),
      });
    }
  };

  const handleKillAllAgentSessions = async (agentId: string) => {
    const sessions = agentSessions[agentId] ?? [];
    const results = await Promise.allSettled(
      sessions.map((s) => closeAgentSession(agentId, s.sessionId))
    );
    const failedIds = new Set<string>();
    results.forEach((r, i) => {
      if (r.status === "rejected") {
        failedIds.add(sessions[i].sessionId);
        frontendError(
          "open_connections",
          `Failed to kill session ${sessions[i].sessionId} on agent ${agentId}: ${r.reason}`
        );
      }
    });
    // Keep only the rows whose kill failed; the successful ones are gone.
    setAgentSessions((prev) => ({
      ...prev,
      [agentId]: (prev[agentId] ?? []).filter((s) => failedIds.has(s.sessionId)),
    }));
    if (failedIds.size > 0) {
      toast.failure({
        title: `Couldn't stop ${failedIds.size} session${failedIds.size === 1 ? "" : "s"}`,
      });
    }
  };

  // stopTunnel updates the store's live tunnelStates (via tunnel events), which
  // this panel now reads directly — no separate local copy to prune.
  const handleKillTunnel = async (tunnelId: string) => {
    await stopTunnel(tunnelId);
  };

  const handleKillAllTunnels = async () => {
    await Promise.all(activeTunnels.map((t) => stopTunnel(t.id)));
  };

  // The same Stop all confirm as the Services menu (#7875): the count, who it
  // cuts off, and asked whenever two or more run.
  const handleStopAllServices = () =>
    lifecycle.requestStopAll(
      [...activeTunnels, ...runningEmbeddedServers].map(({ id, name }) => {
        const model = serviceModels.get(id);
        return model ? { ...model, name: standaloneNames.get(id) ?? model.name } : { name };
      }),
      async () => {
        await Promise.all([handleKillAllTunnels(), handleStopAllEmbeddedServers()]);
      }
    );

  const handleCancelTransfer = async (transferId: string) => {
    try {
      await cancelTransfer(transferId);
    } catch (err) {
      frontendLog("open_connections", `Failed to cancel transfer: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't cancel transfer",
        reason: err,
        retry: () => void handleCancelTransfer(transferId),
      });
    }
  };

  const handleCancelAllTransfers = async () => {
    try {
      await Promise.all(transferList.map((t) => cancelTransfer(t.transferId)));
    } catch (err) {
      frontendLog("open_connections", `Failed to cancel transfers: ${errorMessage(err)}`);
      toast.failure({ title: "Couldn't cancel transfers", reason: err });
    }
  };

  const handleStopXServer = async () => {
    try {
      await xServerStop();
      setXServer(null);
    } catch (err) {
      // Keep the X server row: a failed stop means it is still running.
      frontendError("open_connections", `Failed to stop X server: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't stop X server",
        reason: err,
        retry: () => void handleStopXServer(),
      });
    }
  };

  // Refresh the store's live monitor list after a stop so the section reflects
  // the change immediately (the sidebar keeps it current the rest of the time).
  const refreshHttpMonitors = async () => {
    try {
      setHttpMonitors(await networkHttpMonitorList());
    } catch (err) {
      frontendLog("open_connections", `Failed to refresh HTTP monitors: ${errorMessage(err)}`);
    }
  };

  const handleStopHttpMonitor = async (monitorId: string) => {
    try {
      await networkHttpMonitorStop(monitorId);
      await refreshHttpMonitors();
    } catch (err) {
      frontendLog("open_connections", `Failed to stop HTTP monitor: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't stop monitor",
        reason: err,
        retry: () => void handleStopHttpMonitor(monitorId),
      });
    }
  };

  const handleStopAllHttpMonitors = async () => {
    try {
      await networkHttpMonitorStopAll();
      await refreshHttpMonitors();
    } catch (err) {
      frontendLog("open_connections", `Failed to stop all HTTP monitors: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't stop monitors",
        reason: err,
        retry: () => void handleStopAllHttpMonitors(),
      });
    }
  };

  // Stop a running embedded server, reusing the store action the Services
  // sidebar drives (single source of truth) and toasting on the outcome to match
  // the other sections' feedback.
  const handleStopEmbeddedServer = async (serverId: string) => {
    try {
      await stopEmbeddedServer(serverId);
    } catch (err) {
      frontendError(
        "open_connections",
        `Failed to stop embedded server ${serverId}: ${errorMessage(err)}`
      );
      toast.failure({
        title: "Couldn't stop server",
        reason: err,
        retry: () => void handleStopEmbeddedServer(serverId),
      });
    }
  };

  const handleStopAllEmbeddedServers = async () => {
    const results = await Promise.allSettled(
      runningEmbeddedServers.map((s) => stopEmbeddedServer(s.id))
    );
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed > 0) {
      results.forEach((r, i) => {
        if (r.status === "rejected") {
          frontendError(
            "open_connections",
            `Failed to stop embedded server ${runningEmbeddedServers[i].id}: ${r.reason}`
          );
        }
      });
      toast.failure({ title: `Couldn't stop ${failed} server${failed === 1 ? "" : "s"}` });
    }
  };

  // ── Per-host monitoring lifecycle (#1233) ────────────────────────────────

  const handleToggleMonitorPaused = async (key: string, paused: boolean) => {
    try {
      await setMonitoringPaused(key, paused);
    } catch (err) {
      frontendLog("open_connections", `Failed to toggle monitoring pause: ${errorMessage(err)}`);
      toast.failure({
        title: `Couldn't ${paused ? "pause" : "resume"} monitoring`,
        reason: err,
        retry: () => void handleToggleMonitorPaused(key, paused),
      });
    }
  };

  const handleSetMonitorInterval = async (key: string, intervalMs: number) => {
    try {
      await setMonitoringInterval(key, intervalMs);
    } catch (err) {
      frontendLog("open_connections", `Failed to set monitoring interval: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't set interval",
        reason: err,
        retry: () => void handleSetMonitorInterval(key, intervalMs),
      });
    }
  };

  // Stop monitoring one host (#5277). The backend drops the entry from the
  // region either way, so a failed close is reported rather than silently
  // leaving the user to guess whether the provider subscription leaked.
  const handleKillMonitor = async (key: string) => {
    try {
      await disconnectMonitoring(key, { throwOnFailure: true });
    } catch (err) {
      frontendError("open_connections", `Failed to stop monitoring ${key}: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't stop monitoring",
        reason: err,
        retry: () => void handleKillMonitor(key),
      });
    }
  };

  // Retry re-establishes a monitor that dropped to stale/offline: tear down the
  // stale subscription and re-subscribe the session's MonitoringProvider push
  // stream (#1232/#1233), flipping its status back to connecting → live.
  const handleRetryMonitor = async (key: string) => {
    const host = monitors[key]?.host ?? null;
    try {
      await disconnectMonitoring(key);
      await connectMonitoring(key, host);
    } catch (err) {
      frontendLog("open_connections", `Failed to retry monitoring: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't reconnect monitoring",
        reason: err,
        retry: () => void handleRetryMonitor(key),
      });
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={
        <span className="open-connections__title-row">
          Open connections
          {totalCount > 0 && <span className="oc-section__count">{totalCount}</span>}
        </span>
      }
      initialFocusRef={closeRef}
      moreBelowRows=".oc-row"
      data-testid="open-connections-dialog"
      footer={
        <>
          <Tooltip
            content="Remove backend agent entries whose connection has already died"
            side="top"
          >
            <Button
              variant="secondary"
              size="sm"
              onClick={handlePruneDeadAgents}
              data-testid="open-connections-prune-dead-agents"
            >
              Prune dead agents
            </Button>
          </Tooltip>
          <Button
            ref={closeRef}
            variant="secondary"
            size="sm"
            onClick={() => onOpenChange(false)}
            data-testid="open-connections-close"
          >
            Close
          </Button>
        </>
      }
    >
      <div className="open-connections__body">
        {loading && totalCount === 0 && <EmptyState loading />}
        {!loading && totalCount === 0 && !showXServerSetup && (
          <EmptyState title="No open connections." />
        )}

        {/* Connecting (in-flight handshakes) */}
        {connectingTabs.length > 0 && (
          <Section
            title="Connecting"
            icon={<Loader2 size={ICON_SIZE.sm} />}
            count={connectingTabs.length}
            onKillAll={handleCancelAllConnecting}
          >
            {connectingTabs.map((tab) => (
              <ConnectionRow
                key={tab.id}
                icon={<Loader2 size={ICON_SIZE.sm} />}
                title={tab.title}
                badge="connecting"
                onKill={() => handleCancelConnecting(tab.id, tab.panelId)}
              />
            ))}
          </Section>
        )}

        {/* Establishing / recovering agents (connecting or reconnecting) */}
        {establishingAgents.length > 0 && (
          <Section
            title="Establishing / recovering"
            icon={<Loader2 size={ICON_SIZE.sm} />}
            count={establishingAgents.length}
            onKillAll={handleCancelAllEstablishingAgents}
            killAllLabel="Cancel all"
            data-testid="open-connections-establishing-agents-section"
          >
            {establishingAgents.map((a) => (
              <ConnectionRow
                key={a.id}
                icon={
                  a.connectionState === "reconnecting" ? (
                    <Server size={ICON_SIZE.sm} />
                  ) : (
                    <Loader2 size={ICON_SIZE.sm} />
                  )
                }
                title={a.name}
                badge={a.connectionState === "reconnecting" ? "reconnecting" : "connecting"}
                badgeLabel={connectionStateLabel(a.connectionState)}
                onKill={() =>
                  handleCancelEstablishingAgent(
                    a.id,
                    a.connectionState === "reconnecting" ? "reconnecting" : "connecting"
                  )
                }
                killLabel="Cancel"
              />
            ))}
          </Section>
        )}

        {/* Local Sessions (excluding spawned containers, tracked below) */}
        {plainLocalSessions.length > 0 && (
          <Section
            title="Local sessions"
            icon={<Terminal size={ICON_SIZE.sm} />}
            count={plainLocalSessions.length}
            onKillAll={handleKillAllLocal}
          >
            {plainLocalSessions.map((s) => (
              <ConnectionRow
                key={s.id}
                icon={<Terminal size={ICON_SIZE.sm} />}
                title={s.title}
                meta={
                  s.x11Forwarding && (
                    <X11ForwardingChip
                      mode={s.x11Forwarding}
                      reason={s.x11ForwardingReason}
                      data-testid={`oc-x11-mode-${s.id}`}
                    />
                  )
                }
                badge={s.alive ? "alive" : "dead"}
                owningWindow={resolveOwningWindow(s.id)}
                onFocusWindow={(label) => handleFocusWindow(label, s.id)}
                onKill={guardPersistentStop(s.title, isPersistentSession(s.id), () =>
                  handleKillLocal(s.id)
                )}
              />
            ))}
          </Section>
        )}

        {/* Spawned Containers — opened from an external `termiHub spawn`, no
            saved connection id, so tracked separately from configured Docker
            connections (#1446). */}
        {spawnedSessions.length > 0 && (
          <Section
            title="Spawned containers"
            icon={<Package size={ICON_SIZE.sm} />}
            count={spawnedSessions.length}
            onKillAll={handleKillAllSpawned}
            data-testid="open-connections-spawned-section"
          >
            {spawnedSessions.map((s) => (
              <ConnectionRow
                key={s.id}
                icon={<Package size={ICON_SIZE.sm} />}
                title={s.title}
                badge={s.alive ? "spawned" : "dead"}
                owningWindow={resolveOwningWindow(s.id)}
                onFocusWindow={(label) => handleFocusWindow(label, s.id)}
                onKill={() => handleKillLocal(s.id)}
              />
            ))}
          </Section>
        )}

        {/* Agent Connections */}
        {connectedAgents.length > 0 && (
          <Section
            title="Agent connections"
            icon={<Server size={ICON_SIZE.sm} />}
            count={connectedAgents.length}
            onKillAll={handleKillAllAgents}
          >
            {connectedAgents.map((a) => (
              <ConnectionRow
                key={a.id}
                icon={<Server size={ICON_SIZE.sm} />}
                title={a.name}
                badge="connected"
                badgeLabel={connectionStateLabel("connected")}
                meta={
                  <AgentVersionBadge
                    version={a.capabilities?.agentVersion}
                    state={resolveAgentUpdateState(a.capabilities?.agentVersion, desktopVersion)}
                    showLabel
                    data-testid={`oc-agent-version-${a.id}`}
                  />
                }
                actions={
                  // Two distinct teardown intents mirroring the agent row's menu
                  // (#1237/#1277). Disconnect drops the link; background
                  // sessions keep running. Shut down agent also stops the agent,
                  // after the shared confirm that counts what ends (#7123).
                  <div className="oc-row__actions">
                    <Tooltip content={t("agent.disconnect.description")} side="top">
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<MEANING_ICONS.disconnect size={ICON_SIZE.sm} />}
                        onClick={() => handleKillAgent(a.id)}
                        errorToast={false}
                        aria-label={`${t("agent.disconnect.label")} ${a.name}`}
                        data-testid={`oc-agent-disconnect-${a.id}`}
                      >
                        {t("agent.disconnect.label")}
                      </Button>
                    </Tooltip>
                    <Button
                      variant="danger"
                      size="sm"
                      icon={<Power size={ICON_SIZE.sm} />}
                      onClick={() =>
                        setPendingShutdown({
                          agentId: a.id,
                          agentName: a.name,
                          impact: readAgentShutdownImpact(a.id),
                        })
                      }
                      aria-label={tf("agent.shutdown.ariaLabel", { agent: a.name })}
                      data-testid={`oc-agent-shutdown-${a.id}`}
                    >
                      {t("agent.shutdown.label")}
                    </Button>
                  </div>
                }
              />
            ))}
          </Section>
        )}

        {/* Connections via each agent (proxy sessions opened from the desktop) */}
        {connectedAgents.map((a) => {
          const sessions = proxySessions[a.id] ?? [];
          if (sessions.length === 0) return null;
          return (
            <Section
              key={`proxy-sessions-${a.id}`}
              title={`Connections via ${a.name}`}
              icon={<Server size={ICON_SIZE.sm} />}
              count={sessions.length}
              onKillAll={() => handleKillAllProxy(a.id)}
            >
              {sessions.map((s) => (
                <ConnectionRow
                  key={s.id}
                  icon={<ConnectionTypeIcon type={s.connectionType} size={ICON_SIZE.sm} />}
                  title={s.title}
                  badge={s.alive ? "alive" : "dead"}
                  owningWindow={resolveOwningWindow(s.id)}
                  onFocusWindow={(label) => handleFocusWindow(label, s.id)}
                  onKill={guardPersistentStop(s.title, isPersistentSession(s.id), () =>
                    handleKillProxy(a.id, s.id)
                  )}
                />
              ))}
            </Section>
          );
        })}

        {/* Native sessions on each agent (reported by the agent itself) */}
        {connectedAgents.map((a) => {
          const sessions = agentSessions[a.id] ?? [];
          const loadError = agentSessionErrors[a.id];
          if (sessions.length === 0 && !loadError) return null;
          return (
            <Section
              key={`agent-sessions-${a.id}`}
              title={`Sessions on ${a.name}`}
              icon={<Terminal size={ICON_SIZE.sm} />}
              count={sessions.length}
              onKillAll={sessions.length > 0 ? () => handleKillAllAgentSessions(a.id) : undefined}
            >
              {loadError && (
                <ConnectionRow
                  icon={<Terminal size={ICON_SIZE.sm} />}
                  title={`Could not list sessions: ${loadError}`}
                  badge="error"
                  data-testid={`oc-agent-sessions-error-${a.id}`}
                  actions={
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
                      onClick={() => retryAgentSessions(a.id)}
                      aria-label={`Retry listing sessions on ${a.name}`}
                      data-testid={`oc-agent-sessions-retry-${a.id}`}
                    >
                      Retry
                    </Button>
                  }
                />
              )}
              {sessions.map((s) => (
                <ConnectionRow
                  key={s.sessionId}
                  icon={<Terminal size={ICON_SIZE.sm} />}
                  title={s.title}
                  badge={s.status === "attached" || s.status === "running" ? "alive" : "dead"}
                  onKill={guardPersistentStop(
                    s.title,
                    isPersistentSession(
                      s.sessionId,
                      s.definitionId ? `${a.id}:${s.definitionId}` : undefined
                    ),
                    () => handleKillAgentSession(a.id, s.sessionId)
                  )}
                />
              ))}
            </Section>
          );
        })}

        {/* Services: SSH tunnels and file servers in one section (#6028, slice 6). */}
        {activeTunnels.length + runningEmbeddedServers.length > 0 && (
          <Section
            title="Services"
            icon={<MEANING_ICONS.service size={ICON_SIZE.sm} />}
            count={activeTunnels.length + runningEmbeddedServers.length}
            onKillAll={handleStopAllServices}
            killAllLabel="Stop all…"
            killAllAsks
            data-testid="open-connections-services-section"
          >
            {inKeyOrder(
              [
                ...tunnelRows.map(({ tunnel: t, parent }) => {
                  const state = tunnelStates[t.id];
                  const status = state?.status ?? "connecting";
                  // Chained-pair grouping (#2597): a companion row nests under its
                  // parent; a parent with a companion stops the whole pair (the
                  // backend cascade stops the companion first), while stopping a
                  // companion alone is gated behind a "breaks localhost" confirm.
                  const nested = !!parent;
                  const companion = parent ? undefined : findCompanion(tunnels, t.id);
                  const model = serviceModels.get(t.id);
                  // Map the tunnel status onto a badge; connecting/reconnecting share
                  // the "connecting" badge, error surfaces its persisted message.
                  const badge: BadgeVariant = failingOr(
                    model,
                    status === "connected" || status === "error" || status === "notReachable"
                      ? status
                      : "connecting"
                  );
                  // Vantage badge: always state where the tunnel is hosted (S3, #2155),
                  // then append any error message.
                  const tunnelHost = resolveTunnelHost(t);
                  const hostAgentName = isAgentHost(tunnelHost)
                    ? (remoteAgents.find((a) => a.id === tunnelHost.agentId)?.name ??
                      tunnelHost.agentId)
                    : undefined;
                  const hostBadge = tunnelHostBadge(tunnelHost, hostAgentName);
                  // Address, reach, machine and traffic as its row in Services says
                  // them (#6775); only the machine until the model knows it.
                  const hostText = hostBadge.onAgent ? `agent ${hostBadge.label}` : hostBadge.label;
                  const detail = model
                    ? isCompanion(t)
                      ? model.what
                      : model.technical
                    : isCompanion(t)
                      ? `chained · ${hostText}`
                      : hostText;
                  // The reason decides the next step: its own line, not cut.
                  const reason =
                    model?.reason ?? serviceReason(tunnelServiceState(status), state?.error);
                  const stop = () => handleKillTunnel(t.id);
                  return (
                    <ConnectionRow
                      key={t.id}
                      icon={
                        <ServiceKindGlyph
                          type={t.tunnelType.type}
                          hop={isCompanion(t)}
                          size={ICON_SIZE.sm}
                        />
                      }
                      title={t.name}
                      detail={detail}
                      lines={serviceLines(model)}
                      reason={reason}
                      badge={badge}
                      badgeLabel={model?.stateLabel}
                      indent={nested}
                      onKill={
                        !stops(model)
                          ? undefined
                          : isCompanion(t)
                            ? () => setCompanionStop({ id: t.id, name: t.name })
                            : () => stopService(model, stop)
                      }
                      killLabel={companion ? "Stop pair" : stopLabel(model)}
                      killAriaLabel={`${companion ? "Stop pair" : stopLabel(model)} ${t.name}`}
                      killVariant={stopVariant(model)}
                      killIcon={<StopIcon size={ICON_SIZE.xs} />}
                      data-testid={`open-connections-tunnel-${t.id}`}
                      killTestId={`open-connections-tunnel-stop-${t.id}`}
                      actions={remedies(t.id, () => startTunnel(t.id), t.sshConnectionId)}
                    />
                  );
                }),
                ...runningEmbeddedServers.map((s) => {
                  const status = embeddedServerStates[s.id]?.status;
                  const serverHost = hostChoice(s.host);
                  const model = serviceModels.get(s.id);
                  return (
                    <ConnectionRow
                      reason={model?.reason}
                      badgeLabel={model?.stateLabel}
                      key={s.id}
                      icon={<ServiceKindGlyph type={s.serverType} size={ICON_SIZE.sm} />}
                      title={s.name}
                      detail={
                        model
                          ? model.technical
                          : `${PROTOCOL_LABELS[s.serverType]} · ${tunnelHostMachine(
                              serverHost,
                              isAgentHost(serverHost)
                                ? remoteAgents.find((a) => a.id === serverHost.agentId)?.name
                                : undefined
                            )}`
                      }
                      lines={serviceLines(model)}
                      badge={failingOr(
                        model,
                        status === "running"
                          ? "up"
                          : status === "notReachable"
                            ? "notReachable"
                            : "connecting"
                      )}
                      onKill={
                        stops(model)
                          ? () => stopService(model, () => handleStopEmbeddedServer(s.id))
                          : undefined
                      }
                      killLabel={stopLabel(model)}
                      killAriaLabel={`${stopLabel(model)} ${s.name}`}
                      killVariant={stopVariant(model)}
                      killIcon={<StopIcon size={ICON_SIZE.xs} />}
                      actions={remedies(s.id, () => startEmbeddedServer(s.id))}
                      data-testid={`open-connections-embedded-server-${s.id}`}
                      killTestId={`open-connections-embedded-server-stop-${s.id}`}
                    />
                  );
                }),
              ],
              serviceOrder
            )}
          </Section>
        )}

        {/* Transfers — live in-flight SFTP transfers (#1247), each with an
            inline progress bar and a Cancel action. */}
        {transferList.length > 0 && (
          <Section
            title="Transfers"
            icon={<ArrowDownUp size={ICON_SIZE.sm} />}
            count={transferList.length}
            onKillAll={handleCancelAllTransfers}
            killAllLabel="Cancel all"
            data-testid="open-connections-transfers-section"
          >
            {transferList.map((t) => (
              <TransferRow
                key={t.transferId}
                transfer={t}
                onCancel={() => handleCancelTransfer(t.transferId)}
              />
            ))}
          </Section>
        )}

        {/* Monitoring — one row per monitored host (#1231). */}
        {openMonitors.length > 0 && (
          <Section
            title="Monitoring"
            icon={<MEANING_ICONS.hostStats size={ICON_SIZE.sm} />}
            count={openMonitors.length}
            onKillAll={() => disconnectMonitoring()}
          >
            {openMonitors.map((m) => (
              <ConnectionRow
                key={m.key}
                icon={<MonitorStop size={ICON_SIZE.sm} />}
                title={m.host ?? m.key}
                detail={monitorRowDetail(m)}
                badge={monitorRowBadge(m)}
                onKill={() => handleKillMonitor(m.key)}
                killTestId={`monitor-kill-${m.key}`}
                killAriaLabel={`Kill monitoring of ${m.host ?? m.key}`}
                actions={
                  <MonitorRowActions
                    entry={m}
                    onTogglePaused={handleToggleMonitorPaused}
                    onSetInterval={handleSetMonitorInterval}
                    onRetry={handleRetryMonitor}
                  />
                }
              />
            ))}
          </Section>
        )}

        {/* HTTP Monitors (backend-owned polling loops) */}
        {httpMonitors.length > 0 && (
          <Section
            title="HTTP monitors"
            icon={<HttpMonitorIcon size={ICON_SIZE.sm} />}
            count={httpMonitors.length}
            onKillAll={handleStopAllHttpMonitors}
            killAllLabel="Stop all"
            data-testid="open-connections-http-monitors-section"
          >
            {httpMonitors.map((m) => (
              <ConnectionRow
                key={m.config.id}
                icon={<HttpMonitorIcon size={ICON_SIZE.sm} />}
                title={m.config.url}
                badge={
                  !m.running
                    ? "stopped"
                    : m.paused
                      ? "paused"
                      : m.lastResult
                        ? m.lastResult.ok
                          ? "up"
                          : "down"
                        : "connecting"
                }
                onKill={() => handleStopHttpMonitor(m.config.id)}
                killLabel="Stop"
              />
            ))}
          </Section>
        )}

        {/* X Servers (the single shared X server, or a Set up affordance) */}
        {(showXServer || showXServerSetup) && (
          <Section
            title="X servers"
            icon={<MonitorCog size={ICON_SIZE.sm} />}
            count={showXServer ? 1 : 0}
            onKillAll={showXServer && xServerManaged ? handleStopXServer : undefined}
            killAllLabel="Stop"
            data-testid="open-connections-x-servers-section"
          >
            {showXServer && xServer ? (
              <ConnectionRow
                icon={<MonitorCog size={ICON_SIZE.sm} />}
                title={xServerManaged ? "VcXsrv" : "External X server"}
                detail={xServerDetail}
                badge={xServerManaged ? "managed" : "external"}
                onKill={xServerManaged ? handleStopXServer : undefined}
                killLabel="Stop"
                data-testid="open-connections-x-server-row"
                killTestId="open-connections-x-server-stop"
              />
            ) : (
              <div className="oc-row" data-testid="open-connections-x-server-empty">
                <span className="oc-row__icon">
                  <MonitorCog size={ICON_SIZE.sm} />
                </span>
                <span className="oc-row__title oc-row__title--muted">No X server</span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setXServerSetupOpen(true)}
                  data-testid="open-connections-x-server-setup"
                >
                  Set up
                </Button>
              </div>
            )}
          </Section>
        )}
      </div>

      <XServerSetupDialog
        open={xServerSetupOpen}
        onOpenChange={setXServerSetupOpen}
        onProvisioned={(report) => setXServer(report)}
      />

      <ConfirmDialog
        open={companionStop !== null}
        title="Stop the hop on this computer?"
        message={
          companionStop
            ? `Stopping ${quoteName(companionStop.name)} alone will break localhost — the port still works on the agent. Stop just this hop?`
            : ""
        }
        confirmLabel="Stop hop"
        onConfirm={() => {
          if (companionStop) void handleKillTunnel(companionStop.id);
          setCompanionStop(null);
        }}
        onCancel={() => setCompanionStop(null)}
        data-testid="open-connections-companion-stop-confirm"
      />
      <ConfirmDialog
        {...lifecycle.dialogProps}
        variant="danger"
        confirmVariant="danger"
        testIdBase="confirm-service-lifecycle"
        data-testid="confirm-service-lifecycle-dialog"
      />
      <ConfirmAgentShutdownDialog
        pending={pendingShutdown}
        onConfirm={confirmShutdownAgent}
        onCancel={() => setPendingShutdown(null)}
        data-testid={
          pendingShutdown ? `oc-agent-shutdown-${pendingShutdown.agentId}-confirm` : undefined
        }
      />
      <ConfirmStopSessionDialog
        name={pendingStop?.name ?? null}
        onConfirm={() => {
          pendingStop?.stop();
          setPendingStop(null);
        }}
        onCancel={() => setPendingStop(null)}
      />
    </Modal>
  );
}

// ── Internal sub-components ───────────────────────────────────────────────

interface ConfirmButtonProps {
  children: React.ReactNode;
  /** Accessible label for the trigger button. */
  ariaLabel: string;
  /** Tooltip content for the trigger. */
  tooltip: string;
  /** Optional leading icon. */
  icon?: React.ReactNode;
  /** Extra class on the trigger button. */
  className?: string;
  /** Test hook for the trigger button. */
  "data-testid"?: string;
  confirmTitle: string;
  confirmMessage: string;
  confirmLabel: string;
  /** Test hook for the confirmation dialog. */
  confirmTestId?: string;
  onConfirm: () => void | Promise<void>;
}

/**
 * A danger action button that confirms before running its irreversible teardown
 * (#1343). Used by the section "Stop all" controls so the confirm-then-run
 * pattern lives in one place. Keeps the trigger
 * tooltip and the async {@link Button} feedback on the confirmed path.
 */
function ConfirmButton({
  children,
  ariaLabel,
  tooltip,
  icon,
  className,
  "data-testid": testId,
  confirmTitle,
  confirmMessage,
  confirmLabel,
  confirmTestId,
  onConfirm,
}: ConfirmButtonProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  return (
    <>
      <Tooltip content={tooltip} side="top">
        <Button
          variant="danger"
          size="sm"
          icon={icon}
          className={className}
          onClick={() => setConfirmOpen(true)}
          aria-label={ariaLabel}
          data-testid={testId}
        >
          {children}
        </Button>
      </Tooltip>
      <ConfirmDialog
        open={confirmOpen}
        title={confirmTitle}
        message={confirmMessage}
        confirmLabel={confirmLabel}
        onConfirm={() => {
          setConfirmOpen(false);
          void onConfirm();
        }}
        onCancel={() => setConfirmOpen(false)}
        data-testid={confirmTestId}
      />
    </>
  );
}

/** Outcome of listing one agent's sessions: the list, or the failure reason (#4377). */
type AgentSessionsResult =
  | { ok: true; sessions: AgentSessionInfo[] }
  | { ok: false; error: string };

/**
 * List an agent's sessions, capturing a failure as its reason (and logging it)
 * rather than collapsing it to an empty list that hides live sessions (#4377).
 */
async function fetchAgentSessions(agentId: string): Promise<AgentSessionsResult> {
  try {
    return { ok: true, sessions: await listAgentSessions(agentId) };
  } catch (err) {
    const reason = errorMessage(err);
    frontendError("open_connections", `Failed to list sessions of agent ${agentId}: ${reason}`);
    return { ok: false, error: reason };
  }
}

interface SectionProps {
  title: string;
  icon: React.ReactNode;
  count: number;
  /** When omitted, no bulk-action button is rendered (nothing to stop). */
  onKillAll?: () => void | Promise<void>;
  /** Label for the bulk-action button (defaults to "Stop all…"). */
  killAllLabel?: string;
  /** `onKillAll` asks itself, so the section adds no confirm of its own (#7875). */
  killAllAsks?: boolean;
  "data-testid"?: string;
  children: React.ReactNode;
}

function Section({
  title,
  count,
  onKillAll,
  killAllLabel = "Stop all…",
  killAllAsks = false,
  "data-testid": testId,
  children,
}: SectionProps) {
  // The button asks, so it ends in "…"; what the confirm does does not.
  const action = killAllLabel.replace(/…$/, "");
  // Bulk teardown is irreversible — confirm before running it (#1343).
  const noun = count === 1 ? "item" : "items";
  return (
    <div data-testid={testId}>
      <div className="oc-section__header">
        <span className="ui-section-label oc-section__title">{title}</span>
        {count > 0 && <span className="oc-section__count">{count}</span>}
        {onKillAll && killAllAsks && (
          <Tooltip content={`${action} ${title}`} side="top">
            <Button
              variant="danger"
              size="sm"
              className="oc-section__kill-all"
              onClick={() => void onKillAll()}
              aria-label={`${action} ${title}`}
            >
              {killAllLabel}
            </Button>
          </Tooltip>
        )}
        {onKillAll && !killAllAsks && (
          <ConfirmButton
            className="oc-section__kill-all"
            ariaLabel={`${action} ${title}`}
            tooltip={`${action} ${title}`}
            confirmTitle={`${action} — ${title}?`}
            confirmMessage={`This will stop ${count} ${noun} in “${title}”. This cannot be undone.`}
            confirmLabel={action}
            confirmTestId={testId ? `${testId}-confirm` : undefined}
            onConfirm={onKillAll}
          >
            {killAllLabel}
          </ConfirmButton>
        )}
      </div>
      {children}
    </div>
  );
}

export type BadgeVariant =
  | "alive"
  | "dead"
  | "connected"
  | "connecting"
  | "reconnecting"
  | "managed"
  | "external"
  | "up"
  | "down"
  | "paused"
  | "stopped"
  | "orphaned"
  | "spawned"
  | "notReachable"
  | "error"
  /** A service that runs but does not work (#8499): amber, with the warning triangle. */
  | "failing";

interface TransferRowProps {
  transfer: TransferState;
  onCancel: () => void | Promise<void>;
}

/**
 * A single in-flight SFTP transfer row: a direction icon, the file name, an
 * inline {@link Progress} bar, a live byte/percentage label, and a Cancel
 * action. `total === 0` means an unknown size — render an indeterminate bar and
 * show only the transferred bytes (no percentage or denominator).
 */
function TransferRow({ transfer, onCancel }: TransferRowProps) {
  const { direction, fileName, transferred, total } = transfer;
  const indeterminate = total <= 0;
  const pct = indeterminate ? 0 : Math.round((transferred / total) * 100);
  const label = indeterminate
    ? formatBytes(transferred)
    : `${pct}% · ${formatBytes(transferred)} / ${formatBytes(total)}`;

  return (
    <div className="oc-row oc-transfer" data-testid="open-connections-transfer">
      <span className="oc-row__icon">
        {direction === "download" ? (
          <Download size={ICON_SIZE.sm} />
        ) : (
          <Upload size={ICON_SIZE.sm} />
        )}
      </span>
      <div className="oc-transfer__body">
        <span className="oc-row__title">
          <CutName text={fileName} tooltip />
        </span>
        <Progress
          className="oc-transfer__progress"
          value={transferred}
          max={total}
          indeterminate={indeterminate}
          label={`${direction === "download" ? "Downloading" : "Uploading"} ${fileName}`}
        />
        <span className="oc-transfer__meta">{label}</span>
      </div>
      <Button
        variant="danger"
        size="sm"
        className="oc-row__kill"
        icon={<MEANING_ICONS.stop size={ICON_SIZE.sm} />}
        onClick={() => onCancel()}
        aria-label={`Cancel transfer of ${fileName}`}
      >
        Cancel
      </Button>
    </div>
  );
}

/**
 * The window that owns a session, resolved from the backend ownership map for
 * the owning-window badge / focus affordance (#1926).
 */
interface OwningWindow {
  /** The owning window's runtime label (`main`, `win-1`, …). */
  label: string;
  /** Human-readable name, e.g. "Window 2". */
  name: string;
}

export interface ConnectionRowProps {
  icon: React.ReactNode;
  title: string;
  /** Secondary line of context (e.g. the X display number). */
  detail?: string;
  badge: BadgeVariant;
  /** The badge's word when the row has its own, e.g. a service's state word. */
  badgeLabel?: string;
  /** Why it is in its state: on its own line, up to two lines, all of it on hover. */
  reason?: string;
  /** Extra info rendered between the title and the status badge (e.g. agent version). */
  meta?: React.ReactNode;
  /**
   * The window owning this row's session (#1926). When set, the row renders a
   * clickable "Window N" chip that focuses that window. Null/undefined for
   * single-window mode or an unclaimed session — the row then shows no chip.
   */
  owningWindow?: OwningWindow | null;
  /** Bring the owning window to the foreground and show the row's tab (#1926, #8683). */
  onFocusWindow?: (label: string) => void | Promise<void>;
  /** When omitted, no per-row kill button is rendered. */
  onKill?: () => void | Promise<void>;
  /** Label for the kill button (defaults to "Kill"). */
  killLabel?: string;
  "data-testid"?: string;
  /** data-testid forwarded to the kill button. */
  killTestId?: string;
  /** Accessible name for the kill button, when the visible label alone is ambiguous. */
  killAriaLabel?: string;
  /**
   * Custom trailing actions, rendered before the kill button. Used by rows that
   * expose more than one teardown intent (e.g. an agent's Disconnect vs
   * Shut down agent, which omit `onKill`) or extra controls alongside Kill (a
   * monitoring row's Pause / interval / Retry, #5277).
   */
  actions?: React.ReactNode;
  /** Indent the row + show a link badge — a chained companion nested under its parent (#2597). */
  indent?: boolean;
  /** Lines under the name, each on its own line and cut at its end (#6775). */
  lines?: React.ReactNode[];
  /** The kill button's look: red by default, neutral for a service's Stop (#6775). */
  killVariant?: "danger" | "secondary" | "ghost";
  /** The kill button's icon. */
  killIcon?: React.ReactNode;
}

export function ConnectionRow({
  icon,
  title,
  detail,
  badge,
  badgeLabel,
  reason,
  meta,
  owningWindow,
  onFocusWindow,
  onKill,
  killLabel = "Kill",
  "data-testid": testId,
  killTestId,
  killAriaLabel,
  actions,
  indent = false,
  lines = [],
  killVariant = "danger",
  killIcon,
}: ConnectionRowProps) {
  // The name comes first: the detail beside it gives way, never the name (#6775).
  const titleLine = (
    <span className="oc-row__title">
      <span className="oc-row__name">
        <CutName text={title} tooltip />
      </span>
      {detail && (
        <span className="oc-row__detail" title={detail}>
          {detail}
        </span>
      )}
    </span>
  );
  return (
    <div className={indent ? "oc-row oc-row--indent" : "oc-row"} data-testid={testId}>
      <span className="oc-row__icon">{icon}</span>
      {reason || lines.length > 0 ? (
        <span className="oc-row__main">
          {titleLine}
          {lines}
          {reason && (
            <span className="oc-row__reason" title={reason} data-testid="oc-row-reason">
              {reason}
            </span>
          )}
        </span>
      ) : (
        titleLine
      )}
      {meta}
      {owningWindow && (
        <Tooltip content={`Go to its tab in ${owningWindow.name}`} side="top">
          <Button
            variant="ghost"
            size="sm"
            className="oc-row__window"
            icon={<AppWindow size={ICON_SIZE.xs} />}
            onClick={() => onFocusWindow?.(owningWindow.label)}
            aria-label={`Go to its tab in ${owningWindow.name}`}
            data-testid="oc-row-window"
          >
            {owningWindow.name}
          </Button>
        </Tooltip>
      )}
      <span className={`oc-row__badge oc-row__badge--${badge}`}>
        {badge === "failing" && failingGlyph("oc-row__badge-glyph")}
        {badgeLabel ?? (badge === "notReachable" ? serviceStateLabel(badge).toLowerCase() : badge)}
      </span>
      {actions}
      {onKill && (
        <Button
          variant={killVariant}
          size="sm"
          icon={killIcon}
          className="oc-row__kill"
          onClick={() => onKill()}
          aria-label={killAriaLabel}
          data-testid={killTestId}
        >
          {killLabel}
        </Button>
      )}
    </div>
  );
}

/** Format a monitoring refresh interval (ms) as a compact label like "2s" (#1233). */
function formatMonitorInterval(intervalMs: number): string {
  return `${Math.round(intervalMs / 1000)}s`;
}

/** Human-readable secondary line for a monitoring row (#1233). */
function monitorRowDetail(m: MonitoringEntry): string | undefined {
  if (m.paused) return "paused — collection stopped";
  // A host with no stats source is not offline (#5471): say only why.
  if (m.status === "offline" && m.statusReason === "unsupported") {
    return monitorOfflineReasonText(m.statusReason);
  }
  if (m.status === "offline") return `offline — ${monitorOfflineReasonText(m.statusReason)}`;
  if (m.status === "stale") return "stale — connection dropped";
  return `every ${formatMonitorInterval(m.intervalMs)}`;
}

/** Status badge variant for a monitoring row (#1233). */
function monitorRowBadge(m: MonitoringEntry): BadgeVariant {
  if (m.paused) return "paused";
  if (m.status === "offline") return "error";
  if (m.status === "stale") return "reconnecting";
  return "connected";
}

/** Props for {@link MonitorRowActions}. */
interface MonitorRowActionsProps {
  entry: MonitoringEntry;
  onTogglePaused: (key: string, paused: boolean) => void | Promise<void>;
  onSetInterval: (key: string, intervalMs: number) => void | Promise<void>;
  onRetry: (key: string) => void | Promise<void>;
}

/**
 * Per-host monitoring controls for an Open Connections row: Pause/Resume, an
 * interval selector, and (when offline) a Retry — all composed from shared
 * primitives with feedback-on-every-action handled by the parent (#1233).
 */
function MonitorRowActions({
  entry,
  onTogglePaused,
  onSetInterval,
  onRetry,
}: MonitorRowActionsProps) {
  const paused = entry.paused;
  const isOffline = entry.status === "offline";
  // Portal the interval menu into the modal (#4347): the modal disables pointer
  // events outside its content, so a body-portaled menu would be unclickable.
  const portalContainer = useModalPortalContainer();
  return (
    <span className="oc-row__actions">
      <MonitorRunLocation entry={entry} />
      {isOffline && (
        <Tooltip content={`${monitorOfflineLabel(entry.statusReason)}. Retry monitor`} side="top">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onRetry(entry.key)}
            aria-label="Retry monitor"
            data-testid={`monitor-retry-${entry.key}`}
          >
            <MEANING_ICONS.retry size={ICON_SIZE.sm} />
          </Button>
        </Tooltip>
      )}
      <Tooltip content={paused ? "Resume monitoring" : "Pause monitoring"} side="top">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onTogglePaused(entry.key, !paused)}
          aria-label={paused ? "Resume monitoring" : "Pause monitoring"}
          data-testid={paused ? `monitor-resume-${entry.key}` : `monitor-pause-${entry.key}`}
        >
          {paused ? <Play size={ICON_SIZE.sm} /> : <Pause size={ICON_SIZE.sm} />}
        </Button>
      </Tooltip>
      <DropdownMenuRoot>
        <Tooltip content="Refresh interval" side="top">
          <DropdownMenuTrigger asChild>
            <Button
              variant="secondary"
              size="sm"
              aria-label="Set refresh interval"
              data-testid={`monitor-interval-${entry.key}`}
            >
              <Timer size={ICON_SIZE.sm} />
              {formatMonitorInterval(entry.intervalMs)}
            </Button>
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent
          container={portalContainer}
          width="wide"
          side="bottom"
          align="end"
          sideOffset={4}
        >
          <MenuLabel className="monitoring-menu__interval-label">Refresh interval</MenuLabel>
          <MenuRadioGroup
            value={String(entry.intervalMs)}
            onValueChange={(v) => onSetInterval(entry.key, Number(v))}
          >
            {MONITORING_INTERVAL_OPTIONS.map((opt) => (
              <MenuRadioItem
                key={opt}
                className="monitoring-menu__radio"
                value={String(opt)}
                data-testid={`monitor-interval-${entry.key}-${opt}`}
              >
                <MenuItemIndicator className="monitoring-menu__radio-indicator">
                  <Check size={ICON_SIZE.sm} />
                </MenuItemIndicator>
                <span className="monitoring-menu__radio-label">
                  Refresh every {formatMonitorInterval(opt)}
                </span>
                {opt === DEFAULT_MONITORING_INTERVAL_MS && (
                  <span className="monitoring-menu__radio-default">default</span>
                )}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenuRoot>
    </span>
  );
}

/** The word on a service's Stop, as its row in Services says it. */
function stopLabel(model: ServiceModel | undefined): string {
  return model?.actions.find((a) => a.id === "stop")?.label ?? "Stop";
}

/**
 * What a service row says under its name, as its row in Services does (#6775):
 * the machine, the address and who reaches it, then the traffic. Each is one
 * line that is cut at its end; its title has all of it.
 */
export function serviceLines(model: ServiceModel | undefined): React.ReactNode[] {
  if (!model) return [];
  const { address, machine, counters } = model;
  // An address that opens only on another machine is named by it.
  const onlyOn = address?.copy ? address.on : undefined;
  // "Anyone on your network can upload" says who reaches it, too.
  const reach =
    model.risk !== undefined && address?.copy !== undefined
      ? model.risk
      : onlyOn
        ? onlyOn === machine
          ? undefined
          : address?.reach
        : address?.reach;
  const where = [machine, address?.copy, reach].filter((part): part is string => !!part);
  const lines: React.ReactNode[] = [];
  if (where.length > 0) {
    const text = where.join(" · ");
    // The address is never cut (#8420): the machine and who reaches it give way.
    lines.push(
      <span key="where" className="oc-row__info" title={text} data-testid="oc-row-where">
        {machine !== undefined && (
          <HardDrive size={ICON_SIZE.xs} className="oc-row__info-icon" aria-hidden="true" />
        )}
        <span className="oc-row__info-parts">
          {where.map((part, index) => (
            <Fragment key={index}>
              {index > 0 && <span className="oc-row__info-sep"> · </span>}
              <span
                className={part === address?.copy ? "oc-row__info-address" : "oc-row__info-text"}
              >
                {part}
              </span>
            </Fragment>
          ))}
        </span>
      </span>
    );
  }
  if (counters) {
    const text = serviceTrafficLine({
      bytesSent: counters.sent,
      bytesReceived: counters.received,
      activeConnections: counters.active,
      totalConnections: counters.total,
    });
    lines.push(
      <span key="traffic" className="oc-row__info" title={text} data-testid="oc-row-traffic">
        <span className="oc-row__info-text">{text}</span>
      </span>
    );
  }
  return lines;
}

/**
 * The chip of a service row: amber "Failing" with its row's warning triangle
 * while it runs but does not work (#8499), never the green "Running".
 */
function failingOr(model: ServiceModel | undefined, badge: BadgeVariant): BadgeVariant {
  return model && serviceFails(model) ? "failing" : badge;
}

/** Stop is quiet while the step that makes the service work is the button (#8499). */
function stopVariant(model: ServiceModel | undefined): "secondary" | "ghost" {
  return model && serviceLeadStep(model) ? "ghost" : "secondary";
}

/** Whether a service row offers Stop: only where it applies; unknown ones do. */
function stops(model: ServiceModel | undefined): boolean {
  return !model || model.actions.some((a) => a.id === "stop" || a.id === "stopWaiting");
}

/** Whether a service row offers Retry instead, as its row in Services does. */
function retries(model: ServiceModel | undefined): boolean {
  return model?.actions.some((a) => a.id === "retry") ?? false;
}
