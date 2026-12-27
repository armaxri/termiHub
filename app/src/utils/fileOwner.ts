import type { FileOwner } from "@/types/generated/FileOwner";

/**
 * Helpers for the "Change owner" dialog (#8318): describing who owns an entry
 * and reading what the user typed for the new owner.
 */

/** A new owner or group: a numeric id, a name, or `null` to keep it. */
export type OwnerValue = number | string | null;

/** Which side of the owner a field changes. */
export type OwnerFieldKind = "user" | "group";

/** The largest id a 32-bit `uid_t`/`gid_t` holds. */
const MAX_ID = 0xffff_ffff;

/**
 * A user or group name as Unix accepts it: a letter, digit, `_` or `.` first
 * (never `-`, which reads as an option) and no spaces, colons or slashes. An
 * all-digit text is an id, never a name.
 */
const NAME = /^[A-Za-z0-9_.][A-Za-z0-9_.@-]*\$?$/;

/**
 * Read one owner field: blank keeps that side (`null`); digits are an id; any
 * other text is a name, accepted only when the backend can resolve names.
 * `error` says what is wrong with the text, `null` when it is fine.
 */
export function parseOwnerField(
  text: string,
  kind: OwnerFieldKind,
  acceptsNames: boolean
): { value: OwnerValue; error: string | null } {
  const trimmed = text.trim();
  if (trimmed === "") return { value: null, error: null };
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    return n <= MAX_ID
      ? { value: n, error: null }
      : { value: null, error: `A ${kind} ID is at most ${MAX_ID}.` };
  }
  if (!acceptsNames) {
    return { value: null, error: `Type the numeric ${kind} ID.` };
  }
  return NAME.test(trimmed)
    ? { value: trimmed, error: null }
    : { value: null, error: `Type a ${kind} name or a numeric ID.` };
}

/** One side of an owner: "arne (1001)", "1001", or "unknown". */
function describeSide(name: string | null, id: number | null): string {
  if (name !== null && id !== null) return `${name} (${id})`;
  return name ?? (id !== null ? String(id) : "unknown");
}

/**
 * Who owns an entry now, as the dialog shows it: "Now: arne (1001) / staff
 * (20)". Says so when the backend did not report the owner.
 */
export function describeOwner(owner: FileOwner | null | undefined): string {
  if (!owner || (owner.uid === null && owner.gid === null && !owner.user && !owner.group)) {
    return "The current owner isn't known.";
  }
  return `Now: ${describeSide(owner.user, owner.uid)} / ${describeSide(owner.group, owner.gid)}`;
}

/**
 * A session's owner change as numeric ids (#8318): a session's backend takes
 * ids only, so a name is refused with what to type instead. The dialog never
 * offers names there; this guards every caller (sidebar, transfer pane #9610).
 */
export function numericOwnerIds(
  user: OwnerValue,
  group: OwnerValue
): { uid: number | null; gid: number | null } {
  if (typeof user === "string" || typeof group === "string") {
    throw new Error("This connection can't look up user or group names: type the numeric ID.");
  }
  return { uid: user, gid: group };
}
