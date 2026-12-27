/**
 * The folder on this computer the last download was saved into (#9407). Every
 * download picker opens there, so pulling files off a server again needs no
 * walk back to the same folder. One folder for the whole app, not one per host,
 * kept in `localStorage` so it lasts across restarts.
 */

/** `localStorage` key of the last download folder. */
export const LAST_DOWNLOAD_FOLDER_KEY = "termihub.lastDownloadFolder";

/** The folder the last download went to, or `undefined` before the first. Never throws. */
export function lastDownloadFolder(): string | undefined {
  try {
    return window.localStorage.getItem(LAST_DOWNLOAD_FOLDER_KEY) || undefined;
  } catch {
    return undefined;
  }
}

/** Remember `folder` as where the next download picker opens. Never throws. */
export function rememberDownloadFolder(folder: string): void {
  if (!folder) return;
  try {
    window.localStorage.setItem(LAST_DOWNLOAD_FOLDER_KEY, folder);
  } catch {
    // Storage blocked or full: the next picker opens where the system chooses.
  }
}

/**
 * The folder of a file path the user picked, as the system wrote it (either
 * separator), or `null` for a bare name.
 */
export function folderOfPickedFile(path: string): string | null {
  const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (idx < 0) return null;
  // Keep a root as itself ("/", "C:\") rather than an empty or bare-drive name.
  return idx === 0 || /^[A-Za-z]:$/.test(path.slice(0, idx))
    ? path.slice(0, idx + 1)
    : path.slice(0, idx);
}

/**
 * Where a one-file Save dialog starts: the file's name in the last download
 * folder, or the bare name before the first download.
 */
export function saveDialogDefaultPath(fileName: string): string {
  const folder = lastDownloadFolder();
  if (!folder) return fileName;
  const sep = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  return folder.endsWith("/") || folder.endsWith("\\")
    ? `${folder}${fileName}`
    : `${folder}${sep}${fileName}`;
}
