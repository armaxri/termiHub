/** How long a finished connection rename keeps following its row, in ms. */
export const RENAMED_FOCUS_WINDOW_MS = 2000;

/**
 * The row a connection renamed in place (#7966) hands focus to. A desktop
 * connection's id comes from its name, so the backend re-ids it: the row is
 * followed by its folder and new name from the moment the rename is saved,
 * and by the persisted id (`to`) once the save resolves.
 */
export interface RenamedConnectionFocus {
  /** The connection's id before the rename. */
  from: string;
  /** Its folder, which a rename keeps. */
  folderId: string | null;
  /** Its new name. */
  name: string;
  /** The persisted id, once the save resolved with a new one. */
  to?: string;
}

/**
 * The id of the re-keyed row to focus, or `null` while it is not in
 * `connections` yet. The old row (which shows the new name while the save is
 * pending) never counts.
 */
export function renamedConnectionTarget(
  focus: RenamedConnectionFocus,
  connections: readonly { id: string; name: string; folderId: string | null }[]
): string | null {
  if (focus.to !== undefined) {
    return connections.some((c) => c.id === focus.to) ? focus.to : null;
  }
  const match = connections.find(
    (c) => c.id !== focus.from && c.folderId === focus.folderId && c.name === focus.name
  );
  return match ? match.id : null;
}
