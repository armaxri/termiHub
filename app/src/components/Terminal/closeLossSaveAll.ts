/**
 * "Save all and …", the footer action of a close dialog with unsaved editors
 * and no safe primary of its own (#9148): it saves every editor through its
 * own save and goes on only when all of them wrote.
 */

/**
 * Thrown by a "Save all and …" action when a save did not write: the confirm
 * Button then neither flashes success nor closes anything, and the failed
 * rows say why. Pass `confirmErrorToast={false}`, since the rows already tell.
 */
export class SavesIncompleteError extends Error {
  constructor() {
    super("Not every editor was saved.");
    this.name = "SavesIncompleteError";
  }
}

/** `Save all and close`, `Save all and quit`, `Save all and launch`. */
export function saveAllLabel(verb: string): string {
  return `Save all and ${verb}`;
}
