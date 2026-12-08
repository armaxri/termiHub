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
  ["unreachable", /unreachable|no route to host|network is down/i],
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

/** The plain-language copy of a failure of `tool`. */
export function networkErrorCopy(kind: NetworkErrorKind, tool: NetworkTool): NetworkErrorCopy {
  switch (kind) {
    case "dns":
      return tool === "dns-lookup"
        ? {
            heading: "Name not found",
            text: "Check the spelling, or try another DNS server.",
          }
        : {
            heading: "Host name not found",
            text: "Check the spelling, or look the name up to see what it resolves to.",
            step: "dns-lookup",
          };
    case "timeout":
    case "unreachable":
      return tool === "traceroute" || tool === "open-ports"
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
      return tool === "open-ports"
        ? {
            heading: "Not allowed to list every port",
            text: "termiHub can only see its own user's ports. Run it as administrator to see all.",
          }
        : {
            heading: "Not allowed to send these packets",
            text: "This needs administrator rights. Run termiHub as administrator, or run the tool from an agent.",
          };
    case "invalid":
      return { heading: "Check the input", text: "One of the values is not valid." };
    case "other":
      // No guessed advice: the backend's own message is the text (it may
      // already say what to do, e.g. "Update the agent …").
      return { heading: "The tool failed", text: "" };
  }
}
