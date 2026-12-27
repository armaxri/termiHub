import ipaddr from "ipaddr.js";
import { parseHostPort } from "@/utils/parseHostPort";
import type { ConnectionConfig } from "@/types/terminal";
import type { ConnectionTypeInfo } from "@/services/api";
import { buildTypeDefaults } from "@/components/ConnectionEditor/connectionTypeDefaults";

export interface QuickConnectTarget {
  username?: string;
  host: string;
  port: number;
}

/** The outcome of {@link parseQuickConnectInput}: a target, or why there is none. */
export type QuickConnectParse =
  | { ok: true; target: QuickConnectTarget }
  | { ok: false; error: string };

/** No host was typed (`""`, `ops@`). */
export const QUICK_CONNECT_NO_HOST = "Enter a host to connect to, e.g. user@host or host:port";
/** A typed port that is not a number from 1 to 65535 (`db01:99999`, `db01:abc`). */
export const QUICK_CONNECT_BAD_PORT = "Port must be a number from 1 to 65535";
/** Whitespace inside the host (`db 01`). */
export const QUICK_CONNECT_HOST_SPACE = "A host can't contain spaces";
/** Whitespace inside the user (`my user@db01`). */
export const QUICK_CONNECT_USER_SPACE = "A user name can't contain spaces";
/** Neither `user@` nor Settings ▸ Default user names a user (#9356). */
export const QUICK_CONNECT_NO_USER = "Add user@ or set a default user in Settings";

/**
 * Whether `rest` (the text after any `user@`) names a port that
 * {@link parseHostPort} did not take: `[v6]:x`, or `host:x` with one colon.
 * A bare IPv6 address (two or more colons, no brackets) names none.
 */
function namesPort(rest: string): boolean {
  if (rest.startsWith("[")) return /^\[[^\]]*\]:/.test(rest);
  const colons = rest.split(":").length - 1;
  return colons === 1;
}

/**
 * Parse a quick-connect string into an SSH target, or say why it is not one.
 *
 * Grammar: `[user "@"] host [":" port]`. When the user is omitted the caller's
 * `defaultUser` is used; when the port is omitted 22 is assumed. Refused, with
 * a reason for the field: no host, a port outside 1–65535 or not a number
 * (never folded into the host, #9356), and whitespace inside the user or host.
 */
export function parseQuickConnectInput(input: string, defaultUser?: string): QuickConnectParse {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, error: QUICK_CONNECT_NO_HOST };

  let userPart: string | undefined;
  let rest = trimmed;

  const atIndex = trimmed.indexOf("@");
  if (atIndex >= 0) {
    userPart = trimmed.slice(0, atIndex).trim();
    rest = trimmed.slice(atIndex + 1).trim();
  }

  if (!rest) return { ok: false, error: QUICK_CONNECT_NO_HOST };
  if (userPart && /\s/.test(userPart)) return { ok: false, error: QUICK_CONNECT_USER_SPACE };

  const { host, port } = parseHostPort(rest);
  if (port === null && namesPort(rest)) return { ok: false, error: QUICK_CONNECT_BAD_PORT };
  if (!host) return { ok: false, error: QUICK_CONNECT_NO_HOST };
  if (/\s/.test(host)) return { ok: false, error: QUICK_CONNECT_HOST_SPACE };

  const username = userPart || defaultUser?.trim() || undefined;
  return { ok: true, target: { username, host, port: port ?? 22 } };
}

/**
 * {@link parseQuickConnectInput} without the reason: the target, or `null`
 * when the input is not one.
 */
export function parseQuickConnect(input: string, defaultUser?: string): QuickConnectTarget | null {
  const parsed = parseQuickConnectInput(input, defaultUser);
  return parsed.ok ? parsed.target : null;
}

/**
 * Why a target cannot be connected to yet, or `null` (#9356): with no user an
 * SSH sign-in would silently send an empty user name.
 */
export function quickConnectUserError(target: QuickConnectTarget): string | null {
  return target.username ? null : QUICK_CONNECT_NO_USER;
}

/** What a quick connect starts from besides the target (#9356). */
export interface QuickConnectDefaults {
  /** The registered SSH connection type, when the registry has loaded. */
  sshType?: ConnectionTypeInfo;
  /** Settings' connection defaults (Default user, Default SSH key, …). */
  settings: Parameters<typeof buildTypeDefaults>[1];
}

/**
 * Build an SSH {@link ConnectionConfig} from a parsed quick-connect target.
 *
 * It starts from the defaults a new SSH connection gets in the editor
 * ({@link buildTypeDefaults}): method SSH key with a blank Key path (the
 * default identity files), Settings' Default SSH key and Default user, then
 * overlays the typed host, port and user. Before the SSH type is known it
 * still sets the SSH key method and the Default SSH key, so the backend never
 * falls back to password auth with an empty secret (#9356).
 */
export function quickConnectConfig(
  target: QuickConnectTarget,
  defaults: QuickConnectDefaults = { settings: {} }
): ConnectionConfig {
  const { sshType, settings } = defaults;
  const config: Record<string, unknown> = sshType ? buildTypeDefaults(sshType, settings) : {};
  if (!sshType) {
    if (settings.defaultUser?.trim()) config.username = settings.defaultUser.trim();
    if (settings.defaultSshKeyPath) config.keyPath = settings.defaultSshKeyPath;
  }
  if (typeof config.authMethod !== "string" || !config.authMethod) config.authMethod = "key";
  config.host = target.host;
  config.port = target.port;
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

const HOST_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const USER_NAME = /^[A-Za-z0-9._-]+$/;

/**
 * An IP address literal, checked with `ipaddr.js` (#7564): a strict dotted-quad
 * IPv4 address, or any IPv6 form — including IPv4-mapped (`::ffff:192.0.2.1`)
 * and a zone id (`fe80::1%en0`). The zone is kept in the host: the SSH backend
 * resolves the host with the system resolver, which honours the scope id.
 */
export function isIpAddress(host: string): boolean {
  return ipaddr.IPv4.isValidFourPartDecimal(host) || ipaddr.IPv6.isValid(host);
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

  const shaped =
    isIpAddress(host) ||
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
