/** Display helpers shared by the network-tool run-history views. */

import type { NetworkHistoryTool, NetworkRunStatus, NetworkToolRun } from "@/types/network";
import { resolveUiLocale } from "@/utils/locale";
import { PORT_CHECK_LABEL } from "@/utils/networkToolTabTitle";
import { classifyNetworkError, networkErrorCopy, type NetworkErrorPlace } from "./networkErrors";

/** Human label per recorded tool. */
export const TOOL_LABEL: Record<NetworkHistoryTool, string> = {
  ping: "Ping",
  traceroute: "Traceroute",
  "port-scanner": PORT_CHECK_LABEL,
  "ping-sweep": "Ping sweep",
  "dns-lookup": "DNS lookup",
  "open-ports": "Open ports",
  wol: "Wake-on-LAN",
};

/** Human label per run status. */
export const RUN_STATUS_LABEL: Record<NetworkRunStatus, string> = {
  completed: "Completed",
  canceled: "Canceled",
  error: "Failed",
};

/**
 * Each tool's recorded parameter keys under the label its form gives the
 * field (#8435), so a past run's parameters read like the form that made it:
 * "Every (ms)", not "intervalMs".
 */
export const RUN_PARAM_LABEL: Record<NetworkHistoryTool, Record<string, string>> = {
  ping: { host: "Host", intervalMs: "Every (ms)", count: "Count" },
  traceroute: { host: "Host", maxHops: "Max hops" },
  "port-scanner": {
    host: "Host / CIDR",
    ports: "Ports",
    timeoutMs: "Timeout (ms)",
    concurrency: "Concurrency",
  },
  "ping-sweep": { host: "Subnet or range", timeoutMs: "Timeout (ms)", concurrency: "Concurrency" },
  "dns-lookup": { hostname: "Hostname", recordType: "Type", server: "DNS server" },
  "open-ports": {},
  wol: { mac: "MAC address", broadcast: "Broadcast", port: "Port" },
};

/**
 * A recorded parameter's label: the form's label for a known key, otherwise
 * the key in words ("someKey" reads "Some key"), never the bare key.
 */
export function runParamLabel(tool: NetworkHistoryTool, key: string): string {
  const known = RUN_PARAM_LABEL[tool][key];
  if (known) return known;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

/** The host a run targeted (its next step opens a sibling tool on it), if any. */
export function runTargetHost(run: NetworkToolRun): string | undefined {
  const value = run.params.host ?? run.params.hostname;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Format an RFC 3339 timestamp for display (falls back to the raw string). */
export function formatRunTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(resolveUiLocale(), {
    dateStyle: "short",
    timeStyle: "medium",
  });
}

/** The label the "Run on" control gives an agent that is no longer there. */
export const REMOVED_AGENT_LABEL = "Removed agent";

/**
 * "This computer", "Agent · <name>", or "Removed agent" for an agent that is
 * no longer set up (#8435), as the "Run on" control shows a stored agent that
 * is gone, never its raw id.
 */
export function runLocationLabel(
  location: NetworkToolRun["runLocation"],
  agentNames: Record<string, string>
): string {
  if (location.kind !== "agent") return "This computer";
  const name = agentNames[location.agentId];
  return name ? `Agent · ${name}` : REMOVED_AGENT_LABEL;
}

/** Where a recorded run ran, for its failure copy (the permission text names the machine). */
export function runErrorPlace(
  location: NetworkToolRun["runLocation"],
  agentNames: Record<string, string>
): NetworkErrorPlace {
  if (location.kind !== "agent") return { kind: "thisComputer" };
  return { kind: "agent", name: agentNames[location.agentId] ?? "the agent" };
}

/**
 * A failed run's reason in a few words (#8435): the heading the tool panel
 * showed for the same failure ("Host name not found"). A failure the
 * classifier does not know keeps the backend's own first line, as the panel
 * shows it in place. `null` for a run that did not fail or kept no reason.
 */
export function runFailureReason(run: NetworkToolRun): string | null {
  if (run.status !== "error" || !run.error?.trim()) return null;
  const kind = classifyNetworkError(run.error);
  if (kind === "other") return run.error.trim().split("\n")[0];
  return networkErrorCopy(kind, run.tool, { message: run.error }).heading;
}
