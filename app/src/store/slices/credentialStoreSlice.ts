import { StateCreator } from "zustand";

import type { AppState } from "../appStore";
import type { CredentialStorageMode, CredentialStoreStatusInfo } from "@/types/credential";
import { getCredentialStoreStatus as apiGetCredentialStoreStatus } from "@/services/api";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";

/**
 * Credential-store domain slice (appStore god-module split via
 * #2881): the credential-store status snapshot plus the promise-based master-
 * password unlock dialog — the open/closed flag, the list of pending
 * {@link CredentialStoreSlice.requestUnlock} resolvers, and the
 * load/set/request/resolve actions that drive them. `requestUnlock` returns a
 * promise that settles `true` when the store is unlocked or `false` when the
 * user cancels/skips the dialog; multiple concurrent connect flows can await it
 * and all settle on the single dialog exit. Extracted verbatim from the
 * monolithic root store as a behavior-preserving Zustand slice — every action
 * still receives the shared `set`/`get` typed against the full {@link AppState},
 * so the public store shape and behavior are unchanged. Mirrors the SSH tunnel
 * slice (#2077) and the password-prompt / dialogs / session-history / etc.
 * slices.
 *
 * A connect can ask for the dialog with a fall-through (#5188): the dialog then
 * offers "Connect without saved password", which settles the request
 * `"skipped"` — the connect goes on to its interactive prompt with the store
 * still locked — instead of `"canceled"`.
 */

/**
 * How an unlock request settled: the store is unlocked, the user chose to
 * connect without the saved credential (only offered to a request made with
 * `connectFallback`, #5188), or the user dismissed the dialog.
 */
export type UnlockOutcome = "unlocked" | "skipped" | "canceled";

/**
 * What waits on the unlock dialog, so the dialog can say what asked: a connect
 * (#5684, "Unlock to connect to prod-db (SSH) with its saved password.") or a
 * service start (#9318, "Unlock to start the file server “share” with its
 * saved password.").
 */
export interface UnlockWaiter {
  /**
   * The connection's or service's name. Empty for a background read whose
   * owner has no name: the dialog then says a background task asked.
   */
  name: string;
  /** Display name of its connection type (e.g. `"SSH"`), when known. */
  transport?: string;
  /** Which stored secret it reads: a password or a key passphrase. */
  secret: "password" | "passphrase";
  /** A service waiting to start (#9318); omitted for a connect. */
  service?: "fileServer" | "tunnel";
}

/** Options for {@link CredentialStoreSlice.requestUnlockOutcome}. */
export interface UnlockRequestOptions {
  /**
   * The request comes from a connect that can go on without the stored
   * credential by prompting for it (#5188): the dialog offers "Connect without
   * saved password" next to Unlock.
   */
  connectFallback?: boolean;
  /** The connect that is waiting, so the dialog can name it (#5684). */
  waiter?: UnlockWaiter;
}

/**
 * How the first-use credential-storage chooser settled (#5187): the store the
 * user picked (already switched to, or for `"none"` recorded as "Don't save"),
 * or `"canceled"` — nothing was chosen or saved, and the next save asks again.
 */
export type StorageChoiceOutcome = CredentialStorageMode | "canceled";

/**
 * Why the chooser was opened (#5825): `"save"` when ticking a save control
 * asked where to keep the secret — dismissing it then means "don't save this
 * password" and says so — or `"setup"` for a plain "set up storage" action.
 */
export type StorageChoicePurpose = "save" | "setup";

/**
 * Why the master-password store last locked (#10128): the auto-lock timer
 * (`"idle"`) or anything else — Lock now, a mode switch, the locked start
 * (`"manual"`). The unlock dialog and the status-bar chip name an idle lock.
 */
export type CredentialLockReason = "idle" | "manual";

