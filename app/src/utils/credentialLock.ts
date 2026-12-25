/**
 * Lock and unlock the master-password store from every place that offers it
 * (#7141): the status-bar lock button, Settings ▸ Passwords and the palette's
 * "Lock saved passwords". One handler, so each says a failed lock the same way.
 */
import { t } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import { lockCredentialStore } from "@/services/api";
import { toast } from "@/components/ui";
import type { CredentialStoreStatusInfo } from "@/types/credential";

/** Whether the store is a master-password store (the only one termiHub locks). */
export function isMasterPasswordStore(
  status: CredentialStoreStatusInfo | null | undefined
): boolean {
  return status?.mode === "master_password";
}

/** Whether the store can be locked now: a master-password store that is unlocked. */
export function canLockPasswords(status: CredentialStoreStatusInfo | null | undefined): boolean {
  return isMasterPasswordStore(status) && status?.status === "unlocked";
}

/**
 * Lock the store now. A failure toasts "Couldn't lock saved passwords" with
 * its reason; resolves `true` when the lock went through.
 */
export async function lockPasswordsNow(): Promise<boolean> {
  try {
    await lockCredentialStore();
    return true;
  } catch (err) {
    toast.failure({ title: t("savedPasswords.lock.failed"), reason: err });
    return false;
  }
}

/** Open the unlock dialog for a locked store. */
export function openUnlockPasswords(): void {
  useAppStore.getState().setUnlockDialogOpen(true);
}
