import { toast } from "@/components/ui/Toast";
import { errorMessage } from "@/utils/errorMessage";

/**
 * What a terminal copy or paste tells the user (#7012, #8833). Every copy and
 * paste trigger (keyboard, context menu, quick action, copy on select, palette,
 * Copy all) goes through these helpers, so each fails the same, visible way.
 * A successful selection copy or paste stays silent, as in other terminals.
 */

/**
 * Copy a terminal selection to the OS clipboard, clearing the selection only
 * once the write succeeds. A failed clipboard IPC must not silently drop the
 * selection and let the user believe they copied — it is surfaced via
 * `reportError` with the caught error, matching the other copy paths
 * ({@link reportCopySelectionFailure} raises the toast).
 */
export async function copyTerminalSelection(
  selection: string,
  deps: {
    writeClipboard: (text: string) => Promise<void>;
    clearSelection: () => void;
    reportError: (err: unknown) => void;
  }
): Promise<void> {
  try {
    await deps.writeClipboard(selection);
    deps.clearSelection();
  } catch (err) {
    deps.reportError(err);
  }
}

/** The toast for a failed terminal selection copy (#7012). */
export function reportCopySelectionFailure(err: unknown): void {
  toast.failure({ title: "Couldn't copy selection", reason: err });
}

/**
 * Copy a terminal's whole output ("Copy all") to the OS clipboard and say so
 * (#8833): the clipboard is outside termiHub, so nothing on screen shows the
 * copy happened. An empty terminal says there is nothing to copy.
 */
export async function copyTerminalOutput(
  content: string,
  writeClipboard: (text: string) => Promise<void>
): Promise<void> {
  if (content.trim() === "") {
    // toast-policy: explains-outcome — nothing was copied, and nothing shows it
    toast.info("Nothing to copy");
    return;
  }
  try {
    await writeClipboard(content);
  } catch (err) {
    toast.failure({ title: "Couldn't copy the terminal output", reason: err });
    return;
  }
  const lines = content.replace(/\n+$/, "").split("\n").length;
  // toast-policy: no-in-place-surface — the output is on the clipboard
  toast.success(lines === 1 ? "Copied 1 line" : `Copied ${lines} lines`);
}

/**
 * The OS clipboard error for a clipboard that holds no text (an image, or files
 * copied in Finder/Explorer): arboard's `ContentNotAvailable`, which the Tauri
 * clipboard plugin passes on as its message.
 */
const NO_TEXT_ERROR = /not available in the requested format|clipboard is empty/i;

/**
 * Read the clipboard for a paste (#8833). Resolves to the text to paste, or to
 * `undefined` once the user has been told why nothing was pasted: the clipboard
 * could not be read (a failure toast), or it holds no text (an info toast).
 */
export async function readClipboardForPaste(
  readClipboard: () => Promise<string>
): Promise<string | undefined> {
  let text: string;
  try {
    text = await readClipboard();
  } catch (err) {
    if (NO_TEXT_ERROR.test(errorMessage(err))) {
      reportNoTextToPaste();
    } else {
      toast.failure({ title: "Couldn't read the clipboard", reason: err });
    }
    return undefined;
  }
  if (!text) {
    reportNoTextToPaste();
    return undefined;
  }
  return text;
}

function reportNoTextToPaste(): void {
  // toast-policy: explains-outcome — the paste changed nothing in the terminal
  toast.info("The clipboard holds no text to paste");
}
