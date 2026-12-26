/**
 * The SSH route of a connection (#9101): reaching its target through one or
 * more SSH jump hosts.
 *
 * Every connection type that has a route — SSH, RDP, VNC and telnet (#9147) —
 * keeps it in the same `proxyJump` chain and edits it in the same Jump host section
 * (`JumpHostSection`), so a saved SSH connection can be a hop for any of them.
 *
 * RDP and VNC connections saved before #9101 carry the old one-hop "SSH
 * tunnel" rows instead (`useSshTunnel`, `sshHost`, …). The editor migrates them
 * on read ({@link migrateLegacySshTunnel}); the old rows other than the toggle
 * stay in the settings, inert, so the secrets saved for them still apply to
 * the hop and proxy they became ({@link legacyRouteSecretAliases}). The
 * backend applies the same rule at connect time
 * (`crates/core/src/connection/graphical_ssh_tunnel.rs`).
 */
import type { JumpHostConfig, SavedConnection } from "@/types/connection";

/** Connection types whose editor shows the shared Jump host section. */
const ROUTE_TYPES: readonly string[] = ["ssh", "rdp", "vnc", "telnet"];

/** Whether connections of `typeId` can be reached through jump hosts. */
export function hasSshRoute(typeId: string): boolean {
  return ROUTE_TYPES.includes(typeId);
}

/** The settings key that turned the old one-hop tunnel on. */
export const LEGACY_TUNNEL_KEY = "useSshTunnel";

/**
 * The old tunnel rows the editor keeps (inert) after migrating, so the
 * secrets saved for them keep their meaning. The schema form does not know
 * them, so the editor carries them over its changes.
 */
export const LEGACY_ROUTE_KEYS: readonly string[] = [
  "sshHost",
  "sshPort",
  "sshUsername",
  "sshAuthMethod",
  "sshKeyPath",
  "sshProxyType",
  "sshProxyHost",
  "sshProxyPort",
  "sshProxyUsername",
];

/** The values derived for visibility conditions and notice placeholders. */
export const ROUTE_ENABLED_VALUE = "proxyJump.enabled";
export const ROUTE_HOST_VALUE = "proxyJump.host";

function text(settings: Record<string, unknown>, key: string): string {
  const value = settings[key];
  return typeof value === "string" ? value.trim() : "";
}

