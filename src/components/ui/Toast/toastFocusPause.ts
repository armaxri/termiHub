import { useCallback, type FocusEvent } from "react";

/**
 * Pause the toasts' timers while keyboard focus is inside the stack (#6904,
 * WCAG 2.2.1 Timing Adjustable).
 *
 * sonner pauses its auto-dismiss timers while the pointer is over the stack (its
 * `expanded` state, set on mouse move and cleared on mouse leave) or the toast
 * hotkey moved focus there, but not when focus arrives by Tab, or stays after
 * the pointer leaves. A keyboard user reaching a Retry or Undo button could
 * watch the toast vanish under the focus ring.
 *
 * sonner has no option for this, so the hub tells it in the terms it listens
 * to: focus entering the stack is a mouse move over it (pausing every toast,
 * as hover does), and focus leaving it, with the pointer elsewhere, is the
 * mouse leaving it (the timers resume with the time they had left).
 */

/** sonner's toast list element, which owns the pause state. */
function sonnerList(el: EventTarget | null): HTMLElement | null {
  return el instanceof Element ? el.closest<HTMLElement>("[data-sonner-toaster]") : null;
}

/** Whether the pointer is over `el` (jsdom has no hover, so this is false there). */
function hovered(el: HTMLElement): boolean {
  try {
    return el.matches(":hover");
  } catch {
    return false;
  }
}

/**
 * Focus handlers for the element wrapping the `Toaster`: spread them onto it.
 * React focus events bubble, so they see focus moving into and out of any toast.
 */
export function useToastFocusPause(): {
  onFocus: (event: FocusEvent<HTMLElement>) => void;
  onBlur: (event: FocusEvent<HTMLElement>) => void;
} {
  const onFocus = useCallback((event: FocusEvent<HTMLElement>) => {
    const list = sonnerList(event.target);
    if (!list) return;
    list.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  }, []);

  const onBlur = useCallback((event: FocusEvent<HTMLElement>) => {
    const list = sonnerList(event.target);
    if (!list || list.contains(event.relatedTarget as Node | null) || hovered(list)) return;
    list.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
  }, []);

  return { onFocus, onBlur };
}
