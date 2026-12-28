/**
 * The rules every "make up a secret and type it twice" form shares (#8645):
 * the labels, the live length hint, when the mismatch error shows and its
 * wording. {@link NewSecretFields} renders them; the hosts' submit checks use
 * {@link validateNewSecret}, so the inline feedback and the submit agree.
 */
import { t, tf } from "@/i18n/catalog";

/** What the secret is called: a password or a passphrase. */
export type SecretKind = "password" | "passphrase";

/** The first field's label: "New master password", "New passphrase". */
export function newSecretLabel(noun: string): string {
  return tf("newSecret.label.new", { noun });
}

/** The second field's label: "Confirm master password", "Confirm passphrase". */
export function confirmSecretLabel(noun: string): string {
  return tf("newSecret.label.confirm", { noun });
}

/** The one mismatch text, for a password or a passphrase. */
export function secretMismatchText(kind: SecretKind): string {
  return kind === "passphrase"
    ? t("newSecret.mismatch.passphrase")
    : t("newSecret.mismatch.password");
}

/** Characters, counting a surrogate pair (an emoji) as one, as the backend does. */
export function secretLength(value: string): number {
  return [...value].length;
}

/**
 * The live requirements hint under a new secret with a minimum length
 * (#5552): what is asked for before anything is typed, how far off the
 * minimum a short one is, and that a long enough one meets it.
 */
export function newSecretRequirementHint(
  value: string,
  min: number
): { text: string; met: boolean } {
  if (!value) return { text: tf("newSecret.hint.empty", { min }), met: false };
  const missing = min - secretLength(value);
  if (missing > 0) {
    return {
      text: tf(missing === 1 ? "newSecret.hint.short.one" : "newSecret.hint.short", {
        count: missing,
        min,
      }),
      met: false,
    };
  }
  return { text: tf("newSecret.hint.met", { min }), met: true };
}

/**
 * Whether to show the mismatch error under the confirmation while typing: only
 * once the confirmation is no longer a prefix of the secret, so it does not
 * flash on every keystroke of a correct confirmation.
 */
export function showSecretMismatch(secret: string, confirm: string): boolean {
  return confirm.length > 0 && !secret.startsWith(confirm);
}

/** The error for a new secret shorter than `min`. */
function secretTooShortText(kind: SecretKind, min: number): string {
  return tf(
    kind === "passphrase" ? "newSecret.tooShort.passphrase" : "newSecret.tooShort.password",
    {
      min,
    }
  );
}

/**
 * Validate a new secret and its confirmation, returning the error to show or
 * `null` when it is acceptable. An `optional` secret may be left empty (then
 * the confirmation is not checked); `min` is the enforced minimum length.
 */
export function validateNewSecret(
  secret: string,
  confirm: string,
  { kind, min = 0, optional = false }: { kind: SecretKind; min?: number; optional?: boolean }
): string | null {
  if (!secret) {
    if (optional) return null;
    return kind === "passphrase"
      ? t("newSecret.required.passphrase")
      : t("newSecret.required.password");
  }
  if (secret !== confirm) return secretMismatchText(kind);
  if (secretLength(secret) < min) return secretTooShortText(kind, min);
  return null;
}

/**
 * Why the action that saves a new secret is off (#9319, #9756), or `null`
 * while it can run: the secret, then its confirmation typed at all, then the
 * rules of {@link validateNewSecret}. Every dialog's off-reason line asks the
 * same way.
 */
export function newSecretOffReason(
  secret: string,
  confirm: string,
  rules: { kind: SecretKind; min?: number; optional?: boolean }
): string | null {
  if (secret !== "" && confirm === "") {
    return rules.kind === "passphrase"
      ? t("newSecret.confirmMissing.passphrase")
      : t("newSecret.confirmMissing.password");
  }
  return validateNewSecret(secret, confirm, rules);
}
