/**
 * Shared credential resolution utility.
 *
 * Resolves credentials from the credential store for SSH connections
 * before falling back to prompting the user.
 */

import { resolveCredential } from "@/services/api";
import { resolveNamedCredential } from "@/services/namedCredentials";
import { toCredentialReadError, type CredentialReadError } from "@/utils/credentialReadError";
import type { NamedCredentialMissing } from "@/types/generated/NamedCredentialMissing";

/** Result of resolving a credential from the store. */
export interface CredentialResolution {
  /** The resolved password/passphrase, or null if not found. */
  password: string | null;
  /** Whether the credential came from the store (vs. not found). */
  usedStoredCredential: boolean;
  /** Which credential type was looked up. */
  credentialType: "password" | "key_passphrase";
  /**
   * Set when the connection references a shared named credential (#3557) and
   * the lookup went to it. Callers must then never delete it on an auth
   * failure (other connections share it) nor store a prompted secret as a
   * per-connection one (it would never be read).
   */
  namedCredentialId?: string;
  /**
   * Set when the store could not be read (#6964): locked, an OS keychain that
   * denied access, or one that cannot be reached. `password` is then `null`,
   * but nothing says no secret is saved: the caller tells the user why it
   * asks (see `credentialReadNotice`).
   */
  readError?: CredentialReadError;
  /**
   * Set when the connection's shared credential gave no secret (#9754): it was
   * deleted, holds the other kind of secret, or has none saved. The caller's
   * prompt says why it asks and offers the fix (`sharedCredentialMissingNotice`).
   */
  sharedCredentialMissing?: NamedCredentialMissing;
}

/** Read `raw` as a usable secret: an empty string counts as not found. */
function toResolution(
  raw: string | null,
  credentialType: CredentialResolution["credentialType"],
  namedCredentialId: string | undefined
): CredentialResolution {
  const password = raw === "" ? null : raw;
  const resolution: CredentialResolution = {
    password,
    usedStoredCredential: password !== null,
    credentialType,
  };
  if (namedCredentialId) resolution.namedCredentialId = namedCredentialId;
  return resolution;
}

/**
 * Look up one secret. A store error resolves to no secret plus its typed
 * `readError` (#6964), never to a silent "not found".
 */
async function lookup(
  connectionId: string,
  credentialType: CredentialResolution["credentialType"],
  credentialRef: string | undefined,
  sourceFile: string | null | undefined
): Promise<CredentialResolution> {
  try {
    if (!credentialRef) {
      const raw = await resolveCredential(connectionId, credentialType, sourceFile);
      return toResolution(raw, credentialType, undefined);
    }
    const { secret, missing } = await resolveNamedCredential(credentialRef, credentialType);
    const resolution = toResolution(secret, credentialType, credentialRef);
    if (resolution.password === null) {
      // An empty secret is "nothing saved", whatever the backend said.
      resolution.sharedCredentialMissing = missing ?? { reason: "notFound" };
    }
    return resolution;
  } catch (err) {
    return {
      ...toResolution(null, credentialType, credentialRef),
      readError: toCredentialReadError(err),
    };
  }
}

/**
 * Attempt to resolve a credential from the credential store.
 *
 * One rule for every auth method (#6963): a stored per-connection secret is
 * used **if and only if** the connection's "Save credentials" box
 * (`savePassword`) is on.
 *
 * - `credentialRef` set (a shared named credential, #3557) → look up **only**
 *   that credential, for password and key auth, regardless of
 *   `savePassword`. The per-connection secret is never consulted, so a rotated
 *   shared secret cannot be shadowed by a stale per-connection copy.
 * - `savePassword === true` → `"password"` for password auth,
 *   `"key_passphrase"` for key auth.
 * - Otherwise (box off, agent auth) → skip, return null: the caller prompts.
 *
 * A store that cannot be read resolves to no secret with `readError` set
 * (#6964), so the caller prompts and says why.
 *
 * `sourceFile` is the external connection file the connection lives in
 * (omitted for the main store and for agents): per-connection secrets are
 * scoped by file (#3591).
 */
export async function resolveConnectionCredential(
  connectionId: string,
  authMethod: string,
  savePassword?: boolean,
  credentialRef?: string,
  sourceFile?: string | null
): Promise<CredentialResolution> {
  const ref = credentialRef?.trim() || undefined;
  const reads = savePassword === true || ref !== undefined;
  if (authMethod === "password" && reads) {
    return lookup(connectionId, "password", ref, sourceFile);
  }

  if (authMethod === "key" && reads) {
    return lookup(connectionId, "key_passphrase", ref, sourceFile);
  }

  // agent auth, or the Save box is off — no credential to resolve
  return { password: null, usedStoredCredential: false, credentialType: "password" };
}
