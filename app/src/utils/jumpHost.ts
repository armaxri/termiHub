/**
 * Helpers for deriving SSH jump-host (`ProxyJump`) display strings from a
 * connection config.
 *
 * A connection routes through a jump host when it is an SSH, RDP or VNC
 * connection whose settings carry a non-empty `proxyJump` chain (ordered outermost → innermost,
 * mirroring `ssh -J edge,bastion`). These helpers are the single source of truth
 * for the sidebar hop badge, the status-bar hop chain, and the connection-path
 * popover, so every surface renders the chain the same way.
 */

import { ConnectionFolder, JumpHostConfig, SavedConnection } from "@/types/connection";
import { ConnectionConfig } from "@/types/terminal";
import type { SettingsField, SettingsSchema } from "@/types/schema";
import { compareNames } from "@/utils/locale";
import { isSshConnectionConfig } from "@/utils/typedConnectionConfig";
import { readConfigString } from "@/utils/connectionConfigFields";
import { quoteName } from "@/utils/joinWords";
import { hasSshRoute, routeHops } from "@/utils/sshRoute";

/**
 * Extract the jump-host chain from a connection config.
 *
 * Returns an empty array for a type without an SSH route or a connection
 * without a `proxyJump` chain. SSH, RDP, VNC and telnet share the chain
 * (#9101, #9147).
 * Tolerates the legacy `jumpHosts` key the Rust model accepts as a serde alias.
 */
export function getJumpHosts(config: ConnectionConfig | undefined | null): JumpHostConfig[] {
  if (!config || !hasSshRoute(config.type)) return [];
  const settings = config.config as Record<string, unknown> | undefined;
  return settings ? routeHops(settings) : [];
}

/** Display name for a single hop (its host, falling back to a generic label). */
function hopLabel(hop: JumpHostConfig): string {
  return hop.host?.trim() || "jump host";
}

/**
 * Tooltip and accessible name of the sidebar's jump-host marker (#5850), e.g.
 * `Connects via bastion` or, for a chain, `Connects via edge → bastion`. The
 * row already shows the target's name, so only the gateways are listed.
 * Returns an empty string when no jump host is configured.
 */
export function jumpHostTooltip(hops: JumpHostConfig[]): string {
  if (hops.length === 0) return "";
  return `Connects via ${hops.map(hopLabel).join(" → ")}`;
}

/**
 * Status-bar label for an active jump-host connection, e.g.
 * `deploy@app-server via bastion.example.com` (multi-hop chains join their
 * gateways with ` → `). Returns an empty string when no jump host is configured.
 */
export function jumpHostStatusLabel(config: ConnectionConfig | undefined | null): string {
  const hops = getJumpHosts(config);
  // A non-empty hop chain implies an SSH connection (see getJumpHosts).
  if (hops.length === 0 || !isSshConnectionConfig(config)) return "";
  const username = config.config.username ?? "";
  const host = config.config.host ?? "";
  const target = username ? `${username}@${host}` : host;
  const gateways = hops.map(hopLabel).join(" → ");
  return target ? `${target} via ${gateways}` : `via ${gateways}`;
}

/**
 * The outcome of {@link jumpHostGatewayConnection}: the connection to open, or
 * a user-facing reason it cannot be opened.
 */
export type JumpHostGateway = { connection: SavedConnection } | { error: string };

/** Human-readable name of the connection file a connection lives in. */
function sourceLabel(connection: SavedConnection): string {
  return connection.sourceFile
    ? `the external connection file ${quoteName(connection.sourceFile)}`
    : "the main connection store";
}

/**
 * Build the connection that opens a terminal directly on the innermost gateway
 * of `connection`'s jump-host chain (for debugging gateway connectivity). The
 * gateway is reached through the same outer hops, so it shares the pooled
 * gateway session with the original connection.
 *
 * - An **inline** innermost hop becomes a synthetic SSH connection carrying the
 *   hop's host/port/username/auth fields.
 * - A **saved-connection reference** (`connectionId`, #940) stores no inline
 *   fields (`host: ""`), so the gateway is the referenced connection itself
 *   (#3620): its settings, reached through the outer hops followed by its own
 *   chain — the order the backend resolver expands a reference in. It keeps the
 *   referenced connection's id so its saved credential resolves exactly as for
 *   a direct connect. The reference is looked up in `connections` (the unified
 *   view: main store + enabled external files) under the backend's rule
 *   (`JumpHostScope`, #3602): an id held by more than one connection file is
 *   refused as ambiguous, and an unknown or non-SSH reference is refused, each
 *   with a message instead of an empty-host connection.
 *
 * Returns `null` when the connection has no jump host.
 */
