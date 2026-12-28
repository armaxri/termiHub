import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import { credentialStorageOffText } from "@/utils/credentialStorageCopy";

/** Result of {@link useSharedCredentialStore}. */
export interface UseSharedCredentialStoreResult {
  /** Passwords are not saved at all, so shared credentials cannot work. */
  storageOff: boolean;
  /** Why a shared credential cannot be created or rotated now, or `null`. */
  unavailable: string | null;
  /**
   * Ask for the master password when the store is locked (#9757). Resolves
   * `true` when the caller may go on, `false` when the unlock was dismissed.
   */
  ensureUnlocked: () => Promise<boolean>;
}

/**
 * Whether shared named credentials (#3557) can be created now, and the unlock
 * step before a dialog that writes one. One rule for Settings ▸ Passwords and
 * the connection editor's Password source (#9757).
 */
export function useSharedCredentialStore(): UseSharedCredentialStoreResult {
  const credentialStoreStatus = useAppStore((s) => s.credentialStoreStatus);
  const requestUnlock = useAppStore((s) => s.requestUnlock);

  const mode = credentialStoreStatus?.mode ?? "none";
  const status = credentialStoreStatus?.status;
  const storageOff = mode === "none";
  const unavailable = storageOff
    ? credentialStorageOffText("use shared credentials")
    : mode === "master_password" && status === "unavailable"
      ? "Set up a master password first."
      : null;

  const ensureUnlocked = useCallback(async (): Promise<boolean> => {
    if (mode === "master_password" && status === "locked") return await requestUnlock();
    return true;
  }, [mode, status, requestUnlock]);

  return { storageOff, unavailable, ensureUnlocked };
}
