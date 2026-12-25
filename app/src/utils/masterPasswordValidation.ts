import { validateNewSecret } from "./newSecretRules";

/** Minimum length of a new master password. */
export const MIN_MASTER_PASSWORD_LENGTH = 8;

/**
 * Validate a new master password and its confirmation, returning the inline
 * error to show, or `null` when it is acceptable. Shared by the Settings ▸
 * Passwords setup and change forms and the first-use storage chooser (#5187,
 * #8645); the fields themselves are {@link NewSecretFields}.
 */
export function validateNewMasterPassword(password: string, confirm: string): string | null {
  return validateNewSecret(password, confirm, {
    kind: "password",
    min: MIN_MASTER_PASSWORD_LENGTH,
  });
}
