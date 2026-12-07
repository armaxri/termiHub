import { useCallback, useEffect, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { countSavedCredentials, deleteAllSavedCredentials } from "@/services/api";
import { CREDENTIAL_STORAGE_CHOICES } from "@/utils/credentialStorageCopy";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import type { CredentialStoreStatusInfo } from "@/types/generated/CredentialStoreStatusInfo";
import { countOf } from "./storedData";
import { StoredDataConfirm } from "./StoredDataConfirm";
import { StoredDataRow } from "./StoredDataRow";

/**
 * Where the passwords are kept, naming the storage option as its card does
 * (#5685): "the OS Keychain", "termiHub's vault (Master password)".
 */
function storeLabel(mode: CredentialStoreStatusInfo["mode"]): string {
  const option = CREDENTIAL_STORAGE_CHOICES.find((c) => c.mode === mode)?.label ?? mode;
  return mode === "master_password" ? `termiHub's vault (${option})` : `the ${option}`;
}

/** What the row says is stored, given the store's state and the count. */
export function savedPasswordsHint(
  status: CredentialStoreStatusInfo | null,
  count: number | null
): string {
  if (!status || status.mode === "none") return "termiHub doesn't save passwords right now.";
  if (status.status === "locked") return "Unlock the credential store to see or delete them.";
  if (count === null) return `Kept in ${storeLabel(status.mode)}.`;
  if (count === 0) return `None saved in ${storeLabel(status.mode)}.`;
  return `${countOf(count, "password or passphrase", "passwords and passphrases")} in ${storeLabel(status.mode)}.`;
}

/** The confirmation text, naming how many go and what stays. */
export function deleteAllPasswordsMessage(
  mode: CredentialStoreStatusInfo["mode"],
  count: number | null
): string {
  const what =
    count === null
      ? "every saved password and passphrase"
      : `all ${countOf(count, "saved password or passphrase", "saved passwords and passphrases")}`;
  const stays =
    mode === "master_password"
      ? "Your connections and the master password stay."
      : "Your connections stay.";
  return (
    `Delete ${what} from ${storeLabel(mode)}? ${stays} You type each password again the next time you ` +
    "connect. This cannot be undone."
  );
}

/**
 * Settings ▸ Stored data row for saved passwords (#6814): "Delete all saved
 * passwords" while the store is unlocked, so it is no longer reachable only from
 * the Unlock dialog's forgotten-password path. Goes through the credential
 * store's own commands; the store and its master password stay.
 */
export function SavedPasswordsRow() {
  const status = useAppStore((s) => s.credentialStoreStatus);
  const [count, setCount] = useState<number | null>(null);
  const reachable = status !== null && status.mode !== "none" && status.status === "unlocked";

  const load = useCallback(async () => {
    if (!reachable) {
      setCount(null);
      return;
    }
    try {
      setCount(await countSavedCredentials());
    } catch (err) {
      frontendLog("stored_data", `failed to count saved passwords: ${errorMessage(err)}`);
      setCount(null);
    }
  }, [reachable]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = useCallback(async () => {
    await deleteAllSavedCredentials();
  }, []);

  return (
    <StoredDataRow
      label="Saved passwords"
      hint={savedPasswordsHint(status, count)}
      actionLabel="Delete all saved passwords"
      disabled={!reachable || count === 0}
      successMessage="Deleted all saved passwords"
      onCleared={() => void load()}
      testId="stored-data-passwords"
      renderDialog={(control) => (
        <StoredDataConfirm
          {...control}
          title="Delete all saved passwords?"
          message={deleteAllPasswordsMessage(status?.mode ?? "none", count)}
          confirmLabel="Delete all saved passwords"
          run={run}
          testIdBase="stored-data-passwords-confirm"
        />
      )}
    />
  );
}
