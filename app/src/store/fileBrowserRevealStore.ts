/**
 * "Show this folder in the file browser" requests (#8872).
 *
 * A terminal folder link (`ls --hyperlink`, a printed `src/components/`) and
 * a file link's Reveal in file browser ask the File Browser sidebar to open a
 * folder. The file browser normally follows the active tab's working
 * directory and re-navigates to it whenever it is shown, so a request is kept
 * here and wins over that auto-navigation: while its tab is active and the
 * tab's working directory is still the one it had when the request was made.
 * Once the shell changes directory, the file browser follows the shell again.
 * Session-only, never persisted.
 */

import { create } from "zustand";

/** One request to show a folder in the file browser. */
export interface FileBrowserRevealRequest {
  /** The terminal tab the request came from. */
  tabId: string;
  /** The folder to show, in the form the tab's file pane reads. */
  path: string;
  /** The tab's working directory when the request was made (`null` when unknown). */
  cwd: string | null;
  /** Bumped on every request, so asking for the same folder again re-navigates. */
  seq: number;
}

interface FileBrowserRevealState {
  /** The latest request, or `null` when there is none. */
  request: FileBrowserRevealRequest | null;
}

export const useFileBrowserRevealStore = create<FileBrowserRevealState>(() => ({
  request: null,
}));

/** Ask the file browser to show `path` for tab `tabId`, whose cwd is now `cwd`. */
export function requestFileBrowserReveal(tabId: string, path: string, cwd: string | null): void {
  const seq = (useFileBrowserRevealStore.getState().request?.seq ?? 0) + 1;
  useFileBrowserRevealStore.setState({ request: { tabId, path, cwd, seq } });
}

/** Drop any request (tests). */
export function clearFileBrowserReveal(): void {
  useFileBrowserRevealStore.setState({ request: null });
}

/**
 * The request the file browser honours for active tab `tabId` with working
 * directory `cwd`: the latest request when it came from that tab and the
 * tab's directory has not changed since, else `null`.
 */
export function activeFileBrowserReveal(
  request: FileBrowserRevealRequest | null,
  tabId: string | null,
  cwd: string | null
): FileBrowserRevealRequest | null {
  if (!request || request.tabId !== tabId) return null;
  return request.cwd === cwd ? request : null;
}
