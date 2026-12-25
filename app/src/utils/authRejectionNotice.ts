/**
 * The words a secret prompt shows when it reopens after a rejected sign-in
 * (#8841). A passphrase that does not unlock the key says so; it is never
 * worded as the server rejecting it, because the server never saw it.
 *
 * Only failures a new secret can fix reach a prompt: a refused key or a
 * sign-in method the server does not accept (#8842) open the failure screen
 * instead, so they have no notice here.
 */
import type { SshAuthFailureReason } from "@/types/generated/SshAuthFailureReason";

/** The secret a prompt asks for. */
export type RejectedSecretKind = "password" | "key_passphrase";

/**
 * The notice of a connect whose **saved** secret was rejected and kept
 * (#5156), worded for the kind of secret and, for a key passphrase, for why
 * (#8841). `reason` is absent when the backend did not name a cause.
 */
export function savedSecretRejectedNotice(
  kind: RejectedSecretKind | string | undefined,
  reason?: SshAuthFailureReason
): string {
  if (kind !== "key_passphrase") {
    return "The saved password was rejected. It is kept — enter the password to connect.";
  }
  return reason === "passphraseWrong"
    ? "The saved passphrase doesn't unlock the key. It is kept — enter the passphrase to connect."
    : "The saved passphrase was rejected. It is kept — enter the passphrase to connect.";
}

/**
 * The notice of a prompt that reopens after the secret the user just typed
 * was rejected (a linked SSH route, #4265), worded like
 * {@link savedSecretRejectedNotice}.
 */
export function typedSecretRejectedNotice(kind: RejectedSecretKind | string): string {
  return kind === "key_passphrase"
    ? "The passphrase doesn't unlock the key — please re-enter."
    : "Password was rejected — please re-enter.";
}
