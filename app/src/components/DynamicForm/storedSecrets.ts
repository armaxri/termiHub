/**
 * Which stored secrets the connection editor shows as "saved" (#4431).
 *
 * Since #4289 a saved connection's schema secrets other than `password` — a
 * VNC `sshPassword`, a plugin's password field, an inline jump-host hop's
 * password — live in the credential store and reach the editor empty. The
 * editor learns only their **names** (settings keys, or hop identities) and
 * passes them down with the user's pending clears; an empty field still means
 * "keep", and a stored secret is removed only by an explicit Clear, on save.
 */
import { t } from "@/i18n/catalog";
import type { StoredSecretState } from "./DynamicField";

/** The stored secret names of one kind and the user's pending clears. */
export interface StoredSecretsControl {
  /** Names (settings keys or hop identities) of the stored secrets. */
  stored: readonly string[];
  /** Names marked for removal on save. */
  cleared: readonly string[];
  onClear: (name: string) => void;
  onUndo: (name: string) => void;
}

/**
 * The {@link StoredSecretState} of `name` for a password field holding
 * `value`, or `undefined` when nothing is stored under it or the user typed a
 * replacement.
 */
export function storedSecretState(
  control: StoredSecretsControl | undefined,
  name: string | null,
  value: unknown
): StoredSecretState | undefined {
  if (!control || name === null || !control.stored.includes(name)) return undefined;
  if (typeof value === "string" && value.length > 0) return undefined;
  return {
    cleared: control.cleared.includes(name),
    onClear: () => control.onClear(name),
    onUndo: () => control.onUndo(name),
  };
}

/**
 * The connection's own saved secrets (#6965): the settings key whose field
 * shows each one's row, and its wording. The password row sits under the
 * `password` field (password auth), the passphrase row under `keyPath` (key
 * auth) — the passphrase has no field of its own.
 */
const CONNECTION_SECRET_ROWS: Record<
  string,
  { name: string; savedText: string; clearedText: string; usesValue: boolean }
> = {
  password: {
    name: "password",
    savedText: t("savedPasswords.saved.password"),
    clearedText: "Saved password will be removed on save",
    usesValue: true,
  },
  keyPath: {
    name: "keyPassphrase",
    savedText: t("savedPasswords.saved.passphrase"),
    clearedText: "Saved key passphrase will be removed on save",
    usesValue: false,
  },
};

/**
 * The {@link StoredSecretState} of the connection's own password or key
 * passphrase shown under the field `fieldKey` holding `value`, or `undefined`
 * when that field shows none (#6965). A typed password hides the row, as for
 * the other stored secrets; the key path never does — it is not the secret.
 */
export function connectionSecretState(
  control: StoredSecretsControl | undefined,
  fieldKey: string,
  value: unknown
): StoredSecretState | undefined {
  const row = CONNECTION_SECRET_ROWS[fieldKey];
  if (!row) return undefined;
  const state = storedSecretState(control, row.name, row.usesValue ? value : undefined);
  return state && { ...state, savedText: row.savedText, clearedText: row.clearedText };
}

/**
 * `control` while the draft turns "Save credentials" off (`unticked`) for a
 * connection whose saved record has it on: saving then removes every saved
 * password and passphrase (#6963), so each row reads as cleared and its Undo
 * turns the box back on (`onRetick`, #6978). Otherwise `control` unchanged.
 */
export function untickedSecrets(
  control: StoredSecretsControl | undefined,
  unticked: boolean,
  onRetick: () => void
): StoredSecretsControl | undefined {
  if (!control || !unticked) return control;
  return { stored: control.stored, cleared: control.stored, onClear: () => {}, onUndo: onRetick };
}
