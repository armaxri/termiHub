/**
 * The one set of rules for naming a file or folder (#8803): rename, New file
 * and New folder in the sidebar File browser and in the transfer-view panes
 * all check a name here, so each refuses the same names with the same words.
 */

/**
 * Why `name` cannot name an entry in a folder holding `existing` (names), or
 * `null` when it can. `current` is the entry's own name on a rename: keeping
 * it is not a clash. A name already in the folder is refused, never replaced:
 * that is the one clash rule of every naming field.
 */
export function entryNameError(
  name: string,
  existing: readonly string[],
  current?: string
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Enter a name.";
  if (trimmed === "." || trimmed === "..") return `“${trimmed}” is not a valid name.`;
  if (/[/\\]/.test(trimmed)) return "A name cannot contain / or \\.";
  if (trimmed !== current && existing.includes(trimmed)) {
    return `“${trimmed}” already exists here.`;
  }
  return null;
}
