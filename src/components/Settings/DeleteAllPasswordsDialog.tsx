import { useCallback, useEffect, useState } from "react";
import { countAllSavedCredentials, deleteAllSavedCredentials } from "@/services/api";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import type { CredentialStoreStatusInfo } from "@/types/generated/CredentialStoreStatusInfo";
import { deleteAllPasswordsMessage, noSavedPasswordsMessage } from "./savedPasswordsCopy";
import { StoredDataConfirm } from "./StoredDataConfirm";
import type { StoredDataDialogControl } from "./StoredDataRow";

/** Props for {@link DeleteAllPasswordsDialog}. */
export interface DeleteAllPasswordsDialogProps extends StoredDataDialogControl {
  /** The active credential store's mode. */
  mode: CredentialStoreStatusInfo["mode"];
}

/**
 * The "Delete all saved passwords" confirmation (#6814). When it opens it
 * counts every saved credential, OS Keychain items saved before termiHub's key
 * index included (#6820): that count probes the keychain, so it runs only now
 * that the user has asked, and the message names the complete number.
 */
export function DeleteAllPasswordsDialog({ mode, ...control }: DeleteAllPasswordsDialogProps) {
  const [count, setCount] = useState<number | null>(null);
  const { open } = control;

  useEffect(() => {
    if (!open) return;
    let active = true;
    setCount(null);
    countAllSavedCredentials().then(
      (n) => {
        if (active) setCount(n);
      },
      (err: unknown) =>
        frontendLog("stored_data", `failed to count all saved passwords: ${errorMessage(err)}`)
    );
    return () => {
      active = false;
    };
  }, [open]);

  const run = useCallback(async () => {
    await deleteAllSavedCredentials();
  }, []);

  return (
    <StoredDataConfirm
      {...control}
      title="Delete all saved passwords?"
      message={count === 0 ? noSavedPasswordsMessage(mode) : deleteAllPasswordsMessage(mode, count)}
      confirmLabel="Delete all saved passwords"
      confirmDisabled={count === 0}
      run={run}
      testIdBase="stored-data-passwords-confirm"
    />
  );
}
