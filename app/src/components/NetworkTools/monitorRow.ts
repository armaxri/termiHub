import { t, tf, type MessageId } from "@/i18n/catalog";
import type { HttpMonitorState } from "@/types/network";
import { hostChoice, type HostChoice } from "@/utils/hostChoice";
import type { RemoteAgentDefinition } from "@/types/connection";
import { monitorServiceState } from "@/utils/serviceState";
import { formatCheckedAgo, isMonitorStale } from "./monitorStaleness";
import { rowTooltip } from "@/utils/rowTooltip";
import { wordMark } from "@/components/Sidebar/wordMark";
import type { TreeRowMarkWord } from "@/components/Sidebar/TreeListRow";
import type { RowReason } from "@/components/Sidebar/RowReasonLine";
import type { RunState } from "@/components/Sidebar/runStateMark";
import { formatTimeOfDay } from "@/utils/formatters";

/** The URL as a row shows it when the monitor has no name: without its scheme. */
function shortMonitorUrl(url: string): string {
  return url.replace(/^https?:\/\//, "");
}

/**
 * The monitor row's name (#5789): the name the user gave it, or else its URL
 * without the scheme.
 */
export function monitorRowName(monitor: HttpMonitorState): string {
  return monitor.config.name?.trim() || shortMonitorUrl(monitor.config.url);
}

/** The kinds of state word a monitor row shows (round 2). */
export type MonitorStateKind =
  | "up"
  | "checking"
  | "down"
  | "overdue"
  | "paused"
  | "stopped"
  | "lastCheckFailed"
  | "agentOffline"
  | "stopping"
  | "starting"
  | "notStarted";

const WORDS: Record<MonitorStateKind, MessageId> = {
  up: "monitor.state.up",
  checking: "monitor.state.checking",
  down: "monitor.marker.down",
  overdue: "monitor.marker.overdue",
  paused: "monitor.marker.paused",
  stopped: "monitor.marker.stopped",
  lastCheckFailed: "monitor.state.lastCheckFailed",
  agentOffline: "monitor.state.agentOffline",
  stopping: "service.state.stopping",
  starting: "service.state.starting",
  notStarted: "monitor.state.notStarted",
};

/**
 * The name of the agent `monitor` runs on while that agent is not connected
 * (#10222); nothing when it runs here, its agent is connected, or its agent
 * was removed (its own reason then says to choose a machine). The helpers
 * below take it as `offlineAgent`.
 */
export function monitorOfflineAgent(
  monitor: HttpMonitorState,
  agents: readonly Pick<RemoteAgentDefinition, "id" | "name" | "connectionState">[]
): string | undefined {
  const host = hostChoice(monitor.config.host);
  if (host.kind !== "agent") return undefined;
  const agent = agents.find((a) => a.id === host.agentId);
  if (!agent || agent.connectionState === "connected") return undefined;
  return agent.name || agent.id;
}

/**
 * Whether `monitor` did not start because its agent, `offlineAgent`, is not
 * connected (#10222): it reads as any monitor on an offline agent, "Offline"
 * with Connect agent, and its Start is held back, as a network tool's Start
 * is while its Run on agent is offline (#8337).
 */
export function monitorStartHeldBack(
  monitor: HttpMonitorState,
  offlineAgent: string | undefined
): boolean {
  return offlineAgent !== undefined && monitorServiceState(monitor) === "error";
}

/**
 * The one word every monitor row shows for its state (round 2). Its agent
 * being gone is "Offline", the word of a service on that agent (#8163); the
 * reason after it says that the agent, not the site, is gone. One that did
 * not start while its agent, `offlineAgent`, is not connected reads the same
 * (#10222).
 */
export function monitorRowMarker(
  monitor: HttpMonitorState,
  now: number,
  offlineAgent?: string
): { kind: MonitorStateKind; label: string } {
  const kind = monitorStateKind(monitor, now, offlineAgent);
  return { kind, label: t(WORDS[kind]) };
}

function monitorStateKind(
  monitor: HttpMonitorState,
  now: number,
  offlineAgent: string | undefined
): MonitorStateKind {
  const { running, paused, lastResult, config } = monitor;
  // On an agent: gone, stopping, starting or failed (#6052).
  switch (monitorServiceState(monitor)) {
    case "notReachable":
      return "agentOffline";
    case "stopping":
      return "stopping";
    case "starting":
      return "starting";
    case "error":
      return offlineAgent !== undefined ? "agentOffline" : "notStarted";
    default:
      break;
  }
  // Stopped after a failed check: the failure is what needs attention, so the
  // row says so rather than a grey Stopped (#6215).
  if (!running) return lastResult && !lastResult.ok ? "lastCheckFailed" : "stopped";
  if (paused) return "paused";
  if (!lastResult) return "checking";
  if (isMonitorStale(lastResult.timestampMs, config.intervalMs, now)) return "overdue";
  return lastResult.ok ? "up" : "down";
}

/**
 * The states of a monitor that need a look (#9344), the most urgent first, as
 * Services counts its problems: the ones marked as failed, then overdue, then
 * those whose agent is gone. Up, checking, paused and stopped by the user are
 * not counted; neither are starting and stopping, which pass on their own.
 */
export type MonitorProblem = "down" | "notStarted" | "lastCheckFailed" | "overdue" | "agentOffline";

const PROBLEMS: readonly MonitorProblem[] = [
  "down",
  "notStarted",
  "lastCheckFailed",
  "overdue",
  "agentOffline",
];

const COUNT_WORDS: Record<MonitorProblem, MessageId> = {
  down: "monitor.counts.down",
  notStarted: "monitor.counts.notStarted",
  lastCheckFailed: "monitor.counts.lastCheckFailed",
  overdue: "monitor.counts.overdue",
  agentOffline: "monitor.counts.agentOffline",
};

const ONLY_WORDS: Record<MonitorProblem, MessageId> = {
  down: "monitor.only.down",
  notStarted: "monitor.only.notStarted",
  lastCheckFailed: "monitor.only.lastCheckFailed",
  overdue: "monitor.only.overdue",
  agentOffline: "monitor.only.agentOffline",
};

/** One number of the Monitors list (#9344): "2 down", and how its rows are marked. */
export interface MonitorCount {
  id: MonitorProblem;
  label: string;
  /** The mark its rows show: the failure glyph or the warning triangle; none when offline. */
  tone?: "error" | "failing";
}

/**
 * The tone of a count, read off the mark its rows show (#9039, #8333): failed
 * rows are red with the failure glyph, overdue ones carry the warning triangle.
 */
function problemTone(id: MonitorProblem): MonitorCount["tone"] {
  switch (id === "lastCheckFailed" ? "failed" : monitorRunState(id)) {
    case "failed":
      return "error";
    case "failing":
      return "failing";
    default:
      return undefined;
  }
}

/**
 * How many of `monitors` are in each state that needs a look (#9344), the most
 * urgent first; states no monitor is in are left out. Read off the same state
 * word each row shows, so a count always matches the rows behind it.
 */
export function monitorProblems(
  monitors: readonly HttpMonitorState[],
  now: number,
  offlineAgentOf?: (monitor: HttpMonitorState) => string | undefined
): MonitorCount[] {
  const kinds = monitors.map(
    (monitor) => monitorRowMarker(monitor, now, offlineAgentOf?.(monitor)).kind
  );
  return PROBLEMS.flatMap((id) => {
    const count = kinds.filter((kind) => kind === id).length;
    if (count === 0) return [];
    const tone = problemTone(id);
    return [{ id, label: tf(COUNT_WORDS[id], { count }), ...(tone ? { tone } : {}) }];
  });
}

/** "Only monitors that are down.": what pressing a count shows. */
export function monitorOnlyLabel(id: MonitorProblem): string {
  return t(ONLY_WORDS[id]);
}

/** Whether `monitor` is in state `only`; every monitor is while none is pressed. */
export function monitorShownBy(
  monitor: HttpMonitorState,
  only: MonitorProblem | null,
  now: number,
  offlineAgent?: string
): boolean {
  return only === null || monitorRowMarker(monitor, now, offlineAgent).kind === only;
}

/** What a monitor row offers to run now, as a Services row does. */
export interface MonitorRunActions {
  pause: boolean;
  /** Start it again: a stopped, paused or failed one. */
  resume: boolean;
  stop: boolean;
}

/**
 * The run actions of `monitor` on `host`. Stopping offers none (it was
 * pressed); not reachable only Stop; one whose machine cannot be read never
 * starts again, it would fail the same way, nor does one whose agent,
 * `offlineAgent`, is not connected (#10222) until that agent is.
 */
export function monitorRunActions(
  monitor: HttpMonitorState,
  host: HostChoice,
  offlineAgent?: string
): MonitorRunActions {
  const state = monitorServiceState(monitor);
  const runs = state === "running";
  return {
    pause: runs && !monitor.paused,
    resume:
      (runs && monitor.paused) ||
      (state === "stopped" && host.kind !== "unreadable") ||
      (state === "error" && host.kind !== "unreadable" && offlineAgent === undefined),
    stop: runs || state === "starting" || state === "notReachable",
  };
}

/** A monitor row's run control: its one hover action and its Space (#9580). */
export type MonitorRunControl = keyof MonitorRunActions;

/**
 * The run control of `monitor` on `host`: Resume (or Start) a paused, stopped
 * or failed one, else Pause a running one, else Stop one that starts or whose
 * agent is gone; none while it stops.
 */
export function monitorRunControl(
  monitor: HttpMonitorState,
  host: HostChoice,
  offlineAgent?: string
): MonitorRunControl | null {
  const runs = monitorRunActions(monitor, host, offlineAgent);
  return runs.resume ? "resume" : runs.pause ? "pause" : runs.stop ? "stop" : null;
}

/** A next step a monitor's reason comes with. */
export interface MonitorNextStep {
  id: "connectAgent" | "setUpAgain";
  label: string;
}

/**
 * What helps with why `monitor` does not check: connect its agent when
 * that is offline (also when it did not start there for it, #10222), or set it
 * up again when termiHub cannot read where it runs.
 */
export function monitorNextSteps(
  monitor: HttpMonitorState,
  host: HostChoice,
  agentConnected: boolean,
  offlineAgent?: string
): MonitorNextStep[] {
  const state = monitorServiceState(monitor);
  if (host.kind === "unreadable" && state !== "running") {
    return [{ id: "setUpAgain", label: t("monitor.next.setUpAgain") }];
  }
  if (
    host.kind === "agent" &&
    ((state === "notReachable" && !agentConnected) || monitorStartHeldBack(monitor, offlineAgent))
  ) {
    return [{ id: "connectAgent", label: t("service.next.connectAgent") }];
  }
  return [];
}

/**
 * Why the last check of `monitor` failed, in words (#7955): the check's error,
 * or the status that came back and the one expected. Nothing when its last
 * check passed, or when it has a reason of its own (its agent, its machine),
 * which is what keeps it from checking.
 */
export function monitorFailure(monitor: HttpMonitorState): string | undefined {
  const last = monitor.lastResult;
  if (!last || last.ok || monitor.reason) return undefined;
  if (last.error) return last.error;
  if (last.statusCode == null) return undefined;
  return tf("monitor.failure.unexpected", {
    status: last.statusCode,
    expected: monitor.config.expectedStatus ?? 200,
  });
}

/**
 * What helps with a failed check, as a failed service's fix and Retry
 * (#7955): Edit… is the fix; Start is offered when it is stopped, as a running
 * one checks again on its own.
 */
export function monitorFailureSteps(
  monitor: HttpMonitorState,
  runs: MonitorRunActions
): { edit: boolean; start: boolean } {
  if (monitorFailure(monitor) === undefined) return { edit: false, start: false };
  return { edit: true, start: !monitor.running && runs.resume };
}

/**
 * The service state whose mark a monitor in state `kind` shows (#9039): a
 * monitor is a long-running job like a service, so it is marked by the same
 * rule. Up is the green running dot; stopped by the user is no mark; checking,
 * starting and stopping are each the spinner with their own word; down and
 * not started are the failure mark; overdue is the warning mark (it runs but
 * its reading is old); its agent gone is "Offline". `null` for the two states
 * a service has no twin for: paused and stopped after a failed check, which
 * keep their own word marks (#8333). `stopOwed`: its stop waits for its agent,
 * "Pending" as such a service's (#8414).
 */
export function monitorRunState(kind: MonitorStateKind, stopOwed = false): RunState | null {
  if (kind === "stopping" && stopOwed) return "stopPending";
  switch (kind) {
    case "up":
      return "running";
    case "stopped":
      return "stopped";
    case "checking":
    case "starting":
    case "stopping":
      return kind;
    case "down":
    case "notStarted":
      return "failed";
    case "overdue":
      return "failing";
    case "agentOffline":
      return "offline";
    case "paused":
    case "lastCheckFailed":
      return null;
  }
}

/** The word a monitor's mark shows at rest (#8163); the others show an icon. */
const MARK_WORDS: Partial<Record<MonitorStateKind, TreeRowMarkWord>> = {
  // Its agent is gone: the word a service under that agent shows (#8146).
  agentOffline: "treeRow.mark.offline",
  paused: "monitor.marker.paused",
  stopped: "monitor.marker.stopped",
  // Stopped after a failed check (#8333): the word "Stopped" beside the
  // failure glyph, so it never looks like a Down one that still checks.
  lastCheckFailed: "monitor.marker.stopped",
};

/** The word the mark of a monitor in state `kind` shows, if it shows one. */
export function monitorMarkWord(kind: MonitorStateKind): TreeRowMarkWord | undefined {
  return MARK_WORDS[kind];
}

/**
 * Why `monitor` does not check, in words: its agent named when it did not
 * start because that agent, `offlineAgent`, is not connected (#10222), else
 * its own reason (its agent, its machine) or why its last check failed.
 */
export function monitorReason(
  monitor: HttpMonitorState,
  offlineAgent?: string
): string | undefined {
  if (monitorStartHeldBack(monitor, offlineAgent)) {
    return tf("monitor.reason.agentOfflineNotStarted", { agent: offlineAgent ?? "" });
  }
  return monitor.reason ?? monitorFailure(monitor);
}

/**
 * What the row's mark says (#8163): its state word with why, e.g. "Offline:
 * …", "Last check failed: connection refused", or that the reading is out of
 * date; "Up" beside the green dot (#9039).
 */
export function monitorMarkText(
  monitor: HttpMonitorState,
  now: number,
  offlineAgent?: string
): string {
  const marker = monitorRowMarker(monitor, now, offlineAgent);
  const detail =
    marker.kind === "overdue"
      ? tf("monitor.marker.overdueDetail", {
          interval: `${Math.round(monitor.config.intervalMs / 1000)}s`,
        })
      : [marker.label, monitorReason(monitor, offlineAgent)].filter(Boolean).join(": ");
  const word = MARK_WORDS[marker.kind];
  return word ? wordMark(word, detail).text : detail;
}

/**
 * The monitor row's tooltip lines under its name (#5789, #8199), the shared
 * recipe: what its mark says, once ("Stopped, last check failed: …" after a
 * failed check, #6215), then its description, its URL when it has a
 * name (the name line already is the URL otherwise) with where it checks
 * from when that is not this computer (#6039), how it checks and, when it
 * passed, how fresh its last reading is. Its history is on its page. See docs/design-system.md -> "Rows".
 */
export function monitorRowTooltip(
  monitor: HttpMonitorState,
  now: number,
  runsOn?: string,
  offlineAgent?: string
): string[] {
  const { config, lastResult } = monitor;
  return rowTooltip({
    state: monitorMarkText(monitor, now, offlineAgent),
    facts: [
      config.description?.trim(),
      [
        config.name?.trim() ? config.url : null,
        runsOn ? tf("monitor.tooltip.runsOn", { machine: runsOn }) : null,
      ]
        .filter(Boolean)
        .join(" · "),
      tf("monitor.tooltip.check", {
        method: config.method,
        interval: `${Math.round(config.intervalMs / 1000)}s`,
        status: config.expectedStatus,
      }),
      // How fresh its reading is; a failed one is what its mark says.
      lastResult?.ok
        ? tf("monitor.tooltip.lastOk", {
            status: lastResult.statusCode ?? "?",
            latency: lastResult.latencyMs ?? "?",
            age: formatCheckedAgo(lastResult.timestampMs, now),
          })
        : null,
    ],
  });
}

/** A step a monitor's reason line offers (#8333). */
export type MonitorReasonStepId = MonitorNextStep["id"] | "edit" | "start";

/** The states whose row says why under it (#8333): down, failed and stopped, not started. */
const REASON_KINDS: ReadonlySet<MonitorStateKind> = new Set([
  "down",
  "lastCheckFailed",
  "notStarted",
]);

/** Why a monitor row needs attention, and in which tone it says so. */
export interface MonitorReasonText {
  text: string;
  tone: "error" | "warning";
}

/**
 * Why a monitor row needs attention, in words (#8333, #9340), the text of the
 * line under its row wherever it is listed: its own reason (its agent, its
 * machine) or why its last check failed when it is down, failed and stopped or
 * not started, in the error tone; since when it has not checked when it is
 * overdue (#9039), in the warning tone, as a running service that fails says
 * it (#9037). `null` for every other state: those say all in their mark.
 */
export function monitorReasonText(
  monitor: HttpMonitorState,
  now: number,
  offlineAgent?: string
): MonitorReasonText | null {
  const { kind } = monitorRowMarker(monitor, now, offlineAgent);
  if (kind === "overdue") {
    const last = monitor.lastResult;
    if (!last) return null;
    const time = formatTimeOfDay(last.timestampMs);
    return { text: tf("monitor.reason.overdue", { time }), tone: "warning" };
  }
  if (!REASON_KINDS.has(kind)) return null;
  const text = monitor.reason ?? monitorFailure(monitor);
  return text ? { text, tone: "error" } : null;
}

/**
 * What a failed monitor's row says under it (#8333), on the sidebar's one
 * failed-row line, as a failed agent's row does: why
 * ({@link monitorReasonText}), readable at rest, and what helps: its next step
 * (Set it up again), Edit… and, when it is stopped, Start. An overdue one says
 * since when it has not checked (#9039); it runs, so nothing to start.
 * `null` for every other state: those say all in their mark.
 */
export function monitorReasonLine(
  monitor: HttpMonitorState,
  now: number,
  host: HostChoice,
  agentConnected: boolean,
  offlineAgent?: string
): RowReason<MonitorReasonStepId> | null {
  const reason = monitorReasonText(monitor, now, offlineAgent);
  if (!reason) return null;
  if (reason.tone === "warning") return { ...reason, steps: [] };
  const nextSteps = monitorNextSteps(monitor, host, agentConnected);
  const runs = monitorRunActions(monitor, host);
  const steps: RowReason<MonitorReasonStepId>["steps"] = [
    ...nextSteps,
    // Setting it up again is its edit; otherwise Edit… is the fix.
    ...(nextSteps.some((step) => step.id === "setUpAgain")
      ? []
      : [{ id: "edit" as const, label: t("monitor.next.edit") }]),
    ...(!monitor.running && runs.resume
      ? [{ id: "start" as const, label: t("service.action.start") }]
      : []),
  ];
  return { ...reason, steps };
}
