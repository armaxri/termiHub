import { t } from "@/i18n/catalog";
import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { AppWindow, Highlighter, LineChart, ListTree, Pause, Puzzle, X } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { useServiceEntries } from "@/components/ServicesSidebar/useServiceEntries";
import { needsLook, standaloneServiceNames } from "@/utils/serviceRows";
import { showServicesView } from "@/components/ServicesSidebar/servicesView";
import { serviceToShow, showService } from "@/components/ServicesSidebar/showService";
import { useAppStore, getActiveTab, monitorKeyForTab } from "@/store/appStore";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { agentIdOfConfig } from "@/utils/agentFeatures";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useProjectedMonitors } from "@/store/useProjectedMonitors";
import {
  monitorMetricValues,
  useMonitorHistory,
  type MonitorHistories,
} from "@/store/useMonitorHistory";
import { useProjectedSessionLifecycle } from "@/store/useSessionLifecycle";
import { currentMonitorsView } from "@/store/systemMonitorBridge";
import { resolveHighlightingConfig } from "@/services/syntaxHighlightingConfig";
import { frontendLog } from "@/utils/frontendLog";
import { parseBackendError } from "@/utils/backendErrorCode";
import type { IpcErrorCode } from "@/types/generated/IpcErrorCode";
import { useDesktopVersion } from "@/hooks/useDesktopVersion";
import { useWindowInfo } from "@/hooks/useWindowInfo";
import { resolveAgentUpdateState, summarizeAgentUpdates } from "@/utils/agentVersion";
import { formatBytes, formatRate } from "@/utils/formatters";
import type { ConnectionTypeInfo } from "@/services/api";
import {
  SystemStats,
  MonitorStatus,
  MonitorStatusReason,
  resolveMonitoringIntervalMs,
} from "@/types/monitoring";
import { connectionConfigFields, readConfigString } from "@/utils/connectionConfigFields";
import { CredentialStoreIndicator } from "@/components/CredentialStoreIndicator";
import { TransferQueueIndicator } from "@/components/TransferQueue";
import { pluginsIndicatorCopy, pluginsShortCount } from "@/components/Plugins/pluginPresentation";
import { usePluginAttention } from "@/components/Plugins/pluginAttention";
import { showPlugin } from "@/components/Plugins/showPlugin";
import {
  agentsChipCopy,
  agentsChipShortCount,
  serviceLookLabels,
  servicesAttentionTone,
  servicesChipShortCount,
  servicesChipText,
} from "@/utils/attention";
import { showRemoteAgent, useFailedAgents } from "@/components/Sidebar/agentAttention";
import {
  Spinner,
  toast,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTick,
  TOAST_AVOID_PROPS,
  AttentionMark,
} from "@/components/ui";
import { MonitoringHistoryPanel } from "./MonitoringHistoryPanel";
import { ProcessTablePanel } from "./ProcessTablePanel";
import { buildMetricBlocks } from "./monitoringHistoryModel";
import { PerCoreCpuBars } from "./PerCoreCpuBars";
import { MonitoringHostInfo } from "./MonitoringHostInfo";
import { UnavailableStat } from "./UnavailableStat";
import { isMetricUnavailable, unavailableTitle } from "./monitoringAvailability";
import {
  formatStatusPercent,
  statusStatSeveritySafe,
  useSeverityThresholds,
} from "./monitoringSeverity";
import { diskLabel } from "./diskMount";
import { MonitoringAttentionStatus } from "./MonitoringAttentionStatus";
import { useLastSampleAt } from "./useLastSampleAt";
import { PortableBadge } from "./PortableBadge";
import { InterfaceSizeStatus } from "./InterfaceSizeStatus";
import { UpdateIndicator } from "./UpdateIndicator";
import { NotificationBell } from "./NotificationBell";
import { BroadcastStatus } from "./BroadcastStatus";
import { ScheduleStatus } from "./ScheduleStatus";
import { AutomationRunStatus } from "./AutomationRunStatus";
import { WorkspaceStatus } from "./WorkspaceStatus";
import { PluginStatusBarWidgets } from "./PluginStatusBarWidgets";
import {
  DockerStatus,
  LocalShellStatus,
  SerialStatus,
  SshStatus,
  TelnetStatus,
} from "./SessionChips";
import { useActiveSessionChipState } from "./useSessionChipState";
import { sessionChipDownClass, withSessionChipState } from "@/utils/sessionChipState";
import { MonitoringMetricRows } from "./MonitoringMetricRows";
import { MonitoringRefreshSubmenu } from "./MonitoringRefreshSubmenu";
import { MonitorPauseMenuItem, MonitorStopMenuItem } from "./MonitorMenuItems";
import { StatusBarLayoutProvider, StatusBarSlot, useStatusBarCollapse } from "./StatusBarLayout";
import { hostNamedByTab, metricOnHost } from "./metricHost";
import { statusBarRank } from "./statusBarRanks";
import {
  StatusBarOverflowButton,
  StatusBarOverflowPanel,
  useOverflowPopover,
} from "./StatusBarOverflow";
import { EditorStatusItems } from "./EditorStatusItems";
import { StatusBarCount, StatusBarName } from "./StatusBarLabel";
import { PersistentSessionsIndicator } from "./PersistentSessionsIndicator";

/**
 * Backend code for a monitor whose remote agent is too old to monitor an
 * agent-hosted session (#3871) — the fix is updating the agent, not retrying.
 */
const AGENT_OUTDATED_CODE: IpcErrorCode = "agent_outdated";
import {
  isMonitorUnsupported,
  monitorOfflineLabel,
  monitorOfflineReasonText,
} from "@/utils/monitorStatusReason";
import {
  MonitoringFailed,
  MonitoringStopped,
  MonitoringUnavailable,
  MonitoringUnsupported,
  MonitoringWaiting,
} from "./MonitoringStateChips";
import { statslessMonitorChip } from "./monitoringStatsless";
import {
  isFrozenMenuState,
  MonitoringMenuStateLine,
  monitorMenuActions,
  monitorMenuState,
} from "./MonitoringMenuState";
import { isMonitoringEnabledForTab, resolveStatusBarMetrics } from "./statusBarMetrics";
import { sshTunnelVia } from "@/components/RemoteDesktop/graphicalStages";
import { isFrozenMonitorBadge, monitorStatusBadge } from "@/utils/reconnectStatus";
import { errorMessage } from "@/utils/errorMessage";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { ConnectionTypeIcon } from "@/utils/connectionIcons";
import "./StatusBar.css";
import {
  connectionStateHeading,
  connectionStateWord,
  connectionVerb,
  graphicalConnectionState,
} from "@/utils/connectionStateCopy";
import { StatusBarTip } from "./StatusBarTip";
import { countOf } from "@/utils/joinWords";
import { StatusBarMenu } from "./StatusBarMenu";
import { revealSidebarView } from "@/services/sidebarFocus";

/**
 * Format a kB count (as reported by the system monitor) into a human-readable,
 * locale-aware size. Delegates to the shared {@link formatBytes} after scaling
 * kB → bytes, so every byte-size readout shares one implementation.
 */
function formatKb(kb: number): string {
  return formatBytes(kb * 1024);
}

/** Check if a connection type supports monitoring.
 *
 * For "remote-session" tabs the desktop registry has no entry, so we check
 * the per-session capabilities fetched after the session was established.
 */
function typeSupportsMonitoring(
  connectionTypes: ConnectionTypeInfo[],
  typeId: string,
  sessionCapabilities: Record<string, { monitoring: boolean }>,
  sessionId: string | null
): boolean {
  if (typeId === "remote-session") {
    return sessionId != null && (sessionCapabilities[sessionId]?.monitoring ?? false);
  }
  const typeInfo = connectionTypes.find((ct) => ct.typeId === typeId);
  return typeInfo?.capabilities.monitoring ?? false;
}

/**
 * Status bar displayed at the bottom of the application window.
 * Shows monitoring stats on the left and editor status on the right.
 */
