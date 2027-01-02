import { useCallback } from "react";
import { t } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import { getRecoveryWarnings } from "@/services/storage";
import { frontendLog } from "@/utils/frontendLog";
import {
  onCredentialStoreLocked,
  onCredentialStoreUnlocked,
  onCredentialStoreStatusChanged,
  onCredentialStoreUnlockNeeded,
  onRecoveryWarningsAvailable,
  type UnlockNeededRequest,
} from "@/services/events";
import { startService } from "@/hooks/useServiceNextStep";
import { resolveUnlockNeededOwner } from "@/utils/unlockNeededOwner";
import { unlockThenStartService } from "@/utils/unlockThenStartService";
import { errorMessage } from "@/utils/errorMessage";
import { useTauriSubscription } from "./useTauriListener";

/**
 * Show warnings the backend produced after startup. Unlocking the store scopes
 * saved passwords per connection file (#3591), which may yield a one-time
 * notice about connections that shared a saved password. A store found corrupt
 * and recovered while the app runs announces its warning itself (#7336).
 */
function showNewRecoveryWarnings(): void {
  getRecoveryWarnings()
    .then((warnings) => {
      if (warnings.length === 0) return;
      useAppStore.setState((s) => ({
        recoveryWarnings: [...s.recoveryWarnings, ...warnings],
        recoveryDialogOpen: true,
      }));
    })
    .catch((err: unknown) => {
      frontendLog("credential_store", `Failed to load recovery warnings: ${errorMessage(err)}`);
    });
}

/**
 * Hook that listens for credential store events from the backend
 * and updates the store accordingly.
 */
export function useCredentialStoreEvents(): void {
  const setCredentialStoreStatus = useAppStore((s) => s.setCredentialStoreStatus);
  const loadCredentialStoreStatus = useAppStore((s) => s.loadCredentialStoreStatus);
  const setUnlockDialogOpen = useAppStore((s) => s.setUnlockDialogOpen);
  const requestUnlock = useAppStore((s) => s.requestUnlock);
  const resolveUnlock = useAppStore((s) => s.resolveUnlock);
  const setCredentialLockReason = useAppStore((s) => s.setCredentialLockReason);

  // When the store locks, refresh status. Do NOT open the unlock dialog
  // proactively — only do so when credentials are actually needed (see the
  // unlock-needed handler below). On an inactivity auto-lock (auto=true),
  // show a low-key toast so the user knows why the next connect re-prompts
  // (#1144). A manual lock (auto=false) is already confirmed by the
  // indicator, so it stays silent to avoid a double-toast. The reason is kept
  // so the unlock dialog and the status-bar chip can name an idle lock (#10128).
  useTauriSubscription(
    onCredentialStoreLocked,
    (auto) => {
      setCredentialLockReason(auto ? "idle" : "manual");
      loadCredentialStoreStatus();
      if (auto) {
        // toast-policy: background — the store locked itself while the user was away
        toast.success(t("savedPasswords.autoLocked"));
      }
    },
    "credential_store"
  );

  useTauriSubscription(
    onCredentialStoreUnlocked,
    () => {
      // Resolve any pending requestUnlock() promise first, so callers that are
      // awaiting it can continue before the dialog closes.
      resolveUnlock(true);
      setCredentialLockReason(null);
      loadCredentialStoreStatus();
      setUnlockDialogOpen(false);
      showNewRecoveryWarnings();
    },
    "credential_store"
  );

  const onUnlockNeeded = useCallback(
    (request: UnlockNeededRequest | null) => {
      const owner = resolveUnlockNeededOwner(request);
      if (owner.kind === "service") {
        void unlockThenStartService(owner.service, () => startService(owner.service));
        return;
      }
      void requestUnlock({ waiter: owner.waiter });
    },
    [requestUnlock]
  );

  useTauriSubscription(
    onCredentialStoreStatusChanged,
    setCredentialStoreStatus,
    "credential_store"
  );

  // A store was recovered after startup (#7336): connections may be gone from
  // the list, so say why now rather than at the next unlock or restart.
  useTauriSubscription(onRecoveryWarningsAvailable, showNewRecoveryWarnings, "credential_store");

  // Open the unlock dialog only when a credential access is attempted
  // while the store is locked (demand-driven unlock), naming what asked
  // (#9318). A file server is started again once unlocked; a read whose
  // owner cannot be named gets a neutral line and starts nothing.
  useTauriSubscription(onCredentialStoreUnlockNeeded, onUnlockNeeded, "credential_store");
}
