/**
 * Copy for the saved-passwords row of Settings ▸ Stored data and its
 * confirmation (#6814, #6820).
 */

import { credentialStorageChoices } from "@/utils/credentialStorageCopy";
import { credentialStoreName } from "@/utils/platform";
import type { CredentialStoreStatusInfo } from "@/types/generated/CredentialStoreStatusInfo";
import { countOf } from "./storedData";

/**
 * Where the passwords are kept, naming the storage option as its card does
 * (#5685): this platform's store ("the macOS Keychain", "Windows Credential
 * Manager", #7183) or "termiHub's vault (Master password)".
 */
function storeLabel(mode: CredentialStoreStatusInfo["mode"]): string {
  if (mode !== "master_password") return credentialStoreName().place;
  const option = credentialStorageChoices().find((c) => c.mode === mode)?.label ?? mode;
  return `termiHub's vault (${option})`;
}

/** What the row says is stored, given the store's state and the count. */
export function savedPasswordsHint(
  status: CredentialStoreStatusInfo | null,
  count: number | null
): string {
  if (!status || status.mode === "none") return "termiHub doesn't save passwords right now.";
  if (status.status === "locked") return "Unlock the credential store to see or delete them.";
  // The OS keychain count comes from termiHub's key index, which can miss
  // items saved before it existed; the complete count is taken when the user
  // asks to delete (#6820), so no number is shown here.
  if (count === null || status.mode === "os_keychain") return `Kept in ${storeLabel(status.mode)}.`;
  if (count === 0) return `None saved in ${storeLabel(status.mode)}.`;
  return `${countOf(count, "password or passphrase", "passwords and passphrases")} in ${storeLabel(status.mode)}.`;
}

/** The confirmation text once the complete count found nothing to delete. */
export function noSavedPasswordsMessage(mode: CredentialStoreStatusInfo["mode"]): string {
  return `No saved passwords or passphrases were found in ${storeLabel(mode)}.`;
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
