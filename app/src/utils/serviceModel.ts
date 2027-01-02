/**
 * One model for both kinds of service, SSH tunnels and file servers (#6028):
 * what a row, a menu and (later) Activity show and offer. Pure, so every state
 * of every kind is a table test.
 *
 * Components render this and nothing else about a service; words, order and
 * rules live here.
 */
import { t, tf, type MessageId } from "@/i18n/catalog";
import type { RemoteAgentDefinition, SavedConnection } from "@/types/connection";
import {
  PROTOCOL_LABELS,
  type EmbeddedServerConfig,
  type ServerState,
  type ServerType,
} from "@/types/embeddedServer";
import type { ServiceCause } from "@/types/generated/ServiceCause";
import type { TunnelConfig, TunnelState, TunnelStats } from "@/types/tunnel";
import { formatTimeOfDay } from "@/utils/formatters";
import { permanentFailureHint } from "@/utils/permanentFailureHint";
import { ROW_RUN_KEY } from "@/utils/treeRowKeys";
import { hostChoice, type HostChoice } from "@/utils/hostChoice";
import {
  serviceAddress,
  splitHostPort,
  type Listener,
  type ServiceAddress,
} from "@/utils/serviceAddress";
import {
  serverServiceState,
  serviceReason,
  serviceRunAction,
  serviceStateDot,
  serviceStateLabel,
  tunnelServiceState,
  type ServiceRunAction,
  type ServiceState,
} from "@/utils/serviceState";
import { hasHopName, type PairStatus } from "@/utils/tunnelChain";
import { isAgentHost, isLoopbackBind } from "@/utils/tunnelHost";
import { tunnelTypeLabel, type TunnelTypeKind } from "@/utils/tunnelTypeHelp";

export type ServiceKind = "tunnel" | "fileServer";

/** Everything a service may offer, besides its next step. */
export type ServiceActionId =
  | ServiceRunAction
  | "copyAddress"
  | "openInBrowser"
  | "activity"
  | "edit"
  | "restart"
  | "duplicate"
  | "delete";

/** One thing to do with a service. */
export interface ServiceAction {
  id: ServiceActionId;
  /** The word on every surface, and the button's accessible name. */
  label: string;
  /** The key on the focused row, as `aria-keyshortcuts` writes it. */
  shortcut?: string;
  /** What it does here, when the label alone does not say it: its tooltip (#6888). */
  help?: string;
}

/** What helps when a service cannot simply be started. */
export type ServiceNextStepId =
  | "chooseConnection"
  | "usePort"
  | "edit"
  | "connectAgent"
  | "checkAgain"
  | "keepRunning"
  | "letReach"
  | "chooseMachine"
  | "unlock"
  | "editConnection"
  | "retryNow"
  | "openTerminal"
  | "reviewKey"
  | "chooseFolder"
  /** Choose who can open it: its address is gone from this computer (#10149). */
  | "chooseWho"
  /** Apply saved changes that wait for a restart (#6774). */
  | "restart";

/** The remedy for the reason beside it. */
export interface ServiceNextStep {
  id: ServiceNextStepId;
  label: string;
  /** `usePort`: which one. */
  port?: number;
  /**
   * It clears the reason, and Retry alone fails again until it is done: drawn
   * as the button, in Retry's place, on every surface (#7874).
   */
  fix?: boolean;
  /**
   * `connectAgent`: start the service once its agent connected, as Unlock does
   * (#9819). Only for one whose wait for its agent is over: a waiting one
   * starts by itself.
   */
  thenStart?: boolean;
}

/**
 * How a service counts in a list; `quiet` ones are off, starting or stopping.
 * `failing` runs, but using it does not work (#8499): what it reaches refuses,
 * or its chained pair does not work on this computer. Every surface reads it:
 * its row's warning mark, Activity, Open connections and every count.
 */
export type ServiceHealth =
  | "running"
  | "failing"
  | "error"
  | "notKnown"
  | "reconnecting"
  | "waiting"
  | "quiet";

/** Traffic of a running service. */
export interface ServiceCounters {
  sent: number;
  received: number;
  active: number;
  total: number;
}

/** Where a service runs. */
export interface ServiceWhere {
  /** `this computer`, `agent Build box`, … */
  label: string;
  /** On an agent, reachable or not. */
  agentId?: string;
  /** The agent's name, when it is known. */
  name?: string;
  /** That agent was removed. */
  removed?: boolean;
}

export interface ServiceModel {
  id: string;
  kind: ServiceKind;
  /** The technical type: `local`, `remote`, `dynamic`, `http`, `ftp`, `tftp`. */
  type: TunnelTypeKind | ServerType;
  name: string;
  description?: string;
  /** What it is for, in plain words: "Open a folder in a browser". */
  what: string;
  /** The technical name of what it is: "Local", "FTP". */
  technical: string;
  where: ServiceWhere;
  /** The machine as the row names it; not this computer. */
  machine?: string;
  state: ServiceState;
  health: ServiceHealth;
  /** The word for the state. */
  stateLabel: string;
  dot: ReturnType<typeof serviceStateDot>;
  /** Why it is in that state, when the user needs to know. */
  reason?: string;
  /** What helps with the reason, the best first. */
  nextSteps: ServiceNextStep[];
  /** What others may do to it that the user should know. */
  risk?: string;
  /** Only while it runs. */
  address?: ServiceAddress;
  /** What helps when nobody it is for reaches that address. */
  addressStep?: ServiceNextStep;
  /** Only while it runs. */
  counters?: ServiceCounters;
  /** What it offers now, always in this order. */
  actions: ServiceAction[];
  /** A tunnel's part of the path that fails, when one does. */
  failing?: TunnelPart;
  /** It runs, and changes saved since apply when it restarts (#6774). */
  restartPending?: boolean;
  /** How it starts, for its tooltip (#6776). */
  startMode: string;
  /** A stopped one that starts by itself: when, after its state (#6776). */
  startsBy?: string;
  /**
   * A folder shared for now (#8791): it is removed when termiHub closes. What
   * its row's "Temporary" mark says after its word, in every state.
   */
  temporary?: string;
  /** A waiting one: until when, in epoch milliseconds, as the backend sent it (#6892). */
  waitsUntil?: number;
  /**
   * A stop that waits for its agent (#8414): nothing happens until the agent is
   * back, so its row says "Pending", not a spinner.
   */
  stopPending?: boolean;
}

