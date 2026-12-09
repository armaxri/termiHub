/**
 * The connect config of a restored tab that waited to be shown (#7057).
 *
 * A restored remote-desktop or file-browser tab saves no secret, so when it
 * first shows, the stored password (or key passphrase) of its saved connection
 * is resolved into its in-memory config — the same resolution a workspace
 * launch does for its tabs. Without a saved connection, a saved secret or a
 * readable store, the config is returned unchanged and the tab asks.
 */

import type { ConnectionConfig } from "@/types/terminal";
import type { SavedConnection } from "@/types/connection";
import { readConfigBoolean, readConfigString } from "@/utils/connectionConfigFields";
import { resolveConnectionCredential } from "@/utils/resolveConnectionCredential";

/** `config` with the stored secret of `saved` resolved into it, when there is one. */
export async function withStoredSecret(
  config: ConnectionConfig,
  saved: SavedConnection | undefined
): Promise<ConnectionConfig> {
  if (!saved) return config;
  const authMethod = readConfigString(saved.config, "authMethod");
  if (!authMethod) return config;
  const resolution = await resolveConnectionCredential(
    saved.id,
    authMethod,
    readConfigBoolean(saved.config, "savePassword"),
    readConfigString(saved.config, "credentialRef"),
    saved.sourceFile
  );
  if (!resolution.usedStoredCredential || !resolution.password) return config;
  return { ...config, config: { ...config.config, password: resolution.password } };
}