export function StatusBar() {
  const editorStatus = useAppStore((s) => s.editorStatus);
  const chordPending = useAppStore((s) => s.chordPending);

  const barRef = useRef<HTMLElement>(null);
  const centerRef = useRef<HTMLDivElement>(null);
  const {
    layout,
    hidden,
    overflowListRef,
    overflowAppListRef,
    overflowGroupListRef,
    overflowButtonRef,
    shownInGroup,
  } = useStatusBarCollapse(barRef, centerRef);
  const overflow = useOverflowPopover(hidden.length > 0, overflowButtonRef);

  return (
    // A toast keep-clear zone (#5830): the stack starts above the status bar,
    // so a toast never hides its lock indicator or any other item.
    <footer
      ref={barRef}
      className="status-bar"
      data-testid="status-bar"
      aria-label="Status bar"
      {...TOAST_AVOID_PROPS}
    >
      <StatusBarLayoutProvider value={layout}>
        {/* Ranks (#6390, #8717): every item's rank comes from the one table
            in statusBarRanks.ts, which says the order the bar gives up room. */}
        <div className="status-bar__section status-bar__section--left">
          <StatusBarSlot id="window" {...statusBarRank("window")} label="Window">
            <WindowIndicator />
          </StatusBarSlot>
          {/* The active workspace (#6523): its name shortens with the neutral
              counts and leaves just after them. */}
          <StatusBarSlot id="workspace" {...statusBarRank("workspace")} label="Workspace">
            <WorkspaceStatus />
          </StatusBarSlot>
          <StatusBarSlot id="broadcast" {...statusBarRank("broadcast")} label="Broadcast">
            <BroadcastStatus />
          </StatusBarSlot>
          <StatusBarSlot id="schedules" {...statusBarRank("schedules")} label="Schedules">
            <ScheduleStatus />
          </StatusBarSlot>
          {/* Running automations (#9552), next to the schedules that start some. */}
          <StatusBarSlot id="automations" {...statusBarRank("automations")} label="Automations">
            <AutomationRunStatus />
          </StatusBarSlot>
          <StatusBarSlot id="portable" {...statusBarRank("portable")} label="Portable mode">
            <PortableBadge />
          </StatusBarSlot>
          <StatusBarSlot
            id="interface-size"
            {...statusBarRank("interface-size")}
            label="Interface size"
          >
            <InterfaceSizeStatus />
          </StatusBarSlot>
          <StatusBarSlot id="ssh" {...statusBarRank("ssh")} label="SSH connection">
            <SshStatus />
          </StatusBarSlot>
          <StatusBarSlot id="serial" {...statusBarRank("serial")} label="Serial connection">
            <SerialStatus />
          </StatusBarSlot>
          <StatusBarSlot id="telnet" {...statusBarRank("telnet")} label="Telnet connection">
            <TelnetStatus />
          </StatusBarSlot>
          <StatusBarSlot id="local-shell" {...statusBarRank("local-shell")} label="Local shell">
            <LocalShellStatus />
          </StatusBarSlot>
          <StatusBarSlot id="docker" {...statusBarRank("docker")} label="Container">
            <DockerStatus />
          </StatusBarSlot>
          <StatusBarSlot
            id="remote-desktop"
            {...statusBarRank("remote-desktop")}
            label="Remote desktop"
          >
            <RemoteDesktopStatus />
          </StatusBarSlot>
          <StatusBarSlot id="monitoring" {...statusBarRank("monitoring")} label="Host stats">
            <MonitoringStatus />
          </StatusBarSlot>
          <StatusBarSlot
            id="persistent-sessions"
            {...statusBarRank("persistent-sessions")}
            label="Background sessions"
          >
            <PersistentSessionsIndicator />
          </StatusBarSlot>
          <StatusBarSlot
            id="monitoring-attention"
            {...statusBarRank("monitoring-attention")}
            label="Monitoring attention"
          >
            <MonitoringAttentionStatus />
          </StatusBarSlot>
          <StatusBarSlot id="services" {...statusBarRank("services")} label="Services">
            <ServicesIndicator />
          </StatusBarSlot>
          <StatusBarSlot id="plugins" {...statusBarRank("plugins")} label="Plugins">
            <PluginsIndicator />
          </StatusBarSlot>
          <StatusBarSlot id="agents" {...statusBarRank("agents")} label="Agents">
            <AgentUpdatesIndicator />
          </StatusBarSlot>
          <StatusBarSlot id="transfers" {...statusBarRank("transfers")} label="Transfers">
            <TransferQueueIndicator />
          </StatusBarSlot>
          <StatusBarSlot
            id="plugin-widgets-left"
            {...statusBarRank("plugin-widgets-left")}
            label="Plugin widgets"
          >
            <PluginStatusBarWidgets position="left" />
          </StatusBarSlot>
          <StatusBarOverflowButton
            hidden={hidden}
            open={overflow.open}
            panelId={overflow.panelId}
            onToggle={overflow.onToggle}
            buttonRef={overflowButtonRef}
          />
        </div>
        <div ref={centerRef} className="status-bar__section status-bar__section--center">
          {chordPending && (
            <span className="status-bar__item" data-testid="chord-pending-indicator">
              ({chordPending}) was pressed. Waiting for second key…
            </span>
          )}
        </div>
        <div className="status-bar__section status-bar__section--right">
          {/* Pinned first in the right group so the lock never moves (#5628). */}
          <StatusBarSlot
            id="credential-store"
            {...statusBarRank("credential-store")}
            side="right"
            label={t("savedPasswords.statusBar.label")}
          >
            <CredentialStoreIndicator />
          </StatusBarSlot>
          <StatusBarSlot
            id="plugin-widgets-right"
            {...statusBarRank("plugin-widgets-right")}
            side="right"
            label="Plugin widgets"
          >
            <PluginStatusBarWidgets position="right" />
          </StatusBarSlot>
          <StatusBarSlot
            id="highlighting"
            {...statusBarRank("highlighting")}
            side="right"
            label="Highlighting"
          >
            <HighlightingIndicator />
          </StatusBarSlot>
          <StatusBarSlot id="update" {...statusBarRank("update")} side="right" label="Update">
            <UpdateIndicator />
          </StatusBarSlot>
          {/* Recent notifications (#6904): where a toast that went can be read again. */}
          <StatusBarSlot
            id="notifications"
            {...statusBarRank("notifications")}
            side="right"
            label="Notifications"
          >
            <NotificationBell />
          </StatusBarSlot>
          {editorStatus && <EditorStatusItems editorStatus={editorStatus} />}
        </div>
        <StatusBarOverflowPanel
          open={overflow.open}
          panelId={overflow.panelId}
          hasItems={hidden.length > 0}
          onClose={overflow.onClose}
          listRef={overflowListRef}
          appListRef={overflowAppListRef}
          groupListRef={overflowGroupListRef}
          hidden={hidden}
          shownInGroup={shownInGroup}
          buttonRef={overflowButtonRef}
        />
      </StatusBarLayoutProvider>
    </footer>
  );
}

/**
 * Status-bar window affordance (#1902, epic #1899).
 *
 * When more than one native window is open, the status bar shows this window's
 * name (e.g. "Window 2") so windows are distinguishable at a glance. With a
 * single window it renders nothing — there is nothing to disambiguate. The count
 * and label come from the backend window registry (#1900), since stores are not
 * shared across windows.
 */
function WindowIndicator() {
  const { name, count } = useWindowInfo();

  if (count <= 1) return null;

  return (
    <StatusBarTip content={name}>
      <span
        className="status-bar__item status-bar__item--with-icon"
        data-testid="status-bar-window"
      >
        <AppWindow size={ICON_SIZE.xs} />
        <span className="status-bar__label">{name}</span>
      </span>
    </StatusBarTip>
  );
}

/**
 * The color depth a remote-desktop session actually negotiates, as shown in
 * the status bar. RDP shows its saved depth. VNC negotiates only 16-bit or
 * 32-bit (#3464), so a stale value from the former shared select (e.g. "24")
 * is shown as the 32-bit it connects at; other types show none.
 */
function effectiveColorDepth(type: string, value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (type === "rdp") return String(value);
  if (type === "vnc") return String(value) === "16" ? "16" : "32";
  return undefined;
}

/**
 * Shared status-bar segment for the active graphical remote-desktop tab (#1709).
 *
 * Shows `<type glyph> host:port · via SSH user@host · WxH · N-bit` while a
 * `remote-desktop` tab is active: `host:port`, the SSH gateway of a tunnelled
 * session and (RDP / VNC) colour depth come from the connection config, and the
 * live `WxH` resolution comes from the framebuffer surfaced to the store
 * (`remoteDesktopResolutions`, keyed by session id) once a frame painted —
 * the depth shows only with it (#5626). While the session is not up
 * (`remoteDesktopStates`, keyed by tab id) it shows `host:port · <state>`
 * instead, such as "Reconnecting" or "Session ended" (#7112), the suffix every
 * session chip shows while down (#9387), greyed like them. Renders nothing for any
 * other active tab, so it disappears the moment a non-graphical tab is focused.
 */
