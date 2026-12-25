/**
 * Sections other views deep-link into with
 * `openSettingsTab({ category, section })` (#6476). The section's element
 * carries the value as `data-settings-anchor`; the Settings panel scrolls it
 * into view.
 */

import { clock, type TimerHandle } from "@/utils/clock";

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

/**
 * Field anchors that other views named before every setting had one (#8736),
 * by setting id. Each still means the same field; {@link settingAnchor} hands
 * them out so a link and a command-palette hit land on the same element.
 */
const NAMED_SETTING_ANCHORS: Readonly<Record<string, string>> = {
  defaultShell: DEFAULT_SHELL_ANCHOR,
  interfaceZoom: INTERFACE_ZOOM_ANCHOR,
  pluginBrowse: PLUGIN_BROWSE_ANCHOR,
  nativePluginsEnabled: NATIVE_PLUGIN_GATE_ANCHOR,
  frontendPluginsEnabled: FRONTEND_PLUGIN_GATE_ANCHOR,
  importExportAutomations: IMPORT_AUTOMATIONS_ANCHOR,
  importExportWorkspaces: IMPORT_WORKSPACES_ANCHOR,
};

/**
 * The `data-settings-anchor` of one Settings search entry (a
 * `SETTINGS_REGISTRY` id), so the command palette lands on the setting itself
 * rather than at the top of its page (#8736). Every registry entry's field
 * carries it; `settingsAnchorCoverage.test.tsx` checks each one is on its page.
 */
export function settingAnchor(settingId: string): string {
  return NAMED_SETTING_ANCHORS[settingId] ?? `setting-${settingId}`;
}

/**
 * The attributes that make an element a field anchor: the panel scrolls it
 * into view, focuses its first control and highlights it briefly. The one way
 * to mark a field anchor, used by `SettingsField`'s `anchor` and by the rows
 * and lists that are not a `SettingsField` (#8736).
 */
export function settingAnchorProps(anchor: string): {
  "data-settings-anchor": string;
  "data-settings-anchor-focus": "control";
} {
  return { "data-settings-anchor": anchor, "data-settings-anchor-focus": "control" };
}

/** What a field anchor focuses when the panel jumps to it: its first control. */
export const ANCHOR_CONTROLS = "button, input, select, textarea, [role=combobox]";

/** How long a deep-linked anchor stays highlighted after the jump (#8736). */
export const SETTINGS_ANCHOR_FLASH_MS = 1600;

/** The attribute that marks an anchor as just jumped to; styled in SettingsPanel.css. */
export const SETTINGS_ANCHOR_FLASH_ATTR = "data-settings-anchor-flash";

const flashTimers = new WeakMap<HTMLElement, TimerHandle>();

/**
 * Highlight a deep-linked anchor briefly, so the eye finds the setting the
 * panel scrolled to (#8736). Every anchored jump uses it: a command-palette
 * hit, Appearance's "Open accessibility" link, the import links.
 */
export function flashSettingsAnchor(el: HTMLElement): void {
  const previous = flashTimers.get(el);
  clock.clearTimeout(previous);
  el.setAttribute(SETTINGS_ANCHOR_FLASH_ATTR, "");
  flashTimers.set(
    el,
    clock.setTimeout(() => {
      el.removeAttribute(SETTINGS_ANCHOR_FLASH_ATTR);
      flashTimers.delete(el);
    }, SETTINGS_ANCHOR_FLASH_MS)
  );
}
