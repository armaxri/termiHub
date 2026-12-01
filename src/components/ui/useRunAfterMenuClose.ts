import { useCallback, useRef } from "react";
import { errorMessage } from "@/utils/errorMessage";
import { toast } from "./Toast";

/** What {@link useRunAfterMenuClose} returns. */
export interface RunAfterMenuClose {
  /** Wrap an item's action for its `onSelect`: it runs once the menu has closed. */
  select: (run: () => void) => () => void;
  /** Pass to the menu content's `onCloseAutoFocus`. */
  onCloseAutoFocus: (event: Event) => void;
}

/**
 * Run a chosen menu item's action only once the menu has closed, and let the
 * focus stay where that action put it (#6258).
 *
 * Run from `onSelect`, an action that opens something focusable (New service ▸
 * a kind opens an editor tab whose form focuses its first field) mounts it
 * while the menu still traps the focus, so the field cannot take it; then the
 * menu hands the focus back to its trigger. Run here instead, the action runs
 * after the trap is gone. When it moved the focus at once, the menu keeps its
 * hands off; otherwise the menu returns the focus to its trigger as usual, and
 * what the action mounts afterwards takes it from there. Escape and a click
 * outside still return the focus to the trigger: nothing is pending then.
 */
export function useRunAfterMenuClose(): RunAfterMenuClose {
  const pendingRef = useRef<(() => void) | null>(null);

  const select = useCallback(
    (run: () => void) => () => {
      pendingRef.current = run;
    },
    []
  );

  const onCloseAutoFocus = useCallback((event: Event) => {
    const run = pendingRef.current;
    pendingRef.current = null;
    if (!run) return;
    const before = document.activeElement;
    try {
      run();
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    }
    const after = document.activeElement;
    if (after instanceof HTMLElement && after !== before && after !== document.body) {
      event.preventDefault();
    }
  }, []);

  return { select, onCloseAutoFocus };
}
