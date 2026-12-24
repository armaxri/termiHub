/** `A`, `A and B`, `A, B and C`: a list of words for prose. */
export function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/**
 * A name as UI copy quotes it: `“staging”`. Every dialog, menu item and toast
 * quotes a user-given name with curly quotes (docs/copy-style.md), so the
 * one helper keeps them from drifting back to straight `"…"` (#8440).
 */
export function quoteName(name: string): string {
  return `“${name}”`;
}

/** How many names {@link joinWordsCapped} lists by default before "and N more". */
export const LISTED_WORDS = 3;

/**
 * {@link joinWords}, cut once the list grows past `max`: `A, B and C`, then
 * `A, B and 2 more` (never "and 1 more", which would be longer than the name it
 * hides).
 */
export function joinWordsCapped(words: readonly string[], max = LISTED_WORDS): string {
  if (words.length <= max) return joinWords(words);
  const shown = words.slice(0, Math.max(1, max - 1));
  return `${shown.join(", ")} and ${words.length - shown.length} more`;
}

/**
 * A count with its noun: `1 host`, `3 hosts`. The one wording every count in
 * the UI copy uses, so no line says "1 prompts" or "2 prompt".
 */
export function countOf(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