function RemoteDesktopStatus() {
  const activeTab = useAppStore((s) => {
    const tab = getActiveTab(s);
    return tab?.contentType === "remote-desktop" ? tab : null;
  });
  const sessionId = activeTab?.sessionId ?? null;
  const resolution = useAppStore((s) =>
    sessionId ? s.remoteDesktopResolutions[sessionId] : undefined
  );
  const sessionState = useAppStore((s) =>
    activeTab ? s.remoteDesktopStates[activeTab.id] : undefined
  );
  const state = useActiveSessionChipState();

  if (!activeTab) return null;

  const cfg = connectionConfigFields(activeTab.config);
  const host = readConfigString(activeTab.config, "host") || activeTab.title || "remote";
  const port = cfg.port;
  const hostPort = port !== undefined && port !== null && port !== "" ? `${host}:${port}` : host;
  const colorDepth = effectiveColorDepth(activeTab.config.type, cfg.colorDepth);

  const via = sshTunnelVia(activeTab.config);

  const parts = [hostPort];
  if (via) parts.push(`via SSH ${via}`);
  // The live session details (resolution, depth) show only once the canvas
  // painted a frame — the tab surfaces the resolution no earlier (#5626) — and
  // only while the session is up (#7112). Otherwise the chip says the
  // session's state, in the words its tab uses, instead of a stale size: the
  // shared session-chip suffix (#9387).
  const shared = sessionState ? graphicalConnectionState(sessionState) : undefined;
  if (shared === "connected" && resolution) {
    parts.push(`${resolution.width}×${resolution.height}`);
    if (colorDepth !== undefined) parts.push(`${colorDepth}-bit`);
  }
  const facts = parts.join(" · ");
  const chip = withSessionChipState({ label: facts, tooltip: `Remote desktop: ${facts}` }, state);

  return (
    <StatusBarTip content={chip.tooltip}>
      <span
        className={`status-bar__item status-bar__item--with-icon${sessionChipDownClass(chip.down)}`}
        data-testid="status-bar-remote-desktop"
        data-down={chip.down ? "true" : undefined}
      >
        <ConnectionTypeIcon type={activeTab.config.type} size={ICON_SIZE.xs} aria-hidden />
        <StatusBarName text={chip.label} />
      </span>
    </StatusBarTip>
  );
}

/**
 * Terminal output syntax-highlighting indicator and menu (epic #1696, child
 * #1704, #8716).
 *
 * For the active terminal session it shows "Highlighting: On/Off" reflecting
 * the resolved state — the global config folded with the per-connection
 * override ({@link resolveHighlightingConfig}) — plus the runtime per-session
 * toggle. Clicking opens a menu with "On" and "Off for this session", the
 * current one ticked, and "Highlighting settings…"; choosing sets the
 * non-persisted per-session toggle (`setSessionHighlighting`) that the
 * terminal engine reacts to (#1700), so a reconnect/reopen (new session id)
 * returns to the resolved default. A click alone never flips it.
 *
 * Stays hidden unless the feature is globally enabled or already effectively on
 * for this session, keeping the status bar uncluttered until highlighting is in
 * use.
 */
function HighlightingIndicator() {
  const activeTab = useAppStore((s) => {
    const tab = getActiveTab(s);
    return tab?.contentType === "terminal" ? tab : null;
  });
  const tabId = activeTab?.id ?? null;
  const sessionId = activeTab?.sessionId ?? null;
  const globalConfig = useProjectedSettings().syntaxHighlighting;
  const perConnection = useAppStore((s) =>
    tabId ? s.tabTerminalOptions[tabId]?.syntaxHighlighting : undefined
  );
  const sessionOverride = useAppStore((s) =>
    sessionId ? s.sessionHighlighting[sessionId] : undefined
  );
  const setSessionHighlighting = useAppStore((s) => s.setSessionHighlighting);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);

  if (!activeTab || !sessionId) return null;

  const resolved = resolveHighlightingConfig(globalConfig, perConnection);
  const effective = sessionOverride ?? resolved.enabled;
  const globalEnabled = globalConfig?.enabled ?? false;

  // Stay hidden until the feature is in play: globally enabled, or already
  // effectively on for this session via a per-connection/-session override.
  if (!globalEnabled && !effective) return null;

  const label = effective
    ? "Syntax highlighting is on for this session. Click to change it."
    : "Syntax highlighting is off for this session. Click to change it.";

  return (
    <StatusBarMenu
      label={label}
      testId="status-bar-highlighting"
      triggerAttributes={{ "data-highlighting": effective ? "on" : "off" }}
      menuTestId="status-bar-highlighting-menu"
      value={
        <>
          <Highlighter size={ICON_SIZE.xs} aria-hidden />
          <span className="status-bar__label">Highlighting: {effective ? "On" : "Off"}</span>
        </>
      }
    >
      <MenuLabel>Highlighting for this session</MenuLabel>
      <MenuRadioGroup
        value={effective ? "on" : "off"}
        onValueChange={(value) => {
          const on = value === "on";
          if (on !== effective) setSessionHighlighting(sessionId, on);
        }}
      >
        <MenuRadioItem value="on" icon={<MenuTick />} data-testid="status-bar-highlighting-on">
          On
        </MenuRadioItem>
        <MenuRadioItem value="off" icon={<MenuTick />} data-testid="status-bar-highlighting-off">
          Off for this session
        </MenuRadioItem>
      </MenuRadioGroup>
      <MenuSeparator />
      <MenuItem
        onSelect={() => openSettingsTab({ category: "terminal" })}
        data-testid="status-bar-highlighting-settings"
      >
        Highlighting settings…
      </MenuItem>
    </StatusBarMenu>
  );
}

/**
 * How many services run, tunnels and file servers alike (#6063). A click shows
 * the first service that needs a look or reconnects ({@link showService},
 * #10148), as the Agents and Plugins chips show theirs; with none it opens the
 * Services view, and leaves it open.
 */
function ServicesIndicator() {
  const { entries } = useServiceEntries(false);
  // Counted as the sidebar counts them (#6076).
  const models = entries.map((entry) => entry.model);
  const running = models.filter((model) => model.health === "running");
  // What needs the user (#6028, slice 6), each part by the word its rows and the
  // list's counts use: "1 error · 2 offline" (#6217, #8163).
  const attention = models.filter(needsLook);
  const looks = serviceLookLabels(attention);
  // A tunnel that lost its connection and tries again is down for now: the bar
  // says so, not nothing (#6117).
  const reconnecting = models.filter((model) => model.health === "reconnecting");
  if (running.length === 0 && looks.length === 0 && reconnecting.length === 0) return null;

  const tunnels = running.filter((model) => model.kind === "tunnel").length;
  const servers = running.length - tunnels;
  const kinds = [
    tunnels > 0 && countOf(tunnels, "tunnel"),
    servers > 0 && countOf(servers, "file server"),
  ].filter(Boolean);
  const lost =
    reconnecting.length === 1
      ? [reconnecting[0].name, reconnecting[0].reason].filter(Boolean).join(": ")
      : reconnecting.length > 1 && `${reconnecting.length} reconnecting`;
  // Every count names what it counts (#8756): "2 services running · 1 error".
  const text = servicesChipText({
    tunnels,
    servers,
    reconnecting: reconnecting.length,
    attention,
  });
  // The name says each kind that runs, and a lone reconnecting tunnel by its
  // name; with neither, it says the chip's counts ("1 service error").
  const says =
    kinds.length > 0 || reconnecting.length === 1
      ? [kinds.length > 0 && `${kinds.join(" and ")} running`, lost, ...looks].filter(Boolean)
      : text.split(" · ");
  const lookAt = serviceToShow(models);
  // A hop by its parent's name, as it stands alone (#8789).
  const lookName = lookAt && (standaloneServiceNames(entries).get(lookAt.id) ?? lookAt.name);
  const click = lookAt ? `click to show “${lookName}”` : "click to open Services";
  const label = `${says.join(", ")} — ${click}`;
  // The attention dot (#6901): red for an error, amber for what is in doubt,
  // waits or reconnects (#7091).
  const marked = [...attention, ...reconnecting].map((model) => model.health);
  const tone = servicesAttentionTone(marked);

  return (
    <StatusBarTip content={label}>
      <button
        className="status-bar__item status-bar__item--interactive status-bar__item--with-icon"
        aria-label={label}
        data-testid="services-indicator"
        data-status-warning={looks.length > 0 ? "true" : undefined}
        onClick={() => (lookAt ? showService(lookAt.id) : showServicesView())}
      >
        <StatusBarCount
          icon={<MEANING_ICONS.service size={ICON_SIZE.xs} />}
          text={text}
          shortCount={servicesChipShortCount(marked)}
        />
        {tone && (
          <AttentionMark
            tone={tone}
            className="status-bar__attention-dot"
            testId="services-indicator-dot"
          />
        )}
      </button>
    </StatusBarTip>
  );
}

