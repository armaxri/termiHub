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