/** How a service starts (#6776). */
export interface ServiceStartMode {
  /** Its tooltip line. */
  line: string;
  /** What a stopped row adds when it starts by itself. */
  suffix?: string;
}

/**
 * How a service starts: with termiHub (`autoStart`), with the sessions to
 * `session` (a tunnel's SSH server, when it starts with them), both, or only by
 * hand. A tunnel started with a session keeps running after it closes.
 */
export function serviceStartMode(autoStart: boolean, session?: string): ServiceStartMode {
  if (session !== undefined) {
    const both = autoStart ? "both" : "session";
    return {
      line: tf(`service.start.${both}`, { server: session }),
      suffix: tf(`service.start.suffix.${both}`, { server: session }),
    };
  }
  return autoStart
    ? { line: t("service.start.termiHub"), suffix: t("service.start.suffix.termiHub") }
    : { line: t("service.start.byHand") };
}

/** A tunnel's start mode, its SSH server named as its row names it. */
export function tunnelStartMode(
  config: Pick<TunnelConfig, "autoStart" | "startWithConnection" | "sshConnectionId">,
  context: Pick<ServiceContext, "connections">
): ServiceStartMode {
  const server = context.connections.find((c) => c.id === config.sshConnectionId)?.name;
  return serviceStartMode(
    config.autoStart,
    config.startWithConnection ? (server ?? t("service.what.unknownServer")) : undefined
  );
}

/** A file server's start mode; one shared for now never starts by itself. */
export function fileServerStartMode(
  config: Pick<EmbeddedServerConfig, "autoStart" | "temporary">
): ServiceStartMode {
  return serviceStartMode(config.autoStart && !config.temporary);
}

/** The start parts of a model in `state`. */
function startParts(
  state: ServiceState,
  mode: ServiceStartMode
): Pick<ServiceModel, "startMode" | "startsBy"> {
  return {
    startMode: mode.line,
    ...(state === "stopped" && mode.suffix ? { startsBy: mode.suffix } : {}),
  };
}

/** A part of a tunnel's path: where it listens, the SSH server, what it reaches. */
export type TunnelPart = "listener" | "server" | "target";

/** The part of the path each cause is about (#6028, slice 10). */
const FAILING_PART: Partial<Record<ServiceCause, TunnelPart>> = {
  portInUse: "listener",
  agentOffline: "listener",
  agentSilent: "listener",
  connection: "server",
  serverSilent: "server",
  signInRefused: "server",
  hostKeyUntrusted: "server",
  hostKeyRevoked: "server",
  remotePortRefused: "server",
};

/** What a model needs besides the service itself. */
export interface ServiceContext {
  agents: readonly (Pick<RemoteAgentDefinition, "id" | "name" | "config"> &
    Partial<Pick<RemoteAgentDefinition, "connectionState">>)[];
  /** Whether `agents` is known yet; before that, none of them is missing. */
  agentsKnown?: boolean;
  connections: readonly SavedConnection[];
  /** This computer's address on the network, when known. */
  networkAddress?: string;
  /** The ports that services of this computer use. */
  usedPorts?: ReadonlySet<number>;
  /** Which service of this computer is set to a port, running or not. */
  portUsers?: ReadonlyMap<number, { id: string; name: string }>;
  /** Which service of this computer has a port open now. */
  portHolders?: ReadonlyMap<number, { id: string; name: string }>;
  /** An agent machine's address on its network, when it said it (#6086). */
  agentNetworks?: Readonly<Record<string, string>>;
}

/** The part of a chained pair that a tunnel is (#2597). */
export interface ServiceChain {
  role: "parent" | "hop";
  status: PairStatus;
}

/** The one order of actions, in buttons, menus and Activity. */
export const SERVICE_ACTION_ORDER: readonly ServiceActionId[] = [
  "start",
  "stop",
  "stopWaiting",
  "retry",
  "restart",
  "copyAddress",
  "openInBrowser",
  "activity",
  "edit",
  "duplicate",
  "delete",
];

const ACTION_LABELS: Record<ServiceActionId, MessageId> = {
  start: "service.action.start",
  stop: "service.action.stop",
  stopWaiting: "service.action.stopWaiting",
  retry: "service.action.retry",
  copyAddress: "service.action.copyAddress",
  openInBrowser: "service.action.openInBrowser",
  activity: "service.action.activity",
  edit: "service.action.edit",
  restart: "service.action.restart",
  duplicate: "service.action.duplicate",
  delete: "service.action.delete",
};

