/**
 * Make a failed save of a typed secret visible (#6964).
 *
 * A password or key passphrase the user ticked "Save" for is written only once
 * its connect succeeds (#5156). When the credential store then refuses the
 * write — a denied OS keychain, a locked or unreachable store — the user must
 * learn it now, not at the next connect that asks again. One error toast says
 * what was not saved, why, and offers Settings ▸ Passwords. The secret stays
 * unsaved and is never part of the message.
 */
import { toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import { frontendError } from "@/utils/frontendLog";

/** What was not saved, for the toast title. */
export interface UnsavedSecret {
  /** Which secret: `"password"`, `"key_passphrase"` or `"sudo_password"`. */
  kind: string;
  /** Name of the connection or agent it was for. */
  name: string;
}

/** The secret's name in copy. */
function secretName(kind: string): string {
  return kind === "key_passphrase" ? "passphrase" : "password";
}

/** Open Settings ▸ Passwords, where the user can fix or switch the store. */
export function openPasswordsSettings(): void {
  useAppStore.getState().openSettingsTab({ category: "security" });
}

/**
 * Show the failed save of `secret` with its `reason` and an "Open Passwords
 * settings" action. `area` names the log target of the failure.
 */
export function toastCredentialSaveFailed(
  secret: UnsavedSecret,
  reason: unknown,
  area = "credential_save"
): void {
  frontendError(area, `Failed to save the ${secret.kind} for ${secret.name} after connecting`);
  toast.failure({
    title: tf("credentialSave.failed.title", {
      secret: secretName(secret.kind),
      name: secret.name,
    }),
    reason,
    action: { label: t("credentialSave.failed.action"), onClick: openPasswordsSettings },
    testId: "credential-save-failed-toast",
  });
}

/**
 * Show that a credential re-entered after a failed connect was not saved,
 * with the `reason` and an "Open Passwords settings" action.
 */
export function toastReentrySaveFailed(reason: unknown): void {
  toast.failure({
    title: t("credentialReentry.saveFailed"),
    reason,
    action: { label: t("credentialSave.failed.action"), onClick: openPasswordsSettings },
    testId: "credential-save-failed-toast",
  });
}

/**
 * Run `write`, rethrowing its failure after handing it to `onFailure`, so a
 * waiting helper still reports `"failed"` while the caller keeps the reason.
 */
export function reportingSaveFailure(
  write: () => Promise<void>,
  onFailure: (err: unknown) => void
): () => Promise<void> {
  return async () => {
    try {
      await write();
    } catch (err) {
      onFailure(err);
      throw err;
    }
  };
}

/**
 * Wrap the store write of `secret` so a failure shows
 * {@link toastCredentialSaveFailed} and rethrows, so a waiting helper still
 * reports `"failed"`. Run it only once the connect succeeded.
 */
export function toastingSaveFailure(
  secret: UnsavedSecret,
  write: () => Promise<void>,
  area = "credential_save"
): () => Promise<void> {
  return reportingSaveFailure(write, (err) => toastCredentialSaveFailed(secret, err, area));
}
