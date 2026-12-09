/**
 * Network tool tab titles (#6832). A tool tab is named after the tool until it
 * runs; from its first run on it names the run's target (`Ping: db1.example.com`,
 * `Port check: 192.168.1.0/24`, `DNS: example.com (MX)`), so a strip of ping tabs
 * reads `Ping: db1 | Ping: db2` instead of `Ping | Ping`.
 */

import type { NetworkDiagnosticMeta, NetworkTool } from "@/types/terminal";

/**
 * The port tool's one name (#7089): its tab, panel heading, menus, palette
 * entry and docs all call it this, never "port scan" or "port scanner".
 */
export const PORT_CHECK_LABEL = "Port check";

/** A tool tab's name before it has run. */
export const NETWORK_TOOL_TAB_LABEL: Record<NetworkTool, string> = {
  "port-scanner": PORT_CHECK_LABEL,
  ping: "Ping",
  "ping-sweep": "Ping sweep",
  "dns-lookup": "DNS lookup",
  "http-monitor": "HTTP monitor",
  traceroute: "Traceroute",
  wol: "Wake-on-LAN",
  "open-ports": "Open ports",
};

/**
 * The tools whose tab is retitled after its target, with the prefix the title
 * starts with. Only these tabs are reused by a quick action: the others either
 * have one tab (HTTP monitor), list results as soon as they open (open ports)
 * or are not aimed at one host.
 */
export const NETWORK_TOOL_RUN_LABEL: Partial<Record<NetworkTool, string>> = {
  ping: "Ping",
  "ping-sweep": "Ping sweep",
  "port-scanner": PORT_CHECK_LABEL,
  "dns-lookup": "DNS",
  traceroute: "Traceroute",
};

/** Whether `tool`'s tab names its target and may be reused while idle. */
export function isTargetedNetworkTool(tool: NetworkTool): boolean {
  return NETWORK_TOOL_RUN_LABEL[tool] !== undefined;
}

/**
 * The title of a `tool` tab aimed at `target`, with an optional `detail`
 * (a DNS record type) in parentheses. A blank target gives the tool's name.
 */
export function networkToolTabTitle(tool: NetworkTool, target?: string, detail?: string): string {
  const host = target?.trim();
  const label = NETWORK_TOOL_RUN_LABEL[tool];
  if (!host || !label) return NETWORK_TOOL_TAB_LABEL[tool];
  const suffix = detail?.trim() ? ` (${detail.trim()})` : "";
  return `${label}: ${host}${suffix}`;
}

/**
 * A tool tab a quick action may focus instead of opening another (#6832): a
 * targeted tool's tab that has never run and holds no form input. A tab with a
 * run, finished or not, keeps it; the quick action opens a new tab instead.
 */
export function isIdleNetworkToolTab(
  meta: NetworkDiagnosticMeta | undefined,
  tool: NetworkTool
): boolean {
  return (
    !!meta && meta.tool === tool && isTargetedNetworkTool(tool) && !meta.hasRun && !meta.edited
  );
}

/**
 * `Ping: `, `Port check: `, … — every prefix a retitled tool tab starts with,
 * and `Port scan: `, the port check's title before #7089, which a tab saved in
 * a workspace may still carry.
 */
const RUN_TITLE_PREFIX = new RegExp(
  `^(?:${[...Object.values(NETWORK_TOOL_RUN_LABEL), "Port scan"]
    .map((l) => l!.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
    .join("|")}): `,
  "u"
);

/** A trailing DNS record type such as ` (MX)`, never a duplicate counter ` (2)`. */
const DETAIL_SUFFIX = /\s\([A-Za-z][A-Za-z0-9]*\)$/u;

/**
 * Split a retitled tool tab's title into `prefix`, `target` and `detail`, or
 * `null` for any other title. Lets the tab strip cut the target the way it
 * cuts other hosts (#6421).
 */
export function splitNetworkToolTitle(
  title: string
): { prefix: string; target: string; detail: string } | null {
  const prefix = RUN_TITLE_PREFIX.exec(title)?.[0];
  if (!prefix) return null;
  const rest = title.slice(prefix.length);
  const detail = DETAIL_SUFFIX.exec(rest)?.[0] ?? "";
  const target = detail ? rest.slice(0, -detail.length) : rest;
  if (!target) return null;
  return { prefix, target, detail };
}

/** A dot between two digits: an IP address (`192.168.1.10`) or a version. */
const DOTTED_NUMBER = /\d\.\d/u;

/**
 * Whether `title` holds a dotted number such as an IP address (#6895). The UI
 * font kerns `2.` and `.1` so tightly that, at tab size, the dot between them
 * all but disappears (`192.168.1.10` reads `192168.1.10`): the text is intact,
 * only drawn too tight. Such a title is drawn with tabular figures, whose
 * digits keep their side bearings, so every dot shows.
 */
export function hasDottedNumber(title: string): boolean {
  return DOTTED_NUMBER.test(title);
}
