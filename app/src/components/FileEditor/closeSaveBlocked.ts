import { connectionLostReason, type RemoteLink } from "./remoteEditorSafety";

/** What decides whether the file editor's Save can run right now. */
export interface CloseSaveBlockedInput {
  /** The remote link state; "up" for a local file. */
  link: RemoteLink;
  /** The remote file's link is reconnecting or lost (`isRemote && link !== "up"`). */
  linkDown: boolean;
  /** The host the file lives on, for the connection sentence. */
  host: string | null;
  /** The file is read-only and offers only "Save a copy…". */
  readOnlyCopy: boolean;
  /** The text is not UTF-8, so saving is off to keep its bytes (#8661). */
  encodingReadonly: boolean;
}

/**
 * Why the file editor's "Unsaved changes" dialog cannot "Save and close"
 * (#9231), or `undefined` when it can. The states are the ones that disable
 * the toolbar Save, so the dialog never offers a save the editor refuses: a
 * lost or reconnecting connection, a read-only file, a file that is not UTF-8.
 */
export function closeSaveBlocked({
  link,
  linkDown,
  host,
  readOnlyCopy,
  encodingReadonly,
}: CloseSaveBlockedInput): string | undefined {
  if (linkDown) {
    return link === "reconnecting"
      ? `The connection to ${host ?? "the server"} is reconnecting. Save once it is back, or save a copy on this computer.`
      : `${connectionLostReason(host)} Reconnect first, or save a copy on this computer.`;
  }
  if (encodingReadonly) return "This file isn't UTF-8, so saving is off to keep its bytes intact.";
  if (readOnlyCopy) return "This file is read-only. Use “Save a copy…” instead.";
  return undefined;
}
