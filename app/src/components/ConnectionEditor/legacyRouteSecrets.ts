/**
 * The stored secrets of an old SSH tunnel, shown on the jump-host hop and
 * Proxy rows it was migrated into (#9101).
 *
 * The old tunnel's `sshPassword` and `sshProxyPassword` stay stored under
 * their own names; the backend uses them for the migrated hop and proxy (see
 * `legacyRouteSecretAliases` in `@/utils/sshRoute`). So the editor shows them
 * as saved there, and a Clear there removes the old secret.
 */
import type { StoredSecretsControl } from "@/components/DynamicForm/storedSecrets";

/**
 * `target` with `alias` shown as stored while `source` stores `sourceName`;
 * clearing (or undoing) `alias` clears (or undoes) `sourceName` in `source`.
 * `target` comes back unchanged without an alias or a stored source secret.
 */
export function withStoredSecretAlias(
  target: StoredSecretsControl | undefined,
  source: StoredSecretsControl | undefined,
  alias: string | null,
  sourceName: string
): StoredSecretsControl | undefined {
  if (!alias || !source || !source.stored.includes(sourceName)) return target;
  if (target?.stored.includes(alias)) return target;
  const base: StoredSecretsControl = target ?? {
    stored: [],
    cleared: [],
    onClear: () => {},
    onUndo: () => {},
  };
  const aliasCleared = source.cleared.includes(sourceName);
  return {
    stored: [...base.stored, alias],
    cleared: aliasCleared ? [...base.cleared, alias] : base.cleared,
    onClear: (name) => (name === alias ? source.onClear(sourceName) : base.onClear(name)),
    onUndo: (name) => (name === alias ? source.onUndo(sourceName) : base.onUndo(name)),
  };
}
