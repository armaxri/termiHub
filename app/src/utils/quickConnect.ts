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
 * URL schemes a pasted target may start with (#9357): `ssh://ops@db01` reads as
 * `ops@db01`. Only connection schemes are dropped; any other `x://` is left in
 * place, so it is refused rather than read as a host.
 */
export const TARGET_SCHEMES: readonly string[] = [
  "ssh",
  "sftp",
  "telnet",
  "rdp",
  "vnc",
  "ftp",
  "ftps",
];

/** A target as typed: the port is `null` when the text named none (#9357). */
export interface ParsedTarget {
  username?: string;
  host: string;
  port: number | null;
}

/** The outcome of {@link parseTarget}: a target, or why there is none. */
export type TargetParse = { ok: true; target: ParsedTarget } | { ok: false; error: string };

/** `ssh://ops@db01/` → `ops@db01`: drop a known scheme and a trailing `/`. */
function stripScheme(input: string): string {
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/.exec(input);
  if (!match || !TARGET_SCHEMES.includes(match[1].toLowerCase())) return input;
  return match[2].replace(/\/+$/, "").trim();
}

/**
 * The one target parser (#9356, #9357): quick connect, the connection editor's
 * Host field and a jump host's Host field all read a typed target with it.
 *
 * Grammar: `[scheme "://"] [user "@"] host [":" port]`, where the scheme is one
 * of {@link TARGET_SCHEMES}. Refused, with a reason for the field: no host, a
 * port outside 1–65535 or not a number (never folded into the host, #9356), and
 * whitespace inside the user or host. A bare IPv6 address names no port;
 * `[v6]:port` does.
 */
export function parseTarget(input: string): TargetParse {
  const trimmed = stripScheme(input.trim());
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

  return { ok: true, target: { ...(userPart ? { username: userPart } : {}), host, port } };
}

/** The connection type each non-SSH target scheme belongs to, for the refusal. */
const SCHEME_TYPE_NAME: Readonly<Record<string, string>> = {
  sftp: "an SFTP",
  telnet: "a Telnet",
  rdp: "an RDP",
  vnc: "a VNC",
  ftp: "an FTP",
  ftps: "an FTP",
};

/**
 * Why quick connect refuses a scheme, or `null` (#9357): it opens SSH only, so
 * `ssh://` or no scheme is accepted and any other is refused rather than
 * dropped (`rdp://desk` must not open an SSH session to `desk`).
 */
function quickConnectSchemeError(input: string): string | null {
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(input);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  if (scheme === "ssh") return null;
  const typeName = SCHEME_TYPE_NAME[scheme];
  return typeName
    ? `Quick connect opens SSH only; create ${typeName} connection for ${scheme}://`
    : QUICK_CONNECT_SSH_ONLY;
}

/** A scheme quick connect cannot open and no connection type names (`http://`). */
export const QUICK_CONNECT_SSH_ONLY =
  "Quick connect opens SSH only; type user@host or ssh://user@host";

/**
 * Parse a quick-connect string into an SSH target, or say why it is not one.
 *
 * {@link parseTarget}, accepting only `ssh://` or no scheme (any other is
 * refused with a reason, #9357), then the quick-connect defaults: when the user is
 * omitted the caller's `defaultUser` is used; when the port is omitted 22 is
 * assumed.
 */
export function parseQuickConnectInput(input: string, defaultUser?: string): QuickConnectParse {
  const schemeError = quickConnectSchemeError(input.trim());
  if (schemeError) return { ok: false, error: schemeError };
  const parsed = parseTarget(input);
  if (!parsed.ok) return parsed;
  const { host, port, username: typedUser } = parsed.target;
  const username = typedUser || defaultUser?.trim() || undefined;
  return { ok: true, target: { username, host, port: port ?? 22 } };
}

/** What a typed Host value splits into (#9357); only the parts to change are set. */
export interface HostFieldSplit {
  /** The values to write: Host always, Port and Username when the text named them. */
  patch: { host: string; port?: number; username?: string };
  /**
   * The typed user when Username already held a different one, which is kept:
   * the field says so rather than dropping the typed user silently.
   */
  keptUser?: { kept: string; typed: string };
}

/**
 * Split a typed Host value (`ops@db01:2222`, `ssh://ops@db01`) into Host, Port
 * and Username with {@link parseTarget} (#9357). Username is filled only when
 * it is empty and the form has one (`hasUsername`); `hasPort` likewise gates
 * the port. `null` when there is nothing to split, or the text is not a target
 * (the field's own validation then reports it).
 */
export function splitHostField(
  value: string,
  opts: { hasPort: boolean; hasUsername: boolean; currentUsername?: unknown }
): HostFieldSplit | null {
  const parsed = parseTarget(value);
  if (!parsed.ok) return null;
  const { host, port, username } = parsed.target;
  const takesPort = port !== null && opts.hasPort;
  const takesUser = username !== undefined && opts.hasUsername;
  // A part the form has no field for stays in Host rather than being lost.
  if ((port !== null && !opts.hasPort) || (username !== undefined && !opts.hasUsername)) {
    return null;
  }
  if (host === value.trim() && !takesPort && !takesUser) return null;

  const current = typeof opts.currentUsername === "string" ? opts.currentUsername.trim() : "";
  const patch: HostFieldSplit["patch"] = { host };
  if (takesPort) patch.port = port;
  let keptUser: HostFieldSplit["keptUser"];
  if (takesUser) {
    if (!current) patch.username = username;
    else if (current !== username) keptUser = { kept: current, typed: username };
  }
  return { patch, ...(keptUser ? { keptUser } : {}) };
}

/** The Username hint when a typed user was not taken (#9357). */
export function keptUserNote(keptUser: { kept: string; typed: string }): string {
  return `Kept user ${keptUser.kept}; the host you typed named ${keptUser.typed}.`;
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
