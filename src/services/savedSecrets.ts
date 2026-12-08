/**
 * Saved-secret state by name only (#6965): which of a connection's password
 * and key passphrase are saved, which connections have a saved secret at all,
 * and forgetting them. None of these reads a secret's value, so opening the
 * connection editor or Settings ▸ Passwords never raises an OS keychain
 * access prompt.
 */
import { invoke } from "@tauri-apps/api/core";
import type { SavedSecretOwner } from "@/types/generated/SavedSecretOwner";
import type { StoredConnectionSecrets } from "@/types/generated/StoredConnectionSecrets";

/**
 * Which of a saved connection's (or remote agent's) password and key
 * passphrase are saved. `null` when the store cannot list its keys (locked).
 * `sourceFile` scopes the lookup to an external connection file (#3591).
 */
export async function listStoredConnectionSecrets(
  connectionId: string,
  sourceFile?: string | null
): Promise<StoredConnectionSecrets | null> {
  return await invoke<StoredConnectionSecrets | null>("list_stored_connection_secrets", {
    connectionId,
    sourceFile: sourceFile ?? null,
  });
}

/**
 * Remove a connection's saved password and/or key passphrase — the editor's
 * Clear, applied on Save. Rejects with the store's reason when it refuses.
 */
export async function clearConnectionSecrets(
  connectionId: string,
  which: StoredConnectionSecrets,
  sourceFile?: string | null
): Promise<void> {
  await invoke("clear_connection_secrets", {
    connectionId,
    sourceFile: sourceFile ?? null,
    password: which.password,
    keyPassphrase: which.keyPassphrase,
  });
}

/**
 * Every connection, remote agent or server with a saved secret, for
 * Settings ▸ Passwords. `null` when the store cannot list its keys (locked).
 */
export async function listSavedSecretOwners(): Promise<SavedSecretOwner[] | null> {
  return await invoke<SavedSecretOwner[] | null>("list_saved_secret_owners");
}

/** Forget every saved secret of one owner; resolves how many were removed. */
export async function forgetSavedSecrets(ownerId: string): Promise<number> {
  return await invoke<number>("forget_saved_secrets", { ownerId });
}
