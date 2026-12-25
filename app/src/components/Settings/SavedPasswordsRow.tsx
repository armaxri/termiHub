import { useCallback, useEffect, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { countSavedCredentials } from "@/services/api";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { savedPasswordsHint } from "./savedPasswordsCopy";
import { DeleteAllPasswordsDialog } from "./DeleteAllPasswordsDialog";
import { CLEAR_ACTION_LABELS } from "./clearActionLabels";
import { StoredDataRow } from "./StoredDataRow";

/**
 * Settings ▸ Stored data row for saved passwords (#6814): "Delete all saved
 * passwords" while the store is unlocked, so it is no longer reachable only from
 * the Unlock dialog's forgotten-password path. Goes through the credential
 * store's own commands; the store and its master password stay.
 */
export function SavedPasswordsRow({ anchor }: { anchor?: string }) {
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

  return (
    <StoredDataRow
      label="Saved passwords"
      hint={savedPasswordsHint(status, count)}
      actionLabel={CLEAR_ACTION_LABELS.savedPasswords}
      // The keychain's index count can miss older items (#6820), so only a
      // master-password store's count of 0 rules the action out.
      disabled={!reachable || (status?.mode === "master_password" && count === 0)}
      successMessage="Deleted all saved passwords"
      onCleared={() => void load()}
      testId="stored-data-passwords"
      anchor={anchor}
      renderDialog={(control) => (
        <DeleteAllPasswordsDialog {...control} mode={status?.mode ?? "none"} />
      )}
    />
  );
}
