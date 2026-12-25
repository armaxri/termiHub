/**
 * Network-tool failures in plain words (#6836): a typed kind, a heading, one
 * sentence and at most one next step, with the raw backend text kept for the
 * "Details" disclosure — the same shape as a failed connect (#5183).
 *
 * The kind comes from the failure's machine code (#6846): the `code` of a
 * `network-*-error` event, or the IPC envelope code of a rejected command.
 * Only when there is none — a failure an older agent reported, which sends no
 * code — is it read from the stable prefixes termiHub's own `NetworkError`
 * writes ("DNS resolution failed for", "Host unreachable:", "Insufficient
 * privileges for") and the OS error texts those wrap. Anything unrecognised is
 * `other`: a generic heading over the raw text, shown as is, and no guessed
 * advice.
 */
import type { NetworkTool } from "@/types/terminal";

/** The typed category of a network-tool failure. */
export type NetworkErrorKind =
  | "dns"
  | "timeout"
  | "unreachable"
  | "permission"
  | "invalid"
  | "other";

/** The one next step a failure offers: open a sibling tool on the same host. */
export type NetworkErrorStep = "dns-lookup" | "traceroute";

/** What a failure shows. */
export interface NetworkErrorCopy {
  heading: string;
  text: string;
  /** The sibling tool to open on the same host, when it is the next step. */
  step?: NetworkErrorStep;
}

/**
 * Where the failed run ran (#8338): this computer, or an agent by name. The
 * permission copy names the machine and whose rights are missing — on an
 * agent it is the agent's user, not termiHub's.
 */
export type NetworkErrorPlace = { kind: "thisComputer" } | { kind: "agent"; name: string };

/** What {@link networkErrorCopy} reads besides the kind and the tool. */
export interface NetworkErrorContext {
  /** The raw backend text: an invalid input's reason is taken from it. */
  message?: string;
  /** Where the run ran; defaults to this computer. */
  place?: NetworkErrorPlace;
}

/** The input field a rejected value belongs to (#8338): its element id and label. */
export interface NetworkInvalidField {
  id: string;
  label: string;
}

/**
 * The kind each backend code names (the `IpcErrorCode` slugs a network tool
 * failure carries). A code not listed here falls back to the text patterns.
 */
const CODE_TO_KIND: Readonly<Record<string, NetworkErrorKind>> = {
  dns: "dns",
  timeout: "timeout",
  agent_timeout: "timeout",
  unreachable: "unreachable",
  refused: "unreachable",
  permission_denied: "permission",
  invalid_params: "invalid",
};

/** Fallback for a failure without a code. Ordered: the first matching kind wins. */
const PATTERNS: [NetworkErrorKind, RegExp][] = [
  [
    "dns",
    /DNS resolution failed|could not resolve|failed to lookup address|name or service not known|nodename nor servname|no such host|NXDOMAIN|does not exist/i,
  ],
  [
    "permission",
    /permission denied|insufficient privileges|operation not permitted|access is denied|requires (root|administrator)/i,
  ],
  ["timeout", /timed out|timeout/i],
  [
    "unreachable",
    /unreachable|no route to host|network is down|connection refused|refused by host/i,
  ],
  ["invalid", /invalid parameter|invalid (CIDR|port|host|range)/i],
];

/**
 * The kind of a network-tool failure: from its machine `code` when the backend
 * sent one this mapping knows, otherwise read from its message.
 */
export function classifyNetworkError(message: string, code?: string | null): NetworkErrorKind {
  const byCode = code ? CODE_TO_KIND[code] : undefined;
  if (byCode) return byCode;
  for (const [kind, re] of PATTERNS) if (re.test(message)) return kind;
  return "other";
}

/**
 * The reason an input was rejected, in the backend's own words (#8338): the
 * wrapper prefixes ("Invalid params for tool “port_scan”: ", "Invalid
 * parameter: ") dropped and the first letter capitalised, so
 * "Invalid parameter: invalid CIDR “10.0.0.0/33”: …" reads "Invalid CIDR
 * “10.0.0.0/33”: …". It names the bad value; the generic sentence is only the
 * fallback for an empty message. The tool prefix is also stripped in the
 * straight-quoted form an older agent still sends (#8484).
 */