/**
 * Installed-plugin count in the status bar (#1997).
 *
 * Reads "1 plugin" / "3 plugins" (#5931), counting the store's installed-plugin
 * list; the tooltip adds the enabled count. A failed, crashed or blocked
 * plugin and a waiting update are said on the chip with the red or amber dot
 * (#9843), and a click shows the first of them ({@link showPlugin}), as the
 * Agents chip shows the agent that failed; with none it opens the Plugins
 * view. Renders nothing when no plugins are installed.
 */
function PluginsIndicator() {
  const plugins = useAppStore((s) => s.plugins);
  const attention = usePluginAttention();

  const total = plugins.length;
  if (total === 0) return null;

  const enabled = plugins.filter((p) => p.state === "active").length;
  const { text, label, tone } = pluginsIndicatorCopy(total, enabled, attention.updates, attention);
  const { lookAt } = attention;

  return (
    <StatusBarTip content={label}>
      <button
        className="status-bar__item status-bar__item--interactive status-bar__item--with-icon"
        aria-label={label}
        data-testid="plugins-indicator"
        data-status-warning={tone === "error" ? "true" : undefined}
        onClick={() => (lookAt ? showPlugin(lookAt) : revealSidebarView("plugins"))}
      >
        <StatusBarCount
          icon={<Puzzle size={ICON_SIZE.xs} aria-hidden="true" />}
          text={text}
          shortCount={pluginsShortCount(attention.updates, attention)}
        />
        {tone && (
          <AttentionMark
            tone={tone}
            className="status-bar__attention-dot"
            testId="plugins-indicator-dot"
          />
        )}
      </button>
    </StatusBarTip>
  );
}

/**
 * Agent summary in the status bar (#1347). Shows `N agents` and, when any
 * connected agent's version is older than the desktop's or must be updated
 * before it works (#8268, red), `· M updates`. It also
 * counts the agents that reconnect and those whose connection failed, and stays
 * while there is one (#7128): "2 connected · 1 failed" with the red dot, "1 agent
 * reconnecting" with the amber one; failed as the agent's row says it (#8524). Clicking opens Connections and reveals the
 * first agent that failed, needs an update or reconnects. Renders nothing with
 * no such agent.
 */
function AgentUpdatesIndicator() {
  const { remoteAgents } = useProjectedAgents();
  const desktopVersion = useDesktopVersion();
  const failed = useFailedAgents();

  const { connectedCount, updatesAvailable, updatesRequired } = summarizeAgentUpdates(
    remoteAgents,
    desktopVersion
  );
  const reconnecting = remoteAgents.filter((a) => a.connectionState === "reconnecting");
  const counts = {
    connected: connectedCount,
    reconnecting: reconnecting.length,
    failed: failed.length,
    updates: updatesAvailable,
    requiredUpdates: updatesRequired,
  };
  const copy = agentsChipCopy(counts);
  if (!copy) return null;
  // An agent that needs an update before it works is revealed too (#8268).
  const needsUpdate = remoteAgents.find(
    (a) =>
      a.connectionState === "connected" &&
      resolveAgentUpdateState(a.capabilities?.agentVersion, desktopVersion) === "incompatible"
  );
  const lookAt = failed[0] ?? needsUpdate ?? reconnecting[0];

  return (
    <StatusBarTip content={copy.label}>
      <button
        className="status-bar__item status-bar__item--interactive status-bar__item--with-icon"
        aria-label={copy.label}
        data-testid="agent-updates-indicator"
        data-status-warning={failed.length > 0 ? "true" : undefined}
        onClick={() => (lookAt ? showRemoteAgent(lookAt.id) : revealSidebarView("connections"))}
      >
        {/* An agent is the server glyph, the one the Remote agents rows draw;
            the count in words and the dot every attention mark uses (#6901). */}
        <StatusBarCount
          icon={<ConnectionTypeIcon type="remote" size={ICON_SIZE.xs} aria-hidden />}
          text={copy.text}
          shortCount={agentsChipShortCount(counts)}
        />
        {copy.tone && (
          <AttentionMark
            tone={copy.tone}
            className="status-bar__attention-dot"
            testId="agent-updates-dot"
          />
        )}
      </button>
    </StatusBarTip>
  );
}

/**
 * Monitoring status displayed in the status bar left section.
 * Shows a connection picker when disconnected, and compact stats when connected.
 */
