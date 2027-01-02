/**
 * The one toast for a file termiHub just saved (#8816, #10113, #10200), shared
 * by every "saved to a file" outcome: session logs, terminal output, network
 * results, logs, themes, the cheat sheet, backups and diagnostics.
 */
import { toast } from "@/components/ui";
import type { ToastAction } from "@/components/ui/Toast/toast";
import { quoteName } from "@/utils/joinWords";
import { getBasename } from "@/utils/paths";
import { fileManagerActionLabel } from "@/utils/platform";
import { showFileInFolder } from "@/utils/showFileInFolder";

/** The quoted name of the file at `path`, for a toast title ("“x.csv”"). */
export function savedFileName(path: string): string {
  return quoteName(getBasename(path) || path);
}

/**
 * "Reveal in Finder" / "Show in File Explorer" for the file at `path`, as a
 * toast's link (#9110, #10113): the one place and look the file-manager action
 * has on every toast about a saved file.
 */
export function revealFileLink(path: string, testId: string): ToastAction {
  return {
    label: fileManagerActionLabel(),
    onClick: () => void showFileInFolder(path, getBasename(path) || path),
    testId,
  };
}

/** What {@link toastSavedFile} says about a file just written. */
export interface SavedFileToast {
  /** The title, naming the file ("Saved the session log “x.log”"). */
  title: string;
  /** The absolute path of the saved file, shown as the description. */
  path: string;
  /** A sentence after the path, such as what the file leaves out. */
  note?: string;
  /** Lines behind the toast's Details disclosure, such as what was left out. */
  details?: readonly string[];
  /**
   * `"warning"` when something is missing from the file (#10113): the toast
   * stays up and draws the warning glyph. A plain save is a success.
   */
  tone?: "success" | "warning";
  /**
   * Whether termiHub's editor can show the file (default). A binary file,
   * such as a zip, gets no **Open**, only the file-manager link.
   */
  openable?: boolean;
  /** Toast id, to replace an earlier toast about the same work. */
  id?: string;
  /** Test id of the toast; its Open is `<testId>-open`, its link `<testId>-show`. */
  testId: string;
}

/**
 * The one toast for a file termiHub just saved: the file's name and path,
 * **Open** (in termiHub's editor) as the action, and the file-manager action
 * as the link, never the decline slot (#9110).
 */
export function toastSavedFile({
  title,
  path,
  note,
  details,
  tone = "success",
  openable = true,
  id,
  testId,
}: SavedFileToast): void {
  const opts = {
    description: note ? `${path}. ${note}` : path,
    details,
    action: openable
      ? {
          label: "Open",
          // Goes to the file's open editor, in any tab group or window (#9257).
          // Loaded on press: the window helpers pull in the app store, which
          // a module saving a file (the cheat sheet, the log viewer) must not.
          onClick: () =>
            void import("@/utils/showTabInWindow").then((m) => m.openEditorFile(path, false)),
          testId: `${testId}-open`,
        }
      : undefined,
    link: revealFileLink(path, `${testId}-show`),
    id,
    testId,
  };
  if (tone === "warning") toast.warning(title, opts);
  // toast-policy: no-in-place-surface — names the saved file on disk, with the way to it
  else toast.success(title, opts);
}
