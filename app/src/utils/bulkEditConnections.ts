/**
 * Bulk edit of several saved connections (#7231): "Edit N connections…" changes
 * only the fields they share — the username, the jump host and the icon color.
 *
 * Which connections take which field:
 *
 * - **Icon color** is on every saved connection, so it applies to all of them.
 * - **Username** and **jump host** exist only on SSH connections
 *   ({@link BULK_SSH_TYPES}). Every other type (local shell, serial, telnet,
 *   Docker, a plugin's type, …) keeps its settings: when the user changes
 *   either field, those connections are skipped for it and named in the result,
 *   so nothing is changed behind the user's back.
 *
 * A field whose values differ across the selection is "mixed": the dialog shows
 * "(mixed)" and leaves it alone unless the user changes it. Only the fields the
 * user changed are written ({@link BulkEditChanges} holds just those).
 */
import type { JumpHostConfig, SavedConnection } from "@/types/connection";
import { getJumpHosts } from "@/utils/jumpHost";
import { readConfigString } from "@/utils/connectionConfigFields";

/** The connection types that have a username and a jump host. */
export const BULK_SSH_TYPES: ReadonlySet<string> = new Set(["ssh"]);

/** Whether `connection` has a username and a jump host the bulk edit can set. */
export function hasBulkSshFields(connection: SavedConnection): boolean {
  return BULK_SSH_TYPES.has(connection.config.type);
}

/**
 * A connection's jump host as one comparable value: `""` for a direct
 * connection, the saved connection's id for a single hop that references one,
 * and `custom:<chain>` for an inline hop or a chain of several, which the bulk
 * dialog cannot pick but can keep.
 */
export function jumpHostValue(connection: SavedConnection): string {
  const hops = getJumpHosts(connection.config);
  if (hops.length === 0) return "";
  if (hops.length === 1 && hops[0].connectionId) return hops[0].connectionId;
  return `custom:${JSON.stringify(hops)}`;
}

/** Whether a {@link jumpHostValue} is an inline hop or a chain. */
export function isCustomJumpHost(value: string): boolean {
  return value.startsWith("custom:");
}

/** One field across the selection: its value when all agree, or mixed. */
export type SharedValue = { mixed: true } | { mixed: false; value: string };

/** What the dialog shows for each field before the user changes anything. */
export interface BulkEditState {
  /** The SSH connections' username; `null` when none of them is SSH. */
  username: SharedValue | null;
  /** The SSH connections' {@link jumpHostValue}; `null` when none is SSH. */
  jumpHost: SharedValue | null;
  /** Every connection's icon color; `""` is the default color. */
  iconColor: SharedValue;
}

function shared(values: readonly string[]): SharedValue {
  const first = values[0] ?? "";
  return values.every((v) => v === first) ? { mixed: false, value: first } : { mixed: true };
}

/** The current value of each field across `connections`. */
export function bulkEditState(connections: readonly SavedConnection[]): BulkEditState {
  const ssh = connections.filter(hasBulkSshFields);
  return {
    username:
      ssh.length > 0 ? shared(ssh.map((c) => readConfigString(c.config, "username") ?? "")) : null,
    jumpHost: ssh.length > 0 ? shared(ssh.map(jumpHostValue)) : null,
    iconColor: shared(connections.map((c) => c.iconColor ?? "")),
  };
}

/**
 * The fields the user changed; a field left out stays as each connection has
 * it. `jumpHost` is a saved SSH connection's id, or `""` for a direct
 * connection. `iconColor` is a palette name or `#rrggbb`, or `""` for the
 * default color.
 */
export interface BulkEditChanges {
  username?: string;
  jumpHost?: string;
  iconColor?: string;
}

/** Whether `changes` changes anything at all. */
export function hasBulkChanges(changes: BulkEditChanges): boolean {
  return (
    changes.username !== undefined ||
    changes.jumpHost !== undefined ||
    changes.iconColor !== undefined
  );
}

/** A connection a changed field could not be applied to, and why. */
export interface BulkEditSkip {
  connection: SavedConnection;
  reason: "no-ssh-fields" | "own-jump-host";
}

/** One connection's edit: as it was, and as it is saved. */
export interface BulkEditUpdate {
  before: SavedConnection;
  after: SavedConnection;
}

/** What a bulk edit writes, and what it skips. */
export interface BulkEditPlan {
  /** Connections that change; those already holding the new values are left out. */
  updates: BulkEditUpdate[];
  /** Connections a changed field did not apply to (each listed once). */
  skipped: BulkEditSkip[];
}

