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
import { connectionConfigFields } from "@/utils/connectionConfigFields";
import { readStoredSecret } from "@/utils/storedConnectSecret";

/**
 * `config` with the stored secret of `saved` resolved into it, when there is
 * one. Which secret is read follows the shared rule (`storedConnectSecret`,
 * #10060), so an FTP, RDP or VNC connection with "Save credentials" on comes
 * back without asking, like a sidebar connect.
 */
export async function withStoredSecret(
  config: ConnectionConfig,
  saved: SavedConnection | undefined
): Promise<ConnectionConfig> {
  if (!saved) return config;
  const secret = await readStoredSecret(
    saved.id,
    connectionConfigFields(saved.config),
    saved.sourceFile
  );
  if (!secret) return config;
  return { ...config, config: { ...config.config, password: secret } };
}
