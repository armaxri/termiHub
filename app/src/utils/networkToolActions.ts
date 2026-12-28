/**
 * Ways into a network tool with a host the app already knows (#6833): a saved
 * connection's "Network tools" submenu, the next step a failed connect offers,
 * and the actions on a tool's result rows. Pure helpers, so the wiring is unit
 * tested without rendering a menu.
 */

import type { ConnectionErrorKind } from "@/utils/connectionErrorHints";
import type { ConnectionEditorPrefill, NetworkTool } from "@/types/terminal";
import type { RunLocation } from "@/types/tunnel";
import type { DnsRecordType } from "@/types/network";
import { PORT_CHECK_LABEL } from "@/utils/networkToolTabTitle";

/** Where a saved connection connects to, read from its settings. */
export interface ConnectionNetworkTarget {
  host: string;
  /** The connection's port, when its settings name one. */
  port?: number;
}

/** A connection type's default port, used when its settings name none. */
const DEFAULT_PORT: Record<string, number> = { ssh: 22, telnet: 23, vnc: 5900, rdp: 3389 };

/**
 * The host (and port) a connection of `type` with `config` reaches, or `null`
 * when it reaches no network host (a local shell, a serial port).
 */
export function connectionNetworkTarget(
  type: string,
  config: Record<string, unknown> | undefined
): ConnectionNetworkTarget | null {
  const host = typeof config?.host === "string" ? config.host.trim() : "";
  if (!host) return null;
  const raw = config?.port;
  const parsed = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  const port =
    Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : DEFAULT_PORT[type];
  return port ? { host, port } : { host };
}

/** One entry of a connection's "Network tools" submenu. */
export interface ConnectionNetworkTool {
  tool: NetworkTool;
  label: string;
  /** The `data-testid` suffix: `context-connection-${testId}`. */
  testId: string;
}

/**
 * The "Network tools" submenu of a saved connection, in order. Ping keeps the
 * `ping` test id the old "Ping host" item had. DNS lookup answers "does the
 * name resolve?", the first check when a host is unreachable (#7089). Each
 * label ends in "…" like the sidebar launchers' (#8342): the tool's tab opens
 * with the host filled in and waits for Run.
 */
export const CONNECTION_NETWORK_TOOLS: readonly ConnectionNetworkTool[] = [
  { tool: "ping", label: "Ping…", testId: "ping" },
  { tool: "traceroute", label: "Traceroute…", testId: "traceroute" },
  { tool: "dns-lookup", label: "DNS lookup…", testId: "dns-lookup" },
  { tool: "port-scanner", label: `${PORT_CHECK_LABEL}…`, testId: "port-check" },
];

/**
 * Whether a saved connection of `type` can carry a tunnel (#7089): an SSH
 * connection's menu offers "New tunnel…", which opens the tunnel editor with
 * that connection chosen.
 */
export function connectionOffersNewTunnel(type: string): boolean {
  return type === "ssh";
}

/** A network tool the Network tools view and the command palette open. */
export interface NetworkToolQuickAction {
  tool: NetworkTool;
  /**
   * The button's and the palette entry's label: the tool's name, and "…" when
   * its tab waits for input before it runs.
   */
  label: string;
  /** What else the palette finds it by: other names and the commands it replaces. */
  words: readonly string[];
}

/**
 * The tools a quick action opens, in the Network tools view's order (#7089).
 * The view's buttons and the palette's entries read this one list, so a tool
 * has the same name in both and typing "ping", "dns" or "port" finds it.
 */
export const NETWORK_TOOL_QUICK_ACTIONS: readonly NetworkToolQuickAction[] = [
  { tool: "ping", label: "Ping host…", words: ["Ping", "Reachable", "ICMP", "Is the host up"] },
  { tool: "traceroute", label: "Traceroute…", words: ["Trace route", "tracert", "mtr", "Hops"] },
  {
    tool: "ping-sweep",
    label: "Ping sweep…",
    words: ["Sweep", "Find hosts", "Scan subnet", "Scan network", "Who is on the network"],
  },
  {
    tool: "port-scanner",
    label: `${PORT_CHECK_LABEL}…`,
    words: ["Check port", "Scan ports", "Port scan", "Port scanner", "Open ports on a host"],
  },
  {
    tool: "dns-lookup",
    label: "DNS lookup…",
    words: ["DNS", "nslookup", "dig", "host", "Resolve a name", "Name lookup"],
  },
  { tool: "wol", label: "Wake-on-LAN…", words: ["Wake on LAN", "WoL", "Magic packet", "Wake"] },
  // Listed at once on this computer or on an agent ("Run on"), so no "…" and
  // no "This computer" section of its own (#8342).
  {
    tool: "open-ports",
    label: "View open ports",
    words: ["Open ports", "Listening ports", "netstat", "lsof", "Who is listening"],
  },
];