function MonitoringStatus() {
  const {
    powerMonitoringEnabled: globalMonitoringEnabled,
    monitorLocalShells,
    statusBarMetrics,
    monitoringIntervalMs: defaultIntervalSetting,
  } = useProjectedSettings();
  // Which metric chips the user shows (#5754); unset = CPU, Mem, Disk, Net.
  const shownMetrics = resolveStatusBarMetrics(statusBarMetrics);
  // One severity scale for the chips, the host menu and its legend (#9205).
  const severityThresholds = useSeverityThresholds();
  const stopMonitoring = useAppStore((s) => s.stopMonitoring);
  const startMonitoring = useAppStore((s) => s.startMonitoring);
  const setMonitoringPaused = useAppStore((s) => s.setMonitoringPaused);
  const setMonitoringInterval = useAppStore((s) => s.setMonitoringInterval);
  const cancelMonitoring = useAppStore((s) => s.cancelMonitoring);
  const sessionCapabilities = useAppStore((s) => s.sessionCapabilities);

  const connectionTypes = useAppStore((s) => s.connectionTypes);
  const activeTabId = useAppStore((s) => getActiveTab(s)?.id ?? null);
  const activeTabConnectionType = useAppStore((s) => getActiveTab(s)?.connectionType ?? null);
  const activeTabConfig = useAppStore((s) => getActiveTab(s)?.config ?? undefined);
  // The agent hosting an agent session, for its own monitoring switch (#9472).
  const { remoteAgents } = useProjectedAgents();
  const activeTabAgentId = agentIdOfConfig(activeTabConfig);
  const activeTabAgent = activeTabAgentId
    ? remoteAgents.find((a) => a.id === activeTabAgentId)
    : undefined;
  // #2621 mount-gate cut: the active tab's exited state, region-derived (OR'd with
  // the local slice). The hook is called unconditionally with a stable "" key when
  // no tab is active (an empty key never matches a session, so `exited` is false).
  const activeTabExited = useProjectedSessionLifecycle(activeTabId ?? "").exited;

  // Per-host keying (#1231): the status bar renders the entry for
  // the active tab's monitor key — the owning terminal session id (#1232).
  // Switching tabs just changes which entry we show — other hosts keep
  // monitoring independently.
  const activeMonitorKey = useAppStore((s) => monitorKeyForTab(getActiveTab(s)));
  // A user stop from the host menu latches the monitor off (#5628) so the
  // auto-connect below does not silently restart it from the cached sample.
  const monitoringStopped = useAppStore((s) =>
    activeMonitorKey ? s.stoppedMonitorKeys[activeMonitorKey] === true : false
  );
  // The active tab's monitor entry, sourced from the authoritative
  // `system-monitors` region (#2224). Picking the active key stays a per-client
  // (presentation) concern under partial projection.
  const { monitors: projectedMonitors, history: projectedHistory } = useProjectedMonitors();
  const activeMonitor = activeMonitorKey ? (projectedMonitors[activeMonitorKey] ?? null) : null;
  const monitoringConnected = !!activeMonitor?.monitorSessionId;
  const monitoringHost = activeMonitor?.host ?? null;
  const monitoringStats = activeMonitor?.stats ?? null;
  const monitoringSampleCount = activeMonitor?.sampleCount ?? 0;
  const monitoringLoading = activeMonitor?.loading ?? false;
  const monitoringError = activeMonitor?.error ?? null;
  const monitoringStatus = activeMonitor?.status ?? null;
  const monitoringStatusReason = activeMonitor?.statusReason ?? null;
  const monitoringPaused = activeMonitor?.paused ?? false;
  const monitoringInterval =
    activeMonitor?.intervalMs ?? resolveMonitoringIntervalMs(defaultIntervalSetting);

  const activeTabSupportsMonitoring = typeSupportsMonitoring(
    connectionTypes,
    activeTabConnectionType ?? "",
    sessionCapabilities,
    activeMonitorKey
  );
  // Local shells are off unless the user opts in (#5754); remote sessions follow
  // the global default. A connection's own `enableMonitoring` always wins.
  const monitoringEnabled = activeTabSupportsMonitoring
    ? isMonitoringEnabledForTab({
        connectionType: activeTabConnectionType,
        config: activeTabConfig,
        globalEnabled: globalMonitoringEnabled,
        monitorLocalShells,
        agent: activeTabAgent,
      })
    : false;

  /** Tracks which monitor key already failed auto-connect to prevent retry loops. */
  const autoConnectFailedRef = useRef<string | null>(null);

  /**
   * Bumped by the Retry control to re-run the auto-connect effect after clearing
   * the failed-host latch, so a failed auto-connect is not a dead-end.
   */
  const [retryNonce, setRetryNonce] = useState(0);

  // Auto-connect monitoring when the active tab supports it. Every monitorable
  // tab — desktop-direct SSH and remote-session alike — subscribes to its own
  // terminal session's MonitoringProvider push path, keyed by that session id
  // (#1232). No credentials are prompted: the provider reuses the already
  // authenticated terminal session. Collection cadence and pause are driven by
  // the backend loop via setMonitoringInterval / setMonitoringPaused (#1233),
  // so there is no frontend poll timer.
  useEffect(() => {
    if (!monitoringEnabled) return;

    // Don't auto-connect while the terminal session has exited unexpectedly.
    if (activeTabExited) {
      autoConnectFailedRef.current = null;
      return;
    }

    const activeTab = getActiveTab(useAppStore.getState());
    if (!activeTab) return;

    // The monitor key is the owning terminal session id (#1232), so it doubles
    // as the sessionId passed to connectMonitoring.
    const key = monitorKeyForTab(activeTab);
    if (!key) return;
    if (useAppStore.getState().stoppedMonitorKeys[key]) return;

    // Already monitoring this session (connected or in flight) → nothing to do.
    // Switching tabs no longer tears down other hosts (#1231). The
    // monitor state is read from the authoritative `system-monitors` region (#2224).
    const existing = currentMonitorsView().monitors[key];
    if (existing && (existing.monitorSessionId || existing.loading)) return;
    if (autoConnectFailedRef.current === key) return;
    autoConnectFailedRef.current = key;

    const hostLabel = readConfigString(activeTab.config, "host") || activeTab.title || key;

    const doConnect = async () => {
      try {
        // Resolves once the backend has folded `opened` into the region; rejects
        // (with `openFailed` already recorded) on a failed connect. Clear the
        // failed latch only on success so a failing host is not retried in a loop.
        await useAppStore.getState().connectMonitoring(key, hostLabel);
        autoConnectFailedRef.current = null;
      } catch (err) {
        frontendLog(
          "monitoring",
          `monitoring auto-connect failed for ${key}: ${errorMessage(err)}`
        );
      }
    };

    doConnect();
  }, [
    activeTabId,
    activeMonitorKey,
    monitoringConnected,
    monitoringEnabled,
    monitoringStopped,
    activeTabExited,
    // Re-run auto-connect when the user hits Retry.
    retryNonce,
  ]);

  /**
   * Retry auto-connect after a failure. Clears the failed-host latch and the
   * stale error, then bumps the nonce so the auto-connect effect fires again.
   */
  const handleRetry = useCallback(() => {
    frontendLog("monitoring", "user retrying monitoring auto-connect");
    autoConnectFailedRef.current = null;
    if (activeMonitorKey) {
      useAppStore.getState().clearMonitoringError(activeMonitorKey);
    }
    setRetryNonce((n) => n + 1);
  }, [activeMonitorKey]);

  /** Restart monitoring after a user stop (#5628): clear the latch and reconnect. */
  const handleStart = useCallback(() => {
    if (!activeMonitorKey) return;
    frontendLog("monitoring", "user restarting stopped monitoring");
    autoConnectFailedRef.current = null;
    startMonitoring(activeMonitorKey);
    setRetryNonce((n) => n + 1);
  }, [activeMonitorKey, startMonitoring]);

  /** Toggle pause/resume for the active monitor with toast feedback (#1233). */
  const handleSetPaused = useCallback(
    async (paused: boolean) => {
      if (!activeMonitorKey) return;
      try {
        await setMonitoringPaused(activeMonitorKey, paused);
      } catch (err) {
        frontendLog(
          "monitoring",
          `Failed to ${paused ? "pause" : "resume"} monitoring: ${errorMessage(err)}`
        );
        toast.failure({
          title: `Couldn't ${paused ? "pause" : "resume"} monitoring`,
          reason: err,
          retry: () => void handleSetPaused(paused),
        });
      }
    },
    [activeMonitorKey, setMonitoringPaused]
  );

  /** Change the active monitor's refresh interval with toast feedback (#1233). */
  const handleSetInterval = useCallback(
    async (intervalMs: number) => {
      if (!activeMonitorKey) return;
      try {
        await setMonitoringInterval(activeMonitorKey, intervalMs);
      } catch (err) {
        frontendLog("monitoring", `Failed to set monitoring interval: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't set interval`, reason: err });
      }
    },
    [activeMonitorKey, setMonitoringInterval]
  );

  /** Cancel an in-flight monitoring connect with toast feedback (#1233). */
  const handleCancel = useCallback(async () => {
    if (!activeMonitorKey) return;
    try {
      await cancelMonitoring(activeMonitorKey);
    } catch (err) {
      frontendLog("monitoring", `Failed to cancel monitoring: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't cancel`, reason: err });
    }
  }, [activeMonitorKey, cancelMonitoring]);

  // Rolling history for the active monitor. Preferred source is the
  // region's retained ring (#3204), so a remounted status bar or a new window
  // shows the existing history at once; without it the per-metric windows are
  // reconstructed client-side from the `sampleCount`-gated stream. Both paths
  // map a sample through `monitorMetricValues` (priming gaps, no-swap, and
  // unavailable metrics as gaps).
  const monitorHistories = useMonitorHistory({
    key: activeMonitorKey,
    sampleCount: monitoringSampleCount,
    values: monitorMetricValues(monitoringStats, monitoringSampleCount),
    regionSamples: activeMonitorKey ? projectedHistory?.[activeMonitorKey] : undefined,
  });
  // When the newest reading arrived, so a frozen View history can say its age (#9341).
  const lastSampleAt = useLastSampleAt(activeMonitorKey, monitoringSampleCount);

  // Hide monitoring UI when disabled or when active tab doesn't support monitoring
  if (!monitoringEnabled) return null;

  // Stopped by the user (#5628): no metric chip may remain, so the stopped and
  // running states cannot be confused. One quiet affordance restarts it.
  if (monitoringStopped) {
    return <MonitoringStopped onStart={handleStart} />;
  }

  // While reconnecting we already have cached stats — skip the "Connecting" block
  // so the last-known data is shown immediately instead of a blank loading state.
  const isReconnectingWithCache =
    !monitoringConnected && monitoringLoading && monitoringStats !== null;

  // Not connected: show connect button (or loading/error/cancelled state)
  if (!monitoringConnected && !isReconnectingWithCache) {
    // Monitoring auto-connects for every monitorable tab, so the disconnected
    // arm only ever surfaces transient feedback: the connecting spinner, or a
    // failed-connect error with a reachable Retry. When
    // there is nothing to show, render nothing and let auto-connect run.
    if (!monitoringLoading && !monitoringError) return null;

    // The session's agent predates agent-hosted session monitoring (#3871): say
    // so instead of a generic error, and offer no Retry that could only fail.
    const parsedError = monitoringError ? parseBackendError(monitoringError) : null;
    if (!monitoringLoading && parsedError?.code === AGENT_OUTDATED_CODE) {
      return (
        <StatusBarTip content="This session runs on a remote agent that is too old to monitor it. Update the agent on this host to see its system stats.">
          <span
            className="status-bar__item monitoring-status__error"
            data-testid="monitoring-agent-outdated"
          >
            Update agent to monitor
          </span>
        </StatusBarTip>
      );
    }

    const showRetry = !monitoringLoading && monitoringError !== null;

    return (
      <>
        {monitoringLoading && (
          <>
            <span
              className="status-bar__item monitoring-status__loading"
              data-testid="monitoring-loading"
            >
              <Spinner size="xs" label={null} />
              {connectionStateHeading("connecting")}
            </span>
            {/*
              Cancel aborts the in-flight connect and tears the entry down so a
              stuck handshake is never a dead-end (#1233).
            */}
            <StatusBarTip content="Abort monitoring connect">
              <button
                className="status-bar__item status-bar__item--interactive"
                aria-label="Abort monitoring connect"
                data-testid="monitoring-cancel-btn"
                onClick={handleCancel}
              >
                <X size={ICON_SIZE.xs} />
                {connectionVerb("abort")}
              </button>
            </StatusBarTip>
          </>
        )}

        {monitoringError && (
          <MonitoringFailed error={monitoringError} onRetry={showRetry ? handleRetry : undefined} />
        )}
      </>
    );
  }

  // Connected (or reconnecting with cached stats): show compact stats.
  // A "stale" status (mid-stream drop) dims the numbers and shows a warning
  // badge so frozen data is never rendered as live (#1229).
  //
  // Exactly one status badge shows at a time, by the shared precedence
  // offline > reconnecting > stale > paused (#3730, `monitorStatusBadge`): a link
  // problem always outranks a user pause.
  const badge = monitorStatusBadge(monitoringStatus, monitoringPaused);
  const isStale = badge === "stale";
  const isOffline = badge === "offline";
  // A mid-stream drop that has entered the bounded reconnect campaign reports
  // "reconnecting". The last-known numbers are frozen while the
  // transport is re-dialled, so they get the same "not live" treatment as stale
  // — dimmed, with an explicit badge — rather than being shown as live.
  const isReconnecting = badge === "reconnecting";
  // Paused dims the numbers like stale (they are frozen), but is signalled with a
  // neutral badge rather than a warning one (#1233).
  const isPausedBadge = badge === "paused";
  const staleModifier = isFrozenMonitorBadge(badge) ? " monitoring-status__stat--stale" : "";
  // Name the host the stats describe (#5563): a local shell's monitor label is
  // otherwise the tab title (e.g. "Startup question (zsh)"), which reads as the
  // session rather than the machine. Remote tabs keep their hostname.
  const hostLabel = monitorHostLabel(activeTabConnectionType, monitoringHost);
  // In "+N" the metrics are listed under the host they describe (#6415).
  const metricGroup = hostLabel ? hostWithoutUser(hostLabel) : "Host stats";
  // Each metric names that host too (#6421): beside an icon-only host chip,
  // "Disk 91%" alone does not say whose disk.
  const metricHost = hostLabel ? hostWithoutUser(hostLabel) : null;
  const named = (text: string, detail?: string) => {
    const name = metricOnHost(text, metricHost);
    return { name, title: detail ? `${name} · ${detail}` : name };
  };
  // Connected but no sample yet (#5840): say whether it is loading, failing or
  // unsupported, instead of a bare host chip.
  const statslessChip = monitoringStats
    ? null
    : statslessMonitorChip(monitoringStatus, monitoringStatusReason, monitoringPaused);
  return (
    // One labelled, divider-separated group (#5563) so "CPU · Mem · Disk" are
    // unmistakably *this host's* numbers, not the session's or the app's.
    <span
      className="monitoring-status"
      role="group"
      aria-label={hostLabel ? `Host stats: ${hostLabel}` : "Host stats"}
      data-testid="monitoring-group"
    >
      <MonitoringDetailDropdown
        host={hostLabel}
        stats={monitoringStats}
        loading={monitoringLoading}
        monitorKey={activeMonitorKey}
        connectionType={activeTabConnectionType}
        status={monitoringStatus}
        statusReason={monitoringStatusReason}
        paused={monitoringPaused}
        intervalMs={monitoringInterval}
        histories={monitorHistories}
        lastSampleAt={lastSampleAt}
        onStop={() => activeMonitorKey && stopMonitoring(activeMonitorKey)}
        onSetPaused={handleSetPaused}
        onSetInterval={handleSetInterval}
        onCancel={handleCancel}
        onRetry={handleRetry}
      />
      {isPausedBadge && (
        <StatusBarTip content="Monitoring is paused — collection is stopped but the connection stays open.">
          <span
            className="status-bar__item status-bar__item--with-icon"
            data-testid="monitoring-paused"
          >
            <Pause size={ICON_SIZE.xs} />
            Paused
          </span>
        </StatusBarTip>
      )}
      {/*
        Offline says *why* (#3301): unreadable remote output, a lost connection,
        or an agent that stopped sending data — Retry stays one click away.
      */}
      {isOffline && isMonitorUnsupported(monitoringStatus, monitoringStatusReason) && (
        <MonitoringUnsupported />
      )}
      {isOffline && !isMonitorUnsupported(monitoringStatus, monitoringStatusReason) && (
        <StatusBarTip content="Retry monitoring connection">
          <button
            className="status-bar__item status-bar__item--interactive monitoring-status__error"
            aria-label={`Retry monitoring connection (${monitorOfflineReasonText(monitoringStatusReason)})`}
            data-testid="monitoring-retry-btn"
            data-reason={monitoringStatusReason ?? undefined}
            onClick={handleRetry}
          >
            <MEANING_ICONS.retry size={ICON_SIZE.xs} />
            {monitorOfflineLabel(monitoringStatusReason)} · Retry
          </button>
        </StatusBarTip>
      )}
      {statslessChip === "waiting" && <MonitoringWaiting />}
      {statslessChip === "unavailable" && (
        <MonitoringUnavailable reason={monitoringStatusReason} onRetry={handleRetry} />
      )}
      {statslessChip === "unsupported" && <MonitoringUnsupported />}
      {monitoringStats && (
        <>
          {/*
            A mid-stream transport drop moves the collector loop to "stale"
            (#1229). The last-known numbers are kept but dimmed and
            prefixed with a warning badge so frozen data is never shown as live.
            Recovery flips the status back to "live" and un-dims them.
          */}
          {isStale && (
            <StatusBarTip content="Monitoring data is stale — the connection dropped and the numbers below are frozen at their last-known values.">
              <span
                className="status-bar__item status-bar__item--with-icon status-bar__item--warning"
                data-testid="monitoring-stale"
              >
                <MEANING_ICONS.warning className={MEANING_TONE_CLASS.warning} size={ICON_SIZE.xs} />
                Stale
              </span>
            </StatusBarTip>
          )}
          {/*
            The bounded reconnect campaign moves the collector loop to
            "reconnecting". The last-known numbers stay visible but
            dimmed, prefixed with a spinner badge, so the user knows the
            transport dropped and is being re-dialled rather than reading the
            frozen values as live. Recovery flips the status back to "live".
          */}
          {isReconnecting && (
            <StatusBarTip content="Monitoring lost the connection and is reconnecting — the numbers below are frozen at their last-known values until it recovers.">
              <span
                className="status-bar__item status-bar__item--with-icon status-bar__item--warning"
                data-testid="monitoring-reconnecting"
              >
                <Spinner size="xs" label={null} />
                {connectionStateHeading("reconnecting")}
              </span>
            </StatusBarTip>
          )}
          {/*
            Each metric is a status item of its own (#6390): Swap and Net go
            into "+N" first, then Disk, Mem and CPU, all before the host shortens.
          */}
          {/*
            The remote collectors report CPU 0% on the first sample because there
            is no prior delta to compute a rate from. Until the
            second sample arrives the CPU item is hidden (#5563) — a fake 0% would
            mislead, and a "CPU —" placeholder read as an error rather than "not
            yet measured". Memory and disk are correct on the first sample and
            always render numerically.
          */}
          <StatusBarSlot
            id="metric-cpu"
            {...statusBarRank("metric-cpu")}
            label="CPU"
            group={metricGroup}
          >
            {!shownMetrics.has("cpu") ? null : isMetricUnavailable(monitoringStats, "cpu") ? (
              <UnavailableStat
                label="CPU"
                stats={monitoringStats}
                host={metricHost}
                testId="monitoring-cpu"
                staleModifier={staleModifier}
              />
            ) : monitoringSampleCount < 2 ? null : (
              <StatusBarTip
                content={
                  named(
                    `CPU ${formatStatusPercent(monitoringStats.cpuUsagePercent)}`,
                    `${monitoringStats.cpuUsagePercent.toFixed(1)}%`
                  ).title
                }
              >
                <span
                  className={`status-bar__item monitoring-status__stat monitoring-status__stat--${statusStatSeveritySafe(monitoringStats.cpuUsagePercent, severityThresholds)}${staleModifier}`}
                  role="group"
                  aria-label={
                    named(`CPU ${formatStatusPercent(monitoringStats.cpuUsagePercent)}`).name
                  }
                  data-testid="monitoring-cpu"
                  data-status-warning={
                    statusStatSeveritySafe(monitoringStats.cpuUsagePercent, severityThresholds) ===
                    "normal"
                      ? undefined
                      : "true"
                  }
                >
                  CPU {formatStatusPercent(monitoringStats.cpuUsagePercent)}
                </span>
              </StatusBarTip>
            )}
          </StatusBarSlot>
          <StatusBarSlot
            id="metric-mem"
            {...statusBarRank("metric-mem")}
            label="Memory"
            group={metricGroup}
          >
            {!shownMetrics.has("memory") ? null : isMetricUnavailable(monitoringStats, "memory") ? (
              <UnavailableStat
                label="Mem"
                stats={monitoringStats}
                host={metricHost}
                testId="monitoring-mem"
                staleModifier={staleModifier}
              />
            ) : (
              <StatusBarTip
                content={
                  named(
                    `Mem ${formatStatusPercent(monitoringStats.memoryUsedPercent)}`,
                    `${formatKb(monitoringStats.memoryTotalKb - monitoringStats.memoryAvailableKb)} / ${formatKb(monitoringStats.memoryTotalKb)}`
                  ).title
                }
              >
                <span
                  className={`status-bar__item monitoring-status__stat monitoring-status__stat--${statusStatSeveritySafe(monitoringStats.memoryUsedPercent, severityThresholds)}${staleModifier}`}
                  role="group"
                  aria-label={
                    named(`Mem ${formatStatusPercent(monitoringStats.memoryUsedPercent)}`).name
                  }
                  data-testid="monitoring-mem"
                  data-status-warning={
                    statusStatSeveritySafe(
                      monitoringStats.memoryUsedPercent,
                      severityThresholds
                    ) === "normal"
                      ? undefined
                      : "true"
                  }
                >
                  Mem {formatStatusPercent(monitoringStats.memoryUsedPercent)}
                </span>
              </StatusBarTip>
            )}
          </StatusBarSlot>
          <StatusBarSlot
            id="metric-disk"
            {...statusBarRank("metric-disk")}
            label="Disk"
            group={metricGroup}
          >
            {!shownMetrics.has("disk") ? null : isMetricUnavailable(monitoringStats, "disk") ? (
              <UnavailableStat
                label="Disk"
                stats={monitoringStats}
                host={metricHost}
                testId="monitoring-disk"
                staleModifier={staleModifier}
              />
            ) : (
              <StatusBarTip
                content={
                  named(
                    `${diskLabel(monitoringStats.diskMount)} ${formatStatusPercent(monitoringStats.diskUsedPercent)}`,
                    `${formatKb(monitoringStats.diskUsedKb)} / ${formatKb(monitoringStats.diskTotalKb)}`
                  ).title
                }
              >
                <span
                  className={`status-bar__item monitoring-status__stat monitoring-status__stat--${statusStatSeveritySafe(monitoringStats.diskUsedPercent, severityThresholds)}${staleModifier}`}
                  role="group"
                  aria-label={
                    named(
                      `${diskLabel(monitoringStats.diskMount)} ${formatStatusPercent(monitoringStats.diskUsedPercent)}`
                    ).name
                  }
                  data-testid="monitoring-disk"
                  data-status-warning={
                    statusStatSeveritySafe(monitoringStats.diskUsedPercent, severityThresholds) ===
                    "normal"
                      ? undefined
                      : "true"
                  }
                >
                  Disk {formatStatusPercent(monitoringStats.diskUsedPercent)}
                </span>
              </StatusBarTip>
            )}
          </StatusBarSlot>
          {/*
            Swap is only shown when the host actually has swap configured — a
            swapless host reports swapTotalKb 0, and a "Swap 0%" token would be
            noise. Older agents / non-Linux SSH remotes also report 0 here and
            so render nothing.
          */}
          <StatusBarSlot
            id="metric-swap"
            {...statusBarRank("metric-swap")}
            label="Swap"
            group={metricGroup}
          >
            {shownMetrics.has("swap") &&
              monitoringStats.swapTotalKb > 0 &&
              !isMetricUnavailable(monitoringStats, "swap") && (
                <StatusBarTip
                  content={
                    named(
                      `Swap ${formatStatusPercent(monitoringStats.swapUsedPercent)}`,
                      `${formatKb(monitoringStats.swapUsedKb)} / ${formatKb(monitoringStats.swapTotalKb)}`
                    ).title
                  }
                >
                  <span
                    className={`status-bar__item monitoring-status__stat monitoring-status__stat--${statusStatSeveritySafe(monitoringStats.swapUsedPercent, severityThresholds)}${staleModifier}`}
                    role="group"
                    aria-label={
                      named(`Swap ${formatStatusPercent(monitoringStats.swapUsedPercent)}`).name
                    }
                    data-testid="monitoring-swap"
                    data-status-warning={
                      statusStatSeveritySafe(
                        monitoringStats.swapUsedPercent,
                        severityThresholds
                      ) === "normal"
                        ? undefined
                        : "true"
                    }
                  >
                    Swap {formatStatusPercent(monitoringStats.swapUsedPercent)}
                  </span>
                </StatusBarTip>
              )}
          </StatusBarSlot>
          {/*
            Network throughput (rates). formatRate returns "" for a zero/idle
            rate, so a quiet link falls back to "0 B/s" rather than a blank.
          */}
          <StatusBarSlot
            id="metric-net"
            {...statusBarRank("metric-net")}
            label="Network"
            group={metricGroup}
          >
            {!shownMetrics.has("network") ? null : isMetricUnavailable(
                monitoringStats,
                "network"
              ) ? (
              <UnavailableStat
                label="Net"
                stats={monitoringStats}
                host={metricHost}
                testId="monitoring-net"
                staleModifier={staleModifier}
              />
            ) : (
              <StatusBarTip
                content={
                  named(
                    `Network ${formatRate(monitoringStats.netRxBytesPerSec) || "0 B/s"} down, ${
                      formatRate(monitoringStats.netTxBytesPerSec) || "0 B/s"
                    } up`
                  ).title
                }
              >
                <span
                  className={`status-bar__item monitoring-status__stat${staleModifier}`}
                  role="group"
                  aria-label={
                    named(
                      `Network ${formatRate(monitoringStats.netRxBytesPerSec) || "0 B/s"} down, ${
                        formatRate(monitoringStats.netTxBytesPerSec) || "0 B/s"
                      } up`
                    ).name
                  }
                  data-testid="monitoring-net"
                >
                  {`Net ↓${formatRate(monitoringStats.netRxBytesPerSec) || "0 B/s"} ↑${
                    formatRate(monitoringStats.netTxBytesPerSec) || "0 B/s"
                  }`}
                </span>
              </StatusBarTip>
            )}
          </StatusBarSlot>
        </>
      )}
    </span>
  );
}

