/**
 * What a Type change in the connection editor keeps (#9446).
 *
 * Picking another type used to replace the form with the new type's defaults,
 * so the host, user, port, auth and jump chain typed so far were lost, and
 * switching back restored nothing. Now:
 *
 * - The fields both types share carry over when the user set them (they differ
 *   from the old type's default), so a port left at SSH's 22 becomes Telnet's
 *   23 while a typed port stays. Secrets never move to another type's field.
 * - Each type keeps its draft for the editor's lifetime, so switching back
 *   restores what was typed there, overlaid with what was edited since.
 * - Editing a saved connection, the editor names the fields the new type drops.
 */
import type { SettingsField, SettingsSchema } from "@/types/schema";
import { buildDefaults, isFieldVisible, withSchemaDefaults } from "@/utils/schemaDefaults";
import { hasSshRoute } from "@/utils/sshRoute";

/** The jump-host chain: edited by the shared Jump host section, not the schema form. */
const ROUTE_KEY = "proxyJump";

/** The label the drop note uses for the jump-host chain. */
const ROUTE_LABEL = "Jump hosts";

/** One type's draft: its values when it was left, and when it was entered. */
export interface TypeDraft {
  settings: Record<string, unknown>;
  /** The values the type was entered with, so later edits elsewhere can be told apart. */
  entry: Record<string, unknown>;
}

/** A connection type as the type change sees it. */
export interface TypeSide {
  typeId: string;
  schema: SettingsSchema | undefined;
}

function fieldsOf(schema: SettingsSchema | undefined): SettingsField[] {
  return schema?.groups.flatMap((g) => g.fields) ?? [];
}

function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Whether a value holds something: not unset, not blank, not an empty list. */
function isSet(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/** Whether `value` fits `field` of the new type; secrets never carry. */
function fits(field: SettingsField, value: unknown): boolean {
  const ft = field.fieldType;
  switch (ft.type) {
    case "password":
    case "notice":
      return false;
    case "number":
    case "port":
      return typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
    case "select":
    case "baudRate":
      return ft.options.some((o) => same(o.value, value));
    case "keyValueList":
    case "objectList":
      return Array.isArray(value);
    case "savedConnection":
      return false;
    default:
      return typeof value === "string";
  }
}

/** Whether the jump-host chain applies to both types. */
function sharesRoute(from: string, to: string): boolean {
  return hasSshRoute(from) && hasSshRoute(to);
}

/**
 * The settings of `to` after switching from `from`: its draft (or `defaults`),
 * with the shared values the user set in `from` carried over.
 *
 * With no draft for `to`, a value is "set" when it differs from `from`'s
 * defaults. With a draft, only values edited while in `from` (they differ from
 * what `from` was entered with) overlay it, so switching back is exact.
 */
export function settingsAfterTypeChange(args: {
  from: TypeSide;
  fromSettings: Record<string, unknown>;
  /** What `from` was entered with; `undefined` for the type the editor opened on. */
  fromEntry: Record<string, unknown> | undefined;
  fromDefaults: Record<string, unknown>;
  to: TypeSide;
  toDefaults: Record<string, unknown>;
  toDraft: TypeDraft | undefined;
}): Record<string, unknown> {
  const { from, fromSettings, fromEntry, fromDefaults, to, toDefaults, toDraft } = args;
  const baseline = toDraft && fromEntry ? fromEntry : fromDefaults;
  const next: Record<string, unknown> = { ...(toDraft?.settings ?? toDefaults) };
  const fromKeys = new Set(fieldsOf(from.schema).map((f) => f.key));
  for (const field of fieldsOf(to.schema)) {
    if (!fromKeys.has(field.key)) continue;
    const value = fromSettings[field.key];
    if (value === undefined || same(value, baseline[field.key])) continue;
    if (fits(field, value)) next[field.key] = value;
  }
  if (sharesRoute(from.typeId, to.typeId)) {
    const chain = fromSettings[ROUTE_KEY];
    if (chain !== undefined && !same(chain, baseline[ROUTE_KEY])) next[ROUTE_KEY] = chain;
  }
  return next;
}

/**
 * The labels of the values `saved` holds for `from` that `to` drops: shown,
 * set to something other than the default, and with no field of `to` they fit.
 */
export function droppedFieldLabels(
  from: TypeSide,
  saved: Record<string, unknown>,
  to: TypeSide
): string[] {
  const defaults = from.schema ? buildDefaults(from.schema) : {};
  const effective = from.schema ? withSchemaDefaults(from.schema, saved) : saved;
  const toFields = new Map(fieldsOf(to.schema).map((f) => [f.key, f]));
  const labels: string[] = [];
  for (const field of fieldsOf(from.schema)) {
    const value = saved[field.key];
    if (field.fieldType.type === "notice" || !isSet(value) || same(value, defaults[field.key])) {
      continue;
    }
    if (!isFieldVisible(field, effective)) continue;
    const target = toFields.get(field.key);
    if (target && fits(target, value)) continue;
    labels.push(field.label);
  }
  if (isSet(saved[ROUTE_KEY]) && !sharesRoute(from.typeId, to.typeId)) labels.push(ROUTE_LABEL);
  return labels;
}

/** "A", "A and B", "A, B and C". */
function joinLabels(labels: readonly string[]): string {
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** The one line under Type: "Key path and X11 forwarding don't apply to VNC and won't be saved." */
export function dropNote(labels: readonly string[], typeName: string): string {
  const verb = labels.length === 1 ? "doesn't" : "don't";
  return `${joinLabels(labels)} ${verb} apply to ${typeName} and won't be saved.`;
}