function port(settings: Record<string, unknown>, key: string, fallback: number): number {
  const value = settings[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return fallback;
}

/** The route's hops in `settings` (`proxyJump`, or the legacy `jumpHosts`). */
export function routeHops(settings: Record<string, unknown>): JumpHostConfig[] {
  const raw = settings.proxyJump ?? settings.jumpHosts;
  return Array.isArray(raw) ? (raw as JumpHostConfig[]) : [];
}

/** Whether `settings` hold an old tunnel that is on and not yet migrated. */
export function hasLegacySshTunnel(settings: Record<string, unknown>): boolean {
  return settings[LEGACY_TUNNEL_KEY] === true && routeHops(settings).length === 0;
}

/**
 * `settings` with an old one-hop SSH tunnel turned into the shared jump-host
 * chain: one inline hop with the old host, port, username, auth method and
 * key path, and the old tunnel proxy as the connection's Proxy rows (which,
 * with jump hosts, dial the first hop). The toggle is dropped; every other
 * old row stays. Settings without an old tunnel that is on come back as they
 * are, except that an off toggle is dropped too.
 */
export function migrateLegacySshTunnel(settings: Record<string, unknown>): Record<string, unknown> {
  if (!(LEGACY_TUNNEL_KEY in settings)) return settings;
  const { [LEGACY_TUNNEL_KEY]: _toggle, ...rest } = settings;
  if (!hasLegacySshTunnel(settings)) return rest;
  const authMethod = text(settings, "sshAuthMethod") || "password";
  const keyPath = text(settings, "sshKeyPath");
  const hop: JumpHostConfig = {
    host: text(settings, "sshHost"),
    port: port(settings, "sshPort", 22),
    username: text(settings, "sshUsername"),
    authMethod,
    ...(authMethod === "key" && keyPath ? { keyPath } : {}),
  };
  const migrated: Record<string, unknown> = { ...rest, proxyJump: [hop] };
  // With the old tunnel on, the Proxy rows were unused: its own proxy rows
  // dialed the SSH host. They now take that place.
  const proxyType = text(settings, "sshProxyType");
  if (proxyType && proxyType !== "none") {
    migrated.proxyType = proxyType;
    migrated.proxyHost = text(settings, "sshProxyHost");
    migrated.proxyPort = port(settings, "sshProxyPort", 1080);
    const user = text(settings, "sshProxyUsername");
    if (user) migrated.proxyUsername = user;
    else delete migrated.proxyUsername;
  } else {
    migrated.proxyType = "none";
  }
  delete migrated.proxyPassword;
  return migrated;
}

/** `user@host:port`, as the credential store keys an inline hop's secret. */
function identity(username: string, host: string, hopPort: number): string {
  return `${username}@${host}:${hopPort}`;
}

/** Which stored secrets of an old tunnel stand in for a migrated hop and proxy. */
export interface LegacyRouteSecretAliases {
  /** The identity of the hop that uses the stored `sshPassword`, if any. */
  hop: string | null;
  /** Whether the Proxy rows use the stored `sshProxyPassword`. */
  proxy: boolean;
}

/**
 * The hop and proxy of `settings` that are an old tunnel's, migrated: the
 * inline hop whose identity is the old SSH host's (it uses the stored
 * `sshPassword` while it has no password of its own) and the Proxy rows when
 * they name the old tunnel proxy's host and port (they use the stored
 * `sshProxyPassword`). The backend applies the same rule at connect time.
 */
export function legacyRouteSecretAliases(
  settings: Record<string, unknown>
): LegacyRouteSecretAliases {
  const oldHost = text(settings, "sshHost");
  let hop: string | null = null;
  if (oldHost) {
    const old = identity(text(settings, "sshUsername"), oldHost, port(settings, "sshPort", 22));
    const match = routeHops(settings).find(
      (h) =>
        !h.connectionId &&
        identity(h.username ?? "", h.host ?? "", typeof h.port === "number" ? h.port : 22) === old
    );
    if (match) hop = old;
  }
  const oldProxyHost = text(settings, "sshProxyHost");
  const proxy =
    oldProxyHost !== "" &&
    text(settings, "sshProxyType") !== "" &&
    text(settings, "sshProxyType") !== "none" &&
    oldProxyHost === text(settings, "proxyHost") &&
    port(settings, "sshProxyPort", 1080) === port(settings, "proxyPort", 1080);
  return { hop, proxy };
}

/**
 * The values the editor derives from its Jump host section for the schema's
 * visibility conditions and notice placeholders: whether there are hops, and
 * the innermost hop's host (a saved connection's own host). Empty without
 * hops.
 */
export function routeConditionValues(
  hops: readonly JumpHostConfig[] | undefined,
  connections: readonly SavedConnection[]
): Record<string, unknown> {
  if (!hops || hops.length === 0) return {};
  const innermost = hops[hops.length - 1];
  let host = innermost.host ?? "";
  if (innermost.connectionId) {
    const saved = connections.find((c) => c.id === innermost.connectionId);
    const savedHost = saved?.config.config.host;
    host = typeof savedHost === "string" ? savedHost : "";
  }
  return { [ROUTE_ENABLED_VALUE]: true, [ROUTE_HOST_VALUE]: host };
}

/**
 * The innermost jump host of a graphical connection's route as `user@host`
 * (or just `host`, or the saved connection's id for a saved hop), from its
 * jump hosts or an old tunnel; `null` for a direct connection.
 */
export function routeVia(settings: Record<string, unknown> | undefined | null): string | null {
  if (!settings) return null;
  const hops = routeHops(settings);
  if (hops.length > 0) {
    const innermost = hops[hops.length - 1];
    if (innermost.connectionId) return innermost.connectionId;
    const host = (innermost.host ?? "").trim();
    if (!host) return null;
    const user = (innermost.username ?? "").trim();
    return user ? `${user}@${host}` : host;
  }
  if (settings[LEGACY_TUNNEL_KEY] !== true) return null;
  const host = text(settings, "sshHost");
  if (!host) return null;
  const user = text(settings, "sshUsername");
  return user ? `${user}@${host}` : host;
}
