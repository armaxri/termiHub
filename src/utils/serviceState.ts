/**
 * The nine states of a service (#6028): one set of words, dots and run buttons
 * for tunnels and file servers, so a state reads the same wherever it is shown.
 * See docs/concepts/implemented/services.html, "States and actions".
 *
 * The row says what the service *is*, not what termiHub hopes: an agent-hosted
 * service whose agent is gone is "Not reachable", never "Running".
 */
import type { HttpMonitorState } from "@/types/network";
import type { HttpMonitorStatus } from "@/types/generated/HttpMonitorStatus";
import type { StatusTone } from "@/components/ui";
import { t, type MessageId } from "@/i18n/catalog";
import type { ServerStatus } from "@/types/embeddedServer";
import type { TunnelStatus } from "@/types/tunnel";

export type ServiceState =
  | "stopped"
  | "waiting"
  | "starting"
  | "running"
  | "reconnecting"
  | "stopping"
  | "error"
  | "needsConnection"
  | "notReachable";

/** What the row's run button does; `null` when there is nothing to run. */
export type ServiceRunAction = "start" | "stop" | "stopWaiting" | "retry";

interface ServiceStateInfo {
  label: MessageId;
  tone: StatusTone;
  pulse?: boolean;
  hollow?: boolean;
  /** A ring crossed by a slash: in doubt, not on its way (#6342). */
  slashed?: boolean;
  run: ServiceRunAction | null;
  /** The row says what it waits for, or why it is not running. */
  saysWhy?: boolean;
  /** Something may be open, so it is not simply off. */
  active?: boolean;
}

const STATES: Record<ServiceState, ServiceStateInfo> = {
  stopped: { label: "service.state.stopped", tone: "neutral", run: "start" },
  // Nothing to do: it goes on by itself. Grey, so that amber means "look".
  waiting: {
    label: "service.state.waiting",
    tone: "neutral",
    hollow: true,
    run: "stopWaiting",
    saysWhy: true,
  },
  starting: {
    label: "service.state.starting",
    tone: "warning",
    pulse: true,
    run: "stop",
    active: true,
  },
  running: { label: "service.state.running", tone: "success", run: "stop", active: true },
  reconnecting: {
    label: "service.state.reconnecting",
    tone: "warning",
    pulse: true,
    run: "stop",
    saysWhy: true,
    active: true,
  },
  stopping: {
    label: "service.state.stopping",
    tone: "warning",
    pulse: true,
    // Pressed already.
    run: null,
    saysWhy: true,
    active: true,
  },
  error: { label: "service.state.error", tone: "error", run: "retry", saysWhy: true },
  // It can never start by itself.
  needsConnection: { label: "service.state.needsConnection", tone: "error", run: null },
  notReachable: {
    label: "service.state.notReachable",
    tone: "warning",
    hollow: true,
    // Its own shape, not only a ring: Starting and Stopping are amber too (#6342).
    slashed: true,
    run: "stop",
    saysWhy: true,
    active: true,
  },
};

const TUNNEL_STATES: Record<TunnelStatus, ServiceState> = {
  disconnected: "stopped",
  waiting: "waiting",
  connecting: "starting",
  connected: "running",
  reconnecting: "reconnecting",
  stopping: "stopping",
  error: "error",
  missingConnection: "needsConnection",
  notReachable: "notReachable",
};

const SERVER_STATES: Record<ServerStatus, ServiceState> = {
  stopped: "stopped",
  waiting: "waiting",
  starting: "starting",
  running: "running",
  stopping: "stopping",
  error: "error",
  notReachable: "notReachable",
};

/** The state of a tunnel; one that has none yet is stopped. */
export function tunnelServiceState(status: TunnelStatus | undefined): ServiceState {
  return status ? TUNNEL_STATES[status] : "stopped";
}

/** The state of a file server; one that has none yet is stopped. */
export function serverServiceState(status: ServerStatus | undefined): ServiceState {
  return status ? SERVER_STATES[status] : "stopped";
}

const MONITOR_STATES: Record<HttpMonitorStatus, ServiceState> = {
  stopped: "stopped",
  starting: "starting",
  running: "running",
  stopping: "stopping",
  error: "error",
  notReachable: "notReachable",
};

/**
 * The state of an HTTP monitor in the words of a service (#6052); one from an
 * older backend without a status reads from its running flag.
 */
export function monitorServiceState(
  monitor: Pick<HttpMonitorState, "status" | "running">
): ServiceState {
  if (monitor.status) return MONITOR_STATES[monitor.status] ?? "stopped";
  return monitor.running ? "running" : "stopped";
}

/** The word for `state`: the dot's accessible name and tooltip. */
export function serviceStateLabel(state: ServiceState): string {
  return t(STATES[state].label);
}

/** Props of the row's status dot. */
export function serviceStateDot(state: ServiceState): {
  tone: StatusTone;
  pulse: boolean;
  hollow: boolean;
  slashed: boolean;
  label: string;
  title: string;
} {
  const { tone, pulse = false, hollow = false, slashed = false } = STATES[state];
  const label = serviceStateLabel(state);
  return { tone, pulse, hollow, slashed, label, title: label };
}

/** What the run button of a row in `state` does. */
export function serviceRunAction(state: ServiceState): ServiceRunAction | null {
  return STATES[state].run;
}

/** Whether a service in `state` may hold a port somewhere. */
export function isServiceActive(state: ServiceState): boolean {
  return STATES[state].active ?? false;
}

/** The line under the name that says why `state` is what it is, if any. */
export function serviceReason(state: ServiceState, reason: string | undefined): string | undefined {
  return STATES[state].saysWhy ? reason : undefined;
}
