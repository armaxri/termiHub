import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { useSonner } from "sonner";
import { announce } from "@/services/announcer";
import { reachSentence, returnFocusFrom } from "@/services/noticeFocus";
import { toastHotkeyLabel, toastRegionLabel } from "./toastHotkey";

/** Announcer key of the "how to reach it" sentence after a toast with a button. */
const REACH_ANNOUNCE_KEY = "toast-reach";

/**
 * Keyboard reach for the toast stack (#8590), the way every other floating
 * notice works (#7172):
 *
 * - F6 enters the stack on the newest toast's action (`landmarkFocus`), and
 *   **Escape** inside it returns focus to the last element focused outside
 *   the stack (else the terminal area), the same as the update popup.
 * - A toast that offers a button is followed by the announcement of the key
 *   that reaches it: the toast hotkey ("Press Ctrl+Shift+F8 to reach it.",
 *   Option+Cmd+T on macOS), which jumps straight to the stack from anywhere
 *   (#9025). Not Ctrl+F6: that steps to the *next* region, and from a sidebar,
 *   where most Undo toasts start, it lands in the terminal area first. The
 *   announcer collects a burst for a moment first, so it speaks after the toast.
 * - The stack's accessible name is "Notifications (Ctrl+Shift+F8)", the hotkey
 *   written as the app writes keys. sonner appends its raw hotkey array to the
 *   `containerAriaLabel` ("Notifications ctrl+shift+F8"), so the name is set
 *   on its section after it renders; React leaves an unchanged prop alone, so
 *   it stays.
 *
 * `wrapperRef` is the element wrapping the `Toaster`.
 */
export function useToastKeyboard(wrapperRef: RefObject<HTMLElement | null>): void {
  const { toasts } = useSonner();
  const announced = useRef(new Set<string | number>());

  useLayoutEffect(() => {
    const section = wrapperRef.current?.querySelector("section[aria-live]");
    const label = toastRegionLabel();
    if (section && section.getAttribute("aria-label") !== label) {
      section.setAttribute("aria-label", label);
    }
  });

  useEffect(() => {
    const seen = announced.current;
    const offers = toasts.filter((t) => t.action || t.cancel);
    const fresh = offers.filter((t) => !seen.has(t.id));
    // Forget toasts that are gone, so the set never grows without bound.
    const live = new Set(toasts.map((t) => t.id));
    for (const id of seen) if (!live.has(id)) seen.delete(id);
    if (fresh.length === 0) return;
    for (const t of fresh) seen.add(t.id);
    const reach = reachSentence(toastHotkeyLabel());
    if (reach) announce(reach, "polite", { key: REACH_ANNOUNCE_KEY });
  }, [toasts]);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    let previous: HTMLElement | null = null;
    // Remember the last focus outside the stack: F6 enters with no
    // `relatedTarget` (see `focusToastRegion`), so the entry event cannot say.
    const onDocFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (target instanceof HTMLElement && !wrapper.contains(target)) previous = target;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (!wrapper.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
      returnFocusFrom(wrapper, previous);
    };
    document.addEventListener("focusin", onDocFocusIn, true);
    wrapper.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("focusin", onDocFocusIn, true);
      wrapper.removeEventListener("keydown", onKeyDown);
    };
  }, [wrapperRef]);
}
