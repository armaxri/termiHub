import { useCallback, useEffect, useRef } from "react";

/** What {@link useKeepFocusFromMenuItem} returns. */
export interface KeepFocusFromMenuItem {
  /**
   * Wrap an item's action for its `onSelect`. With `afterClose` the action runs
   * once the menu has closed, for one that opens a field the closing menu's
   * focus return would otherwise blur (a new folder's name, #7907).
   */
  select: (run: () => void, afterClose?: boolean) => () => void;
  /** Pass to the menu content's `onCloseAutoFocus`. */
  onCloseAutoFocus: (event: Event) => void;
}

/**
 * Let the focus go where a chosen menu item's action sent it (#6258).
 *
 * An action run from `onSelect` (New service ▸ a kind opens an editor tab whose
 * form focuses its first field) mounts what it opens while the closing menu
 * still traps the focus: the field takes the focus for a moment, the trap pulls
 * it back, and once the menu is gone it hands the focus to its trigger. So
 * from the moment an item is chosen until the menu has closed, this remembers
 * the last element outside the menu that took the focus, and on close gives
 * the focus to it instead of the trigger. When the action focused nothing, the
 * menu returns the focus to its trigger as before; so do Escape and a click
 * outside, where no item was chosen.
 */
export function useKeepFocusFromMenuItem(): KeepFocusFromMenuItem {
  const wantedRef = useRef<HTMLElement | null>(null);
  const afterCloseRef = useRef<(() => void) | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
  }, []);
  useEffect(() => stop, [stop]);

  const select = useCallback(
    (run: () => void, afterClose = false) =>
      () => {
        stop();
        wantedRef.current = null;
        if (afterClose) {
          afterCloseRef.current = run;
          return;
        }
        const remember = (event: FocusEvent) => {
          const target = event.target;
          if (target instanceof HTMLElement && !target.closest('[role="menu"]')) {
            wantedRef.current = target;
          }
        };
        document.addEventListener("focusin", remember, true);
        stopRef.current = () => document.removeEventListener("focusin", remember, true);
        run();
      },
    [stop]
  );

  const onCloseAutoFocus = useCallback(
    (event: Event) => {
      stop();
      const pending = afterCloseRef.current;
      if (pending) {
        afterCloseRef.current = null;
        event.preventDefault();
        pending();
        return;
      }
      const wanted = wantedRef.current;
      wantedRef.current = null;
      if (!wanted?.isConnected) return;
      event.preventDefault();
      wanted.focus();
    },
    [stop]
  );

  return { select, onCloseAutoFocus };
}
