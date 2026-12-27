import { useEffect } from "react";
import { toast } from "@/components/ui";
import { vscodeEditUpload } from "@/services/api";
import { onVscodeEditComplete } from "@/services/events";
import type { FileEntry } from "@/types/connection";
import { revealContainingFolder } from "@/components/TransferQueue/revealDownload";
import type { VscodeEditCompleteEvent } from "@/types/generated/VscodeEditCompleteEvent";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { getBasename } from "@/utils/paths";
import { fileManagerActionLabel } from "@/utils/platform";
import { quoteName } from "@/utils/joinWords";

/** What the feedback needs from its caller. */
export interface VscodeEditFeedbackDeps {
  /** Reload the listing after a save landed. */
  refresh: () => void;
  /** Upload a kept copy again; `overwrite` skips the server-change check. */
  upload: (editId: string, overwrite: boolean) => Promise<VscodeEditCompleteEvent>;
}

/**
 * Tell the user how the upload of a remote file edited in VS Code ended
 * (#1342, #7726):
 *
 * - saved: a background confirmation, and the listing reloads;
 * - unchanged: nothing was uploaded, a short note;
 * - conflict: the file changed on the server, so nothing was written. The
 *   user overwrites it or keeps the copy, whose place is named;
 * - failed: the upload failed. A kept copy is named, with Retry and a button
 *   to open its folder.
 *
 * A retry or overwrite reports its own outcome the same way.
 */
export function showVscodeEditOutcome(
  event: VscodeEditCompleteEvent,
  deps: VscodeEditFeedbackDeps
): void {
  const name = getBasename(event.remotePath);
  const title = `Couldn't save ${quoteName(name)} from VS Code`;
  const reveal = event.localPath ? revealAction(event.localPath) : undefined;
  const keptAt = event.localPath ? `Your edits are kept in ${event.localPath}.` : undefined;
  const again = (overwrite: boolean) => () => uploadAgain(event, overwrite, deps);

  switch (event.outcome) {
    case "saved":
      // toast-policy: background — the file was saved in VS Code, outside termiHub
      toast.success(`Saved ${quoteName(name)} from VS Code`);
      deps.refresh();
      return;
    case "unchanged":
      // toast-policy: background — VS Code closed outside termiHub; nothing to upload
      toast.info(`No changes to ${quoteName(name)} from VS Code`);
      return;
    case "conflict":
      frontendLog("file_browser", `VS Code edit of ${event.remotePath} conflicts with the server`);
      toast.failure({
        title,
        reason: "It changed on the server after you opened it.",
        next: keptAt,
        action: {
          label: "Overwrite",
          onClick: again(true),
          testId: "vscode-edit-overwrite",
        },
        link: reveal,
        testId: "vscode-edit-conflict",
      });
      return;
    case "failed":
      frontendLog(
        "file_browser",
        `VS Code edit failed for ${event.remotePath}: ${errorMessage(event.error)}`
      );
      toast.failure({
        title,
        reason: event.error,
        next: keptAt,
        retry: event.localPath ? again(false) : undefined,
        retryTestId: "vscode-edit-retry",
        link: reveal,
        testId: "vscode-edit-failed",
      });
      return;
  }
}

/** "Reveal in Finder" (worded per platform) for the kept copy at `localPath`. */
function revealAction(localPath: string) {
  return {
    label: fileManagerActionLabel(),
    onClick: () => revealContainingFolder(localPath, "file_browser", "Reveal VS Code copy"),
    testId: "vscode-edit-reveal",
  };
}

/** Upload the kept copy of `event` again and report the new outcome. */
function uploadAgain(
  event: VscodeEditCompleteEvent,
  overwrite: boolean,
  deps: VscodeEditFeedbackDeps
): void {
  deps
    .upload(event.editId, overwrite)
    .then((next) => showVscodeEditOutcome(next, deps))
    .catch((err: unknown) => {
      frontendLog("file_browser", `VS Code edit upload failed: ${errorMessage(err)}`);
      toast.failure({
        title: `Couldn't save ${quoteName(getBasename(event.remotePath))} from VS Code`,
        reason: err,
        next: event.localPath ? `Your edits are kept in ${event.localPath}.` : undefined,
      });
    });
}

/**
 * Open `entry` in VS Code with `open` (a file, or a folder as a workspace),
 * saying a failure (#9610): the sidebar File browser's and the transfer
 * panes' "Open in VS Code" rows run this one action.
 */
export function openEntryInVscode(
  open: (path: string) => Promise<void>,
  entry: FileEntry,
  logArea: string
): void {
  open(entry.path).catch((err: unknown) => {
    const what = entry.isDirectory ? "Open folder in VS Code" : "Open in VS Code";
    frontendLog(logArea, `${what} failed: ${errorMessage(err)}`);
    toast.failure({ title: `Couldn't open ${quoteName(entry.name)} in VS Code`, reason: err });
  });
}

/** The listings that reload after a VS Code save, one per mounted listener. */
const refreshers = new Set<() => void>();
/** The one edit-complete subscription while any listener is mounted. */
let subscription: Promise<(() => void) | null> | null = null;

const refreshAll = () => refreshers.forEach((refresh) => refresh());

/**
 * Tell how the upload of a remote file edited in VS Code ended
 * ({@link showVscodeEditOutcome}) while the caller is mounted, and reload its
 * listing after a save. The sidebar File browser and the transfer view's
 * remote pane (#9610) both listen: the outcome is said once, however many
 * listen, and each listing reloads.
 */
export function useVscodeEditFeedback(refresh: () => void, enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    const own = () => refresh();
    refreshers.add(own);
    if (!subscription) {
      subscription = onVscodeEditComplete((event) => {
        showVscodeEditOutcome(event, { refresh: refreshAll, upload: vscodeEditUpload });
      }).catch((err: unknown) => {
        frontendLog(
          "file_browser",
          `VS Code edit listener failed to register: ${errorMessage(err)}`
        );
        return null;
      });
    }
    return () => {
      refreshers.delete(own);
      if (refreshers.size > 0 || !subscription) return;
      const ending = subscription;
      subscription = null;
      void ending.then((unlisten) => unlisten?.());
    };
  }, [refresh, enabled]);
}
