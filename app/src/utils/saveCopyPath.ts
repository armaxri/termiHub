import { getBasename, joinRemotePath, parentDir } from "@/utils/paths";

/**
 * The name of a copy of `name`: `report.txt` becomes `report (copy).txt`
 * (#8662). A dotfile (`.bashrc`) or an extension-less name gets the suffix at
 * the end (`.bashrc (copy)`), the same split as the transfers' "Keep both"
 * name.
 */
export function copyFileName(name: string): string {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  return `${stem} (copy)${ext}`;
}

/**
 * Suggest a default destination for the "Save a copy…" dialog on a remote
 * host (#1535, #8662).
 *
 * The default must be writable without editing, and it must not name a file
 * the user already has: `~/.bashrc` as the default for a copy of
 * `/etc/skel/.bashrc` would aim the copy at the user's own `.bashrc`. So the
 * name is always the copy name (`<name> (copy)<ext>`):
 *
 * 1. If the connecting user's remote home directory is known, the copy goes
 *    there (`<home>/<name> (copy)<ext>`) — home is almost always writable.
 * 2. Otherwise it goes next to the original (`<dir>/<name> (copy)<ext>`).
 *
 * Neither ever equals the original path. The write itself still refuses to
 * replace an existing file without the user's say-so; the name only makes that
 * prompt rare. Remote paths are POSIX, so joining uses `/`.
 *
 * @param originalPath the remote path the editor is showing.
 * @param remoteHome the connecting user's resolved home directory, if known.
 * @returns a destination path to pre-fill; always editable by the user.
 */
export function suggestedSaveCopyPath(originalPath: string, remoteHome?: string | null): string {
  const name = copyFileName(getBasename(originalPath));
  const home = remoteHome?.trim();
  const dir = home ? home.replace(/(.)\/+$/, "$1") : parentDir(originalPath);
  return joinRemotePath(dir, name);
}
