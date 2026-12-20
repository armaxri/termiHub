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
  /**
   * It has a value, but not one that can be saved (port 99999): the line names
   * it under "Fix:", not "Still needed:", so nobody looks for an empty field
   * (#8324).
   */
  invalid?: boolean;
}

/** The words a field adds to the line: its label, and what is wrong with it. */
export function stillNeededFieldText(field: StillNeededField): string {
  return field.detail ? `${field.label}: ${field.detail}` : field.label;
}

/** "Still needed: a name, host", from what each field is named by, in order. */
export function stillNeededText(names: readonly string[]): string {
  return tf("server.editor.missing", { fields: names.join(", ") });
}

/** "Fix: port", from what each filled-in but wrong field is named by (#8324). */
export function fixText(names: readonly string[]): string {
  return tf("server.editor.fix", { fields: names.join(", ") });
}

/** Between the "Still needed:" part and the "Fix:" part of the line. */
export const STILL_NEEDED_PART_SEPARATOR = " · ";

/** One part of the line: the fields it names and the words around them. */
export interface StillNeededPart {
  /** `missing` says "Still needed:", `invalid` says "Fix:". */
  kind: "missing" | "invalid";
  fields: readonly StillNeededField[];
}

/**
 * The line's parts in order: the empty fields ("Still needed: host"), then the
 * filled-in but wrong ones ("Fix: port") (#8324). A part with no fields is left
 * out.
 */
export function stillNeededParts(fields: readonly StillNeededField[]): StillNeededPart[] {
  const parts: StillNeededPart[] = [
    { kind: "missing", fields: fields.filter((f) => !f.invalid) },
    { kind: "invalid", fields: fields.filter((f) => f.invalid) },
  ];
  return parts.filter((part) => part.fields.length > 0);
}

/** The words of one part, from its field names. */
function partText(kind: StillNeededPart["kind"], names: readonly string[]): string {
  return kind === "missing" ? stillNeededText(names) : fixText(names);
}

/**
 * The line of the fields, "Still needed: host · Fix: port"; `null` when
 * nothing is needed.
 */
export function stillNeededLine(fields: readonly StillNeededField[]): string | null {
  if (fields.length === 0) return null;
  return stillNeededParts(fields)
    .map((part) => partText(part.kind, part.fields.map(stillNeededFieldText)))
    .join(STILL_NEEDED_PART_SEPARATOR);
}

/** Stands in for the field list while the template is split around it. */
const SLOT = "\u0000";

/**
 * A part's words before and after its field list, for the linked rendering.
 * The "Still needed:" part when no kind is given.
 */
export function stillNeededFrame(
  kind: StillNeededPart["kind"] = "missing"
): [before: string, after: string] {
  const [before, after = ""] = partText(kind, [SLOT]).split(SLOT);
  return [before, after];
}
