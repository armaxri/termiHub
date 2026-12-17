/**
 * Shared, synchronous path helpers for both local (possibly native Windows) and
 * remote (POSIX) paths (#4372).
 *
 * Every helper accepts either separator and treats the three root shapes as
 * fixed points: the POSIX root `/`, a Windows drive root `C:/` (`C:\`), and a UNC
 * share root `//server/share` (`\\server\share`). Results always use `/`, which
 * both the Rust backend's `std::path` on Windows and every remote backend accept.
 *
 * The one exception is what the user sees or copies: {@link toDisplayPath}
 * turns a local Windows path back into native backslashes (`C:\Users`,
 * `\\wsl$\Ubuntu`) at those edges, and {@link fromDisplayPath} reads either
 * form back (#7186).
 *
 * Deliberately not `@tauri-apps/api/path`: that is async, applies the local OS's
 * rules, and cannot handle remote POSIX paths shown in a Windows client.
 */

import type { Platform } from "./platform";
import { displayAddress, isRawAddress, rawBasename, rawJoin, rawParentDir } from "./rawPath";

/** Matches a UNC share root (`//server/share`), after separator normalization. */
const UNC_ROOT = /^\/\/[^/]+\/[^/]+$/;

/** Matches a Windows drive root (`C:/`), after separator normalization. */
const DRIVE_ROOT = /^[A-Za-z]:\/$/;

/** True when the (already `/`-normalized) path is a root that has no parent. */
function isRoot(slashed: string): boolean {
  return slashed === "/" || DRIVE_ROOT.test(slashed) || UNC_ROOT.test(slashed);
}

/**
 * Normalize separators to `/` and drop trailing separators, except on a root
 * (`/`, `C:/`, `//server/share`). A bare drive (`C:`) becomes its root (`C:/`),
 * since on Windows a bare `C:` means the drive's current directory.
 */
export function normalizeDirPath(path: string): string {
  // A raw address (#7842) holds no separator to normalise.
  if (isRawAddress(path)) return path;
  const slashed = path.replace(/\\/g, "/");
  if (/^[A-Za-z]:\/*$/.test(slashed)) return `${slashed.slice(0, 2)}/`;
  if (/^\/+$/.test(slashed)) return "/";
  return slashed.replace(/\/+$/, "");
}

/**
 * True when `path` is a root with no parent: `/`, a drive root (`C:/`, `C:\`,
 * bare `C:`) or a UNC share root (`//server/share`, `\\server\share`).
 */
export function isRootDir(path: string): boolean {
  return isRoot(normalizeDirPath(path));
}

/**
 * The final segment (file or folder name) of a POSIX or Windows path. Trailing
 * separators are ignored (`/a/b/` → `b`). A root, or an empty path, is returned
 * unchanged because it has no name segment.
 */
export function getBasename(path: string): string {
  // A raw address (#7842) shows its last name lossily, as the listing does.
  const raw = rawBasename(path);
  if (raw !== null) return raw;
  const trimmed = path.replace(/[/\\]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const name = trimmed.slice(idx + 1);
  if (!name || /^[A-Za-z]:$/.test(name)) return path;
  // `\\server\share` (a UNC share root) has no name segment either.
  if (UNC_ROOT.test(trimmed.replace(/\\/g, "/"))) return path;
  return name;
}

/**
 * The parent directory of a path. A top-level entry's parent is its root: `/a`
 * → `/`, `C:\a.txt` → `C:/`, `//srv/share/a` → `//srv/share`. A root is its own
 * parent, and a bare name with no separator resolves to `/`.
 */
export function parentDir(path: string): string {
  // A raw address's parent is its bytes up to the last `/` (#7842).
  const raw = rawParentDir(path);
  if (raw !== null) return raw;
  const normalized = normalizeDirPath(path);
  if (isRoot(normalized)) return normalized;
  const idx = normalized.lastIndexOf("/");
  if (idx < 0) return "/";
  const parent = normalized.slice(0, idx);
  if (parent === "") return "/";
  // Keep a Windows drive root as "C:/" rather than a bare "C:".
  if (/^[A-Za-z]:$/.test(parent)) return `${parent}/`;
  return parent;
}

/** Join a directory and an entry name with a single `/` (an empty dir is `/`). */
export function joinPath(dir: string, name: string): string {
  // A name joined onto a raw folder is joined onto its bytes (#7842).
  const raw = rawJoin(dir, name);
  if (raw !== null) return raw;
  const base = normalizeDirPath(dir);
  return base.endsWith("/") ? `${base}${name}` : `${base}/${name}`;
}

/**
 * Join a remote (POSIX) folder and an entry name with a single `/`. A raw
 * folder (#7842) is joined on its bytes; a text folder is kept as it is
 * (unlike {@link joinPath}: on POSIX a backslash is part of a name, not a separator).
 */
export function joinRemotePath(dir: string, name: string): string {
  const raw = rawJoin(dir, name);
  if (raw !== null) return raw;
  return dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`;
}

/** A Windows drive path (`C:`, `C:/…`, `C:\…`) or UNC path (`//srv/…`, `\\srv\…`). */
const WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:(?:[/\\]|$)|[/\\]{2}[^/\\])/;

/**
 * Which machine a path belongs to: the one termiHub runs on, or a remote
 * session's (SFTP, agent, …), whose paths are POSIX whatever the client is.
 */
export type PathSide = "local" | "remote";

/**
 * How a path is shown or copied to the user (#7186). Internally every path
 * uses `/` (see the module comment); on Windows that reads `C:/Users/me` and
 * `//wsl$/Ubuntu`, which `cmd.exe` and many Windows dialogs reject. So a
 * **local** drive or UNC path on Windows gets native backslashes (`C:\Users\me`,
 * `\\wsl$\Ubuntu`, a bare `C:` becomes `C:\`). Remote paths, POSIX paths and
 * every path on macOS / Linux pass through unchanged.
 *
 * Display only: never store, compare or send the result to the backend.
 */
export function toDisplayPath(path: string, platform: Platform, side: PathSide = "local"): string {
  // A raw address (#7842) shows as the lossy text of its bytes.
  if (isRawAddress(path)) return displayAddress(path);
  if (platform !== "windows" || side !== "local" || !WINDOWS_ABSOLUTE.test(path)) return path;
  const native = path.replace(/\//g, "\\");
  return /^[A-Za-z]:$/.test(native) ? `${native}\\` : native;
}

/**
 * Read a path the user typed or pasted back into the internal `/` form
 * (#7186): the inverse of {@link toDisplayPath}. A local drive or UNC path on
 * Windows accepts either separator (`C:\Users` and `C:/Users` both give
 * `C:/Users`). Anything else is returned unchanged, so a remote name that
 * legitimately contains a backslash is kept.
 */
export function fromDisplayPath(
  input: string,
  platform: Platform,
  side: PathSide = "local"
): string {
  if (platform !== "windows" || side !== "local" || !WINDOWS_ABSOLUTE.test(input)) return input;
  return input.replace(/\\/g, "/");
}