export function invalidInputReason(message: string): string {
  let reason = message.trim();
  for (;;) {
    const next = reason
      .replace(/^Invalid params for tool (?:“[^”]*”|'[^']*'):\s*/i, "")
      .replace(/^Invalid parameter:\s*/i, "");
    if (next === reason) break;
    reason = next;
  }
  if (!reason) return "One of the values is not valid.";
  return reason.charAt(0).toUpperCase() + reason.slice(1);
}

/**
 * The field of `tool`'s form a rejected value names (#8338), read from the
 * backend's reason: a bad CIDR or range is the host field, a bad port the
 * ports field, a bad MAC the MAC field. `null` when the reason names no field
 * this table knows.
 */
const INVALID_FIELDS: Partial<Record<NetworkTool, [RegExp, NetworkInvalidField][]>> = {
  "port-scanner": [
    [/CIDR|target spec|host/i, { id: "port-scanner-host", label: "Host / CIDR" }],
    [/port/i, { id: "port-scanner-ports", label: "Ports" }],
  ],
  "ping-sweep": [
    [/CIDR|target spec|range|host/i, { id: "ping-sweep-host", label: "Subnet or range" }],
  ],
  "dns-lookup": [[/DNS server/i, { id: "dns-server", label: "DNS server" }]],
  wol: [
    [/MAC/i, { id: "wol-mac", label: "MAC address" }],
    [/broadcast/i, { id: "wol-broadcast", label: "Broadcast" }],
  ],
  ping: [[/host/i, { id: "ping-host", label: "Host" }]],
  traceroute: [[/host/i, { id: "traceroute-host", label: "Host" }]],
};

/** The field a rejected value of `tool` belongs to, or `null` (#8338). */
export function invalidInputField(tool: NetworkTool, message: string): NetworkInvalidField | null {
  const reason = invalidInputReason(message);
  for (const [re, field] of INVALID_FIELDS[tool] ?? []) if (re.test(reason)) return field;
  return null;
}

/** The machine a run ran on, in a sentence: "this computer" or the agent's name. */
function machine(place: NetworkErrorPlace): string {
  return place.kind === "agent" ? place.name : "this computer";
}

/**
 * The plain-language copy of a failure of `tool`. An invalid input's text is
 * the backend's own reason (it names the value); a permission failure names
 * the machine and never advises running termiHub as administrator (#8338).
 */
export function networkErrorCopy(
  kind: NetworkErrorKind,
  tool: NetworkTool,
  context: NetworkErrorContext = {}
): NetworkErrorCopy {
  const place = context.place ?? { kind: "thisComputer" };
  const onAgent = place.kind === "agent";
  switch (kind) {
    case "dns":
      // Only NXDOMAIN reaches here for a lookup: a name with no record of the
      // asked type is an empty answer, not a failure (#8815).
      return tool === "dns-lookup"
        ? {
            heading: "Name not found",
            text: "The name does not exist. Check the spelling, or try another DNS server.",
          }
        : {
            heading: "Host name not found",
            text: "Check the spelling, or look the name up to see what it resolves to.",
            step: "dns-lookup",
          };
    case "timeout":
    case "unreachable":
      // A lookup that got no answer is about the DNS server, not the name
      // or a route to it (#8815).
      if (tool === "dns-lookup")
        return {
          heading:
            kind === "timeout" ? "The DNS server did not answer" : "No DNS server could be reached",
          text: "Check the DNS server address and the network connection, or try another DNS server.",
        };
      return tool === "traceroute" || tool === "open-ports" || tool === "wol"
        ? {
            heading: kind === "timeout" ? "No answer in time" : "Host unreachable",
            text: "Check the network connection, or run the tool from an agent in that network.",
          }
        : {
            heading: kind === "timeout" ? "No answer in time" : "Host unreachable",
            text: "Run a traceroute to see where the path stops.",
            step: "traceroute",
          };
    case "permission":
      // The listing failed as a whole, so none of the ports is shown: the
      // copy says so rather than promise the user's own ports.
      if (tool === "open-ports")
        return {
          heading: "Not allowed to list ports",
          text: onAgent
            ? `Listing ports on ${machine(place)} needs more rights than the agent's user has, so none can be listed. Run the agent as a user that may read the socket table.`
            : "Listing ports on this computer needs more rights than your user has, so none can be listed. Run the tool from an agent whose user may read the socket table.",
        };
      return {
        heading: "Not allowed to send these packets",
        text: onAgent
          ? `Sending raw network packets on ${machine(place)} needs a permission the agent's user does not have (CAP_NET_RAW on Linux). Grant it to the agent's user, or run the tool on another machine.`
          : "Sending raw network packets on this computer needs a permission your user does not have (CAP_NET_RAW on Linux). Run the tool from an agent instead.",
      };
    case "invalid":
      return {
        heading: "Check the input",
        text: invalidInputReason(context.message ?? ""),
      };
    case "other":
      // No guessed advice: the backend's own message is the text (it may
      // already say what to do, e.g. "Update the agent …").
      return { heading: "The tool failed", text: "" };
  }
}
