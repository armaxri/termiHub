import type { ConnectionTypeInfo } from "@/services/api";
import { buildDefaults } from "@/utils/schemaDefaults";
import { CUSTOM_SHELL, customDefaultShellPath } from "@/utils/defaultShellConfig";

/**
 * Build default settings for a new connection of a type, applying the app-level
 * defaults from Settings (default user, SSH key, shell hook, X11 forwarding, and
 * the default shell for a local shell connection).
 *
 * Pass `defaultShell` only for this host's own types: an agent definition lists
 * a remote machine's shells, which this host's Settings do not describe.
 */
export function buildTypeDefaults(
  typeInfo: ConnectionTypeInfo | undefined,
  appSettings: {
    defaultUser?: string;
    defaultSshKeyPath?: string;
    defaultShellIntegration?: boolean;
    defaultX11Forwarding?: boolean;
    defaultShell?: string;
    defaultCustomShellPath?: string;
  }
): Record<string, unknown> {
  if (!typeInfo) return {};
  const defaults = buildDefaults(typeInfo.schema);

  // Apply app-level SSH defaults for types that have these fields
  if (appSettings.defaultUser && defaults.username === undefined) {
    // Check if schema has a username field
    for (const group of typeInfo.schema.groups) {
      if (group.fields.some((f) => f.key === "username")) {
        defaults.username = appSettings.defaultUser;
        break;
      }
    }
  }
  if (appSettings.defaultSshKeyPath) {
    for (const group of typeInfo.schema.groups) {
      if (group.fields.some((f) => f.key === "keyPath")) {
        defaults.keyPath = appSettings.defaultSshKeyPath;
        if (defaults.authMethod === "password") {
          defaults.authMethod = "key";
        }
        break;
      }
    }
  }
  for (const group of typeInfo.schema.groups) {
    if (group.fields.some((f) => f.key === "shellIntegration")) {
      // The hook is typed into the shell, so it is opt-in: only an explicit
      // "on" in Settings pre-enables it for a new connection (#5042).
      defaults.shellIntegration = appSettings.defaultShellIntegration ?? false;
      break;
    }
  }
  for (const group of typeInfo.schema.groups) {
    if (group.fields.some((f) => f.key === "enableX11Forwarding")) {
      // Opt-in, like OpenSSH's `ForwardX11 no` (#5555).
      defaults.enableX11Forwarding = appSettings.defaultX11Forwarding ?? false;
      break;
    }
  }
  if (typeInfo.typeId === "local" && appSettings.defaultShell) {
    // Preselect Settings ▸ Default shell when this host offers it, like the
    // Session Picker does (#6996); otherwise keep the schema's platform default.
    for (const group of typeInfo.schema.groups) {
      const field = group.fields.find((f) => f.key === "shell");
      if (field?.fieldType.type !== "select") continue;
      if (appSettings.defaultShell === CUSTOM_SHELL) {
        // "Other shell…" (#7896) carries over as the editor's own Custom...
        // entry with its path; without a path it would open nothing.
        const path = customDefaultShellPath(appSettings);
        if (path && field.fieldType.options.some((o) => o.value === CUSTOM_SHELL)) {
          defaults.shell = CUSTOM_SHELL;
          defaults.customShellPath = path;
        }
      } else if (field.fieldType.options.some((o) => o.value === appSettings.defaultShell)) {
        defaults.shell = appSettings.defaultShell;
      }
      break;
    }
  }
  return defaults;
}
