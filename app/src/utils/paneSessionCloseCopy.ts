/**
 * What the close confirms say about a live session its pane owns, in one
 * place so the wording can change in one edit: a remote desktop (#9542) and a
 * terminal-less file browser (#9550). Closing such a tab only disconnects it,
 * so the copy never claims something on the server ends.
 */
import { countOf, quoteName } from "@/utils/joinWords";
import type { PaneSessionKind } from "@/types/terminal";
import type { TransferEntry } from "@/types/transfer";

/** A remote desktop's row outcome in the bulk-close and quit loss lists. */
export const REMOTE_DESKTOP_CLOSE_OUTCOME = "Disconnects — remote programs keep running";

/** A file browser's row outcome in the bulk-close and quit loss lists (#9550). */
export const FILE_BROWSER_CLOSE_OUTCOME = "Disconnects from the server";

/**
 * What a close stops of the transfers running through the tab's file route
 * (#9557), as a close names a running automation (#9028), `“Deploy” (step 2
 * of 5)`: one transfer by its Transfers-panel name and percent, `uploading
 * “x.zip” (40%)` (a folder copy is one, by its folder's name); several by
 * count, `3 uploads`, or `3 transfers` when they go both ways. `null` when
 * none runs.
 */
export function paneSessionTransferPhrase(running: readonly TransferEntry[]): string | null {
  if (running.length === 0) return null;
  const direction = running[0].direction;
  const oneWay = running.every((t) => t.direction === direction);
  if (running.length > 1) {
    return countOf(running.length, oneWay ? direction : "transfer");
  }
  const [only] = running;
  const verb = direction === "upload" ? "uploading" : "downloading";
  const progress = only.percent != null ? ` (${only.percent}%)` : "";
  return `${verb} ${quoteName(only.name)}${progress}`;
}

/**
 * The single-tab close confirm's body for a live `kind` tab labelled `label`:
 * `Closing “desk” disconnects the remote desktop. …`. With `transfer` (see
 * {@link paneSessionTransferPhrase}) it names what the close stops (#9557):
 * `Closing “desk” disconnects the remote desktop and stops uploading “x.zip”
 * (40%). …`.
 */
export function paneSessionCloseMessage(
  kind: PaneSessionKind,
  label: string,
  transfer?: string | null
): string {
  const name = quoteName(label);
  const andStops = transfer ? ` and stops ${transfer}` : "";
  switch (kind) {
    case "remote-desktop":
      return `Closing ${name} disconnects the remote desktop${andStops}. Programs on the remote computer keep running.`;
    case "file-browser":
      return `Closing ${name} disconnects the file browser from the server${andStops}.`;
  }
}

/**
 * A live `kind` tab's row outcome in the bulk-close, window close and quit
 * loss lists. With `transfer` the row names what the close stops instead
 * (#9557), as a terminal's row names its program: `Disconnects — stops
 * uploading “x.zip” (40%)`.
 */
export function paneSessionCloseOutcome(kind: PaneSessionKind, transfer?: string | null): string {
  if (transfer) return `Disconnects — stops ${transfer}`;
  switch (kind) {
    case "remote-desktop":
      return REMOTE_DESKTOP_CLOSE_OUTCOME;
    case "file-browser":
      return FILE_BROWSER_CLOSE_OUTCOME;
  }
}