/**
 * The label for the host a monitor describes (#5563). A local shell monitors
 * the machine termiHub runs on, so it is named "This computer" (the app's term
 * for it, see `runLocation.ts`) rather than by the tab's title.
 */
export function monitorHostLabel(
  connectionType: string | null,
  host: string | null
): string | null {
  if (connectionType === "local") return "This computer";
  return host;
}

/** `deploy@build-box` → `build-box`: the machine, without who signs in. */
export function hostWithoutUser(host: string): string {
  const at = host.lastIndexOf("@");
  return at >= 0 ? host.slice(at + 1) : host;
}

export {
  PAUSE_DESCRIPTION,
  PAUSE_NO_DATA_DESCRIPTION,
  RESUME_DESCRIPTION,
  RESUME_NO_DATA_DESCRIPTION,
  STOP_DESCRIPTION,
} from "./MonitorMenuItems";

/** Props for {@link MonitoringDetailDropdown}. */
interface MonitoringDetailDropdownProps {
  host: string | null;
  stats: SystemStats | null;
  loading: boolean;
  /** Active monitor key, or null when none is resolvable. */
  monitorKey: string | null;
  /** Connection type of the active tab; limits the kill signal menu (#3209). */
  connectionType: string | null;
  /** Observable collector-loop status of the active monitor. */
  status: MonitorStatus | null;
  /** Why the active monitor left `live` (#3301), or `null`. */
  statusReason: MonitorStatusReason | null;
  /** Whether collection is currently paused (#1233). */
  paused: boolean;
  /** Current per-entry refresh interval in ms (#1233). */
  intervalMs: number;
  /** Rolling per-metric history for the sparklines and history panel. */
  histories: MonitorHistories;
  /** When the newest reading arrived (epoch ms), or `null` before one (#9341). */
  lastSampleAt: number | null;
  /** Stop collecting readings; the terminal session stays open (#5750). */
  onStop: () => void;
  /** Pause/resume collection (#1233). */
  onSetPaused: (paused: boolean) => void | Promise<void>;
  /** Change the refresh interval (#1233). */
  onSetInterval: (intervalMs: number) => void | Promise<void>;
  /** Abort an in-flight connect (#1233). */
  onCancel: () => void | Promise<void>;
  /** Retry after an offline/failed connect (#1233). */
  onRetry: () => void;
}