/**
 * The arguments that open `tool` on a connection's target: the host, and for
 * a port check the connection's own port.
 */
export function connectionToolPrefill(
  tool: NetworkTool,
  target: ConnectionNetworkTarget
): { host: string; ports?: string } {
  return tool === "port-scanner" && target.port
    ? { host: target.host, ports: String(target.port) }
    : { host: target.host };
}

/** Where a tool runs when it is opened on agent `agentId` (#6878). */
export function agentRunLocation(agentId: string): RunLocation {
  return { kind: "agent", agentId };
}

/** What opens a network tool tab: its tool, prefill and run location. */
export interface NetworkToolOpen {
  tool: NetworkTool;
  host: string;
  ports?: string;
  connectionId?: string;
  /** Where the tab runs; absent = the tool's "Run on" choice. */
  runLocation?: RunLocation;
}

/** A connection saved on an agent, as far as its network tools need it. */
export interface AgentSavedConnection {
  id: string;
  sessionType: string;
  config: Record<string, unknown> | undefined;
}

/**
 * The tab `tool` opens for a connection saved on agent `agentId` (#6878): the
 * connection's host (and port, for a port check), run on that agent, since
 * the agent is where the connection connects from. `null` when the connection
 * reaches no network host.
 */
export function agentConnectionToolOpen(
  agentId: string,
  connection: AgentSavedConnection,
  tool: NetworkTool
): NetworkToolOpen | null {
  const target = connectionNetworkTarget(connection.sessionType, connection.config);
  if (!target) return null;
  const { host, ports } = connectionToolPrefill(tool, target);
  return {
    tool,
    host,
    ...(ports ? { ports } : {}),
    connectionId: connection.id,
    runLocation: agentRunLocation(agentId),
  };
}

/**
 * Where a failed session's next-step tool runs (#6878): a session through an
 * agent connects from the agent, so its host is checked from there; any other
 * session from this computer (`undefined`: the tool's "Run on" choice). `null`
 * when the session ran through an agent this tab does not name, so no check
 * could test the right network path.
 */
export function failureStepRunLocation(
  viaAgent: boolean,
  agentId: string | undefined
): RunLocation | undefined | null {
  if (!viaAgent) return undefined;
  return agentId ? agentRunLocation(agentId) : null;
}

/** The network tool a failed connect offers as its next step. */
export interface NetworkToolStep {
  tool: NetworkTool;
  label: string;
}

/** The labels of the two next-step tools, shared by every failure screen. */
export const PING_HOST_LABEL = "Ping host";
export const LOOK_UP_HOST_LABEL = "Look up host";

/**
 * The tool that helps after a connect failed with `kind` (#6833), or `null`:
 * an unreachable host or a timeout is pinged, an unresolvable name is looked
 * up. A refused connect reached the host, so neither helps there.
 */
export function networkToolStepFor(kind: ConnectionErrorKind): NetworkToolStep | null {
  switch (kind) {
    case "unreachable":
    case "timeout":
      return { tool: "ping", label: PING_HOST_LABEL };
    case "dns":
      return { tool: "dns-lookup", label: LOOK_UP_HOST_LABEL };
    default:
      return null;
  }
}

/** An action on one result row of a network tool. */
export type ResultRowAction =
  | {
      kind: "tool";
      id: string;
      label: string;
      tool: NetworkTool;
      host: string;
      ports?: string;
      /** Where the opened tool runs; absent = the tool's "Run on" choice. */
      runLocation?: RunLocation;
    }
  | { kind: "new-connection"; id: string; label: string; prefill: ConnectionEditorPrefill };

/** Ping, traceroute and a port check of `host`: what a found host leads to. */
export function hostRowActions(host: string): ResultRowAction[] {
  if (!host) return [];
  return [
    { kind: "tool", id: "ping", label: "Ping this host", tool: "ping", host },
    { kind: "tool", id: "traceroute", label: "Traceroute to this host", tool: "traceroute", host },
    { kind: "tool", id: "scan-ports", label: "Check ports", tool: "port-scanner", host },
  ];
}

/** A DNS record, as far as its row actions need it. */
export interface DnsRecordTarget {
  recordType: DnsRecordType;
  value: string;
}

/**
 * Where a record type's value names its host: the part's index and how many
 * parts the value has ("10 mx.host." is MX's part 1 of 2).
 */
const DNS_HOST_SPOT: Partial<Record<DnsRecordType, [index: number, parts: number]>> = {
  A: [0, 1],
  AAAA: [0, 1],
  CNAME: [0, 1],
  NS: [0, 1],
  PTR: [0, 1],
  MX: [1, 2],
  SRV: [3, 4],
};

