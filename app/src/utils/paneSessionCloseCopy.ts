/**
 * What the close confirms say about a live session its pane owns, in one
 * place so the wording can change in one edit: a remote desktop (#9542) and a
 * terminal-less file browser (#9550). Closing such a tab only disconnects it,
 * so the copy never claims something on the server ends.
 */
import { quoteName } from "@/utils/joinWords";
import type { PaneSessionKind } from "@/types/terminal";

/** A remote desktop's row outcome in the bulk-close and quit loss lists. */
export const REMOTE_DESKTOP_CLOSE_OUTCOME = "Disconnects — remote programs keep running";

/** A file browser's row outcome in the bulk-close and quit loss lists (#9550). */
export const FILE_BROWSER_CLOSE_OUTCOME = "Disconnects from the server";

/**
 * The single-tab close confirm's body for a live `kind` tab labelled `label`:
 * `Closing “desk” disconnects the remote desktop. …`.
 */
export function paneSessionCloseMessage(kind: PaneSessionKind, label: string): string {
  const name = quoteName(label);
  switch (kind) {
    case "remote-desktop":
      return `Closing ${name} disconnects the remote desktop. Programs on the remote computer keep running.`;
    case "file-browser":
      return `Closing ${name} disconnects the file browser from the server.`;
  }
}

/** A live `kind` tab's row outcome in the bulk-close, window close and quit loss lists. */
export function paneSessionCloseOutcome(kind: PaneSessionKind): string {
  switch (kind) {
    case "remote-desktop":
      return REMOTE_DESKTOP_CLOSE_OUTCOME;
    case "file-browser":
      return FILE_BROWSER_CLOSE_OUTCOME;
  }
}
