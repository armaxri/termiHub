/**
 * The words a secret prompt shows when it reopens after a rejected sign-in
 * (#8841). A passphrase that does not unlock the key says so; it is never
 * worded as the server rejecting it, because the server never saw it.
 *
 * Only failures a new secret can fix reach a prompt: a refused key or a
 * sign-in method the server does not accept (#8842) open the failure screen
 * instead, so they have no notice here.
 */
import { t } from "@/i18n/catalog";
import type { SshAuthFailureReason } from "@/types/generated/SshAuthFailureReason";

/** The secret a prompt asks for. */
export type RejectedSecretKind = "password" | "key_passphrase";

/**
 * The notice of a connect whose **saved** secret was rejected and kept
 * (#5156), worded for the kind of secret and, for a key passphrase, for why
 * (#8841). `reason` is absent when the backend did not name a cause. It says
 * only why the prompt asks (#10237): the prompt's description names whom the
 * secret is for and its "Replace saved …" box what happens to the saved one.
 * Saved connections and remote agents share it, so both say the same.
 */
export function savedSecretRejectedNotice(
  kind: RejectedSecretKind | string | undefined,
  reason?: SshAuthFailureReason
): string {
  if (kind !== "key_passphrase") return t("passwordPrompt.rejected.savedPassword");
  return reason === "passphraseWrong"
    ? t("passwordPrompt.rejected.savedPassphraseWrong")
    : t("passwordPrompt.rejected.savedPassphrase");
}

/**
 * The notice of a prompt that reopens after the secret the user just typed
 * was rejected (a linked SSH route, #4265), worded like
 * {@link savedSecretRejectedNotice}.
 */
export function typedSecretRejectedNotice(kind: RejectedSecretKind | string): string {
  return kind === "key_passphrase"
    ? t("passwordPrompt.rejected.typedPassphrase")
    : t("passwordPrompt.rejected.typedPassword");
}

/**
 * The notice of a connect whose **shared** credential (#3557) was rejected:
 * it is kept and never replaced from the prompt, so the notice names where to
 * rotate it. Saved connections and remote agents share it.
 */
export function sharedSecretRejectedNotice(): string {
  return t("passwordPrompt.rejected.shared");
}