export interface CredentialStoreSlice {
  // Credential store
  credentialStoreStatus: CredentialStoreStatusInfo | null;
  setCredentialStoreStatus: (status: CredentialStoreStatusInfo) => void;
  /**
   * Why the store last locked (#10128); `null` before any lock event and once
   * it is unlocked again.
   */
  credentialLockReason: CredentialLockReason | null;
  setCredentialLockReason: (reason: CredentialLockReason | null) => void;
  loadCredentialStoreStatus: () => Promise<void>;
  unlockDialogOpen: boolean;
  setUnlockDialogOpen: (open: boolean) => void;
  /**
   * Pending resolvers for in-flight requestUnlock() calls. Internal — settled by
   * resolveUnlock(). Held as a list so that concurrent connect flows each awaiting
   * requestUnlock() all settle on a single dialog exit; a single resolver would
   * be overwritten by the second caller, wedging the first connect forever.
   */
  unlockResolvers: ((outcome: UnlockOutcome) => void)[];
  /**
   * Whether the open dialog offers "Connect without saved password": some
   * pending request was made with `connectFallback` (#5188).
   */
  unlockConnectFallback: boolean;
  /**
   * The connects waiting on the open dialog, in request order and without
   * duplicates (#5684). Empty for a plain unlock (the status-bar lock).
   */
  unlockWaiters: UnlockWaiter[];
  /**
   * Opens the unlock dialog and returns a Promise that resolves to `true` when the
   * store is successfully unlocked, or `false` when the user cancels. Callers
   * can `await` this before proceeding with a credential-dependent action.
   */
  requestUnlock: (opts?: Pick<UnlockRequestOptions, "waiter">) => Promise<boolean>;
  /**
   * Opens the unlock dialog and resolves to how it settled (#5188). With
   * `connectFallback` the dialog also offers "Connect without saved password",
   * which settles `"skipped"`.
   */
  requestUnlockOutcome: (opts?: UnlockRequestOptions) => Promise<UnlockOutcome>;
  /**
   * Settles (and clears) every pending unlock request. `true`/`false` are
   * `"unlocked"`/`"canceled"`. Idempotent.
   */
  resolveUnlock: (outcome: boolean | UnlockOutcome) => void;
  /**
   * "Connect without saved password" (#5188): settle every pending request
   * `"skipped"` and close the dialog. The store stays locked.
   */
  skipUnlock: () => void;
  /** Whether the first-use credential-storage chooser is open (#5187). */
  storageChooserOpen: boolean;
  /**
   * Pending resolvers for in-flight {@link CredentialStoreSlice.requestStorageChoice}
   * calls. Internal — settled by `resolveStorageChoice()`. A list, so two save
   * flows waiting at once both settle on the single chooser exit.
   */
  storageChooserResolvers: ((outcome: StorageChoiceOutcome) => void)[];
  /**
   * Why the open chooser was asked for (#5825). `"save"` wins while any
   * waiting request is a save, so its dismiss action names the dropped save.
   */
  storageChooserPurpose: StorageChoicePurpose;
  /**
   * Open the first-use credential-storage chooser (#5187) and resolve to how
   * it settled. The chooser itself switches the store (or records "Don't
   * save") before settling, so a caller that gets a store mode back can save.
   * `purpose` (default `"setup"`) words the chooser's dismiss action (#5825).
   */
  requestStorageChoice: (purpose?: StorageChoicePurpose) => Promise<StorageChoiceOutcome>;
  /** Settle (and clear) every pending chooser request and close it. Idempotent. */
  resolveStorageChoice: (outcome: StorageChoiceOutcome) => void;
}

/** Append `waiter` unless the same connect or service is already listed (#5684). */
function addWaiter(waiters: UnlockWaiter[], waiter: UnlockWaiter | undefined): UnlockWaiter[] {
  if (!waiter) return waiters;
  const listed = waiters.some(
    (w) =>
      w.name === waiter.name &&
      w.transport === waiter.transport &&
      w.secret === waiter.secret &&
      w.service === waiter.service
  );
  return listed ? waiters : [...waiters, waiter];
}

