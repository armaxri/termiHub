import { useCallback, useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { monitorServiceState, serviceStateDot } from "@/utils/serviceState";
import { t, tf } from "@/i18n/catalog";
import { hostChoice, type HostChoice } from "@/utils/hostChoice";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import "@/components/ServiceListItem/ServiceListItem.css";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import "./NetworkTools.css";
import {
  Activity,
  Play,
  Pause,
  RefreshCw,
  Plus,
  StopCircle,
  Trash2,
  AlertTriangle,
  HardDrive,
  Pencil,
} from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  networkHttpMonitorList,
  networkHttpMonitorStop,
  networkHttpMonitorPause,
  networkHttpMonitorResume,
  onHttpMonitorChanged,
  onHttpMonitorCheck,
} from "@/services/networkApi";
import type { NetworkTool } from "@/types/terminal";
import type { HttpMonitorState } from "@/types/network";
import { frontendLog } from "@/utils/frontendLog";
import {
  BreakableToken,
  Button,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  SidebarEmptyState,
  MenuItem,
  StatusDot,
  toast,
  Tooltip,
} from "@/components/ui";
import type { StatusTone } from "@/components/ui";
import { SidebarListItem } from "@/components/SidebarListItem";
import { UrlCut } from "@/components/ui/UrlCut";
import { isMonitorStale } from "./monitorStaleness";
import { NETWORK_TOOL_ICON } from "./networkToolIcon";
import { useMonitorEditRequest } from "./monitorEditRequest";
import { openMonitor, openNewMonitor } from "./monitorShowRequest";
import { useMonitorDelete, useShownMonitors } from "./monitorDelete";
import { rescueMonitorFocus } from "./monitorDeleteFocus";
import {
  monitorNextSteps,
  monitorRowMarker,
  monitorRowName,
  monitorRowTooltip,
  monitorRunActions,
  type MonitorNextStep,
} from "./monitorRow";
import { errorMessage } from "@/utils/errorMessage";
import { clock } from "@/utils/clock";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { NETWORK_TOOL_QUICK_ACTIONS } from "@/utils/networkToolActions";
/**
 * How often the sidebar re-evaluates monitor ages/staleness. The backend poller
 * only emits on each check, so without this tick a long-interval monitor's
 * "checked N ago" tooltip line would freeze and it would never flip to overdue between
 * polls.
 */
const STALENESS_TICK_MS = 5_000;

interface QuickActionProps {
  label: string;
  tool: NetworkTool;
}

function QuickAction({ label, tool }: QuickActionProps) {
  const openNetworkDiagnosticTab = useAppStore((s) => s.openNetworkDiagnosticTab);
  // The tool's own icon, the same one its tab shows (#6479).
  const Icon = NETWORK_TOOL_ICON[tool];
  return (
    <Button
      variant="ghost"
      size="sm"
      fullWidth
      className="network-sidebar__list-action"
      icon={<Icon size={ICON_SIZE.xs} />}
      onClick={() => openNetworkDiagnosticTab(tool)}
      data-testid={`network-quick-action-${tool}`}
    >
      {label}
    </Button>
  );
}

