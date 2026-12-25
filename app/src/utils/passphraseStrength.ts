import { t } from "@/i18n/catalog";
import { newSecretRequirementHint, secretLength } from "./newSecretRules";

/** Minimum export-passphrase length, mirroring the backend `MIN_EXPORT_PASSPHRASE_LEN`. */
export const MIN_EXPORT_PASSPHRASE_LENGTH = 12;

/** Coarse strength rating for a passphrase. */
export type PassphraseStrength = "tooShort" | "weak" | "fair" | "strong";

/** A strength rating plus a short, actionable hint for the user. */
export interface PassphraseStrengthResult {
  strength: PassphraseStrength;
  hint: string;
}

/** Count the character classes (lower, upper, digit, other) present in `value`. */
function characterClasses(value: string): number {
  return [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((re) => re.test(value)).length;
}

/**
 * Rate a passphrase. Length dominates (a long passphrase of plain words beats
 * a short "complex" password), with character variety as a secondary bonus.
 *
 * `min` is the minimum the dialog *enforces* (the backup's
 * {@link MIN_EXPORT_PASSPHRASE_LENGTH} by default). Below it the rating is
 * `tooShort` with the shared requirement hint. With `min: 0` (an optional
 * key passphrase that accepts any length) the meter never claims a minimum
 * (#8645): a short passphrase is simply weak.
 */
export function ratePassphrase(
  value: string,
  min: number = MIN_EXPORT_PASSPHRASE_LENGTH
): PassphraseStrengthResult {
  const length = secretLength(value);
  if (min > 0 && length < min) {
    return { strength: "tooShort", hint: newSecretRequirementHint(value, min).text };
  }
  const classes = characterClasses(value);
  const uniqueChars = new Set(value).size;
  if (uniqueChars < 5) {
    return { strength: "weak", hint: t("newSecret.strength.repeated") };
  }
  if (length >= 20 || (length >= 16 && classes >= 3)) {
    return { strength: "strong", hint: t("newSecret.strength.strong") };
  }
  if (length >= 14 || (length >= MIN_EXPORT_PASSPHRASE_LENGTH && classes >= 3)) {
    return { strength: "fair", hint: t("newSecret.strength.fair") };
  }
  return { strength: "weak", hint: t("newSecret.strength.weak") };
}
