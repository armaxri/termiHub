import { t } from "@/i18n/catalog";
import { stillNeededText, type StillNeededField } from "@/components/ui/stillNeeded";
import type { SettingsSchema } from "@/types/generated/SettingsSchema";

/**
 * The key the still-needed list uses for the connection's own Name, which is
 * not a schema field.
 */
export const STILL_NEEDED_NAME_KEY = "name";

/**
 * The fields the connection editor still needs before it can save, in form
 * order of the marks: the Name first, then each field the form marks, named by
 * its label (#6321). The footer names each as a link to its field (#7912).
 */
export function connectionStillNeededFields(
  nameBlank: boolean,
  schemaErrors: Readonly<Record<string, string>>,
  schema: SettingsSchema | undefined
): StillNeededField[] {
  const fields: StillNeededField[] = [];
  if (nameBlank)
    fields.push({ key: STILL_NEEDED_NAME_KEY, label: t("server.editor.missing.name") });
  const allFields = schema?.groups.flatMap((g) => g.fields) ?? [];
  for (const key of Object.keys(schemaErrors)) {
    const field = allFields.find((f) => f.key === key);
    fields.push({ key, label: (field?.label ?? key).toLowerCase() });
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
  schema: SettingsSchema | undefined
): string | null {
  const fields = connectionStillNeededFields(nameBlank, schemaErrors, schema);
  if (fields.length === 0) return null;
  return stillNeededText(fields.map((f) => f.label));
}
