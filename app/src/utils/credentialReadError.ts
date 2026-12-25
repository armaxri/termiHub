/**
 * A credential store that could not be read (#6964).
 *
 * `resolve_credential` and `resolve_named_credential` answer `null` only when
 * no secret is saved. A store that could not be read — locked, an OS keychain
 * that denied access, a platform store that cannot be reached — rejects with a
 * typed {@link CredentialReadError}, so the connect flow can say why it asks
 * for the secret instead of looking as if nothing were saved.
 *
 * Nothing here ever carries a secret: only the kind, the store and the OS
 * reason.
 */
import { t, tf } from "@/i18n/catalog";
import type { CredentialReadError } from "@/types/generated/CredentialReadError";
import type { CredentialReadErrorKind } from "@/types/generated/CredentialReadErrorKind";
import { errorMessage } from "@/utils/errorMessage";
import { credentialStoreName } from "@/utils/platform";

export type { CredentialReadError, CredentialReadErrorKind };

const KINDS: ReadonlySet<string> = new Set<CredentialReadErrorKind>([
  "locked",
  "accessDenied",
  "unavailable",
  "failed",
]);

/** Type guard: whether a caught rejection is a {@link CredentialReadError}. */
export function isCredentialReadError(err: unknown): err is CredentialReadError {
  if (typeof err !== "object" || err === null) return false;
  const { kind, reason, message } = err as Record<string, unknown>;
  return (
    typeof kind === "string" &&
    KINDS.has(kind) &&
    typeof reason === "string" &&
    typeof message === "string"
  );
}

/**
 * The caught rejection of a store read as a {@link CredentialReadError}: a
 * typed one as is, anything else (an IPC failure, an older backend's string)
 * as `failed` with its message as the reason.
 */
export function toCredentialReadError(err: unknown): CredentialReadError {
  if (isCredentialReadError(err)) return err;
  const message = errorMessage(err);
  return { kind: "failed", store: "none", reason: message, message };
}

/**
 * The store's name in copy: termiHub (Master password) (#8647), or this platform's
 * system store ("the macOS Keychain", "Windows Credential Manager", "the
 * Secret Service keyring", #7183).
 */
function storeName(error: CredentialReadError): string {
  return error.store === "master_password"
    ? t("savedPasswords.masterPassword.place")
    : credentialStoreName().place;
}

/** The secret's name in copy. */
function secretName(kind: "password" | "key_passphrase"): string {
  return kind === "key_passphrase" ? "passphrase" : "password";
}

/**
 * The store's technical reason (its first line, e.g. "PlatformFailure,
 * OSStatus -25293 errSecAuthFailed"), or `""` when there is none. The password
 * prompt keeps it behind "Details" (#7183), out of the notice's sentence.
 */
export function credentialReadDetails(error: CredentialReadError): string {
  return error.reason.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
}

/** The OS reason in parentheses, or nothing when there is none. */
function reasonSuffix(error: CredentialReadError): string {
  const reason = credentialReadDetails(error);
  return reason ? ` (${reason})` : "";
}

/**
 * The password prompt's notice for a store that could not be read: what
 * happened and the next step, in plain words. Shown in the same slot as "The
 * saved password was rejected"; the technical reason goes behind the
 * prompt's "Details" ({@link credentialReadDetails}, #7183).
 */
export function credentialReadNotice(
  error: CredentialReadError,
  kind: "password" | "key_passphrase" = "password"
): string {
  const params = { secret: secretName(kind), store: storeName(error) };
  switch (error.kind) {
    case "accessDenied":
      return tf("credentialRead.notice.accessDenied", params);
    case "unavailable":
      return tf("credentialRead.notice.unavailable", params);
    case "locked":
      return tf("credentialRead.notice.locked", params);
    default:
      return tf("credentialRead.notice.failed", params);
  }
}

/** Why an unattended run could not use the saved secret (#3527, #6964). */
export function credentialReadRefusal(error: CredentialReadError): string {
  return tf("schedule.connect.skip.storeUnreadable", {
    store: storeName(error),
    reason: reasonSuffix(error),
  });
}
