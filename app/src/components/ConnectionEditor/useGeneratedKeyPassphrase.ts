/**
 * The connection editor's side of a generated key's passphrase (#7075): the
 * Generate dialog hands it over; Save writes it to the credential store as
 * the connection's key passphrase while "Save credentials" is on (#6963);
 * Save and connect and Test use it without asking again. It lives only in
 * this editor's memory and is never logged.
 */
import { t } from "@/i18n/catalog";
import { useCallback, useMemo, useRef } from "react";
import {
  generatedPassphraseFor,
  generatedPassphraseToStore,
  type GeneratedKeyPassphrase,
} from "@/components/DynamicForm/generatedKeyPassphrase";
import { storeCredential } from "@/services/api";
import { toastingSaveFailure } from "@/utils/credentialSaveFailure";
import { ensureCredentialStoreUnlocked } from "@/utils/ensureCredentialStoreUnlocked";
import { frontendLog } from "@/utils/frontendLog";

/** A saved connection as the editor's save returns it. */
export interface SavedPassphraseOwner {
  name: string;
  sourceFile?: string | null;
}

export interface GeneratedKeyPassphraseState {
  /** For the form: receives the passphrase a generated key was given. */
  onGenerated: (key: GeneratedKeyPassphrase) => void;
  /** The passphrase to connect or test with, when `settings` still use that key. */
  knownPassphrase: (settings: Record<string, unknown>) => string | undefined;
  /**
   * Before a save: unlock the store when the save will write the passphrase.
   * Resolves `false` when the save must stop, after handing `refuse` the
   * reason for the editor's footer (#9891).
   */
  prepareSave: (
    settings: Record<string, unknown>,
    refuse: (reason: string) => void
  ) => Promise<boolean>;
  /**
   * After a save landed under `persistedId`: write the passphrase while
   * "Save credentials" is on. A refused write shows a failure toast (#6964).
   */
  storeAfterSave: (
    settings: Record<string, unknown>,
    owner: SavedPassphraseOwner,
    persistedId: string | null
  ) => Promise<void>;
}

export function useGeneratedKeyPassphrase(): GeneratedKeyPassphraseState {
  const held = useRef<GeneratedKeyPassphrase | null>(null);

  const onGenerated = useCallback((key: GeneratedKeyPassphrase) => {
    held.current = key;
  }, []);

  const knownPassphrase = useCallback(
    (settings: Record<string, unknown>) => generatedPassphraseFor(held.current, settings),
    []
  );

  const prepareSave = useCallback(
    async (settings: Record<string, unknown>, refuse: (reason: string) => void) => {
      if (generatedPassphraseToStore(held.current, settings) === undefined) return true;
      if (await ensureCredentialStoreUnlocked({ authMethod: "", fieldSecrets: true })) return true;
      refuse(t("savedPasswords.editor.unlockToSavePassphrase"));
      return false;
    },
    []
  );

  const storeAfterSave = useCallback(
    async (
      settings: Record<string, unknown>,
      owner: SavedPassphraseOwner,
      persistedId: string | null
    ) => {
      const passphrase = generatedPassphraseToStore(held.current, settings);
      if (passphrase === undefined || persistedId === null) return;
      const write = toastingSaveFailure({ kind: "key_passphrase", name: owner.name }, () =>
        storeCredential(persistedId, "key_passphrase", passphrase, owner.sourceFile ?? null)
      );
      try {
        await write();
        frontendLog("connection_editor", "Saved the generated key's passphrase");
      } catch {
        // Already reported by the failure toast; the connection itself is saved.
      }
    },
    []
  );

  return useMemo(
    () => ({ onGenerated, knownPassphrase, prepareSave, storeAfterSave }),
    [onGenerated, knownPassphrase, prepareSave, storeAfterSave]
  );
}
