/**
 * The passphrase of a key made with "Generate new key…" (#7075).
 *
 * The user types the new key's passphrase twice in the Generate dialog. It is
 * handed to the connection editor instead of being dropped, so the first
 * connect does not ask for it again. It follows the connection's own "Save
 * credentials" rule (#6963): it is written to the credential store as the
 * connection's key passphrase only while that box is on; otherwise it lives
 * in the editor's memory and is used for this editor's Save and connect (and
 * Test) only. It is never logged or shown.
 */
import { createContext, useContext } from "react";

/** A generated key's path and the passphrase it was given. */
export interface GeneratedKeyPassphrase {
  keyPath: string;
  passphrase: string;
}

/**
 * What the Generate dialog needs from the form around it, so it can hand the
 * passphrase over and say what happens to it.
 */
export interface KeyPassphraseHandoff {
  /** The connection's "Save credentials" box is on. */
  saveCredentials: boolean;
  /**
   * Turns "Save credentials" on, so the passphrase is saved with the
   * connection (the opt-in). `undefined` when the box cannot be ticked here:
   * no credential store is set up, or the form shows no such box.
   */
  turnOnSaveCredentials?: () => void;
  /** Receives the new key's path and its (non-empty) passphrase. */
  onGenerated: (key: GeneratedKeyPassphrase) => void;
}

/** Provided by the connection form; `null` where nothing takes the passphrase. */
export const KeyPassphraseHandoffContext = createContext<KeyPassphraseHandoff | null>(null);

/** The form's passphrase hand-off, or `null` outside a connection form that takes it. */
export function useKeyPassphraseHandoff(): KeyPassphraseHandoff | null {
  return useContext(KeyPassphraseHandoffContext);
}

/** The success line under a generated key with a passphrase. */
export function generatedPassphraseNote(saveCredentials: boolean): string {
  return saveCredentials
    ? "The passphrase is saved with this connection when you save it."
    : "The passphrase is not saved. Save and connect here uses it; later connects ask for it.";
}

function text(settings: Record<string, unknown>, key: string): string {
  const value = settings[key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The generated key's passphrase when `settings` still sign in with that key:
 * key auth, the same key path, and no shared named credential (whose own
 * passphrase applies, #3557). Otherwise `undefined`.
 */
export function generatedPassphraseFor(
  held: GeneratedKeyPassphrase | null,
  settings: Record<string, unknown>
): string | undefined {
  if (!held || held.passphrase === "") return undefined;
  if (settings.authMethod !== "key" || text(settings, "credentialRef") !== "") return undefined;
  const keyPath = text(settings, "keyPath");
  return keyPath !== "" && keyPath === held.keyPath.trim() ? held.passphrase : undefined;
}

/**
 * The generated passphrase to write to the credential store on save: only
 * while "Save credentials" is on (#6963). Otherwise `undefined`.
 */
export function generatedPassphraseToStore(
  held: GeneratedKeyPassphrase | null,
  settings: Record<string, unknown>
): string | undefined {
  return settings.savePassword === true ? generatedPassphraseFor(held, settings) : undefined;
}
