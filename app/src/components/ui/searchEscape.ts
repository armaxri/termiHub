import { isImeComposing } from "@/utils/imeComposition";

/**
 * Marks the native input of every {@link SearchInput}, so the window-level
 * Escape guard below can tell a search field from any other input (#9684).
 */
export const SEARCH_INPUT_ATTR = "data-ui-search-input";

/** Escape keydowns the guard held for a search field that will clear itself. */
const heldForSearch = new WeakSet<Event>();

/**
 * Whether this keydown is an Escape that a {@link SearchInput} with a query
 * will spend on clearing that query: plain Escape, no IME composition, the
 * target is a search field and it holds text.
 */
function isClearingEscape(event: KeyboardEvent): boolean {
  if (event.key !== "Escape") return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.hasAttribute(SEARCH_INPUT_ATTR)) {
    return false;
  }
  return target.value !== "" && !isImeComposing(event);
}

/**
 * Radix dialogs, popovers and menus close on an Escape they see in the
 * document's capture phase, before the field's own key handler runs. This
 * window capture listener runs before them: for an Escape that a search field
 * will spend on clearing its query it calls `preventDefault()`, which every
 * Radix layer honours by staying open, and remembers the event so the field
 * still clears (see {@link isEscapeHeldForSearch}).
 */
function holdClearingEscape(event: KeyboardEvent): void {
  if (!isClearingEscape(event)) return;
  event.preventDefault();
  heldForSearch.add(event);
}

if (typeof window !== "undefined") {
  window.addEventListener("keydown", holdClearingEscape, { capture: true });
}

/**
 * Whether the window guard held this native keydown for a search field. Its
 * `defaultPrevented` then comes from the guard, not from a caller.
 */
export function isEscapeHeldForSearch(event: Event): boolean {
  return heldForSearch.has(event);
}