export const createCredentialStoreSlice: StateCreator<AppState, [], [], CredentialStoreSlice> = (
  set,
  get
) => ({
  // Credential store
  credentialStoreStatus: null,
  setCredentialStoreStatus: (status) => set({ credentialStoreStatus: status }),
  credentialLockReason: null,
  setCredentialLockReason: (reason) => set({ credentialLockReason: reason }),
  loadCredentialStoreStatus: async () => {
    try {
      const status = await apiGetCredentialStoreStatus();
      set({ credentialStoreStatus: status });
    } catch (err) {
      frontendLog("app_store", `Failed to load credential store status: ${errorMessage(err)}`);
    }
  },
  unlockDialogOpen: false,
  setUnlockDialogOpen: (open) => {
    const prevOpen = get().unlockDialogOpen;
    set({ unlockDialogOpen: open });
    // If the dialog was closed without a prior resolveUnlock() call (the user
    // dismissed it with Escape/×/Cancel), cancel any pending request.
    if (prevOpen && !open) {
      get().resolveUnlock(false);
    }
  },
  unlockResolvers: [],
  unlockConnectFallback: false,
  unlockWaiters: [],
  requestUnlock: (opts) =>
    get()
      .requestUnlockOutcome(opts?.waiter ? { waiter: opts.waiter } : undefined)
      .then((outcome) => outcome === "unlocked"),
  requestUnlockOutcome: (opts) =>
    new Promise<UnlockOutcome>((resolve) => {
      // Append rather than replace: two concurrent connect flows may both await
      // requestUnlock() before the dialog resolves. Every awaiting caller must
      // settle on the single dialog exit — overwriting a single resolver
      // would leave the earlier connect wedged forever.
      // The fall-through is offered while any waiting connect can take it; a
      // waiter that cannot (e.g. a Settings action) reads "skipped" as a cancel.
      set((state) => ({
        unlockDialogOpen: true,
        unlockResolvers: [...state.unlockResolvers, resolve],
        unlockConnectFallback: state.unlockConnectFallback || Boolean(opts?.connectFallback),
        unlockWaiters: addWaiter(state.unlockWaiters, opts?.waiter),
      }));
    }),
  resolveUnlock: (outcome) => {
    const { unlockResolvers } = get();
    if (unlockResolvers.length === 0) return;
    const settled: UnlockOutcome =
      outcome === true ? "unlocked" : outcome === false ? "canceled" : outcome;
    // Clear first so a re-entrant resolveUnlock() (e.g. the unlocked event and a
    // dialog-close both firing) is a harmless no-op — every promise settles once.
    set({ unlockResolvers: [], unlockConnectFallback: false, unlockWaiters: [] });
    for (const resolve of unlockResolvers) {
      resolve(settled);
    }
  },
  skipUnlock: () => {
    // Settle first, so the close below finds nothing left to cancel.
    get().resolveUnlock("skipped");
    get().setUnlockDialogOpen(false);
  },
  storageChooserOpen: false,
  storageChooserResolvers: [],
  storageChooserPurpose: "setup",
  requestStorageChoice: (purpose = "setup") =>
    new Promise<StorageChoiceOutcome>((resolve) => {
      set((state) => ({
        storageChooserOpen: true,
        storageChooserResolvers: [...state.storageChooserResolvers, resolve],
        storageChooserPurpose:
          state.storageChooserOpen && state.storageChooserPurpose === "save" ? "save" : purpose,
      }));
    }),
  resolveStorageChoice: (outcome) => {
    const { storageChooserResolvers } = get();
    // Clear first so a re-entrant call (a choice and the close both firing)
    // is a no-op — every promise settles once.
    // The purpose stays as it was, so the closing dialog keeps its wording;
    // the next request sets it afresh.
    set({ storageChooserOpen: false, storageChooserResolvers: [] });
    for (const resolve of storageChooserResolvers) {
      resolve(outcome);
    }
  },
});
