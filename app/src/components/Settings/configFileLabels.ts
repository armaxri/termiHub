/**
 * What each config file in termiHub's data folder holds, in the user's words
 * (#8405): Stored data and Portable mode lead each file with this name and show
 * the filename muted beside it, so nobody has to translate `embedded_servers.json`.
 */
const CONFIG_FILE_LABELS: Record<string, string> = {
  "connections.json": "Connections",
  "settings.json": "Settings",
  "tunnels.json": "Tunnels",
  "embedded_servers.json": "File servers",
  "credentials.enc": "Saved passwords (encrypted)",
  "workspaces.json": "Workspaces",
};

/** The plain name of a config file, or the filename itself for an unknown one. */
export function configFileLabel(fileName: string): string {
  return CONFIG_FILE_LABELS[fileName] ?? fileName;
}