/**
 * Hostname button with dropdown showing full monitoring details plus lifecycle
 * controls: Pause/Resume, a refresh-interval selector, and — depending on the
 * collector status — a Cancel (connecting) or Retry (offline) affordance, plus
 * Stop monitoring (#1233, #5750).
 */
function MonitoringDetailDropdown({
  host,
  stats,
  loading,
  monitorKey,
  connectionType,
  status,
  statusReason,
  paused,
  intervalMs,
  histories,
  lastSampleAt,
  onStop,
  onSetPaused,
  onSetInterval,
  onCancel,
  onRetry,
}: MonitoringDetailDropdownProps) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [processesOpen, setProcessesOpen] = useState(false);
  const severityThresholds = useSeverityThresholds();
  const diskMount = stats?.diskMount ?? null;
  const metricBlocks = useMemo(
    () => buildMetricBlocks(histories, diskMount),
    [histories, diskMount]
  );
  const hasAnyHistory = metricBlocks.some((b) => b.hasData);
  const isConnecting = status === "connecting" || (loading && !stats);
  // The menu leads with the monitor's state, dims frozen numbers and offers only
  // the actions that can do something in that state (#8334).
  const menuState = monitorMenuState({
    status,
    reason: statusReason,
    paused,
    hasStats: !!stats,
    loading,
  });
  const actions = monitorMenuActions(menuState);
  const frozen = isFrozenMenuState(menuState);
  // A mid-stream reconnect leaves `loading` false (the entry stays connected)
  // but reports status "reconnecting"; reflect it on the host button
  // with the same spinner + title as an in-flight connect so the recovery is
  // visible at the host level, not only via the badge.
  const isReconnecting = status === "reconnecting";
  const showSpinner = loading || isReconnecting;
  // The SSH chip names the user; the host chip names the machine (#6390).
  const displayHost = host ? hostWithoutUser(host) : "";
  // Beside an SSH or telnet chip for the same machine the host is its icon
  // alone, at every width (#8717): that chip already names it, and the name
  // twice pushed CPU, Mem and the bell out of an 800 px bar. The tooltip,
  // accessible name and menu title keep it whole.
  const tabType = useAppStore((s) => getActiveTab(s)?.config?.type ?? null);
  const tabHost = useAppStore((s) => {
    const config = getActiveTab(s)?.config;
    return config ? readConfigString(config, "host") : null;
  });
  const namedByTab = hostNamedByTab(displayHost, tabType, tabHost);
  const hostTitle = isReconnecting
    ? `${connectionStateWord("reconnecting")} to ${host ?? "monitor"}…`
    : loading
      ? `${connectionStateWord("connecting")} to ${host ?? "monitor"}…`
      : (host ?? undefined);
  return (
    <>
      <StatusBarMenu
        // The host may be cut or shown as its icon only (#6390), so the
        // tooltip names it whole; while connecting / reconnecting it says so,
        // which the collapsed spinner label does not spell out.
        tooltip={hostTitle ?? null}
        // Its short form may be the icon alone (#6415): the name stays whole here.
        label={hostTitle ? `Host stats: ${hostTitle}` : "Host stats"}
        testId="monitoring-host"
        className="monitoring-status__host"
        width="wide"
        collisionPadding={8}
        menuClassName="monitoring-menu"
        menuTestId="monitoring-menu"
        value={
          <>
            {showSpinner ? (
              <Spinner size="xs" label={null} />
            ) : (
              <MEANING_ICONS.hostStats size={ICON_SIZE.xs} />
            )}
            {!namedByTab && (
              <StatusBarName text={displayHost} className="monitoring-status__host-label" host />
            )}
          </>
        }
      >
        {/* Headed by the name the user knows (#5840) — the host as configured,
              the same text as the chip; the resolved hostname is a muted row. */}
        {host && (
          <div className="monitoring-menu__heading" data-testid="monitoring-menu-host">
            {host}
          </div>
        )}
        {/* The state first (#8334): what is wrong, how old the numbers are, Retry. */}
        {menuState !== "live" && (
          <>
            <MonitoringMenuStateLine state={menuState} reason={statusReason} onRetry={onRetry} />
            <MenuSeparator />
          </>
        )}
        {stats && <MonitoringHostInfo stats={stats} configuredHost={host} />}
        {/* A state line already closed with a separator above. */}
        {(stats || (host && menuState === "live")) && <MenuSeparator />}
        {/*
            One compact row per metric (#5628): label, inline mini-sparkline and
            the latest value, rendered only once a metric has a real
            (post-priming) sample. The full charts live in View history.
          */}
        {hasAnyHistory && (
          <>
            <MonitoringMetricRows blocks={metricBlocks} frozen={frozen} />
            {/* Open the fuller history panel with larger time-series charts. */}
            <MenuItem onSelect={() => setHistoryOpen(true)} data-testid="monitoring-history-open">
              <LineChart size={ICON_SIZE.sm} />
              View history
            </MenuItem>
            <MenuSeparator />
          </>
        )}
        {/*
            Per-core CPU mini-bars (#3178). Rendered only when the collector
            supplies per-core data — empty for a non-Linux SSH remote or an older
            agent — so hosts without it are unaffected.
          */}
        {stats && stats.perCoreCpuPercent.length > 0 && (
          <>
            <PerCoreCpuBars values={stats.perCoreCpuPercent} frozen={frozen} />
            <MenuSeparator />
          </>
        )}
        {/* Process list + kill — opens the process table panel. */}
        {monitorKey && actions.processes && (
          <>
            {stats && isMetricUnavailable(stats, "processes") ? (
              // The stats fallback cannot list processes (#3202): say so
              // rather than open a panel that can only fail.
              <MenuItem disabled data-testid="monitoring-processes-unavailable">
                <ListTree size={ICON_SIZE.sm} />
                {unavailableTitle("Processes", stats)}
              </MenuItem>
            ) : (
              <MenuItem
                onSelect={() => setProcessesOpen(true)}
                data-testid="monitoring-processes-open"
              >
                <ListTree size={ICON_SIZE.sm} />
                View processes
              </MenuItem>
            )}
            <MenuSeparator />
          </>
        )}
        {/*
            Pause / Resume — keeps the transport open, toggles collection (#1233).
            Each lifecycle item says what it does (#5840), so Pause and Stop are
            never two names for the same thing. Before the first sample there
            are no numbers to keep, so the line says so (#8441).
          */}
        {actions.pause && (
          <MonitorPauseMenuItem
            paused={paused}
            hasStats={!!stats}
            disabled={!monitorKey}
            onSetPaused={onSetPaused}
          />
        )}

        {/* Cancel an in-flight connect (#1233); Retry sits under the state line. */}
        {isConnecting && (
          <MenuItem
            onSelect={() => onCancel()}
            disabled={!monitorKey}
            data-testid="monitoring-cancel-btn"
          >
            <X size={ICON_SIZE.sm} />
            {connectionVerb("abort")}
          </MenuItem>
        )}

        {/* Refresh interval as one "Refresh: 2 s ▸" submenu row (#1233, #5628);
              hidden while nothing is collected (#8334). */}
        {actions.refresh && (
          <>
            <MenuSeparator />
            <MonitoringRefreshSubmenu
              intervalMs={intervalMs}
              enabled={!!monitorKey}
              onSetInterval={onSetInterval}
            />
          </>
        )}

        {/* Every block above ends in a separator when Pause, Abort and Refresh are all hidden. */}
        {(actions.pause || isConnecting || actions.refresh) && <MenuSeparator />}

        {/* Only the readings stop, never the session (#5750), so not "Disconnect". */}
        <MonitorStopMenuItem onSelect={onStop} iconTestId="monitoring-stop-icon" />
      </StatusBarMenu>
      <MonitoringHistoryPanel
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        host={host}
        histories={histories}
        diskMount={diskMount}
        intervalMs={intervalMs}
        state={menuState}
        reason={statusReason}
        thresholds={severityThresholds}
        lastSampleAt={lastSampleAt}
      />
      {monitorKey && (
        <ProcessTablePanel
          open={processesOpen}
          onOpenChange={setProcessesOpen}
          host={host}
          sessionId={monitorKey}
          connectionType={connectionType}
        />
      )}
    </>
  );
}

export { filterLanguages } from "./EditorStatusItems";
