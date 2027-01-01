import type { SavedConnection, SshConfigImportConnection } from "@/types/connection";
import type { ConnectionEditorPrefill, ConnectionEditorPrefillSource } from "@/types/terminal";
import { routeHops } from "@/utils/sshRoute";
import { quoteName } from "@/utils/joinWords";

/*
 * A new remote agent started from a host the user already reaches over SSH
 * (#9470): a saved SSH connection ("Use as remote agent…") or one
 * `~/.ssh/config` entry ("Fill from ~/.ssh/config…" in the agent's editor).
 * The agent gets a copy of the target and sign-in, never a link: its settings
 * stay its own. Secrets are never copied: a password stays with its
 * connection, a shared credential is copied by its reference only.
 */

/** The `authMethod` values a remote agent's transport accepts (the SSH methods). */
const AGENT_AUTH_METHODS = new Set(["password", "key", "agent", "keyboard-interactive"]);

/** Whether a saved connection can start a remote agent: an SSH connection. */
export function canUseAsRemoteAgent(connection: SavedConnection): boolean {
  return connection.config.type === "ssh";
}

/** How the settings reach their host other than directly, or `null`. */
function routeOf(settings: Record<string, unknown>): ConnectionEditorPrefillSource["route"] {
  if (routeHops(settings).length > 0) return "jump host";
  const proxyType = settings.proxyType;
  if (typeof proxyType === "string" && proxyType !== "none" && settings.proxyHost) {
    return "proxy";
  }
  return null;
}

/**
 * The New remote agent editor's prefill for a saved SSH connection (#9470):
 * host, port, user, auth method, key path and the shared credential's
 * reference. The password, a saved secret and the route (jump hosts, proxy)
 * are left out: an agent has no route, so the source names it instead.
 */
export function remoteAgentPrefillFromSsh(connection: SavedConnection): ConnectionEditorPrefill {
  const settings = connection.config.config;
  const config: Record<string, unknown> = {};
  if (typeof settings.host === "string") config.host = settings.host;
  if (typeof settings.port === "number") config.port = settings.port;
  if (typeof settings.username === "string") config.username = settings.username;
  const authMethod = settings.authMethod;
  if (typeof authMethod === "string" && AGENT_AUTH_METHODS.has(authMethod)) {
    config.authMethod = authMethod;
  }
  if (authMethod === "key" && typeof settings.keyPath === "string" && settings.keyPath) {
    config.keyPath = settings.keyPath;
  }
  if (typeof settings.credentialRef === "string" && settings.credentialRef) {
    config.credentialRef = settings.credentialRef;
  }
  return {
    type: "remote",
    config,
    from: { label: `From SSH connection ${quoteName(connection.name)}`, route: routeOf(settings) },
  };
}

/**
 * The remote agent editor's settings after filling them from one
 * `~/.ssh/config` host (#9470): the target host, user, port and auth
 * (`IdentityFile` → key, else agent). A jump-host chain or proxy is not
 * copied: the source line says the agent connects directly. Other settings
 * are kept; a key set before is replaced, never mixed with the host's.
 */
export function applyImportedSshHostToAgent(
  prev: Record<string, unknown>,
  conn: SshConfigImportConnection
): Record<string, unknown> {
  const { keyPath: _prevKey, ...rest } = prev;
  const next: Record<string, unknown> = {
    ...rest,
    host: conn.host,
    port: conn.port,
    username: conn.username,
    authMethod: conn.authMethod,
  };
  if (conn.authMethod === "key" && conn.keyPath) next.keyPath = conn.keyPath;
  return next;
}

/** Where a remote agent filled from a `~/.ssh/config` host came from (#9470). */
export function sshConfigHostSource(
  conn: SshConfigImportConnection
): ConnectionEditorPrefillSource {
  return {
    label: `From ~/.ssh/config host ${quoteName(conn.name)}`,
    route: conn.proxyJump.length > 0 ? "jump host" : conn.proxy ? "proxy" : null,
  };
}

/** The editor's warning that a source's route is not copied, or `null`. */
export function agentRouteWarning(source: ConnectionEditorPrefillSource): string | null {
  if (!source.route) return null;
  return `It goes through a ${source.route}. A remote agent has no ${source.route}: this one connects to its host directly.`;
}
