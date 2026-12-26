/**
 * Where an editor tab's file is (#9234): the tab's tooltip names the full path
 * (and the host of a remote file), and its menu offers Reveal in file browser
 * and Copy path. Both actions are the ones the file browser and terminal path
 * links already run, so the same words do the same thing everywhere.
 */

import type { EditorTabMeta } from "@/types/terminal";
import { copyFileText } from "@/components/Sidebar/FileEntryMenuRows";
import { revealInFileBrowser } from "@/services/revealInFileBrowser";
import { getBasename, toDisplayPath } from "@/utils/paths";
import { getPlatform } from "@/utils/platform";

/** Separator between a remote file's path and its host in the tooltip. */
const HOST_SEPARATOR = " on ";

/**
 * The file's path as shown and copied (#7186): a local Windows path in its
 * native form, a remote path verbatim.
 */
export function editorFileDisplayPath(meta: Pick<EditorTabMeta, "filePath" | "isRemote">): string {
  return toDisplayPath(meta.filePath, getPlatform(), meta.isRemote ? "remote" : "local");
}

/**
 * The tooltip of an editor tab (#9234): the full path, plus the host of a
 * remote file (`/etc/nginx/nginx.conf on user@host`). A tab whose title is not
 * its file's name (the user renamed it) keeps that title on the first line.
 *
 * @param title The tab's shown title (with any session qualifier, #1640).
 * @param host The remote file's host, or `undefined` for a local file or an
 *   unknown host.
 */
export function editorTabTooltip(
  title: string,
  meta: Pick<EditorTabMeta, "filePath" | "isRemote">,
  host: string | undefined
): string {
  const path = editorFileDisplayPath(meta);
  const location = meta.isRemote && host ? `${path}${HOST_SEPARATOR}${host}` : path;
  const name = getBasename(meta.filePath);
  const titleIsName = title === name || title.startsWith(`${name} — `);
  return titleIsName ? location : `${title}\n${location}`;
}

/** Copy path (#9234): the file browser's copy routine, with its toast. */
export function copyEditorTabPath(meta: Pick<EditorTabMeta, "filePath" | "isRemote">): void {
  void copyFileText("path", editorFileDisplayPath(meta));
}

/**
 * Reveal in file browser (#9234): the file browser follows the active tab,
 * so `activate` shows the tab first; then the browser opens the file's folder
 * (a remote file's in its session's pane) with the file selected.
 */
export function revealEditorTabFile(
  tabId: string,
  meta: Pick<EditorTabMeta, "filePath">,
  activate: () => void
): void {
  activate();
  revealInFileBrowser(tabId, meta.filePath, "file");
}
