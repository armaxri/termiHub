/**
 * Shared credential-store unlock gate.
 *
 * Every connect path that may resolve a stored credential must first ensure the
 * credential store is unlocked. Before this helper the same check was duplicated
 * across four call sites (sidebar `ConnectionList`, `AgentNode`, `AgentErrorTab`,
 * workspace launch) and was missing entirely on `ConnectionEditor`'s
 * "Save and connect" path — see the credential-store audit gaps G1/G2/G3 (#1144).
 *
 * Centralising the gate guarantees the check runs *before* `resolveCredential`,
 * so the unlock dialog is the primary trigger rather than the after-the-fact
 * `credential-store-unlock-needed` event (G2).
 */

import { useAppStore } from "@/store/appStore";
import { frontendLog } from "@/utils/frontendLog";
import type { UnlockWaiter } from "@/store/slices/credentialStoreSlice";

/** Inputs the gate needs to decide whether a stored credential is involved. */
export interface UnlockGateOptions {
  /** The connection's auth method (`"password"`, `"key"`, `"agent"`, …). */
  authMethod: string;
  /**
   * The connection's "Save credentials" box (#6963). A stored password or
   * passphrase is read only when it is on. Omitted means the caller reads a
   * stored password without a box (e.g. a remote-desktop password lookup).
   */
  savePassword?: boolean;
  /**
   * A shared named credential the connection references (#3557). Key auth
   * with a reference always reads the stored passphrase.
   */
  credentialRef?: string;
  /**
   * The connect or save reads or writes the connection's stored schema
   * secrets other than `password` (#4429) — e.g. a VNC SSH-tunnel password —
   * so it needs the store whatever the auth method.
   */
  fieldSecrets?: boolean;
  /**
   * The connection that is waiting on the unlock, so the dialog can name it
   * (#5684). Omitted keeps the dialog's generic text.
   */
  waitingConnection?: WaitingConnection;
}

/** Identity of a connection waiting on the unlock dialog (#5684). */
export interface WaitingConnection {
  /** The connection's name. */
  name: string;
  /** Display name of its connection type (e.g. `"SSH"`), when known. */
  transport?: string;
}

/**
 * The dialog's waiter for these options: which connection is waiting and
 * which stored secret it reads — a key passphrase for key auth, otherwise a
 * password (stored field secrets such as a tunnel password are passwords).
 */
function unlockWaiter(opts: UnlockGateOptions): UnlockWaiter | undefined {
  const waiting = opts.waitingConnection;
  if (!waiting?.name) return undefined;
  const secret = opts.authMethod === "key" && !opts.fieldSecrets ? "passphrase" : "password";
  return {
    name: waiting.name,
    ...(waiting.transport ? { transport: waiting.transport } : {}),
    secret,
  };
}

/**
 * Whether the given auth method resolves a secret from the credential store.
 *
 * - `password` auth reads a stored password unless `savePassword` is `false`.
 * - `key` auth only reads a stored passphrase when `savePassword` is set.
 * - Password or key auth with a shared named credential reference always reads it.
 * - Stored schema field secrets (`fieldSecrets`) always need the store.
 * - Everything else (agent auth, Save box off) needs no stored secret.
 */
function needsStoredCredential({
  authMethod,
  savePassword,
  credentialRef,
  fieldSecrets,
}: UnlockGateOptions): boolean {
  const shared = Boolean(credentialRef?.trim());
  return (
    Boolean(fieldSecrets) ||
    (authMethod === "password" && (savePassword !== false || shared)) ||
    (authMethod === "key" && (Boolean(savePassword) || shared))
  );
}

/**
 * Whether a connect with these options would have to unlock the credential
 * store first: it reads a stored secret and the store is locked behind a
 * master password. An unattended connect (a scheduled run, #3527) cannot ask
 * for the master password, so it checks this instead of
 * {@link ensureCredentialStoreUnlocked} and skips when it is `true`.
 */
export function credentialStoreNeedsUnlock(opts: UnlockGateOptions): boolean {
  if (!needsStoredCredential(opts)) return false;
  const { credentialStoreStatus } = useAppStore.getState();
  return (
    credentialStoreStatus?.mode === "master_password" && credentialStoreStatus?.status === "locked"
  );
}

/**
 * Ensure the credential store is unlocked before a connect resolves its stored
 * credential.
 *
 * When the store is in `master_password` mode and `locked`, and the auth method
 * needs a stored secret, this opens the unlock dialog via `requestUnlock()` and
 * awaits the outcome. In every other case it is a no-op that returns `true`.
 *
 * @returns `true` when the caller should proceed (store not locked, no stored
 *   credential involved, or the user successfully unlocked); `false` when the
 *   user dismissed the unlock dialog and the connect should abort.
 */
export async function ensureCredentialStoreUnlocked(opts: UnlockGateOptions): Promise<boolean> {
  if (credentialStoreNeedsUnlock(opts)) {
    const { requestUnlock } = useAppStore.getState();
    frontendLog("credential", "connect gate: store locked, requesting unlock before resolve");
    const waiter = unlockWaiter(opts);
    const unlocked = await requestUnlock(waiter ? { waiter } : undefined);
    if (!unlocked) {
      frontendLog("credential", "connect gate: unlock dismissed, aborting connect");
      return false;
    }
  }

  return true;
}

/**
 * How {@link ensureCredentialStoreUnlockedForConnect} settled: go on and read
 * the stored credential (`"unlocked"`, also when no unlock was needed), go on
 * WITHOUT it and prompt for the secret instead (`"skipped"`, the store stays
 * locked), or stop the connect (`"canceled"`).
 */
export type ConnectUnlockOutcome = "unlocked" | "skipped" | "canceled";

/**
 * The unlock gate for a connect that can fall through to its interactive
 * password prompt (#5188). Like {@link ensureCredentialStoreUnlocked}, but the
 * dialog also offers "Connect without saved password": that settles
 * `"skipped"`, and the caller must then skip the stored credential, prompt,
 * and store nothing (the store is still locked). Dismissing the dialog
 * (Escape/×) settles `"canceled"`.
 */
export async function ensureCredentialStoreUnlockedForConnect(
  opts: UnlockGateOptions
): Promise<ConnectUnlockOutcome> {
  if (!credentialStoreNeedsUnlock(opts)) return "unlocked";
  const { requestUnlockOutcome } = useAppStore.getState();
  frontendLog("credential", "connect gate: store locked, requesting unlock before resolve");
  const waiter = unlockWaiter(opts);
  const outcome = await requestUnlockOutcome({
    connectFallback: true,
    ...(waiter ? { waiter } : {}),
  });
  if (outcome === "skipped") {
    frontendLog("credential", "connect gate: connecting without the saved credential");
  } else if (outcome === "canceled") {
    frontendLog("credential", "connect gate: unlock dismissed, aborting connect");
  }
  return outcome;
}