export function jumpHostGatewayConnection(
  connection: SavedConnection,
  connections: SavedConnection[] = []
): JumpHostGateway | null {
  const hops = getJumpHosts(connection.config);
  if (hops.length === 0) return null;

  const gateway = hops[hops.length - 1];
  const outerHops = hops.slice(0, -1);

  const refId = gateway.connectionId?.trim();
  if (refId) return referencedGateway(refId, outerHops, connections);

  const settings: Record<string, unknown> = {
    host: gateway.host,
    port: gateway.port,
    username: gateway.username,
    authMethod: gateway.authMethod,
  };
  if (gateway.password !== undefined) settings.password = gateway.password;
  if (gateway.keyPath !== undefined) settings.keyPath = gateway.keyPath;
  if (outerHops.length > 0) settings.proxyJump = outerHops;

  return {
    connection: {
      ...connection,
      id: `${connection.id}::jump-host`,
      name: `${gateway.host} (jump host)`,
      config: { type: "ssh", config: settings },
    },
  };
}

/** The gateway for an innermost hop that references saved connection `refId`. */
function referencedGateway(
  refId: string,
  outerHops: JumpHostConfig[],
  connections: SavedConnection[]
): JumpHostGateway {
  const matches = connections.filter((c) => c.id === refId);
  if (matches.length === 0) {
    return {
      error: `Jump host connection ${quoteName(refId)} not found. Pick an existing SSH connection for the hop or configure it inline.`,
    };
  }
  if (matches.length > 1) {
    return {
      error: `Jump host connection ${quoteName(refId)} is ambiguous: a connection with this id exists in ${matches
        .map(sourceLabel)
        .join(" and ")}. Rename or move one of them, or configure the hop inline.`,
    };
  }
  const target = matches[0];
  if (!isSshConnectionConfig(target.config)) {
    return { error: `Jump host connection ${quoteName(target.name)} is not an SSH connection.` };
  }

  const chain = [...outerHops, ...getJumpHosts(target.config)];
  const { proxyJump: _proxyJump, jumpHosts: _jumpHosts, ...rest } = target.config.config;
  const settings: Record<string, unknown> = { ...rest };
  if (chain.length > 0) settings.proxyJump = chain;

  return {
    connection: {
      ...target,
      name: `${target.name} (jump host)`,
      config: { type: "ssh", config: settings },
    },
  };
}

/**
 * Find connections that reference any of `targetIds` as a saved-connection jump
 * host (a `proxyJump` hop with `connectionId` in `targetIds`). Connections in the
 * target set are excluded — when deleting them together, their references to each
 * other are moot. Used to warn before deleting a connection used as a jump host
 * elsewhere (#941).
 */
export function findJumpHostDependents(
  connections: SavedConnection[],
  targetIds: string[]
): SavedConnection[] {
  const targets = new Set(targetIds);
  return connections.filter(
    (c) =>
      !targets.has(c.id) &&
      getJumpHosts(c.config).some((hop) => hop.connectionId && targets.has(hop.connectionId))
  );
}

/**
 * Find connections that use any of `targetIds` as their linked file-transfer
 * route (`fileTransferVia`, #4194) — e.g. a VNC connection that transfers files
 * through a saved SSH connection. Connections in the target set are excluded,
 * as in {@link findJumpHostDependents}. Deleting the route would silently turn
 * their file transfer into "no route", so the delete confirmation warns (#4380).
 */
export function findFileRouteDependents(
  connections: SavedConnection[],
  targetIds: string[]
): SavedConnection[] {
  const targets = new Set(targetIds);
  return connections.filter((c) => {
    if (targets.has(c.id)) return false;
    const via = readConfigString(c.config, "fileTransferVia");
    return via !== undefined && targets.has(via);
  });
}

/** A saved SSH connection offered as a jump-host hop in the editor dropdown. */
export interface SavedConnectionOption {
  /** The connection's id, stored as the hop's `connectionId`. */
  id: string;
  /** `Folder / Sub / Name` path, disambiguating equally-named connections. */
  label: string;
  /**
   * Set when more than one connection file (the main store and/or enabled
   * external files) holds this id. The backend refuses to resolve such a
   * reference (#3602), so the picker must not offer it as a choice.
   */
  ambiguous?: boolean;
}

/** The folder path `Work / Infra` of `folderId` among `folders`; `null` at the root. */
export function connectionFolderPath(
  folderId: string | null | undefined,
  folders: readonly ConnectionFolder[]
): string | null {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const parts: string[] = [];
  let id = folderId;
  // Walk parents to the root, guarding against malformed cycles.
  const seen = new Set<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    const folder = byId.get(id);
    if (!folder) break;
    parts.unshift(folder.name);
    id = folder.parentId;
  }
  return parts.length > 0 ? parts.join(" / ") : null;
}

/** Build the `Folder / Sub / Name` path label for a connection. */
export function connectionPathLabel(
  connection: SavedConnection,
  folders: ConnectionFolder[]
): string {
  const folder = connectionFolderPath(connection.folderId, folders);
  return folder ? `${folder} / ${connection.name}` : connection.name;
}

