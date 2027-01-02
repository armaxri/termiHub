/**
 * What the Activity of a service says (#6028, slice 9), for both kinds. Pure, so
 * every line is a table test.
 */
import { t, tf, type MessageId } from "@/i18n/catalog";
import type { ServiceEvent } from "@/types/generated/ServiceEvent";
import type { ServerStatus } from "@/types/embeddedServer";
import type { TunnelStatus } from "@/types/tunnel";
import { formatBytes, formatServiceClock } from "@/utils/formatters";
import type { ServiceActionId, ServiceKind, ServiceModel } from "@/utils/serviceModel";
import {
  serverServiceState,
  serviceStateDot,
  serviceStateLabel,
  tunnelServiceState,
  type ServiceState,
} from "@/utils/serviceState";

/** The actions Activity offers; Edit is the other sub-tab, the rest stay on the row. */
export const ACTIVITY_ACTIONS: ReadonlySet<ServiceActionId> = new Set([
  "start",
  "stop",
  "stopWaiting",
  "retry",
  "restart",
  "copyAddress",
  "openInBrowser",
]);

/** The state an event names, in the words of the row. */
export function eventState(kind: ServiceKind, status: string): ServiceState {
  const state =
    kind === "tunnel"
      ? tunnelServiceState(status as TunnelStatus)
      : serverServiceState(status as ServerStatus);
  // A status this build does not know yet reads as stopped, never as a crash.
  return state ?? "stopped";
}

/** One line of what happened. */
export interface EventLine {
  key: string;
  time: string;
  label: string;
  reason?: string;
  /** Its state: an error draws the failure glyph, not its dot (#8788). */
  state: ServiceState;
  dot: ReturnType<typeof serviceStateDot>;
}

/** The events of a service, the newest first. */
export function eventLines(kind: ServiceKind, events: readonly ServiceEvent[]): EventLine[] {
  return events
    .map((event, index) => {
      const state = eventState(kind, event.status);
      return {
        key: `${event.atMs}-${index}`,
        time: formatServiceClock(event.atMs),
        label: serviceStateLabel(state),
        reason: event.reason,
        state,
        dot: serviceStateDot(state),
      };
    })
    .reverse();
}

/** "Since 14:20:03", when the last event is the state it is in now. */
export function sinceOf(
  model: Pick<ServiceModel, "kind" | "state">,
  events: readonly ServiceEvent[]
): string | undefined {
  const last = events[events.length - 1];
  if (!last || eventState(model.kind, last.status) !== model.state) return undefined;
  return tf("service.activity.since", { time: formatServiceClock(last.atMs) });
}

const HOW_TO_USE: Record<ServiceModel["type"], MessageId> = {
  local: "service.activity.use.local",
  remote: "service.activity.use.remote",
  dynamic: "service.activity.use.dynamic",
  http: "service.activity.use.http",
  ftp: "service.activity.use.ftp",
  tftp: "service.activity.use.tftp",
};

/** The how-to of each type where it is reached only on another machine. */
const HOW_TO_USE_THERE: Partial<Record<ServiceModel["type"], MessageId>> = {
  local: "service.activity.use.local.there",
  dynamic: "service.activity.use.dynamic.there",
  http: "service.activity.use.http.there",
  ftp: "service.activity.use.ftp.there",
};

/** The how-to of each type that is said by who reaches it, here or on the network. */
const HOW_TO_USE_SCOPED: Partial<Record<ServiceModel["type"], [MessageId, MessageId]>> = {
  http: ["service.activity.use.http.here", "service.activity.use.http.network"],
  ftp: ["service.activity.use.ftp.here", "service.activity.use.ftp.network"],
};

/**
 * How to use the address, in one line per type; none while there is none. It
 * follows where the address can be reached (#6117): one that works only on
 * an agent's machine never says "here".
 */
export function howToUse(model: Pick<ServiceModel, "type" | "address">): string | undefined {
  const address = model.address;
  if (!address?.copy) return undefined;
  const there = HOW_TO_USE_THERE[model.type];
  if (address.on && !address.open && there) return tf(there, { machine: address.on });
  const scoped = HOW_TO_USE_SCOPED[model.type];
  if (scoped && !address.on) return t(scoped[address.open ? 1 : 0]);
  return t(HOW_TO_USE[model.type]);
}

/** One of the four counters. */
export interface Counter {
  id: "now" | "total" | "sent" | "received";
  label: string;
  value: string;
}

/** The four counters; zero while it does not run, so they do not jump around. */
export function counters(model: Pick<ServiceModel, "counters">): Counter[] {
  const c = model.counters ?? { active: 0, total: 0, sent: 0, received: 0 };
  return [
    { id: "now", label: t("service.activity.now"), value: String(c.active) },
    { id: "total", label: t("service.activity.total"), value: String(c.total) },
    { id: "sent", label: t("service.activity.sent"), value: formatBytes(c.sent) },
    { id: "received", label: t("service.activity.received"), value: formatBytes(c.received) },
  ];
}

/** What the list of events says about where they come from. */
export function eventsNote(model: Pick<ServiceModel, "where">): string {
  // The same sentence for every kind; one on an agent adds that it knows more (#6259).
  const note = t("service.activity.events.note");
  return model.where.agentId === undefined ? note : `${note} ${t("service.activity.events.agent")}`;
}

/** What a tunnel's copied log says it carries (#10151): "127.0.0.1:15432 → Build Box → db:5432". */
export function tunnelRouteText(
  type: "local" | "remote" | "dynamic",
  mapping: string,
  serverName: string | undefined
): string {
  if (!serverName) return mapping;
  if (type === "remote") return `${mapping} (on ${serverName})`;
  const [from, ...to] = mapping.split(" → ");
  return [from, serverName, ...to].join(" → ");
}

/**
 * The first line of a copied "What happened" (#10151): the service's name,
 * kind and path, "Shop database: SSH tunnel, local: 127.0.0.1:15432 → Build
 * Box → db:5432", or a file server's address.
 */
export function activityCopyHeader(
  model: Pick<ServiceModel, "name" | "kind" | "technical">,
  route: string | undefined
): string {
  const kind =
    model.kind === "tunnel"
      ? `${t("service.activity.copy.tunnel")}, ${model.technical.toLowerCase()}`
      : t("service.activity.copy.fileServer");
  if (!route) return `${model.name}: ${kind}`;
  return model.kind === "tunnel"
    ? `${model.name}: ${kind}: ${route}`
    : `${model.name}: ${kind}, ${route}`;
}

/**
 * A copied "What happened" (#10151): the header, then each event as shown,
 * its time, state and reason tab-separated, as the request log copies.
 */
export function eventsCopyText(header: string, lines: readonly EventLine[]): string {
  const rows = lines.map((line) => [line.time, line.label, line.reason].filter(Boolean).join("\t"));
  return [header, ...rows].join("\n");
}
