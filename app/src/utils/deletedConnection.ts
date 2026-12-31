import { t, tf } from "@/i18n/catalog";

/** A generated id: it says nothing to the user. */
const OPAQUE_ID = /^[0-9a-f-]{16,}$|^conn-\d+$/i;

/**
 * What to call a connection that no longer exists but is still referenced by a
 * schedule or a trigger (#6024). Connection ids are folder paths, so the last
 * part is the name it had.
 */
export function deletedConnectionLabel(id: string): string {
  const name = deletedConnectionName(id);
  return name === null ? t("connection.deleted") : tf("connection.deletedNamed", { name });
}

/**
 * The name a deleted connection had, from its id (the last part of its folder
 * path), or `null` when the id is generated and says nothing to the user.
 */
export function deletedConnectionName(id: string): string | null {
  const name = id.split("/").pop()?.trim() ?? "";
  return name === "" || OPAQUE_ID.test(name) ? null : name;
}