/** The key of a row's run control: whatever its hover action does now. */
export const SERVICE_RUN_KEY = ROW_RUN_KEY;

/**
 * Keys on the focused row. The run control, whichever it is now, is Space: Start,
 * Stop, Retry, or Restart while saved changes wait for it (#8228). Only the
 * action the row runs now carries it. The shared table in
 * `services/localKeys.ts` lists them for the overlay and docs.
 */
export const SERVICE_ROW_SHORTCUTS: Partial<Record<ServiceActionId, string>> = {
  start: SERVICE_RUN_KEY,
  stop: SERVICE_RUN_KEY,
  stopWaiting: SERVICE_RUN_KEY,
  retry: SERVICE_RUN_KEY,
  restart: SERVICE_RUN_KEY,
  edit: "Enter",
  delete: "Delete",
};

/** The key of action `id` on a row whose run control is `run`, from the table. */
function rowShortcut(id: ServiceActionId, run: ServiceActionId | null): string | undefined {
  const key = SERVICE_ROW_SHORTCUTS[id];
  return key === SERVICE_RUN_KEY && id !== run ? undefined : key;
}

/** `actions` with `run` as the row's run control: it alone carries the run key. */
function withRunControl(actions: ServiceAction[], run: ServiceActionId): ServiceAction[] {
  return actions.map((action) => ({ ...action, shortcut: rowShortcut(action.id, run) }));
}

function serviceActions(
  state: ServiceState,
  offered: ReadonlySet<ServiceActionId>
): ServiceAction[] {
  return SERVICE_ACTION_ORDER.filter((id) => offered.has(id)).map((id) => {
    // Ending a start that has not happened yet is one deed, one word: "Don't
    // start" on a Starting row as on a Waiting one (#6117 F-015, #8501).
    const cancels = id === "stop" && state === "starting";
    // Its agent cannot be reached: the stop waits for it (#6888), and says so
    // in its label, not a bare square (services-1, #7524).
    const queues = id === "stop" && state === "notReachable";
    const label = t(
      cancels
        ? ACTION_LABELS.stopWaiting
        : queues
          ? "service.action.stop.whenBack"
          : ACTION_LABELS[id]
    );
    return {
      id,
      label,
      shortcut: rowShortcut(id, serviceRunAction(state)),
      ...(queues ? { help: t("service.action.stop.whenAgentBack") } : {}),
    };
  });
}

const HEALTH: Record<ServiceState, ServiceHealth> = {
  stopped: "quiet",
  waiting: "waiting",
  starting: "quiet",
  running: "running",
  reconnecting: "reconnecting",
  stopping: "quiet",
  error: "error",
  needsConnection: "error",
  notReachable: "notKnown",
};

/** What every kind offers in `state`. */
function offeredIn(state: ServiceState, address: ServiceAddress | undefined): Set<ServiceActionId> {
  // Both kinds have an Activity (#6028, slice 9).
  const offered = new Set<ServiceActionId>(["activity", "edit", "duplicate", "delete"]);
  const run = serviceRunAction(state);
  if (run) offered.add(run);
  if (address?.copy) offered.add("copyAddress");
  if (state === "running") offered.add("restart");
  return offered;
}

/** The first port from `from` on that no service here is set to. */
function firstUnusedPort(from: number, context: ServiceContext): number | undefined {
  for (let next = from; next <= 65535; next += 1) {
    if (!context.usedPorts?.has(next)) return next;
  }
  return undefined;
}

/**
 * The port to offer instead of a taken `port` on this computer (#10147): the
 * one the backend found free by binding it (`freePort`), stepping past any a
 * stopped service here is set to. An older state without one falls back to
 * the next port no service here is set to.
 */
function freePortHere(
  port: number | undefined,
  context: ServiceContext,
  freePort: number | undefined
): number | undefined {
  if (freePort !== undefined) return firstUnusedPort(freePort, context);
  return port === undefined || port >= 65535 ? undefined : firstUnusedPort(port + 1, context);
}

/**
 * Use `next` instead, with Change the port as the second choice; without a port
 * to offer, choosing one clears it (#6063, #10149).
 */
function portSteps(next: number | undefined): ServiceNextStep[] {
  const edit: ServiceNextStep = { id: "edit", label: t("service.next.changePort") };
  return next === undefined
    ? [{ ...edit, fix: true }]
    : [
        {
          id: "usePort",
          label: tf("service.next.usePort", { port: String(next) }),
          port: next,
          fix: true,
        },
        edit,
      ];
}

/**
 * What helps with `cause` in `state`; `port` is the one it listens on here, `via`
 * the name of a tunnel's SSH connection, `error` what the backend said and
 * `freePort` a port found free by probing on its machine: by its agent (#9051)
 * or by this computer (#10147).
 */
