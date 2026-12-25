/**
 * Pure helpers for a file that changed or vanished outside the editor (#8663):
 * where the file lives, in words, and whether a failure means it is gone.
 */
import { isNotFoundFailure } from "@/utils/backendErrorCode";

/** Where the open file lives, for the external-change wording. */
export interface FileLocation {
  /** "on disk" or "on build.example.com": "This file changed on disk". */
  on: string;
  /** "disk" or "build.example.com": "Reload from disk". */
  from: string;
}

/**
 * A local file lives on disk; a remote one on its host ("the server" when the
 * host is not known), so a teammate's edit on the server never reads as a
 * change "on disk".
 */
export function fileLocation(remote: boolean, host: string | null): FileLocation {
  if (!remote) return { on: "on disk", from: "disk" };
  const name = host ?? "the server";
  return { on: `on ${name}`, from: name };
}

/** Whether a stat or read failure says the file is gone (deleted or moved). */
export function isFileGoneFailure(err: unknown): boolean {
  return isNotFoundFailure(err);
}
