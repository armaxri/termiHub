/**
 * Helpers for converting between the three representations of a Unix file mode
 * used by the file browser's permissions editor:
 *
 * - the 9-char `rwxrwxrwx` string the backend returns on a {@link FileEntry}
 *   (`FileEntry.permissions`),
 * - the numeric mode (the low 12 bits — the nine permission bits plus the
 *   setuid/setgid/sticky bits) the backend's chmod command expects, and
 * - the 3- or 4-digit octal string shown in and typed into the editor.
 *
 * The backend renders setuid, setgid and sticky `ls`-style in the execute
 * position (`s`/`S`, `t`/`T`), so the editor pre-fills the full 12-bit mode
 * from the row's string and never silently clears those bits (#6649).
 */

/** One permission class (owner / group / other) as three booleans. */
export interface PermissionClass {
  read: boolean;
  write: boolean;
  execute: boolean;
}

/** A full permission set across the three classes. */
export interface PermissionTriple {
  owner: PermissionClass;
  group: PermissionClass;
  other: PermissionClass;
}

/** The setuid bit. */
export const SETUID = 0o4000;
/** The setgid bit. */
export const SETGID = 0o2000;
/** The sticky bit. */
export const STICKY = 0o1000;
/** All three special bits. */
export const SPECIAL_BITS = SETUID | SETGID | STICKY;

/**
 * Per class: the read/write/execute bits, the special bit folded into its
 * execute position, and the `ls` letter for it (lowercase = execute also set).
 */
const CLASS_BITS: Array<[number, number, number, number, string]> = [
  [0o400, 0o200, 0o100, SETUID, "s"],
  [0o040, 0o020, 0o010, SETGID, "s"],
  [0o004, 0o002, 0o001, STICKY, "t"],
];

/**
 * Parse a 9-char `ls`-style permission string (as produced by the backend) into
 * its numeric mode, including setuid/setgid/sticky: `s`/`t` mean special bit plus
 * execute, `S`/`T` mean special bit without execute. A leading file-type char
 * (e.g. the `d` of `drwxr-xr-x`) is tolerated and ignored. Returns `null` when the
 * string is too short or has an unexpected shape, so the caller can fall back.
 */
export function parsePermissionString(perms: string): number | null {
  // Drop a leading type char if the string is 10 chars (e.g. "drwxr-xr-x").
  const body = perms.length === 10 ? perms.slice(1) : perms;
  if (body.length !== 9) return null;

  let mode = 0;
  for (let i = 0; i < 3; i++) {
    const [r, w, x, special, letter] = CLASS_BITS[i];
    const [rc, wc, xc] = [body[i * 3], body[i * 3 + 1], body[i * 3 + 2]];
    if (rc === "r") mode |= r;
    else if (rc !== "-") return null;
    if (wc === "w") mode |= w;
    else if (wc !== "-") return null;
    if (xc === "x") mode |= x;
    else if (xc === letter) mode |= x | special;
    else if (xc === letter.toUpperCase()) mode |= special;
    else if (xc !== "-") return null;
  }
  return mode;
}

/**
 * Format a numeric mode as its 9-char `ls`-style string, setuid/setgid/sticky
 * shown as `s`/`S`/`t`/`T` in the execute position.
 */
export function formatPermissionString(mode: number): string {
  return CLASS_BITS.map(([r, w, x, special, letter]) => {
    const exec = (mode & x) !== 0;
    const execChar = mode & special ? (exec ? letter : letter.toUpperCase()) : exec ? "x" : "-";
    return (mode & r ? "r" : "-") + (mode & w ? "w" : "-") + execChar;
  }).join("");
}

/**
 * Render a numeric mode as an octal string: 3 digits (e.g. `"755"`) when no
 * special bit is set, otherwise 4 digits (e.g. `"4755"`, `"1777"`).
 */
export function modeToOctalString(mode: number): string {
  const low = mode & 0o7777;
  return low.toString(8).padStart(low & SPECIAL_BITS ? 4 : 3, "0");
}

/**
 * Parse a 3- or 4-digit octal string (e.g. `"755"` or `"0644"`) into a numeric
 * mode. Returns `null` for anything that is not a valid octal permission string
 * so the input can show an inline error rather than applying a bad mode.
 */
export function parseOctalString(input: string): number | null {
  const trimmed = input.trim();
  if (!/^[0-7]{3,4}$/.test(trimmed)) return null;
  return parseInt(trimmed, 8);
}

/** Decompose a numeric mode into the owner/group/other checkbox grid. */
export function modeToTriple(mode: number): PermissionTriple {
  const cls = (r: number, w: number, x: number): PermissionClass => ({
    read: (mode & r) !== 0,
    write: (mode & w) !== 0,
    execute: (mode & x) !== 0,
  });
  return {
    owner: cls(0o400, 0o200, 0o100),
    group: cls(0o040, 0o020, 0o010),
    other: cls(0o004, 0o002, 0o001),
  };
}

/**
 * Recompose the low 9 bits from the checkbox grid. The grid carries no special
 * bits; callers OR in `mode & SPECIAL_BITS` to keep them.
 */
export function tripleToMode(triple: PermissionTriple): number {
  const cls = (c: PermissionClass, r: number, w: number, x: number): number =>
    (c.read ? r : 0) | (c.write ? w : 0) | (c.execute ? x : 0);
  return (
    cls(triple.owner, 0o400, 0o200, 0o100) |
    cls(triple.group, 0o040, 0o020, 0o010) |
    cls(triple.other, 0o004, 0o002, 0o001)
  );
}