function nextStepsFor(
  state: ServiceState,
  cause: ServiceCause | undefined,
  where: ServiceWhere,
  port: number | undefined,
  context: ServiceContext,
  via?: string,
  error?: string,
  freePort?: number
): ServiceNextStep[] {
  if (state === "needsConnection") {
    return [{ id: "chooseConnection", label: t("service.next.chooseConnection"), fix: true }];
  }
  if (state === "reconnecting") return [{ id: "retryNow", label: t("service.next.retryNow") }];
  if (where.removed) {
    return [{ id: "chooseMachine", label: t("service.next.chooseMachine"), fix: true }];
  }
  switch (cause) {
    case "portInUse":
      // Each machine probes its own ports: the agent there, or this computer.
      return portSteps(where.agentId ? freePort : freePortHere(port, context, freePort));
    // Only a port the backend found free can help: the next one is privileged too.
    case "portPrivileged":
      return portSteps(
        freePort === undefined || where.agentId ? freePort : firstUnusedPort(freePort, context)
      );
    // The address list in the editor shows the ones this computer has now.
    case "addressGone":
      return [{ id: "chooseWho", label: t("service.next.chooseWho"), fix: true }];
    case "agentOffline": {
      const agent = context.agents.find((a) => a.id === where.agentId);
      // One on its way needs no help.
      const helps = agent && (agent.connectionState ?? "disconnected") === "disconnected";
      const steps: ServiceNextStep[] = [];
      if (state === "stopping") {
        steps.push({ id: "keepRunning", label: t("service.next.keepRunning") });
      }
      // A stop that waits has Keep running as its button.
      const fix = state !== "stopping";
      // Its wait is over: nothing starts it by itself once the agent is back (#9819).
      const thenStart = state === "error";
      if (helps) {
        steps.push({
          id: "connectAgent",
          label: t(thenStart ? "service.next.connectAndStart" : "service.next.connectAgent"),
          fix,
          ...(thenStart ? { thenStart } : {}),
        });
      }
      return steps;
    }
    case "agentSilent":
      return [{ id: "checkAgain", label: t("service.next.checkAgain") }];
    case "storeLocked":
      return [{ id: "unlock", label: t("service.next.unlock"), fix: true }];
    case "connection":
    case "signInRefused":
      return [{ id: "editConnection", label: t("service.next.editConnection"), fix: true }];
    // What failed on the way, each with its own remedy (#6028, slice 10).
    case "serverSilent":
      return via ? [{ id: "openTerminal", label: tf("service.next.openTerminal", { via }) }] : [];
    case "hostKeyUntrusted":
      return [{ id: "reviewKey", label: t("service.next.reviewKey"), fix: true }];
    // Revoked in known_hosts (#7818): reviewing the key cannot help; only a
    // wrong host or port is the connection's to fix.
    case "hostKeyRevoked":
      return [{ id: "editConnection", label: t("service.next.editConnection"), fix: true }];
    case "remotePortRefused":
      return [{ id: "edit", label: t("service.next.changePort"), fix: true }];
    case "folderMissing":
      return [{ id: "chooseFolder", label: t("service.next.chooseFolder"), fix: true }];
    default:
      // A cause the backend did not name, but whose words say Retry cannot help
      // (no permission, a missing path, no space, #8415): its settings can.
      return state === "error" && error && permanentFailureHint(error)
        ? [{ id: "edit", label: t("service.next.editSettings"), fix: true }]
        : [];
  }
}

/**
 * What the backend reported, as it reads now (#6778): an agent that did not
 * answer and is now known to be offline is simply offline. Every service under
 * its line then says the same and offers to connect it.
 */
function currentReport(
  reported: ServiceReport | undefined,
  where: ServiceWhere,
  context: ServiceContext
): ServiceReport | undefined {
  if (reported?.cause !== "agentSilent") return reported;
  const agent = context.agents.find((a) => a.id === where.agentId);
  if (agent?.connectionState !== "disconnected") return reported;
  return { error: t("service.reason.agentOffline"), cause: "agentOffline" };
}

/** What the backend reported about a service: the same for both kinds. */
interface ServiceReport {
  error?: string;
  cause?: ServiceCause;
  /** A port its agent found free on its machine, when its own is taken (#9051). */
  freePort?: number;
}

/** State, words, reason and remedies: the same for both kinds. */
function stateParts(
  reportedState: ServiceState,
  report: ServiceReport | undefined,
  where: ServiceWhere,
  port: number | undefined,
  context: ServiceContext,
  via?: string
): Pick<
  ServiceModel,
  "state" | "stateLabel" | "dot" | "health" | "reason" | "nextSteps" | "stopPending"
> {
  const reported = currentReport(report, where, context);
  // Nobody can say that it runs on a machine termiHub no longer talks to.
  const lost = where.removed && reportedState === "running";
  const state = lost ? "notReachable" : reportedState;
  // The stop is owed, not under way: it may still run for a long time. It reads
  // "Stopping" as in the Activity log (#6259); only its dot stops pulsing.
  const pending = state === "stopping" && reported?.cause === "agentOffline";
  const stateLabel = serviceStateLabel(state);
  const dot = serviceStateDot(state);
  const holder =
    reported?.cause === "portInUse" && port !== undefined
      ? context.portHolders?.get(port)
      : undefined;
  const reason = lost
    ? t("service.reason.agentRemoved")
    : state === "needsConnection"
      ? t("service.reason.needsConnection")
      : holder && serviceReason(state, reported?.error)
        ? tf("service.reason.portHeld", { port: String(port), name: holder.name })
        : serviceReason(state, reported?.error);
  return {
    state,
    stateLabel,
    dot: { ...dot, label: stateLabel, title: stateLabel, pulse: dot.pulse && !pending },
    health: pending ? "notKnown" : HEALTH[state],
    ...(pending ? { stopPending: true } : {}),
    reason,
    nextSteps: reason
      ? nextStepsFor(
          state,
          reported?.cause,
          where,
          port,
          context,
          via,
          reported?.error,
          reported?.freePort
        )
      : [],
  };
}

