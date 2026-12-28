/**
 * A remote desktop server refused to resize to follow the tab (#9768): the
 * session keeps its size and the canvas scales it locally until a reconnect.
 */
export interface ResizeRefusal {
  /** Why, in plain language: the off-reason of "Match window". */
  reason: string;
}

/**
 * The plain-language reason for a refused resize, from the backend's message
 * (e.g. a VNC server without ExtendedDesktopSize, or one that prohibits
 * client resizes). The backend's own wording stays in the log and the toast.
 *
 * @param message - The backend error message of the refused resize.
 * @returns One short sentence, worded for the scaling menu.
 */
export function resizeRefusalReason(message: string): string {
  if (/does not allow|prohibit/i.test(message)) {
    return "This server doesn't allow its screen size to change.";
  }
  if (/out of resources/i.test(message)) {
    return "This server has no resources for that screen size.";
  }
  return "This server can't change its screen size.";
}
