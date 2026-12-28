import { tf } from "@/i18n/catalog";
import type { NamedCredentialEntry } from "@/types/generated/NamedCredentialEntry";
import { quoteName } from "@/utils/joinWords";

/** What an empty name is told, on the Name field and as Create's off reason (#9756). */
export const SHARED_CREDENTIAL_NAME_REQUIRED = "Enter a name.";

/**
 * Why `name` cannot be the name of credential `id`: another credential
 * already has it (compared without case), or `null` when it is free. Rename
 * passes the renamed credential's id, create an id no credential has (`""`),
 * so both check the same way (#9756).
 */
export function sharedCredentialNameError(
  entries: readonly NamedCredentialEntry[],
  id: string,
  name: string
): string | null {
  const lower = name.trim().toLowerCase();
  const taken = entries.some(
    (e) => e.credential.id !== id && e.credential.name.trim().toLowerCase() === lower
  );
  return taken ? tf("savedPasswords.shared.nameTaken", { name: quoteName(name.trim()) }) : null;
}
