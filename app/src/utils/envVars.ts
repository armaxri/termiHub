/**
 * Environment variable rules shared by every editor that collects name/value
 * pairs for a shell: the workspace editor's variables and a
 * connection's own list (local shell, WSL, Docker; #6995). One rule set, so
 * both editors accept and reject the same names, mirroring the backend
 * (`is_valid_env_name` in the workspace settings and core).
 */

import type { SettingsSchema } from "@/types/schema";
import { quoteName } from "@/utils/joinWords";

/** One name/value pair as the editors store it. */
export interface EnvVarRow {
  key: string;
  value: string;
}

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SECRET_NAME_RE = /(PASS(WORD|WD)?|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH)/i;

/** Longest accepted variable name (mirrors the backend). */
export const MAX_ENV_NAME_LENGTH = 256;

/** The line every variable editor shows: values are not kept secret. */
export const ENV_PLAIN_TEXT_NOTE = "Stored in plain text — never put passwords or tokens here.";

/** The warning under a name that looks like it holds a secret. */
export const ENV_SECRET_NAME_WARNING =
  "This looks like a secret — it would be stored in plain text.";

/** Whether `name` is a valid environment variable name (mirrors the backend rule). */
export function isValidEnvVarName(name: string): boolean {
  return name.length <= MAX_ENV_NAME_LENGTH && ENV_NAME_RE.test(name);
}

/**
 * Whether `name` looks like it holds a secret. Variables are stored in plain
 * text (workspaces and connections files, and backups), so editors warn on these.
 */
export function looksLikeSecretName(name: string): boolean {
  return SECRET_NAME_RE.test(name);
}

/** Whether a row is fully blank: no name and no value. Such a row is dropped on save. */
export function isBlankEnvRow(row: EnvVarRow | null | undefined): boolean {
  return !row || (row.key === "" && row.value === "");
}

/**
 * Validation problem for row `index` of `rows`, or `null` when the row is
 * valid. A fully blank row is valid (it is dropped on save).
 */
export function envVarRowError(rows: readonly EnvVarRow[], index: number): string | null {
  const row = rows[index];
  if (isBlankEnvRow(row)) return null;
  if (row.key === "") return "Enter a name, or remove the row";
  if (!isValidEnvVarName(row.key)) {
    return "Use letters, digits and underscores; must not start with a digit";
  }
  if (rows.findIndex((v) => v.key === row.key) !== index) {
    return `Duplicate variable ${quoteName(row.key)}`;
  }
  return null;
}

/** `rows` without its fully blank rows (an "Add" left untouched). */
export function dropBlankEnvRows<T extends EnvVarRow>(rows: readonly T[]): T[] {
  return rows.filter((row) => !isBlankEnvRow(row));
}

/**
 * `settings` with the fully blank rows of every `keyValueList` field in
 * `schema` removed (#6995), so an "Add" left untouched is not stored. Every
 * other value, and a settings object with no blank rows, is returned as is:
 * a saved connection's variables load and save unchanged.
 */
export function dropBlankEnvRowsFromSettings(
  settings: Record<string, unknown>,
  schema: SettingsSchema | undefined
): Record<string, unknown> {
  if (!schema) return settings;
  let out = settings;
  for (const field of schema.groups.flatMap((g) => g.fields)) {
    if (field.fieldType.type !== "keyValueList") continue;
    const rows = settings[field.key];
    if (!Array.isArray(rows)) continue;
    const kept = dropBlankEnvRows(rows as EnvVarRow[]);
    if (kept.length === rows.length) continue;
    if (out === settings) out = { ...settings };
    out[field.key] = kept;
  }
  return out;
}