interface MonitorRowProps {
  monitor: HttpMonitorState;
  now: number;
  onStop: (id: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRemove: (id: string) => void;
  onOpen: (id: string) => void;
  /** Open the monitor page with it in the form, to change it in place (#6343). */
  onEdit: (id: string) => void;
  /** The machine it checks from, by name; none for this computer (#6039). */
  runsOn?: string;
  /** Where it runs, as stored. */
  host: HostChoice;
  /** Whether the agent it runs on is connected. */
  agentConnected: boolean;
  onNextStep: (step: MonitorNextStep["id"], id: string) => void;
  /** The list's monitor names, for a named row's sibling-aware cut (#6461). */
  siblingNames?: readonly string[];
}

/** Tone and accessible name of a monitor's status dot. */
function monitorStatus(
  monitor: HttpMonitorState,
  stale: boolean
): { tone: StatusTone; label: string; pulse?: boolean; hollow?: boolean } {
  const { running, paused, lastResult } = monitor;
  // On an agent, the states of a service (#6052).
  const state = monitorServiceState(monitor);
  // Its agent is gone: nothing is known, grey, unlike Stopping (round 2).
  if (state === "notReachable") {
    return { tone: "neutral", label: t("monitor.state.agentOffline"), hollow: true };
  }
  if (state === "error") return { tone: "error", label: t("monitor.state.notStarted") };
  if (state !== "running" && state !== "stopped") {
    const dot = serviceStateDot(state);
    return { tone: dot.tone, label: dot.label, pulse: dot.pulse };
  }
  if (!running) {
    // Stopped: grey, as nothing checks; a red dot is for one that runs and
    // fails. A failed last check is said in words beside it (#6215, rows-1).
    return {
      tone: "neutral",
      label: t(
        lastResult && !lastResult.ok ? "monitor.state.lastCheckFailed" : "monitor.marker.stopped"
      ),
    };
  }
  if (paused) return { tone: "neutral", label: "Paused" };
  if (!lastResult) return { tone: "neutral", label: "Checking", pulse: true };
  if (stale) return { tone: "warning", label: "Overdue" };
  return lastResult.ok ? { tone: "success", label: "Up" } : { tone: "error", label: "Down" };
}

/**
 * One HTTP monitor in the sidebar, built on the shared {@link SidebarListItem}
 * like the tunnel and service rows (#5193). Per the list-row rule (#5789,
 * docs/copy-style.md -> "List rows"): the status dot, the monitor's name (its
 * URL when it has none), and its state with its description on one line, as a
 * Services row says them. The URL, method, interval and the latest reading are
 * in the row's tooltip.
 */
function MonitorRow({
  monitor,
  now,
  onStop,
  onPause,
  onResume,
  onRemove,
  onOpen,
  onEdit,
  runsOn,
  siblingNames,
  host,
  agentConnected,
  onNextStep,
}: MonitorRowProps) {
  const { config, lastResult } = monitor;
  // Only what can be done now, and what helps with why it does not check.
  const runs = monitorRunActions(monitor, host);
  const nextSteps = monitorNextSteps(monitor, host, agentConnected);
  const state = monitorServiceState(monitor);
  const where =
    runsOn ?? t(host.kind === "thisComputer" ? "monitor.where.here" : "monitor.where.unknown");
  const stale = isMonitorStale(lastResult?.timestampMs, config.intervalMs, now);
  const status = monitorStatus(monitor, stale);
  const marker = monitorRowMarker(monitor, now);
  const label = config.name?.trim() || config.url;
  const description = config.description?.trim();
  // The marker reads as the Open button's description, its name being the
  // monitor's name or full URL (#4349).
  const idBase = useId();
  const markerId = `${idBase}-marker`;

  /** Run a row action without the click also opening the monitor. */
  const act = (fn: (id: string) => void) => (e: MouseEvent) => {
    e.stopPropagation();
    fn(config.id);
  };

  const markerEl =
    marker.kind === "overdue" ? (
      <Tooltip
        content={`Overdue: last check was more than 2× the ${Math.round(
          config.intervalMs / 1000
        )}s interval ago; this reading may be out of date`}
        side="left"
      >
        <span
          id={markerId}
          className="network-sidebar__monitor-stale"
          data-testid={`monitor-stale-${config.id}`}
        >
          <AlertTriangle size={ICON_SIZE.xs} aria-hidden="true" />
          {marker.label}
        </span>
      </Tooltip>
    ) : (
      <span
        id={markerId}
        className={
          marker.kind === "down" || marker.kind === "lastCheckFailed"
            ? "network-sidebar__monitor-down"
            : undefined
        }
        data-testid={`monitor-marker-${config.id}`}
      >
        {marker.label}
      </span>
    );

  return (
    <ContextMenuRoot>
      <ContextMenuTrigger asChild>
        <SidebarListItem
          testId={`monitor-row-${config.id}`}
          nameTestId={`monitor-url-${config.id}`}
          // A URL as its name keeps its domain and last segment (#6439).
          name={
            config.name?.trim() ? (
              monitorRowName(monitor)
            ) : (
              <UrlCut text={monitorRowName(monitor)} />
            )
          }
          nameTooltip={label}
          nameSiblings={siblingNames}
          tooltip={monitorRowTooltip(monitor, now, runsOn)}
          tooltipTestId={`monitor-tooltip-${config.id}`}
          description={description}
          descriptionTestId={`monitor-description-${config.id}`}
          onClick={() => onOpen(config.id)}
          status={
            <StatusDot
              tone={status.tone}
              label={status.label}
              pulse={status.pulse}
              hollow={status.hollow}
              testId={`monitor-status-${config.id}`}
            />
          }
          actions={
            <>
              <Tooltip content="Open monitor" side="top">
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  aria-label={`Open monitor ${label}`}
                  aria-describedby={marker ? markerId : undefined}
                  data-testid={`monitor-open-${config.id}`}
                  icon={<Activity size={ICON_SIZE.xs} />}
                  onClick={act(onOpen)}
                />
              </Tooltip>
              {runs.pause && (
                <Tooltip content="Pause monitor" side="top">
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    aria-label="Pause monitor"
                    icon={<Pause size={ICON_SIZE.xs} />}
                    onClick={act(onPause)}
                  />
                </Tooltip>
              )}
              {runs.resume && (
                <Tooltip content="Resume monitor" side="top">
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    aria-label="Resume monitor"
                    icon={<Play size={ICON_SIZE.xs} />}
                    onClick={act(onResume)}
                  />
                </Tooltip>
              )}
              {runs.stop && (
                <Tooltip content="Stop monitor" side="top">
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    aria-label="Stop monitor"
                    icon={<StopCircle size={ICON_SIZE.xs} />}
                    onClick={act(onStop)}
                  />
                </Tooltip>
              )}
            </>
          }
          details={
            <>
              {/* Where it runs when that is not this computer, as on a Services row
              (live review 2026-11-28); a long name is cut at its end. */}
              {host.kind !== "thisComputer" && (
                <Tooltip content={tf("monitor.tooltip.runsOn", { machine: where })} side="right">
                  <span
                    className="service-row__machine"
                    data-testid={`monitor-machine-${config.id}`}
                  >
                    <HardDrive
                      size={ICON_SIZE.xs}
                      className="service-row__machine-icon"
                      aria-hidden="true"
                    />
                    <span className="network-sidebar__monitor-where">{where}</span>
                  </span>
                </Tooltip>
              )}
              {/* Its state on its own line, under the description, as on the other
              rows: an error then never reads into what the monitor is for (#6327). */}
              <span
                className="network-sidebar__monitor-meta"
                data-testid={`monitor-meta-${config.id}`}
              >
                {markerEl}
              </span>
              {(monitor.reason || nextSteps.length > 0) && (
                <span
                  className="service-row__reason network-sidebar__monitor-reason"
                  data-state={state}
                  data-testid={`monitor-reason-${config.id}`}
                >
                  {monitor.reason && <BreakableToken text={monitor.reason} />}
                  {nextSteps.map((step) => (
                    <span key={step.id}>
                      {" "}
                      <button
                        type="button"
                        className="service-row__next"
                        data-testid={`monitor-step-${step.id}-${config.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onNextStep(step.id, config.id);
                        }}
                      >
                        {step.label}
                      </button>
                    </span>
                  ))}
                </span>
              )}
            </>
          }
        />
      </ContextMenuTrigger>
      <ContextMenuContent
        aria-label={tf("monitor.menu", { name: label })}
        // Its keys are its own, not the list's.
        onKeyDown={(e) => e.stopPropagation()}
      >
        <MenuItem onSelect={() => onOpen(config.id)} data-testid={`monitor-menu-open-${config.id}`}>
          <Activity size={ICON_SIZE.sm} /> {t("monitor.action.open")}
        </MenuItem>
        <MenuItem onSelect={() => onEdit(config.id)} data-testid={`monitor-menu-edit-${config.id}`}>
          <Pencil size={ICON_SIZE.sm} /> {t("monitor.action.edit")}
        </MenuItem>
        <MenuItem
          danger
          onSelect={() => onRemove(config.id)}
          data-testid={`monitor-menu-delete-${config.id}`}
        >
          <Trash2 size={ICON_SIZE.sm} /> {t("monitor.action.delete")}
        </MenuItem>
      </ContextMenuContent>
    </ContextMenuRoot>
  );
}

/**
 * Sidebar panel for the Network Tools activity bar entry.
 *
 * Shows quick-action launchers, running HTTP monitors, and local utilities.
 */
export function NetworkToolsSidebar() {
  // A deleted monitor is gone from the list at once; Undo brings it back (#6831).
  const httpMonitors = useShownMonitors(useAppStore((s) => s.httpMonitors));
  // The names the list shows side by side: each is cut against them (#6461).
  const monitorNames = useSiblingNames(httpMonitors.map(monitorRowName));
  const setHttpMonitors = useAppStore((s) => s.setHttpMonitors);
  const openNetworkDiagnosticTab = useAppStore((s) => s.openNetworkDiagnosticTab);
  const { remoteAgents } = useProjectedAgents();
  const connectAgent = useConnectAgent();
  /** The machine a monitor checks from, by name; none for this computer (#6039). */
  const runsOnOf = (monitor: HttpMonitorState): string | undefined => {
    const host = hostChoice(monitor.config.host);
    if (host.kind !== "agent") return undefined;
    return remoteAgents.find((a) => a.id === host.agentId)?.name ?? host.agentId;
  };

  // A ticking "now" so relative ages and the overdue flag refresh on their own
  // between check events — otherwise a long-interval monitor's dot would stay a
  // stale "up" until the next poll.
  const [now, setNow] = useState(() => clock.now());

  // Load monitors on mount.
  const refreshMonitors = useCallback(async () => {
    try {
      const monitors = await networkHttpMonitorList();
      setHttpMonitors(monitors);
    } catch (err) {
      frontendLog("network_sidebar", `Failed to load monitors: ${errorMessage(err)}`);
    }
  }, [setHttpMonitors]);

  useEffect(() => {
    void refreshMonitors();
  }, [refreshMonitors]);

  // Stay live: a monitor started while the sidebar is already mounted emits
  // `network-http-monitor-check` events (the first fires immediately on start).
  // Refetch on every check so a newly started monitor appears, and so running
  // monitors' status/latency stay current — without this the list only updated
  // on mount, manual Refresh, or stop (#986).
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    let unlistenChanged: (() => void) | null = null;
    const keep = (fn: () => void, into: (fn: () => void) => void) => (disposed ? fn() : into(fn));
    const failed = (err: unknown) =>
      frontendLog("network_sidebar", `Failed to subscribe to checks: ${errorMessage(err)}`);
    onHttpMonitorCheck(() => {
      void refreshMonitors();
    })
      .then((fn) => keep(fn, (f) => (unlisten = f)))
      .catch(failed);
    // Its agent went or came back (#6052): the row says so without a check.
    onHttpMonitorChanged(() => {
      void refreshMonitors();
    })
      .then((fn) => keep(fn, (f) => (unlistenChanged = f)))
      .catch(failed);

    return () => {
      disposed = true;
      unlisten?.();
      unlistenChanged?.();
    };
  }, [refreshMonitors]);

  // Advance "now" on a fixed cadence so ages age and overdue monitors surface
  // without needing a check event to arrive.
  useEffect(() => {
    const id = clock.setInterval(() => setNow(clock.now()), STALENESS_TICK_MS);
    return () => clock.clearInterval(id);
  }, []);

  const handleStopMonitor = useCallback(
    async (id: string) => {
      try {
        await networkHttpMonitorStop(id);
        await refreshMonitors();
      } catch (err) {
        frontendLog("network_sidebar", `Failed to stop monitor: ${errorMessage(err)}`);
        toast.failure({
          title: "Couldn't stop monitor",
          reason: err,
          retry: () => void handleStopMonitor(id),
        });
      }
    },
    [refreshMonitors]
  );

  const handlePauseMonitor = useCallback(
    async (id: string) => {
      try {
        await networkHttpMonitorPause(id);
        await refreshMonitors();
      } catch (err) {
        frontendLog("network_sidebar", `Failed to pause monitor: ${errorMessage(err)}`);
        toast.failure({
          title: "Couldn't pause monitor",
          reason: err,
          retry: () => void handlePauseMonitor(id),
        });
      }
    },
    [refreshMonitors]
  );

  const handleResumeMonitor = useCallback(
    async (id: string) => {
      try {
        await networkHttpMonitorResume(id);
        await refreshMonitors();
      } catch (err) {
        frontendLog("network_sidebar", `Failed to resume monitor: ${errorMessage(err)}`);
        toast.failure({
          title: "Couldn't resume monitor",
          reason: err,
          retry: () => void handleResumeMonitor(id),
        });
      }
    },
    [refreshMonitors]
  );

  const monitorsRef = useRef<HTMLDivElement>(null);
  /**
   * The one delete flow (#7909): confirm, then Undo (#6831); its checks go
   * only once the Undo window ends. Focus moves to the next row, the previous
   * one or the heading (#6850).
   */
  const monitorDelete = useMonitorDelete((monitor) => {
    if (monitorsRef.current) rescueMonitorFocus(monitorsRef.current, monitor.config.id);
  });
  const requestMonitorDelete = monitorDelete.request;
  const handleRemoveMonitor = useCallback(
    (id: string) => {
      const monitor = httpMonitors.find((m) => m.config.id === id);
      if (monitor) requestMonitorDelete(monitor);
    },
    [httpMonitors, requestMonitorDelete]
  );

  /** Whether the agent `monitor` runs on is connected. */
  const agentConnected = (monitor: HttpMonitorState): boolean => {
    const host = hostChoice(monitor.config.host);
    return (
      host.kind === "agent" &&
      remoteAgents.find((a) => a.id === host.agentId)?.connectionState === "connected"
    );
  };

  /** A reason's next step: connect its agent, or open it to set it up again. */
  const handleNextStep = (step: MonitorNextStep["id"], id: string) => {
    const monitor = httpMonitors.find((m) => m.config.id === id);
    const host = monitor ? hostChoice(monitor.config.host) : undefined;
    if (step === "connectAgent" && host?.kind === "agent") {
      void connectAgent(host.agentId);
      return;
    }
    openNetworkDiagnosticTab("http-monitor");
  };

  /** Open the monitor page showing `id`'s checks (#6830). */
  const handleOpenMonitor = useCallback((id: string) => openMonitor(id), []);

  /** Open the monitor page with `id` in its form (#6343). */
  const handleEditMonitor = useCallback(
    (id: string) => {
      useMonitorEditRequest.getState().request(id);
      openNetworkDiagnosticTab("http-monitor");
    },
    [openNetworkDiagnosticTab]
  );

  return (
    <div className="network-sidebar" data-testid="network-tools-sidebar">
      {/* Quick Actions */}
      <div className="network-sidebar__section">
        <h3 className="ui-section-label network-sidebar__section-title">Quick actions</h3>
        {/* The palette offers the same list (#7089). */}
        {NETWORK_TOOL_QUICK_ACTIONS.map(({ tool, label }) => (
          <QuickAction key={tool} label={label} tool={tool} />
        ))}
      </div>

      {/* HTTP Monitors */}
      <div
        ref={monitorsRef}
        className="network-sidebar__section"
        data-testid="network-monitors-section"
      >
        {/* The h3 holds the title only (#6626), so the heading's name is
            "Monitors" and the Refresh button stays outside it. */}
        <div className="ui-section-label network-sidebar__section-title">
          {/* Focusable by script only: focus lands here once the last monitor
              is deleted (#6850). */}
          <h3
            className="network-sidebar__section-heading"
            tabIndex={-1}
            data-testid="network-monitors-heading"
          >
            Monitors
          </h3>
          {/* Labelled, not icon-only (#6503); the name says what it refreshes. */}
          <Button
            variant="ghost"
            size="sm"
            className="network-sidebar__section-action"
            aria-label="Refresh monitors"
            data-testid="network-refresh-monitors"
            icon={<RefreshCw size={ICON_SIZE.xs} />}
            onClick={refreshMonitors}
          >
            Refresh
          </Button>
        </div>
        {httpMonitors.length === 0 && (
          // The shared sub-section empty (#6579): its button replaces the
          // "New monitor" row below, so the action shows once.
          <SidebarEmptyState
            compact
            icon={Activity}
            title="No monitors yet"
            purpose="A monitor checks a web address at set times and tells you when it stops answering."
            primaryAction={{
              label: "New monitor",
              icon: <Plus size={ICON_SIZE.sm} />,
              onClick: openNewMonitor,
              testId: "network-new-monitor",
            }}
            data-testid="network-monitors-empty"
          />
        )}
        {httpMonitors.map((m) => (
          <MonitorRow
            key={m.config.id}
            monitor={m}
            host={hostChoice(m.config.host)}
            agentConnected={agentConnected(m)}
            onNextStep={handleNextStep}
            now={now}
            onStop={handleStopMonitor}
            onPause={handlePauseMonitor}
            onResume={handleResumeMonitor}
            onRemove={handleRemoveMonitor}
            onOpen={handleOpenMonitor}
            onEdit={handleEditMonitor}
            runsOn={runsOnOf(m)}
            siblingNames={monitorNames}
          />
        ))}
        {httpMonitors.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            fullWidth
            className="network-sidebar__list-action"
            icon={<Plus size={ICON_SIZE.xs} />}
            onClick={openNewMonitor}
            data-testid="network-new-monitor"
          >
            New monitor
          </Button>
        )}
      </div>

      {/* Local Utilities */}
      <div className="network-sidebar__section">
        <h3 className="ui-section-label network-sidebar__section-title">This computer</h3>
        <QuickAction label="View open ports" tool="open-ports" />
      </div>
      {monitorDelete.dialog}
    </div>
  );
}
