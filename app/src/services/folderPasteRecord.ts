/**
 * The folder-paste manifest a file-by-file folder copy is recorded in while
 * it runs (#3630), shared by the sidebar's folder paste
 * (`hooks/sessionFolderPaste`) and the dual-pane transfer view's folder copy
 * (`services/paneTransfer`, #9134). A manifest still recorded at the next
 * launch is shown as the interrupted-paste notice, whose Retry copies only the
 * files still missing (`useInterruptedFolderPastes`).
 */
import {
  folderPasteBegin,
  folderPasteEnd,
  folderPasteLinkTransfer,
  type FolderPasteEndpoint,
  type FolderPasteOperation,
} from "@/services/api";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

/**
 * Link a file transfer to the recorded folder paste it belongs to (#3643), so
 * the file in flight at a quit is reported with its folder's notice instead of
 * as its own paused row. Best-effort, like the manifest itself.
 */
export function linkToFolderPaste(pasteId: string | undefined, transferId: string): void {
  if (!pasteId) return;
  folderPasteLinkTransfer(pasteId, transferId).catch((err) =>
    frontendLog("folder_paste", `Could not link transfer to folder paste: ${errorMessage(err)}`)
  );
}

/** Describe a session endpoint from the tab that owns it (for the manifest). */
export function sessionEndpoint(sessionId: string, path: string): FolderPasteEndpoint {
  const tab = getAllTabsAcrossGroupTrees().find((t) => t.sessionId === sessionId);
  return {
    sessionId,
    connectionId: tab?.connectionId ?? null,
    label: tab?.title ?? null,
    path,
  };
}

/** The local disk as a manifest endpoint (no session). */
export function localEndpoint(path: string): FolderPasteEndpoint {
  return { sessionId: null, connectionId: null, label: "Local", path };
}

/**
 * Run a file-by-file folder paste recorded as a folder-paste manifest (#3630).
 * The manifest is removed only once `paste` resolves, so a paste interrupted
 * by a quit, crash or failure is reported after the next launch rather than
 * silently left half-copied. Recording is best-effort: a persistence failure
 * never blocks the paste (`paste` then gets no manifest id).
 */
export async function recordFolderPaste<T>(
  operation: FolderPasteOperation,
  source: FolderPasteEndpoint,
  destination: FolderPasteEndpoint,
  paste: (pasteId: string | undefined) => Promise<T>
): Promise<T> {
  let pasteId: string | undefined;
  try {
    pasteId = await folderPasteBegin(operation, source, destination);
  } catch (err) {
    frontendLog("folder_paste", `Could not record folder paste: ${errorMessage(err)}`);
  }
  const result = await paste(pasteId);
  if (pasteId) {
    try {
      await folderPasteEnd(pasteId);
    } catch (err) {
      frontendLog("folder_paste", `Could not clear folder paste: ${errorMessage(err)}`);
    }
  }
  return result;
}
