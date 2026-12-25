import { z } from "zod";
import type { SettingsField, SettingsSchema } from "@/types/schema";
import { t } from "@/i18n/catalog";
import { isStaleSelectValue, staleSelectMessage } from "@/utils/staleSelectValue";
import { envVarRowError } from "@/utils/envVars";

/** The field-level line under an environment variable list with a bad row (#6995). */
export const ENV_ROWS_INVALID = "Fix the variable names marked above.";

/**
 * Convert a SettingsSchema into a zod object schema for client-side validation.
 *
 * Maps each field type to its corresponding zod validator with appropriate
 * bounds. Backend validation in Agent.connect remains authoritative; this
 * schema is for UX feedback only.
 *
 * Optional fields use `.nullish()` (accepts `undefined` **and** `null`) rather
 * than `.optional()` (which accepts only `undefined`): when the connection type
 * changes, {@link import("./ConnectionSettingsForm")} clears every field to
 * `null` — not `undefined` — so react-hook-form's per-name value cache cannot
 * leak the previous type's value (#1820). A bare `.optional()` then rejected
 * those `null`-cleared optional fields (e.g. SSH Advanced `shell` /
 * `connectTimeoutSecs`) as "Invalid input", leaving the form invalid and Save &
 * Connect permanently disabled for SSH (#2467).
 */
export function settingsSchemaToZod(schema: SettingsSchema) {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const group of schema.groups) {
    for (const field of group.fields) {
      shape[field.key] = fieldToZod(field);
    }
  }
  return z.object(shape);
}

function fieldToZod(field: SettingsField): z.ZodTypeAny {
  const ft = field.fieldType;
  // A cleared required field arrives as `undefined` or `null` (text inputs map
  // "" to `undefined`), which zod would report as "Invalid input: expected
  // string, received undefined". Give that type issue the field's own message,
  // so the user sees "Host is required" instead.
  const required = { error: `${field.label} is required` };

  switch (ft.type) {
    case "port": {
      const portSchema = z
        .number(field.required ? required : undefined)
        .int("Must be an integer")
        .min(1, "Port must be between 1 and 65535")
        .max(65535, "Port must be between 1 and 65535");
      return field.required ? portSchema : portSchema.nullish();
    }

    case "number": {
      let num = z.number(field.required ? required : undefined);
      if (ft.min !== undefined) num = num.min(ft.min, `Must be at least ${ft.min}`);
      if (ft.max !== undefined) num = num.max(ft.max, `Must be at most ${ft.max}`);
      return field.required ? num : num.nullish();
    }

    case "boolean":
      return z.boolean().nullish();

    case "select": {
      // An optional select may be absent from a stored config (e.g. a remote
      // agent saved before `updateStrategy` existed) or `null`-cleared on a
      // type switch; neither may block Save (#3298). Required stays strict.
      // A saved value that is no longer offered (an unregistered WSL
      // distribution, an uninstalled shell) is flagged, so it never saves
      // silently (#6991).
      const options = ft.options;
      const offered = (v: string | null | undefined) => !isStaleSelectValue(v, options);
      const flag = (v: string | null | undefined, ctx: z.RefinementCtx) => {
        if (!offered(v)) ctx.addIssue({ code: "custom", message: staleSelectMessage(v as string) });
      };
      return field.required
        ? z.string(required).superRefine(flag)
        : z.string().nullish().superRefine(flag);
    }

    case "baudRate": {
      // Any positive whole number (#6931): a listed rate or a custom one,
      // as the numeric string the picker stores or a stored JSON number.
      const rate = z
        .union([z.string(), z.number()], field.required ? required : undefined)
        .superRefine((v, ctx) => {
          const text = String(v).trim();
          if (/^[1-9]\d*$/.test(text)) return;
          ctx.addIssue({
            code: "custom",
            message: text === "" ? required.error : t("baudRate.invalid"),
          });
        });
      return field.required ? rate : rate.nullish();
    }

    case "text":
    case "combobox":
    case "password":
    case "filePath":
    case "serialPort":
    case "dockerContainer":
    case "savedConnection":
      return field.required ? z.string(required).min(1, required.error) : z.string().nullish();

    case "keyValueList":
      // Environment variables (#6995): the workspace editor's name rules, so an
      // invalid or duplicate name blocks Save. A fully blank row is dropped.
      // Each row says what is wrong with it; the field-level line only points there.
      return z
        .array(z.object({ key: z.string(), value: z.string() }))
        .superRefine((rows, ctx) => {
          rows.forEach((_, index) => {
            const problem = envVarRowError(rows, index);
            if (problem) {
              ctx.addIssue({ code: "custom", message: ENV_ROWS_INVALID, path: [index, "key"] });
            }
          });
        })
        .nullish();

    case "objectList":
      return z.array(z.record(z.string(), z.unknown())).nullish();

    case "notice":
      // Display-only callout — carries no value, so it never affects validity.
      return z.unknown().optional();

    default:
      return z.unknown();
  }
}
