import { parseHostPort } from "@/utils/parseHostPort";
import type { ConnectionConfig } from "@/types/terminal";

export interface QuickConnectTarget {
  username?: string;
  host: string;
  port: number;
}

/**
 * Parse a quick-connect string into an SSH target.
 *
 * Grammar: `[user "@"] host [":" port]`. When the user is omitted the caller's
 * `defaultUser` is used; when the port is omitted 22 is assumed. Returns `null`
 * when the input has no host part.
 */
export function parseQuickConnect(input: string, defaultUser?: string): QuickConnectTarget | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  let userPart: string | undefined;
  let rest = trimmed;

  const atIndex = trimmed.indexOf("@");
  if (atIndex >= 0) {
    userPart = trimmed.slice(0, atIndex).trim();
    rest = trimmed.slice(atIndex + 1).trim();
  }

  if (!rest) return null;

  const { host, port } = parseHostPort(rest);
  if (!host) return null;

  const username = userPart || defaultUser?.trim() || undefined;
  return { username, host, port: port ?? 22 };
}

/** Build an SSH {@link ConnectionConfig} from a parsed quick-connect target. */
export function quickConnectConfig(target: QuickConnectTarget): ConnectionConfig {
  const config: Record<string, unknown> = {
    host: target.host,
    port: target.port,
  };
  if (target.username) config.username = target.username;
  return { type: "ssh", config };
}

/**
 * A search that reads as a host to connect to (#6685): the host plus the user
 * and port when they were typed. `port` is set only when the text named one.
 */
export interface HostQuery {
  username?: string;
  host: string;
  port?: number;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const HOST_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const USER_NAME = /^[A-Za-z0-9._-]+$/;

/** A bare IPv6 address: hex groups, at least two colons, at most one `::`. */
function isIPv6(host: string): boolean {
  if (!/^[0-9A-Fa-f:]+$/.test(host)) return false;
  if ((host.match(/:/g) ?? []).length < 2) return false;
  const doubles = host.split("::").length - 1;
  if (doubles > 1) return false;
  const groups = host.split(":").filter((g) => g !== "");
  if (groups.length > 8 || (doubles === 0 && groups.length !== 8)) return false;
  return groups.every((g) => g.length <= 4);
}

/** A dotted host name whose last label is not just digits (`db01.example.com`). */
function isDottedHostName(host: string): boolean {
  const labels = host.split(".");
  if (labels.length < 2 || !labels.every((l) => HOST_LABEL.test(l))) return false;
  return /[A-Za-z]/.test(labels[labels.length - 1]);
}

/**
 * Whether a search reads as a host to connect to (#6685), and if so which.
 *
 * Built on {@link parseQuickConnect}'s `[user "@"] host [":" port]` grammar, but
 * stricter, so a plain word is not taken for a host: the host must be an IPv4
 * or IPv6 address or a dotted host name — or a single host label when a `user@`
 * or `:port` makes the intent plain (`admin@db01`, `db01:2222`).
 */
export function parseHostQuery(input: string): HostQuery | null {
  const trimmed = input.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  const at = trimmed.indexOf("@");
  if (at !== trimmed.lastIndexOf("@")) return null;
  const target = parseQuickConnect(trimmed);
  if (!target) return null;
  // "@host" has an `@` but no user.
  if (at >= 0 && (!target.username || !USER_NAME.test(target.username))) return null;
  const explicitPort = parseHostPort(trimmed.slice(at + 1)).port;

  let host = target.host;
  const bracketed = /^\[(.+)\]$/.exec(host);
  if (bracketed) host = bracketed[1];

  const isAddress = IPV4.test(host) || isIPv6(host);
  const shaped =
    isAddress ||
    isDottedHostName(host) ||
    (HOST_LABEL.test(host) && /[A-Za-z]/.test(host) && (at >= 0 || explicitPort !== null));
  if (!shaped) return null;

  return {
    ...(target.username ? { username: target.username } : {}),
    host,
    ...(explicitPort !== null ? { port: explicitPort } : {}),
  };
}

/** The SSH config a new connection to a {@link HostQuery} starts from (#6685). */
export function hostQueryConfig(query: HostQuery): ConnectionConfig {
  const config: Record<string, unknown> = { host: query.host };
  if (query.port !== undefined) config.port = query.port;
  if (query.username) config.username = query.username;
  return { type: "ssh", config };
}
