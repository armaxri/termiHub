import type { SettingsField, SettingsSchema } from "@/types/schema";
import { CUSTOM_SHELL } from "@/utils/defaultShellConfig";
import { effectiveDefaultShell, labelShellOptions } from "@/utils/shellLabels";

/** The local shell schema's Shell field. */
export const LOCAL_SHELL_KEY = "shell";

/**
 * The local shell schema's path field for "Custom...". The editor does not
 * show it (#9582): a path typed into the Shell picker is saved here, with
 * `shell: "custom"`, so saved connections keep their shape.
 */
export const CUSTOM_SHELL_PATH_KEY = "customShellPath";

/**
 * Shell values that name a shell kind rather than a program path: the kinds
 * the backend resolves itself (`crates/core/src/session/shell.rs`,
 * `shell_to_command`). A typed one is saved as the kind, not as a custom path.
 */
const SHELL_KINDS: ReadonlySet<string> = new Set([
  "zsh",
  "bash",
  "sh",
  "cmd",
  "powershell",
  "pwsh",
  "gitbash",
  "fish",
  "nushell",
]);

/** Whether `value` names a shell kind (`zsh`, `gitbash`, `wsl:Ubuntu`), not a path. */
export function isShellKind(value: string): boolean {
  return SHELL_KINDS.has(value) || value.startsWith("wsl:");
}

/** The detected shells the schema's Shell field offers, without "Custom...". */
export function detectedShellValues(schema: SettingsSchema | undefined): string[] {
  const field = shellField(schema);
  if (!field) return [];
  const ft = field.fieldType;
  const options = ft.type === "select" || ft.type === "combobox" ? ft.options : [];
  return options.map((o) => o.value).filter((v) => v !== CUSTOM_SHELL);
}

function shellField(schema: SettingsSchema | undefined): SettingsField | undefined {
  return schema?.groups.flatMap((g) => g.fields).find((f) => f.key === LOCAL_SHELL_KEY);
}

/**
 * The default shell to mark in the picker (#6996): `configuredDefault`
 * (Settings ▸ Default shell) when this host offers it, else the schema's own
 * default (the platform default), else the first detected shell.
 */
export function localShellDefault(
  schema: SettingsSchema | undefined,
  configuredDefault: string | undefined
): string | undefined {
  const field = shellField(schema);
  const schemaDefault = typeof field?.default === "string" ? field.default : undefined;
  return effectiveDefaultShell(configuredDefault, schemaDefault, detectedShellValues(schema));
}

/**
 * The local shell schema as the connection editor shows it (#6996, #9582).
 *
 * Shell becomes the detected-target picker: a `combobox` of the detected
 * shells with the shared display names (`gitbash` → "Git Bash"), their binary
 * muted under them, and any other shell typed as a path. The "Custom..."
 * entry and the separate Shell executable path field go away; the picker's
 * "default" chip marks the default instead of a "(default)" label.
 */
export function labelLocalShellSchema(schema: SettingsSchema): SettingsSchema {
  return {
    ...schema,
    groups: schema.groups.map((group) => ({
      ...group,
      fields: group.fields
        .filter((field) => field.key !== CUSTOM_SHELL_PATH_KEY)
        .map((field) => {
          if (field.key !== LOCAL_SHELL_KEY) return field;
          const ft = field.fieldType;
          if (ft.type !== "select" && ft.type !== "combobox") return field;
          const shells = ft.options.filter((o) => o.value !== CUSTOM_SHELL);
          return {
            ...field,
            fieldType: { type: "combobox", options: labelShellOptions(shells, undefined) },
          };
        }),
    })),
  };
}

/**
 * A local connection's saved settings as the editor's Shell picker holds them
 * (#9582): Custom... shows its path in the picker; every other shell its value.
 */
export function localShellFormValues(settings: Record<string, unknown>): Record<string, unknown> {
  const { [CUSTOM_SHELL_PATH_KEY]: path, ...rest } = settings;
  if (settings[LOCAL_SHELL_KEY] !== CUSTOM_SHELL) return rest;
  return { ...rest, [LOCAL_SHELL_KEY]: typeof path === "string" ? path : "" };
}

/**
 * The picker's values back in the saved shape (#9582): a detected shell or a
 * shell kind is saved as it is; any other typed text is a custom shell, saved
 * as `shell: "custom"` with the text as its `customShellPath`. A path saved
 * earlier is kept beside another shell, as it always was.
 */
export function localShellSavedValues(
  values: Record<string, unknown>,
  previous: Record<string, unknown>,
  detected: readonly string[]
): Record<string, unknown> {
  const picked = values[LOCAL_SHELL_KEY];
  const text = typeof picked === "string" ? picked : "";
  const { [CUSTOM_SHELL_PATH_KEY]: _ignored, ...rest } = values;
  if (text.trim() !== "" && !detected.includes(text) && !isShellKind(text)) {
    return { ...rest, [LOCAL_SHELL_KEY]: CUSTOM_SHELL, [CUSTOM_SHELL_PATH_KEY]: text };
  }
  const kept = previous[CUSTOM_SHELL_PATH_KEY];
  return kept === undefined ? rest : { ...rest, [CUSTOM_SHELL_PATH_KEY]: kept };
}

/** The text the Shell picker shows for `settings`: Custom...'s path, else the shell. */
export function localShellTypedValue(settings: Record<string, unknown>): string {
  const shown = localShellFormValues(settings)[LOCAL_SHELL_KEY];
  return typeof shown === "string" ? shown : "";
}