/**
 * SSH-type saved connections offered as jump-host hops, each labelled with its
 * folder path. `excludeId` drops the connection being edited so it cannot
 * reference itself.
 *
 * `connections` is the unified view — the main store plus every enabled
 * external connection file — which is exactly the set the backend resolves
 * references against (`JumpHostScope`, #3602). Connection ids are tree paths
 * and not scoped per file, so two files can hold the same id; the backend
 * refuses such a reference as ambiguous, and this collapses it into a single
 * option flagged `ambiguous` so the picker and the resolver agree. Connections
 * in disabled external files are not in the view and so are not offered.
 */
export function sshJumpHostOptions(
  connections: SavedConnection[],
  folders: ConnectionFolder[],
  excludeId?: string
): SavedConnectionOption[] {
  return savedConnectionOptions(connections, folders, "ssh", excludeId);
}

/**
 * Saved connections of type `typeId` offered by a saved-connection picker —
 * a jump-host hop, or a schema `savedConnection` field such as a VNC
 * connection's linked SSH file route (#4194) — labelled and ordered as
 * {@link sshJumpHostOptions} describes, ambiguous ids flagged.
 */
export function savedConnectionOptions(
  connections: SavedConnection[],
  folders: ConnectionFolder[],
  typeId: string,
  excludeId?: string
): SavedConnectionOption[] {
  const byId = new Map<string, SavedConnectionOption>();
  const ambiguous = ambiguousConnectionIds(connections);
  for (const c of connections) {
    if (c.config.type !== typeId || c.id === excludeId || byId.has(c.id)) continue;
    byId.set(c.id, { id: c.id, label: connectionPathLabel(c, folders) });
  }
  return [...byId.values()]
    .map((opt) => (ambiguous.has(opt.id) ? { ...opt, ambiguous: true } : opt))
    .sort((a, b) => compareNames(a.label, b.label));
}

/**
 * The ids held by more than one connection in `connections` (the unified view:
 * the main store plus every enabled external connection file). Ids are tree
 * paths and not scoped per file, so two files can both hold `Folder/Name`. The
 * backend refuses to resolve such an id — as a jump-host hop (#3602) or as the
 * SSH connection a tunnel is hosted on (#3619) — so every picker that offers
 * saved connections by id marks these as unavailable.
 */
export function ambiguousConnectionIds(connections: SavedConnection[]): Set<string> {
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const c of connections) {
    if (seen.has(c.id)) ambiguous.add(c.id);
    else seen.add(c.id);
  }
  return ambiguous;
}

/**
 * The SSH-schema field keys that make up an inline jump-host hop, in display
 * order. An inline hop *is* an SSH-style host, so it reuses the very fields the
 * SSH connection schema already declares — including the `authMethod` options
 * and the `keyPath`/`password` conditional visibility — rather than a bespoke,
 * drift-prone copy.
 */
const INLINE_HOP_FIELD_KEYS = [
  "host",
  "port",
  "username",
  "authMethod",
  "keyPath",
  "password",
] as const;

/**
 * Per-hop connect/handshake timeout (#951). This is jump-host-specific — the SSH
 * schema's own `connectTimeoutSecs` governs the *target*, not a hop — so it is
 * declared here as a schema field and rendered through the same schema-driven
 * `DynamicField` as every other hop field. Its `key` matches `JumpHostConfig`.
 * A hop falls back to the same default as the target, so its placeholder is the
 * SSH schema's own `connectTimeoutSecs` placeholder ("Default (45 s)"), built by
 * the one core placeholder rule (#9103) rather than retyped here.
 */
const JUMP_HOST_CONNECT_TIMEOUT_FIELD: SettingsField = {
  key: "connectTimeoutSecs",
  label: "Connect timeout (s)",
  fieldType: { type: "number", min: 1, max: 300 },
  required: false,
};

/**
 * Build the ordered field list for an inline jump-host hop from the SSH
 * connection schema, so the hop editor renders the exact same host / port /
 * username / auth-method / key / password fields (labels, options, and
 * conditional visibility) as the primary SSH connection form — driven from one
 * schema, never hand-rolled. The per-hop connect-timeout field is appended.
 *
 * When no SSH schema is available yet (the connection-type registry is still
 * loading) only the connect-timeout field is returned; the schema-sourced
 * fields appear as soon as the registry resolves.
 */
export function jumpHostInlineFields(sshSchema: SettingsSchema | undefined): SettingsField[] {
  const byKey = new Map<string, SettingsField>();
  for (const group of sshSchema?.groups ?? []) {
    for (const field of group.fields) byKey.set(field.key, field);
  }
  const sourced = INLINE_HOP_FIELD_KEYS.map((key) => byKey.get(key)).filter(
    (field): field is SettingsField => field !== undefined
  );
  const timeoutPlaceholder = byKey.get(JUMP_HOST_CONNECT_TIMEOUT_FIELD.key)?.placeholder;
  return [
    ...sourced,
    timeoutPlaceholder === undefined
      ? JUMP_HOST_CONNECT_TIMEOUT_FIELD
      : { ...JUMP_HOST_CONNECT_TIMEOUT_FIELD, placeholder: timeoutPlaceholder },
  ];
}
