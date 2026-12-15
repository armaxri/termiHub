/**
 * The connection editor's view of a saved connection's own password and key
 * passphrase (#6965): whether each is saved — learned from the store's key
 * names, never by reading the value, so opening the editor raises no OS
 * keychain prompt — plus the ones the user cleared.
 *
 * It gives the password and passphrase the same "Saved in credential store ·
 * Clear / Undo" row the other stored secrets have (#4431). A clear is applied
 * by {@link StoredConnectionSecretsState.applyPendingClears} on Save.
 *
 * Turning "Save credentials" off removes the saved secrets on save in the
 * backend (#6963); the form shows that in the same row (see
 * `untickedSecrets`, #6978).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { StoredSecretsControl } from "@/components/DynamicForm/storedSecrets";
import { clearConnectionSecrets, listStoredConnectionSecrets } from "@/services/savedSecrets";
import type { StoredConnectionSecrets } from "@/types/generated/StoredConnectionSecrets";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

/** The names the control uses: the {@link StoredConnectionSecrets} keys. */
export type ConnectionSecretName = keyof StoredConnectionSecrets;

const NAMES: readonly ConnectionSecretName[] = ["password", "keyPassphrase"];
const NONE: StoredConnectionSecrets = { password: false, keyPassphrase: false };

export interface UseStoredConnectionSecretsOptions {
  /** The saved connection's or remote agent's id; `undefined` when new. */
  ownerId: string | undefined;
  /** The saved connection's external file (#3591), else `null`. */
  sourceFile: string | null;
  /** The credential store's storage mode (`undefined` while unknown). */
  storeMode: string | undefined;
  /** The credential store's lock status (`undefined` while unknown). */
  storeStatus: string | undefined;
}

export interface StoredConnectionSecretsState {
  /** The row control for the password / passphrase (`undefined` = nothing saved). */
  control: StoredSecretsControl | undefined;
  /** Whether the user cleared a saved password or passphrase. */
  hasPendingClears: boolean;
  /**
   * Remove the cleared secrets from the credential store. Call on Save, before
   * persisting; rejects with the store's reason when it refuses.
   */
  applyPendingClears: () => Promise<void>;
}

/** The names among {@link NAMES} that `secrets` marks. */
function namesOf(secrets: StoredConnectionSecrets): ConnectionSecretName[] {
  return NAMES.filter((n) => secrets[n]);
}

export function useStoredConnectionSecrets({
  ownerId,
  sourceFile,
  storeMode,
  storeStatus,
}: UseStoredConnectionSecretsOptions): StoredConnectionSecretsState {
  const [stored, setStored] = useState<StoredConnectionSecrets | null>(null);
  const [cleared, setCleared] = useState<StoredConnectionSecrets>(NONE);

  const readable = !!ownerId && storeMode !== undefined && storeMode !== "none";
  useEffect(() => {
    if (!readable || !ownerId) {
      setStored(null);
      return;
    }
    let cancelled = false;
    listStoredConnectionSecrets(ownerId, sourceFile)
      .then((found) => {
        if (!cancelled) setStored(found ?? null);
      })
      .catch((err: unknown) => {
        frontendLog("connection_editor", `Saved secret names unavailable: ${errorMessage(err)}`);
        if (!cancelled) setStored(null);
      });
    return () => {
      cancelled = true;
    };
    // `storeStatus` re-reads after an unlock (or hides the rows after a lock).
  }, [readable, ownerId, sourceFile, storeStatus]);

  const control = useMemo((): StoredSecretsControl | undefined => {
    const names = stored ? namesOf(stored) : [];
    if (names.length === 0) return undefined;
    return {
      stored: names,
      cleared: namesOf(cleared),
      onClear: (name) => setCleared((c) => ({ ...c, [name]: true })),
      onUndo: (name) => setCleared((c) => ({ ...c, [name]: false })),
    };
  }, [stored, cleared]);

  const pending: StoredConnectionSecrets = useMemo(
    () => ({
      password: !!stored?.password && cleared.password,
      keyPassphrase: !!stored?.keyPassphrase && cleared.keyPassphrase,
    }),
    [stored, cleared]
  );
  const hasPendingClears = pending.password || pending.keyPassphrase;

  const applyPendingClears = useCallback(async () => {
    if (!ownerId || !hasPendingClears) return;
    await clearConnectionSecrets(ownerId, pending, sourceFile);
    setStored((s) =>
      s
        ? {
            password: s.password && !pending.password,
            keyPassphrase: s.keyPassphrase && !pending.keyPassphrase,
          }
        : s
    );
    setCleared(NONE);
  }, [ownerId, hasPendingClears, pending, sourceFile]);

  return { control, hasPendingClears, applyPendingClears };
}
