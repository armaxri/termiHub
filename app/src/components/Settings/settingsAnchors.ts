/**
 * Sections other views deep-link into with
 * `openSettingsTab({ category, section })` (#6476). The section's element
 * carries the value as `data-settings-anchor`; the Settings panel scrolls it
 * into view.
 */

/**
 * Settings ▸ General ▸ Default shell (#6757): a local shell whose default
 * shell cannot start links here. A field anchor: its control takes focus.
 */
export const DEFAULT_SHELL_ANCHOR = "default-shell";

/**
 * Settings ▸ Accessibility ▸ Interface size (#8720). A field anchor: its
 * control takes focus. Appearance links here, where people look first.
 */
export const INTERFACE_ZOOM_ANCHOR = "interface-zoom";

/** Settings ▸ Plugins ▸ Add a plugin: browse the index, or install from a file or URL. */
export const PLUGIN_BROWSE_ANCHOR = "plugin-browse";

/**
 * Settings ▸ Import & migration ▸ From another tool: MobaXterm, `~/.ssh/config`
 * and CSV inventories (#6581). The Connections sidebar's import link lands here.
 */
export const IMPORT_FROM_TOOL_ANCHOR = "import-from-tool";

/**
 * Settings ▸ Import & migration ▸ Between termiHub installs: connection and
 * automation JSON files and Backup & restore (#6581).
 */
export const IMPORT_BETWEEN_INSTALLS_ANCHOR = "import-between-installs";

/**
 * Settings ▸ Import & migration ▸ Import / export automations (#6581). The
 * Automations sidebar's "Import or export…" entry lands here.
 */
export const IMPORT_AUTOMATIONS_ANCHOR = "import-automations";

/**
 * Settings ▸ Import & migration ▸ Import / export workspaces (#8178). The
 * Workspaces sidebar's "Import or export…" entry lands here.
 */
export const IMPORT_WORKSPACES_ANCHOR = "import-workspaces";

/**
 * Settings ▸ Plugins ▸ Native plugins ▸ "Enable native plugins" (#6922). A
 * field anchor: the switch takes focus. A native plugin that waits for it
 * links here from its detail tab.
 */
export const NATIVE_PLUGIN_GATE_ANCHOR = "plugin-native-gate";

/**
 * Settings ▸ Plugins ▸ Frontend plugins ▸ "Enable frontend (JavaScript)
 * plugins" (#6922). A field anchor: the switch takes focus. A JavaScript
 * plugin that waits for it links here from its detail tab.
 */
export const FRONTEND_PLUGIN_GATE_ANCHOR = "plugin-frontend-gate";

/**
 * One native plugin's trust row in Settings ▸ Plugins ▸ Native plugins
 * (#6922). A native plugin that is not trusted yet links here from its
 * detail tab.
 */
export function nativePluginTrustAnchor(pluginId: string): string {
  return `native-plugin-trust-${pluginId}`;
}
