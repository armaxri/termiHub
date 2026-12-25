/**
 * What the floating notices share about focus (#7172, #8590): the update
 * popup, the restore-safety notice and the toast stack never take focus when
 * they appear, so they say how to reach them, and Escape inside them puts focus
 * back.
 *
 * Dependency-free on purpose: the toast hub (`components/ui`) uses it, and the
 * store imports `components/ui`, so this module must not reach the store. The
 * terminal-area fallback is therefore an event, answered by the app-wide focus
 * recovery (`installFocusRecovery`).
 */

/** Asks the app to focus the terminal area's entry point (see `focusRecovery`). */
export const FOCUS_TERMINAL_AREA_EVENT = "termihub:focus-terminal-area";

/**
 * The sentence a notice that never takes focus adds to its announcement:
 * how to reach it. `reachKeys` is the binding of "Focus next region (also
 * from terminal)", which works even while a terminal has focus; `null`
 * (unbound) says nothing.
 */
export function reachSentence(reachKeys: string | null): string | null {
  return reachKeys ? `Press ${reachKeys} to reach it.` : null;
}

/**
 * Put focus back where it was before it entered a floating notice: `previous`
 * when it still stands outside `container`, else the terminal area's entry
 * point, so focus is never dropped on the body.
 */
export function returnFocusFrom(container: Element, previous: HTMLElement | null): void {
  if (previous && previous.isConnected && !container.contains(previous)) {
    previous.focus();
    if (document.activeElement === previous) return;
  }
  window.dispatchEvent(new CustomEvent(FOCUS_TERMINAL_AREA_EVENT));
}
