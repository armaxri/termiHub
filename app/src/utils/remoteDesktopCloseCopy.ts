/**
 * What the close confirms say about a live remote desktop (#9542), in one
 * place so the wording can change in one edit. Closing a remote-desktop tab
 * only disconnects it: the programs on the remote computer usually keep
 * running, so the copy never claims they end.
 */
import { quoteName } from "@/utils/joinWords";

/** The single-tab close confirm's body: `Closing “desk” disconnects the remote desktop. …`. */
export function remoteDesktopCloseMessage(label: string): string {
  return `Closing ${quoteName(label)} disconnects the remote desktop. Programs on the remote computer keep running.`;
}

/** A remote desktop's row outcome in the bulk-close and quit loss lists. */
export const REMOTE_DESKTOP_CLOSE_OUTCOME = "Disconnects — remote programs keep running";
