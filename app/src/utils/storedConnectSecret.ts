/**
 * The one rule for which stored secret a saved connection reads (#10060).
 *
 * Every way of opening a saved connection uses it: the sidebar connect and the
 * editor's Save and connect (through `resolveConnectSecret`), a restored tab
 * (`withStoredSecret`) and a workspace launch (`resolveStoredCredentials`), so
 * the paths cannot drift apart.
 *
 * - A connection with an auth method (SSH, Telnet, …) reads the secret of that
 *   method: a password, or a key passphrase.
 * - A type without one (FTP, RDP, VNC) signs in with its password (#10054).
 * - An anonymous FTP login needs no secret, so nothing is read.
 * - The "Save credentials" box (`savePassword`) decides whether a stored
 *   per-connection secret is read (#6963); a shared named credential
 *   (`credentialRef`, #3557) is always read.
 *
 * This module has no store or UI dependency and never prompts, so the store's
 * own launch code can use it too.
 */

import { resolveConnectionCredential } from "@/utils/resolveConnectionCredential";

/**
 * The auth method whose stored secret `settings` reads, or `undefined` when it
 * signs in without one (an anonymous FTP login).
 */
export function storedSecretAuthMethod(settings: Record<string, unknown>): string | undefined {
  const authMethod = settings.authMethod;
  if (typeof authMethod === "string" && authMethod) return authMethod;
  if (settings.anonymous === true) return undefined;
  return "password";
}

/** The shared named credential `settings` references, or `undefined`. */
function credentialRefOf(settings: Record<string, unknown>): string | undefined {
  const ref = settings.credentialRef;
  return typeof ref === "string" && ref.trim() ? ref : undefined;
}

/** Whether opening a connection with `settings` reads a stored secret. */
export function readsStoredSecret(settings: Record<string, unknown>): boolean {
  const authMethod = storedSecretAuthMethod(settings);
  return (
    (authMethod === "password" || authMethod === "key") &&
    (settings.savePassword === true || credentialRefOf(settings) !== undefined)
  );
}

/**
 * The stored secret of the saved connection `connectionId` with `settings`, or
 * `null` when it reads none or none is saved. Never prompts; a store that
 * cannot be read counts as nothing saved, so the connect asks as usual.
 */
export async function readStoredSecret(
  connectionId: string,
  settings: Record<string, unknown>,
  sourceFile?: string | null
): Promise<string | null> {
  if (!readsStoredSecret(settings)) return null;
  const resolution = await resolveConnectionCredential(
    connectionId,
    storedSecretAuthMethod(settings) ?? "password",
    settings.savePassword === true,
    credentialRefOf(settings),
    sourceFile
  );
  return resolution.usedStoredCredential && resolution.password ? resolution.password : null;
}
