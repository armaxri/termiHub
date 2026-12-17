/**
 * The one "Still needed: …" line every editor says while Save cannot save
 * (#6321, #8080): the connection, service, tunnel and automation editors all
 * build it here, so it reads the same everywhere. {@link StillNeededMessage}
 * renders it with each name a link to its field (#7912).
 */
import { tf } from "@/i18n/catalog";

/** One thing an editor still needs, with the words it is named by. */
export interface StillNeededField {
  /** What it is, for the editor: which field or step a click goes to. */
  key: string;
  /** How the line names it ("a name", "host"); the link's text. */
  label: string;
  /** What is wrong with it, said after the link ("enter the command"). */
  detail?: string;
}

/** The words a field adds to the line: its label, and what is wrong with it. */
export function stillNeededFieldText(field: StillNeededField): string {
  return field.detail ? `${field.label}: ${field.detail}` : field.label;
}

/** "Still needed: a name, host", from what each field is named by, in order. */
export function stillNeededText(names: readonly string[]): string {
  return tf("server.editor.missing", { fields: names.join(", ") });
}

/** {@link stillNeededText} of the fields; `null` when nothing is needed. */
export function stillNeededLine(fields: readonly StillNeededField[]): string | null {
  return fields.length === 0 ? null : stillNeededText(fields.map(stillNeededFieldText));
}

/** Stands in for the field list while the template is split around it. */
const SLOT = "\u0000";

/** The line's words before and after the field list, for the linked rendering. */
export function stillNeededFrame(): [before: string, after: string] {
  const [before, after = ""] = stillNeededText([SLOT]).split(SLOT);
  return [before, after];
}