function whereOf(host: HostChoice, { agents, agentsKnown = true }: ServiceContext): ServiceWhere {
  if (host.kind === "unreadable") return { label: t("service.where.unknown") };
  if (!isAgentHost(host)) return { label: t("service.where.here") };
  const agent = agents.find((a) => a.id === host.agentId);
  if (agent) {
    const label = tf("service.where.agent", { agent: agent.name });
    return { label, agentId: host.agentId, name: agent.name };
  }
  return agentsKnown
    ? { label: t("service.where.agentRemoved"), agentId: host.agentId, removed: true }
    : { label: t("service.where.agentUnknown"), agentId: host.agentId };
}

/** How the row names the machine of a service that does not run here. */
function machineOf(where: ServiceWhere, host: HostChoice): string | undefined {
  return host.kind === "thisComputer" ? undefined : (where.name ?? where.label);
}

/**
 * The step that clears the reason of `model`, if one does (#7874): the button,
 * in Retry's place, on its row, in its Activity and in Open connections. Not
 * while it can be stopped or given up: that control is the button then.
 */
export function serviceFix(model: ServiceModel): ServiceNextStep | undefined {
  if (model.actions.some((a) => a.id === "stop" || a.id === "stopWaiting")) return undefined;
  return model.nextSteps.find((step) => step.fix);
}

/**
 * The step its Activity and Open connections lead with, as their button
 * (#8499): the {@link serviceFix}, or, while it runs but does not work, the
 * step that makes it work ("Edit what to reach"), or, while its agent is
 * offline, "Connect agent": its fix, though "Stop when back" is offered too
 * (#9040). Its row keeps Stop as its run control and lists that step first in
 * its menu.
 */
export function serviceLeadStep(model: ServiceModel): ServiceNextStep | undefined {
  return (
    serviceFix(model) ??
    (serviceFails(model)
      ? model.nextSteps[0]
      : model.nextSteps.find((step) => step.id === "connectAgent" && step.fix))
  );
}

/** A row's run control: its hover action and its Space (#8114, #8415). */
export type ServiceRunControl =
  | { action: ServiceAction; step?: undefined }
  | { step: ServiceNextStep; action?: undefined };

/**
 * The run control of `model` (#8415): the step that clears its reason when one
 * does ("Edit connection", "Review key", "Use 8081"), since Retry fails again
 * until it is done; else the action that carries the run key (Start, Stop,
 * Retry, Don't start, or Restart while saved changes wait). Retry is the run
 * control only when nothing else helps (a timeout, a target that refuses).
 */
export function serviceRunControl(model: ServiceModel): ServiceRunControl | undefined {
  const fix = serviceFix(model);
  if (fix) return { step: fix };
  const action = model.actions.find((a) => a.shortcut === SERVICE_RUN_KEY);
  return action && { action };
}

/** A next step that is the same deed as one of the row's actions (#8501). */
const STEP_ACTIONS: Partial<Record<ServiceNextStepId, ServiceActionId>> = {
  restart: "restart",
};

/** The action that `step` is, when it is one: Restart to apply is Restart. */
export function stepAction(step: ServiceNextStep): ServiceActionId | undefined {
  return STEP_ACTIONS[step.id];
}

/**
 * The actions a menu lists below `steps` (#8501): none that a step already is.
 * A row whose saved changes wait lists Restart once, first, as its fix, with
 * the run key the action carried.
 */
export function actionsBesideSteps(
  actions: readonly ServiceAction[],
  steps: readonly ServiceNextStep[]
): ServiceAction[] {
  const listed = new Set(steps.map(stepAction));
  return actions.filter((action) => !listed.has(action.id));
}

/** The offline agent that keeps `model` from working, if that is what does. */
export function offlineAgentOf(model: ServiceModel): string | undefined {
  return model.nextSteps.some((step) => step.id === "connectAgent")
    ? model.where.agentId
    : undefined;
}

/**
 * "14:32" from the backend's "… Waits until 14:32; after that, …": only for an
 * older backend that does not send the time as data (#6892).
 */
const WAITS_UNTIL = /\bWaits until (\d{1,2}:\d{2})\b/;

/** Until when a waiting row waits, as "14:32": from the data, else from its sentence. */
function waitingUntil(model: ServiceModel): string | undefined {
  if (model.state !== "waiting") return undefined;
  if (model.waitsUntil !== undefined) {
    const time = formatTimeOfDay(model.waitsUntil);
    if (time) return time;
  }
  return model.reason?.match(WAITS_UNTIL)?.[1];
}

/**
 * `model` for a row under the line of its offline agent (#6028): the line names
 * the agent, says that it is offline, and connects it. A waiting row says only
 * "Waiting for agent · until 14:32"; the rest is the tooltip of Don't start (#6888).
 */
export function withoutAgent(model: ServiceModel): ServiceModel {
  const base: ServiceModel = {
    ...model,
    machine: undefined,
    // A row that cannot be reached keeps why and Connect agent, its fix, as a
    // lone one does (#9279). A stop that waits: its state, Stopping, and the
    // agent's line say it, and Keep running is its step.
    ...(model.state === "stopping"
      ? {
          reason: undefined,
          nextSteps: model.nextSteps.filter((step) => step.id !== "connectAgent"),
        }
      : {}),
  };
  const until = waitingUntil(model);
  if (until === undefined || model.reason === undefined) return base;
  const stateLabel = t("service.state.waitingForAgent");
  const detail = model.reason;
  return {
    ...base,
    stateLabel,
    dot: { ...base.dot, label: stateLabel, title: stateLabel },
    reason: tf("service.reason.waitingUntil", { time: until }),
    actions: base.actions.map((action) =>
      action.id === "stopWaiting" ? { ...action, help: detail } : action
    ),
  };
}