/**
 * The host a DNS record points at, or `""` when its value is not a host: an
 * A/AAAA address, a CNAME/NS/PTR name, and the target of an MX ("10 mx.host.")
 * or SRV ("10 5 5060 sip.host.") value, without the root's trailing dot. A
 * null MX ("0 .") points nowhere.
 */
function dnsRecordHost({ recordType, value }: DnsRecordTarget): string {
  const parts = value.trim().split(/\s+/);
  const spot = DNS_HOST_SPOT[recordType];
  if (!spot || parts.length !== spot[1]) return "";
  return parts[spot[0]].replace(/\.$/, "");
}

/**
 * The actions on a DNS lookup's record row (#9812): Ping, Traceroute and Port
 * check on the address or name it points at, and for a name also Look up (its
 * A record). A value that is not a host (TXT, SOA) offers none.
 */
export function dnsRecordRowActions(record: DnsRecordTarget): ResultRowAction[] {
  const host = dnsRecordHost(record);
  if (!host) return [];
  const actions = hostRowActions(host);
  if (record.recordType !== "A" && record.recordType !== "AAAA") {
    actions.push({
      kind: "tool",
      id: "look-up",
      label: "Look up this name",
      tool: "dns-lookup",
      host,
    });
  }
  return actions;
}

/** The connection types an open port leads to, by port. */
const CONNECTION_FOR_PORT: Record<number, { typeId: string; label: string }> = {
  22: { typeId: "ssh", label: "SSH" },
  23: { typeId: "telnet", label: "Telnet" },
};

/**
 * The actions on a port check's row for `port` on `host` in `state`: check the
 * port again, ping the host, and for an open SSH or Telnet port a new
 * connection to it.
 */
export function portScanRowActions(host: string, port: number, state: string): ResultRowAction[] {
  if (!host) return [];
  const actions: ResultRowAction[] = [
    {
      kind: "tool",
      id: "scan-again",
      label: "Check this port again",
      tool: "port-scanner",
      host,
      ports: String(port),
    },
    { kind: "tool", id: "ping", label: "Ping this host", tool: "ping", host },
  ];
  const connection = CONNECTION_FOR_PORT[port];
  if (state === "open" && connection) {
    actions.push({
      kind: "new-connection",
      id: `new-${connection.typeId}`,
      label: `New ${connection.label} connection to this host`,
      prefill: { type: connection.typeId, config: { host, port } },
    });
  }
  return actions;
}

/** The actions on a traceroute hop: ping the router that answered. */
export function hopRowActions(ip: string | null | undefined): ResultRowAction[] {
  if (!ip) return [];
  return [
    { kind: "tool", id: "ping", label: "Ping this hop", tool: "ping", host: ip },
    { kind: "tool", id: "scan-ports", label: "Check ports", tool: "port-scanner", host: ip },
  ];
}

/** A listening socket's address a port check can reach: host and port. */
export interface OpenPortTarget {
  host: string;
  port: number;
}

/** Wildcard listen addresses, by the loopback address that reaches them. */
const WILDCARD_LOOPBACK: Record<string, string> = {
  "0.0.0.0": "127.0.0.1",
  "*": "127.0.0.1",
  "::": "::1",
};

/**
 * The host and port a port check of an Open ports row's local address
 * reaches (#9808): `127.0.0.1:5432` and `[::1]:631` as listed, a wildcard
 * listener (`0.0.0.0`, `*`, `[::]`) on its loopback address. `null` when the
 * address names no usable port.
 */
export function openPortTarget(localAddr: string): OpenPortTarget | null {
  const match = /^(?:\[(.+)\]|(.+)):(\d+)$/.exec(localAddr.trim());
  if (!match) return null;
  const listened = match[1] ?? match[2];
  const port = Number(match[3]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: WILDCARD_LOOPBACK[listened] ?? listened, port };
}

/**
 * The actions on an Open ports row (#9808): a port check of a listening TCP
 * port, run where the ports were listed (`runLocation`). A UDP socket gets
 * none: a port check probes TCP.
 */
export function openPortRowActions(
  protocol: string,
  localAddr: string,
  runLocation?: RunLocation
): ResultRowAction[] {
  if (protocol !== "TCP") return [];
  const target = openPortTarget(localAddr);
  if (!target) return [];
  return [
    {
      kind: "tool",
      id: "port-check",
      label: `${PORT_CHECK_LABEL} this port`,
      tool: "port-scanner",
      host: target.host,
      ports: String(target.port),
      ...(runLocation ? { runLocation } : {}),
    },
  ];
}

/** The type names a prefilled new connection's tab title uses. */
const TYPE_TITLE: Record<string, string> = { ssh: "SSH", telnet: "Telnet" };

/** The title of a prefilled new connection's editor tab: `New SSH connection`. */
export function newConnectionTitle(prefill: ConnectionEditorPrefill): string {
  const type = TYPE_TITLE[prefill.type];
  return type ? `New ${type} connection` : "New connection";
}
