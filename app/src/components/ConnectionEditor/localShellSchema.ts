import type { SettingsSchema } from "@/types/schema";
import { effectiveDefaultShell, labelShellOptions } from "@/utils/shellLabels";

/**
 * The local shell schema with display names on its Shell select (#6996).
 *
 * The backend labels each option with its raw kind (`gitbash`, `pwsh
 * (default)`); this relabels them through the shared shell names so the
 * connection editor reads like Settings and the Session Picker. The default
 * marked is `configuredDefault` (Settings ▸ Default shell) when this host
 * offers it, else the schema's own default (the platform default). Values,
 * the muted binary paths and the "Custom..." entry are unchanged.
 */
export function labelLocalShellSchema(
  schema: SettingsSchema,
  configuredDefault: string | undefined
): SettingsSchema {
  return {
    ...schema,
    groups: schema.groups.map((group) => ({
      ...group,
      fields: group.fields.map((field) => {
        if (field.key !== "shell" || field.fieldType.type !== "select") return field;
        const options = field.fieldType.options;
        const schemaDefault = typeof field.default === "string" ? field.default : undefined;
        const shells = options.map((o) => o.value).filter((v) => v !== "custom");
        const defaultShell = effectiveDefaultShell(configuredDefault, schemaDefault, shells);
        return {
          ...field,
          fieldType: { ...field.fieldType, options: labelShellOptions(options, defaultShell) },
        };
      }),
    })),
  };
}