/**
 * `model` when its saved changes wait for a restart (#6774): its row says so and
 * offers the restart, unless it already says something more urgent. Restart is
 * its run control then (#8228).
 */
function withPendingRestart(model: ServiceModel, pending: boolean | undefined): ServiceModel {
  if (!pending || model.state !== "running") return model;
  // Restart is its run control now (#8228): its hover action and Space.
  const actions = withRunControl(model.actions, "restart");
  if (model.reason) return { ...model, restartPending: true, actions };
  return {
    ...model,
    actions,
    restartPending: true,
    reason: t("service.reason.restartToApply"),
    nextSteps: [{ id: "restart", label: t("service.next.restart") }],
  };
}

/** Where a running service really listens, as its state reports it. */
function reportedBind(address: string | undefined): { host: string; port: number } | undefined {
  return address ? splitHostPort(address) : undefined;
}

/** The machine that listens for a service hosted on `host`. */
function listenerOn(host: HostChoice, context: ServiceContext): Listener {
  if (!isAgentHost(host)) return { on: "here", network: context.networkAddress };
  const agent = context.agents.find((a) => a.id === host.agentId);
  return {
    on: "there",
    name: agent?.name ?? host.agentId,
    // Its own address on its network, else how it is reached from here.
    host: context.agentNetworks?.[host.agentId] || agent?.config?.host || undefined,
    shown: true,
  };
}

/** The name of a target, unless it is the machine itself. */
function targetName(host: string): string | undefined {
  const name = host.trim();
  return name === "" || isLoopbackBind(name) ? undefined : name;
}

/** What a tunnel is for, by the names of its ends. */
function tunnelPurpose(config: TunnelConfig, host: HostChoice, context: ServiceContext): string {
  const connection = context.connections.find((c) => c.id === config.sshConnectionId);
  const server = connection?.name ?? t("service.what.unknownServer");
  switch (config.tunnelType.type) {
    case "local": {
      const target = targetName(config.tunnelType.config.remoteHost);
      if (target) return tf("service.what.local", { target, server });
      const port = config.tunnelType.config.remotePort;
      return port === ""
        ? tf("service.what.local.serverNoPort", { server })
        : tf("service.what.local.server", { port: String(port), server });
    }
    case "remote": {
      const target = targetName(config.tunnelType.config.localHost);
      if (target) return tf("service.what.remote.target", { server, target });
      return tf(
        host.kind === "thisComputer" ? "service.what.remote" : "service.what.remote.there",
        { server }
      );
    }
    case "dynamic":
      return tf("service.what.dynamic", { server });
  }
}

/** What others can do with a file server, as it is set. */
function fileServerPurpose(config: EmbeddedServerConfig): string {
  switch (config.serverType) {
    case "http":
      return t("service.what.http");
    case "ftp":
      return t(config.readOnly ? "service.what.ftp.readOnly" : "service.what.ftp.write");
    case "tftp":
      return t(config.readOnly ? "service.what.tftp.readOnly" : "service.what.tftp.write");
  }
}

/** Whether it asks for a password. */
function asksForPassword(config: EmbeddedServerConfig): boolean {
  switch (config.serverType) {
    case "http":
      return config.httpAuth !== undefined;
    case "ftp":
      return config.ftpAuth?.type === "credentials";
    case "tftp":
      return false;
  }
}

/** Whether whoever reaches it may put files there, without signing in. */
function anyoneMayUpload(config: EmbeddedServerConfig): boolean {
  if (config.serverType === "http" || config.readOnly) return false;
  return !asksForPassword(config);
}

/** The address of a running tunnel: where others connect to it. */
function tunnelAddress(
  config: TunnelConfig,
  state: TunnelState | undefined,
  host: HostChoice,
  context: ServiceContext
): ServiceAddress | undefined {
  const { tunnelType } = config;
  // Where it really listens: an agent says it, and so does this computer, so a
  // save that waits for a restart does not move the address (#6774).
  const bound = reportedBind(state?.boundAddress);
  if (tunnelType.type === "remote") {
    // It listens on the SSH server, whoever hosts it.
    const connection = context.connections.find((c) => c.id === config.sshConnectionId);
    const server = connection?.config.config as { host?: unknown } | undefined;
    const name = connection?.name ?? t("service.what.unknownServer");
    const listener: Listener = {
      on: "there",
      name,
      host: typeof server?.host === "string" && server.host !== "" ? server.host : undefined,
    };
    const address = serviceAddress(
      bound?.host ?? tunnelType.config.remoteHost,
      bound?.port ?? tunnelType.config.remotePort,
      listener
    );
    // Its SSH server has the last word, and does not say it (#6034).
    return address?.open && address.copy
      ? { ...address, reach: tf("service.reach.anyoneOn.ifAllowed", { machine: name }) }
      : address;
  }
  return serviceAddress(
    bound?.host ?? tunnelType.config.localHost,
    bound?.port ?? tunnelType.config.localPort,
    listenerOn(host, context),
    tunnelType.type === "dynamic" ? "socks5://" : ""
  );
}

/** The port a tunnel listens on here, if it does. */
function localPortOf(config: TunnelConfig, host: HostChoice): number | undefined {
  if (host.kind !== "thisComputer" || config.tunnelType.type === "remote") return undefined;
  const { localPort } = config.tunnelType.config;
  return typeof localPort === "number" ? localPort : undefined;
}

