import type { ConnectionConfig, ConnectionEditorPrefill } from "@/types/terminal";

/** Secret fields a session's config may carry that are never kept with it. */
const SESSION_SECRET_KEYS = ["password", "passphrase", "keyPassphrase"];

/**
 * A copy of a session's config without its secrets: what the session history
 * stores (#1883), and what a new connection starts from (#10235).
 */
export function withoutSessionSecrets(config: ConnectionConfig): ConnectionConfig {
  const inner = { ...(config.config as Record<string, unknown>) };
  for (const key of SESSION_SECRET_KEYS) {
    delete inner[key];
  }
  return { type: config.type, config: inner };
}

/**
 * The connection editor's prefill for a session that was never saved
 * (#10235): a Quick connect or a Recent entry opens the real editor with its
 * type, host, port, user, auth method and key path, the way a search that
 * reads as a host does (#6685). No secret comes along, and no claim to a
 * saved one: the new connection asks for its password the way any other
 * does. `promotes` names the Recent entry (its dedup key) that the saved
 * connection is marked as promoting.
 */
export function editorPrefillFromSession(
  config: ConnectionConfig,
  promotes?: string
): ConnectionEditorPrefill {
  const { type, config: inner } = withoutSessionSecrets(config);
  const settings = { ...(inner as Record<string, unknown>) };
  delete settings.savePassword;
  return { type, config: settings, ...(promotes ? { promotes } : {}) };
}
