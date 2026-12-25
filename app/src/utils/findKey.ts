/**
 * Whether `e` is the find key a search field answers to, Cmd+F on macOS and
 * Ctrl+F elsewhere: Settings (#7174) and every sidebar view (#8576). The
 * physical F key counts too, for layouts whose F types another letter.
 *
 * The key is bound by the panel that owns the search, never globally, so a
 * focused terminal keeps Cmd+F for its own find.
 */
export function isFindKey(
  e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  mac: boolean
): boolean {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey || e.shiftKey) return false;
  return e.key.toLowerCase() === "f" || e.code === "KeyF";
}
