/**
 * Whether a file name from a remote listing is one safe path component (#7293)
 * — the frontend mirror of `crates/core/src/files/entry_name.rs`
 * (`check_entry_name`).
 *
 * The copy engines join a listed name onto the folder the user chose. A name
 * such as `../../.zshrc` from a hostile server, or `..\..\Startup\x.bat` (a
 * legal Linux file name) on a Windows client, would write outside that folder.
 * Both sides are checked against
 * `app/src/test/fixtures/entry-names/entry-name-vectors.json`, so they cannot drift.
 */

/** Why a name is not one safe path component (the Rust wire names). */
export type EntryNameProblem =
  | "empty"
  | "dot_name"
  | "separator"
  | "control_character"
  | "drive_prefix"
  | "windows_invalid_character"
  | "windows_reserved_name"
  | "trailing_dot_or_space";

/** Device names Windows reserves in every folder, with or without an extension. */
const WINDOWS_RESERVED_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "CONIN$",
  "CONOUT$",
  ..."0123456789¹²³".split("").flatMap((d) => [`COM${d}`, `LPT${d}`]),
]);

/** `char::is_control` in Rust: the C0 controls, DEL and the C1 controls. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/** Characters Windows does not allow in a file name (besides the above). */
export const WINDOWS_INVALID_CHARACTER = /[<>:"|?*]/;

/** ASCII-only upper-casing, as Rust's `eq_ignore_ascii_case` compares. */
function asciiUpper(text: string): string {
  return text.replace(/[a-z]/g, (c) => c.toUpperCase());
}

/**
 * Whether `name` is a Windows device name (`CON`, `nul.txt`): the part before
 * the first dot, trailing spaces ignored, compared without ASCII case.
 */
export function isWindowsReservedName(name: string): boolean {
  const stem = name.split(".")[0].replace(/ +$/, "");
  return WINDOWS_RESERVED_NAMES.has(asciiUpper(stem));
}

/**
 * Why `name` is not one safe path component, or `null` when it is.
 *
 * Every destination rejects an empty name, `.`, `..`, both separators, control
 * characters and a drive prefix. With `windows` set, a Windows destination's
 * rules apply too: reserved device names, `<>:"|?*`, and a trailing dot or
 * space.
 */
export function entryNameProblem(name: string, windows: boolean): EntryNameProblem | null {
  if (name === "") return "empty";
  if (name === "." || name === "..") return "dot_name";
  if (name.includes("/") || name.includes("\\")) return "separator";
  if (CONTROL_CHARACTER.test(name)) return "control_character";
  if (/^[A-Za-z]:/.test(name)) return "drive_prefix";
  if (windows) {
    if (WINDOWS_INVALID_CHARACTER.test(name)) return "windows_invalid_character";
    if (/[. ]$/.test(name)) return "trailing_dot_or_space";
    if (isWindowsReservedName(name)) return "windows_reserved_name";
  }
  return null;
}
