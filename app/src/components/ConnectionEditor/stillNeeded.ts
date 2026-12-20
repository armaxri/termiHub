import { t } from "@/i18n/catalog";
import { stillNeededLine, type StillNeededField } from "@/components/ui/stillNeeded";
import type { SettingsSchema } from "@/types/generated/SettingsSchema";

/**
 * The key the still-needed list uses for the connection's own Name, which is
 * not a schema field.
 */
export const STILL_NEEDED_NAME_KEY = "name";

/**
 * Whether a field holds something: not unset, not blank text, not an empty
 * list. A marked field that does is wrong rather than missing (#8324).
 */
export function hasValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/**
 * The fields the connection editor still needs before it can save, in form
 * order of the marks: the Name first, then each field the form marks, named by
 * its label (#6321). The footer names each as a link to its field (#7912). A
 * marked field that holds a value (port 99999) is `invalid`: the line says
 * "Fix: port", not "Still needed: port" (#8324).
 */
export function connectionStillNeededFields(
  nameBlank: boolean,
  schemaErrors: Readonly<Record<string, string>>,
  schema: SettingsSchema | undefined,
  values: Readonly<Record<string, unknown>> = {}
): StillNeededField[] {
  const fields: StillNeededField[] = [];
  if (nameBlank)
    fields.push({ key: STILL_NEEDED_NAME_KEY, label: t("server.editor.missing.name") });
  const allFields = schema?.groups.flatMap((g) => g.fields) ?? [];
  for (const key of Object.keys(schemaErrors)) {
    const field = allFields.find((f) => f.key === key);
    const label = (field?.label ?? key).toLowerCase();
    fields.push(hasValue(values[key]) ? { key, label, invalid: true } : { key, label });
  }
  return fields;
}

/**
 * What the connection editor still needs before it can save, in the words the
 * service and tunnel editors use ("Still needed: a name, host") (#6321), so a
 * dimmed Save and connect says why without a click. Each field the form marks
 * is named by its label. `null` when nothing is marked; other blockers (a
 * duplicate name, a jump host) are said by the blocked-click line (#6079).
 */
export function connectionStillNeeded(
  nameBlank: boolean,
  schemaErrors: Readonly<Record<string, string>>,
  schema: SettingsSchema | undefined,
  values: Readonly<Record<string, unknown>> = {}
): string | null {
  return stillNeededLine(connectionStillNeededFields(nameBlank, schemaErrors, schema, values));
}
