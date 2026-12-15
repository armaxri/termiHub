/**
 * Key files, serial ports and start folders that imported sessions refer to
 * but that are not on this computer (#7196).
 *
 * The PuTTY and MobaXterm preview commands record each one on the preview row
 * (`missingLocal`). These pure helpers turn them into the preview's warning
 * notes and apply the "Look for them in…" fix, which re-points missing key
 * files at files of the same name in a folder the user picked.
 */

import type { LocatedKeyFile, MissingLocalPath, MobaxtermSession } from "@/types/connection";

/** The last segment of a Windows or POSIX path: `C:\k\a.ppk` → `a.ppk`. */
export function pathBaseName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? path;
}

/**
 * The preview note for one missing file or device. A warning, never a blocker.
 * A key file is named by its file name: the folder is in the banner above the
 * list, and the full path in the note's tooltip (import-2, #7524).
 */
export function missingLocalNote(missing: MissingLocalPath): string {
  switch (missing.kind) {
    case "keyFile":
      return `Key file ${pathBaseName(missing.path)} isn't on this computer. Copy it here, then set the key path after import.`;
    case "serialPort":
      return `Serial port ${missing.path} isn't on this computer. Pick a port after import.`;
    case "startFolder":
      return `Start folder ${missing.path} isn't on this computer. Pick a folder after import.`;
    default:
      return `${missing.path} isn't on this computer.`;
  }
}

/** Every distinct missing key file path among `sessions`, in first-seen order. */
export function missingKeyFiles(sessions: MobaxtermSession[]): string[] {
  const paths = new Set<string>();
  for (const session of sessions) {
    for (const missing of session.missingLocal ?? []) {
      if (missing.kind === "keyFile") paths.add(missing.path);
    }
  }
  return [...paths];
}

/** How many of `sessions` miss at least one key file. */
export function sessionsMissingKeys(sessions: MobaxtermSession[]): number {
  return sessions.filter((s) => (s.missingLocal ?? []).some((m) => m.kind === "keyFile")).length;
}

/** The folder part of a path from any OS (`C:\keys\a.ppk` → `C:\keys`). */
function parentOf(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : "";
}

/** The one folder all `paths` sit in, or `null` when they are spread out. */
export function commonKeyFolder(paths: string[]): string | null {
  const folders = new Set(paths.map(parentOf));
  if (folders.size !== 1) return null;
  const [folder] = folders;
  return folder ? folder : null;
}

/** Set the string at JSON pointer `pointer` in a copy of `settings`. */
function setAtPointer(
  settings: Record<string, unknown>,
  pointer: string,
  value: string
): Record<string, unknown> {
  const parts = pointer.split("/").slice(1);
  const copy = structuredClone(settings);
  let node: unknown = copy;
  for (const part of parts.slice(0, -1)) {
    if (typeof node !== "object" || node === null) return settings;
    node = (node as Record<string, unknown>)[part];
  }
  const last = parts[parts.length - 1];
  if (typeof node !== "object" || node === null || last === undefined) return settings;
  (node as Record<string, unknown>)[last] = value;
  return copy;
}

/**
 * Re-point every missing key file of `sessions` that was `located` in the
 * picked folder, and drop its warning. Returns only the sessions that changed.
 */
export function applyLocatedKeyFiles(
  sessions: MobaxtermSession[],
  located: LocatedKeyFile[]
): MobaxtermSession[] {
  const found = new Map(located.map((l) => [l.original, l.found]));
  const changed: MobaxtermSession[] = [];
  for (const session of sessions) {
    const missing = session.missingLocal ?? [];
    const fixes = missing.filter((m) => m.kind === "keyFile" && found.has(m.path));
    if (fixes.length === 0 || !session.settings) continue;
    let settings = session.settings;
    for (const fix of fixes)
      settings = setAtPointer(settings, fix.setting, found.get(fix.path) ?? fix.path);
    changed.push({
      ...session,
      settings,
      missingLocal: missing.filter((m) => !fixes.includes(m)),
    });
  }
  return changed;
}

/** `sessions` with the rows in `updated` swapped in by key. */
export function replaceSessions(
  sessions: MobaxtermSession[],
  updated: MobaxtermSession[]
): MobaxtermSession[] {
  const byKey = new Map(updated.map((s) => [s.key, s]));
  return sessions.map((s) => byKey.get(s.key) ?? s);
}