/** A single hop that references the saved SSH connection `connectionId`. */
function savedHop(connectionId: string): JumpHostConfig {
  return { connectionId, host: "", port: 22, username: "", authMethod: "key" };
}

/** `connection`'s settings with `proxyJump` set to `hops` (none: removed). */
function withJumpHosts(
  settings: Record<string, unknown>,
  hops: JumpHostConfig[]
): Record<string, unknown> {
  // The legacy `jumpHosts` alias would shadow nothing once `proxyJump` is
  // written, but drop it so the connection holds one chain.
  const { proxyJump: _proxyJump, jumpHosts: _jumpHosts, ...rest } = settings;
  return hops.length > 0 ? { ...rest, proxyJump: hops } : rest;
}

/** `connection` with icon color `color` (`""` removes it). */
function withIconColor(connection: SavedConnection, color: string): SavedConnection {
  const { iconColor: _old, ...rest } = connection;
  return color === "" ? rest : { ...rest, iconColor: color };
}

/**
 * Apply `changes` to each of `connections`: only the changed fields, and the
 * username and jump host only where the type has them. A connection is never
 * made its own jump host.
 */
export function planBulkEdit(
  connections: readonly SavedConnection[],
  changes: BulkEditChanges
): BulkEditPlan {
  const updates: BulkEditUpdate[] = [];
  const skipped: BulkEditSkip[] = [];
  const sshChange = changes.username !== undefined || changes.jumpHost !== undefined;
  for (const before of connections) {
    let after = before;
    if (changes.iconColor !== undefined && (before.iconColor ?? "") !== changes.iconColor) {
      after = withIconColor(after, changes.iconColor);
    }
    if (sshChange && !hasBulkSshFields(before)) {
      skipped.push({ connection: before, reason: "no-ssh-fields" });
    } else if (sshChange) {
      let settings = after.config.config;
      if (
        changes.username !== undefined &&
        readConfigString(before.config, "username") !== changes.username
      ) {
        settings = { ...settings, username: changes.username };
      }
      if (changes.jumpHost !== undefined && jumpHostValue(before) !== changes.jumpHost) {
        if (changes.jumpHost === before.id) {
          skipped.push({ connection: before, reason: "own-jump-host" });
        } else {
          settings = withJumpHosts(settings, changes.jumpHost ? [savedHop(changes.jumpHost)] : []);
        }
      }
      if (settings !== after.config.config) {
        after = { ...after, config: { ...after.config, config: settings } };
      }
    }
    if (after !== before) updates.push({ before, after });
  }
  return { updates, skipped };
}

/**
 * Undo one connection's bulk edit: put back the old value of each field
 * `changes` touched, on the connection as it is now, so an edit made since in
 * another field survives the undo.
 */
export function revertBulkEdit(
  current: SavedConnection,
  before: SavedConnection,
  changes: BulkEditChanges
): SavedConnection {
  let reverted = current;
  if (changes.iconColor !== undefined) reverted = withIconColor(reverted, before.iconColor ?? "");
  if (!hasBulkSshFields(current)) return reverted;
  let settings = reverted.config.config;
  if (changes.username !== undefined) {
    const { username: _username, ...rest } = settings;
    const old = before.config.config.username;
    settings = old === undefined ? rest : { ...rest, username: old };
  }
  if (changes.jumpHost !== undefined) {
    settings = withJumpHosts(settings, getJumpHosts(before.config));
  }
  if (settings === reverted.config.config) return reverted;
  return { ...reverted, config: { ...reverted.config, config: settings } };
}

/** The names of the skipped connections, per reason, for the result. */
export function skippedSummary(skipped: readonly BulkEditSkip[]): string {
  const names = (reason: BulkEditSkip["reason"]) =>
    skipped.filter((s) => s.reason === reason).map((s) => `“${s.connection.name}”`);
  const parts: string[] = [];
  const noSsh = names("no-ssh-fields");
  if (noSsh.length > 0) {
    parts.push(
      `${noSsh.join(", ")} ${noSsh.length === 1 ? "has" : "have"} no username or jump host`
    );
  }
  const own = names("own-jump-host");
  if (own.length > 0) {
    parts.push(`${own.join(", ")} can't be ${own.length === 1 ? "its" : "their"} own jump host`);
  }
  return parts.length > 0 ? `Skipped: ${parts.join("; ")}.` : "";
}