/**
 * What a running tunnel says while what it reaches refuses (#6028, slice 10):
 * the tunnel runs, using it fails.
 */
function targetRefused(
  config: Pick<TunnelConfig, "tunnelType">,
  stats: Pick<TunnelStats, "refused" | "lastRefusedMs">
): string | undefined {
  const count = stats.refused ?? 0;
  if (count === 0) return undefined;
  const { tunnelType } = config;
  const target =
    tunnelType.type === "local"
      ? `${tunnelType.config.remoteHost}:${tunnelType.config.remotePort}`
      : tunnelType.type === "remote"
        ? `${tunnelType.config.localHost}:${tunnelType.config.localPort}`
        : undefined;
  const last = stats.lastRefusedMs === undefined ? "" : formatTimeOfDay(stats.lastRefusedMs);
  const times =
    count === 1 ? t("service.refused.once") : tf("service.refused.times", { count: String(count) });
  return target
    ? tf("service.reason.targetRefused", { target, last, times })
    : tf("service.reason.siteRefused", { last, times });
}

/** Until when a waiting one waits, when the backend sent it (#6892). */
function waitsUntilOf(
  state: ServiceState,
  reported: { waitsUntilMs?: number } | undefined
): Pick<ServiceModel, "waitsUntil"> {
  const at = reported?.waitsUntilMs;
  return state === "waiting" && at !== undefined ? { waitsUntil: at } : {};
}

/**
 * The state of a running service that does not work (#8499): health
 * `failing`, its word "Failing" and an amber dot, never the green "Running".
 */
function failingParts(
  dot: ServiceModel["dot"]
): Pick<ServiceModel, "health" | "stateLabel" | "dot"> {
  const stateLabel = t("service.state.failing");
  return {
    health: "failing",
    stateLabel,
    dot: { ...dot, tone: "warning", pulse: false, label: stateLabel, title: stateLabel },
  };
}

/** Whether `model` runs but does not work (#8499): its row draws the warning mark. */
export function serviceFails(model: Pick<ServiceModel, "health">): boolean {
  return model.health === "failing";
}

/** The model of a tunnel; `chain` when it is one half of a chained pair. */
export function tunnelModel(
  config: TunnelConfig,
  state: TunnelState | undefined,
  context: ServiceContext,
  chain?: ServiceChain
): ServiceModel {
  const host = hostChoice(config.host);
  const where = whereOf(host, context);
  const type = config.tunnelType.type;
  const via = context.connections.find((c) => c.id === config.sshConnectionId)?.name;
  const parts = stateParts(
    tunnelServiceState(state?.status),
    state,
    where,
    localPortOf(config, host),
    context,
    via
  );
  const running = parts.state === "running";
  const address = running ? tunnelAddress(config, state, host, context) : undefined;
  const stats = running ? state?.stats : undefined;
  // It runs there, but what the pair is for, using it here, does not work.
  const halfWay = chain?.role === "parent" && chain.status === "degraded";
  const offered = offeredIn(parts.state, address);
  // Pasted here, it would reach whatever listens on that port of this computer.
  if (halfWay) offered.delete("copyAddress");
  const refused = stats && targetRefused(config, stats);
  const model: ServiceModel = {
    ...parts,
    // It runs, but using it does not work (#8499): one state for every surface.
    ...(running && (refused || halfWay) ? failingParts(parts.dot) : {}),
    ...(refused
      ? {
          reason: refused,
          nextSteps: [{ id: "edit", label: t("service.next.editTarget") }],
          failing: "target" as const,
        }
      : {}),
    ...(!refused && parts.reason && state?.cause ? { failing: FAILING_PART[state.cause] } : {}),
    // Its row draws the warning mark for the reason (#8414), never an amber dot.
    ...(halfWay ? { reason: t("service.chain.notHere") } : {}),
    id: config.id,
    kind: "tunnel",
    type,
    name: chain?.role === "hop" && hasHopName(config) ? t("service.chain.hopName") : config.name,
    description: config.description,
    what: chain?.role === "hop" ? t("service.chain.hopWhat") : tunnelPurpose(config, host, context),
    technical: tunnelTypeLabel(type),
    where,
    machine: machineOf(where, host),
    ...startParts(parts.state, tunnelStartMode(config, context)),
    address,
    counters: stats && {
      sent: stats.bytesSent,
      received: stats.bytesReceived,
      active: stats.activeConnections,
      total: stats.totalConnections,
    },
    actions: serviceActions(parts.state, offered),
    ...waitsUntilOf(parts.state, state),
  };
  return withPendingRestart(model, state?.restartPending);
}

/** The address of a running file server, and who may use it. */
function serverAddress(
  config: EmbeddedServerConfig,
  state: ServerState | undefined,
  host: HostChoice,
  context: ServiceContext
): ServiceAddress | undefined {
  const listener = listenerOn(host, context);
  const scheme = `${config.serverType}://`;
  // Where it really listens, not what is saved since (#6774).
  const bound = reportedBind(state?.boundAddress);
  const address = serviceAddress(
    bound?.host ?? config.bindHost,
    bound?.port ?? config.port,
    listener,
    scheme
  );
  // A device is never this computer.
  if (address && !address.open && config.serverType === "tftp") {
    const here = host.kind === "thisComputer";
    const reach = t(here ? "service.reach.noDevice" : "service.reach.noDeviceThere");
    return { ...address, reach };
  }
  if (!address?.open || !address.copy || !asksForPassword(config)) return address;
  const here = host.kind === "thisComputer";
  return {
    ...address,
    reach: t(here ? "service.reach.network.password" : "service.reach.anyoneThere.password"),
  };
}

