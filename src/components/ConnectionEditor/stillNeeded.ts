import { t, tf } from "@/i18n/catalog";
import type { SettingsSchema } from "@/types/generated/SettingsSchema";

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
  const fields: string[] = [];
  if (nameBlank) fields.push(t("server.editor.missing.name"));
  const allFields = schema?.groups.flatMap((g) => g.fields) ?? [];
  for (const key of Object.keys(schemaErrors)) {
    const field = allFields.find((f) => f.key === key);
    fields.push((field?.label ?? key).toLowerCase());
  }
  if (fields.length === 0) return null;
  return tf("server.editor.missing", { fields: fields.join(", ") });
}