/** The model of a file server. */
export function fileServerModel(
  config: EmbeddedServerConfig,
  state: ServerState | undefined,
  context: ServiceContext
): ServiceModel {
  const host = hostChoice(config.host);
  const where = whereOf(host, context);
  const port = host.kind === "thisComputer" ? config.port : undefined;
  const parts = stateParts(serverServiceState(state?.status), state, where, port, context);
  const running = parts.state === "running";
  const address = running ? serverAddress(config, state, host, context) : undefined;
  const offered = offeredIn(parts.state, address);
  // Not for one that opens elsewhere: the browser here would find another localhost.
  if (address?.copy && !address.on && config.serverType === "http") offered.add("openInBrowser");
  const stats = running ? state?.stats : undefined;
  const model: ServiceModel = {
    ...parts,
    id: config.id,
    kind: "fileServer",
    type: config.serverType,
    name: config.name,
    description: config.description,
    what: fileServerPurpose(config),
    technical: PROTOCOL_LABELS[config.serverType],
    where,
    machine: machineOf(where, host),
    risk:
      address?.open && anyoneMayUpload(config)
        ? t(host.kind === "thisComputer" ? "service.risk.upload.here" : "service.risk.upload.there")
        : undefined,
    address,
    ...startParts(parts.state, fileServerStartMode(config)),
    // Shared for now (slice 12): removed when termiHub closes (#8791), said by
    // its row's mark in every state, never only as a description fallback.
    ...(config.temporary ? { temporary: t("server.temporary") } : {}),
    addressStep:
      address && !address.open && config.serverType === "tftp"
        ? { id: "letReach", label: t("service.next.letReach") }
        : // A folder shared for now that only this computer reaches is for nobody yet.
          address && !address.open && config.temporary
          ? { id: "letReach", label: t("service.next.letOthersReach") }
          : undefined,
    counters: stats && {
      sent: stats.bytesSent,
      received: stats.bytesReceived,
      active: stats.activeConnections,
      total: stats.totalConnections,
    },
    actions: serviceActions(parts.state, offered),
    ...waitsUntilOf(parts.state, state),
  };
  return withPendingRestart(model, state?.restartPending);
}

/** One number of a list, and the rows behind it. */
export interface ServiceCount {
  id: Exclude<ServiceHealth, "quiet">;
  label: string;
}

/** What needs a look, the most urgent first. */
const COUNTED = ["error", "failing", "notKnown", "reconnecting", "waiting"] as const;

/**
 * Whether every errored service is only unlinked (its SSH connection was
 * deleted): then the count and the filter note say "unlinked", the word their
 * rows show (#8430), not "errors".
 */
function allUnlinked(own: readonly Pick<ServiceModel, "state">[]): boolean {
  return own.every((model) => model.state === "needsConnection");
}

/** "2 errors", "1 waiting"; that all of them are unlinked is said by their rows' word. */
export function serviceCountLabel(
  id: (typeof COUNTED)[number],
  models: readonly Pick<ServiceModel, "health" | "state">[]
): string {
  const own = models.filter((model) => model.health === id);
  const count = String(own.length);
  const one = own.length === 1;
  switch (id) {
    case "error":
      if (allUnlinked(own)) return tf("service.counts.needsConnection", { count });
      return one ? t("service.counts.error.one") : tf("service.counts.error", { count });
    case "failing":
      return tf("service.counts.failing", { count });
    case "notKnown":
      return tf("service.counts.notKnown", { count });
    case "reconnecting":
      return tf("service.counts.reconnecting", { count });
    case "waiting":
      return tf("service.counts.waiting", { count });
  }
}

const ONLY_LABEL: Record<Exclude<ServiceHealth, "quiet">, MessageId> = {
  running: "service.only.running",
  error: "service.only.error",
  failing: "service.only.failing",
  notKnown: "service.only.notKnown",
  reconnecting: "service.only.reconnecting",
  waiting: "service.only.waiting",
};

/** "Only errors.": what pressing a count shows, in the count's own word. */
export function serviceOnlyLabel(
  id: Exclude<ServiceHealth, "quiet">,
  models: readonly Pick<ServiceModel, "health" | "state">[]
): string {
  if (id === "error" && allUnlinked(models.filter((model) => model.health === id))) {
    return t("service.only.needsConnection");
  }
  return t(ONLY_LABEL[id]);
}

/** The numbers of a list that are not simply running or off. */
export function serviceProblems(
  models: readonly Pick<ServiceModel, "health" | "state">[]
): ServiceCount[] {
  return COUNTED.filter((id) => models.some((model) => model.health === id)).map((id) => ({
    id,
    label: serviceCountLabel(id, models),
  }));
}

/** "7 of 15 running". */
export function serviceRunningLabel(models: readonly Pick<ServiceModel, "health">[]): string {
  return tf("service.counts.running", {
    running: String(models.filter((model) => model.health === "running").length),
    total: String(models.length),
  });
}

/** How many of a list run, and how many are in each state that is not simply on or off. */
export function serviceCounts(
  models: readonly Pick<ServiceModel, "health" | "state">[]
): ServiceCount[] {
  return [{ id: "running", label: serviceRunningLabel(models) }, ...serviceProblems(models)];
}
