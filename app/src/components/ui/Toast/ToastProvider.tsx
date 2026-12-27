import { useCallback, useEffect, useRef } from "react";
import { Toaster } from "sonner";
import { CheckCircle2, Info, Loader2, X } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";

const FailureIcon = MEANING_ICONS.failure;
const WarningIcon = MEANING_ICONS.warning;
import { toastHotkey, toastRegionLabel } from "./toastHotkey";
import { useToastKeyboard } from "./toastKeyboard";
import { TOAST_AVOID_INSET_VAR, useToastAvoidInset } from "./toastAvoid";
import { useDismissOnModalOpen } from "./toastModal";
import { useToastFocusPause } from "./toastFocusPause";
import { setToastStackCapacity } from "./toast";
import {
  setStackExpanded,
  stackCapacityFor,
  useStackOverflow,
  VISIBLE_TOASTS,
} from "./toastStackModel";
import { DISMISS_ALL_MIN, ToastMoreRow } from "./ToastMoreRow";
import "./toast.css";

/**
 * Mounts the app-wide toast hub once (in {@link App}, inside the ErrorBoundary
 * near the global dialogs layer). Renders sonner's `<Toaster/>` skinned to
 * termiHub tokens: bottom-right, `--z-toast`, `--bg-dropdown` surface,
 * `--shadow-dropdown`, token radii/spacing, and intent colors from
 * `--color-success/-error/-info` / `--accent-color`.
 *
 * Every toast carries a discoverable, keyboard-focusable close (X) button so it
 * can be dismissed manually rather than only auto-dismissing (`closeButton`).
 * The close icon overrides sonner's default with the design-system lucide `X`;
 * it is token-styled in `toast.css`. Note sonner omits the close button on
 * `loading` toasts by design — those resolve in place into a closable
 * success/error toast.
 *
 * Motion is left to the global reduced-motion rules in `toast.css`.
 *
 * The stack anchors above any visible app-level bottom banner (#5556): the
 * bottom offset reads `--app-bottom-banner-inset`, published by
 * `BottomBannerRegion`, so a toast never covers a banner's buttons.
 *
 * It also stays clear of any element marked `data-toast-avoid` (modal and
 * editor footers, the Transfers panel — #5618): `useToastAvoidInset` publishes
 * `--app-toast-avoid-inset`, the height the stack must start above. An open
 * dialog is a keep-clear zone too (#5686): the stack sits above it, or beside
 * it in a narrower column when it is too tall to clear. When not even a 240px
 * column fits beside it (#5715), the stack docks at the top edge: one compact,
 * single-line toast at a time over the dialog head, never its body, and
 * success/info toasts wait until the dialog closes — errors and undo offers
 * (a toast with a button, #5904) stay visible. The docked toast keeps clear of
 * what the dialog head shows (#6797): its title, hints and close button. When
 * the top-centre spot would hide any of it, the toast moves into the widest gap
 * between them, or below the head when no gap is wide enough.
 *
 * The status bar is a keep-clear zone too (#5830), so the stack always starts
 * above it and never hides its lock indicator. While an editor's form fields
 * (`data-toast-avoid-form`) sit where the stack would go, the stack is pinned
 * top-right instead, just above the form, one compact toast at a time.
 *
 * When a dialog opens, the success/info confirmations still showing are
 * dismissed (#5830), and so is any toast raised with `dismissOnModal` (#5665).
 * Undo offers (a toast with a button, such as "Closed … · Reopen") are only
 * hidden: they come back with their remaining lifetime once the dialog closes
 * (#5914). While a dialog is open, its own success/info feedback shows in its
 * inline status line instead of a toast (see `Modal`).
 *
 * Toasts stack expanded (`expand`), each in its own slot with a gap, so a newer
 * toast is never drawn over an older one with both texts showing through
 * (#5618). sonner's collapsed "deck" only hides the cards behind the front one
 * for its own styled skin, not for our `unstyled` one.
 *
 * `hotkey` replaces sonner's default Alt+T, which stole focus from a terminal
 * running readline's transpose-words (#5316); see {@link toastHotkey}.
 *
 * Keyboard reach (#8590, `useToastKeyboard`): the stack is an F6 region
 * entered on the newest toast's action, Escape inside it returns focus, a
 * toast with a button is followed by the key that reaches it, and the stack is
 * named "Notifications (Ctrl+Shift+F8)".
 *
 * Timers pause while the pointer is over the stack and while keyboard focus is
 * in it (#6904, `useToastFocusPause`).
 *
 * No toast is hidden silently (#8553). A failure or warning is never pushed out
 * of view by a newer plain success/info toast: that one is held back instead
 * (`toast.ts`, `toastStackModel.ts`). While toasts are still out of view, a
 * "+N more" row ({@link ToastMoreRow}) sits under the bottom-right stack, at
 * its edge, with the stack moved up by the row's height; it opens "Recent
 * notifications". Docked or pinned (one compact toast over a dialog or a form)
 * there is no room for the row: the status bar's bell counts the failures out
 * of view instead.
 *
 * A short window (#8766) shows one toast and the "+N more" row instead of
 * three: three toasts stood about 330 px tall over an 800x600 window's 520 px
 * terminal. The room is measured in layout px, so it follows resize and
 * interface zoom ({@link stackCapacityFor}). There the row expands the stack
 * to three in place (it says so in its name and `aria-expanded`), and focus
 * moves to the newest toast; past three it opens "Recent notifications" as
 * usual. The stack collapses again once it is empty.
 *
 * With two or more toasts to dismiss, the same row ends in "Dismiss all"
 * (#9499): every toast but the loading ones goes, and all stay in "Recent
 * notifications". Without toasts out of view the row holds only that button,
 * shown while the pointer or keyboard focus is in the stack.
 */
/** Gap between the toast stack and the window edge (or the banner above it). */
const TOAST_EDGE = 16;

/** Width of the toast column; mirrors sonner's `--width` in `toast.css`. */
const TOAST_WIDTH = 340;

/** Height of the "+N more" row (a `sm` Button) plus the stack's gap above it. */
const MORE_ROW_SPACE = 28 + 8;

/** Gap above the docked stack (#5715): it sits as high as it can. */
const DOCKED_TOP = 8;

/**
 * sonner offsets: 16px from the window edges; from the bottom, 16px above the
 * top of the visible bottom banner (#5556) or of the highest keep-clear element
 * in the stack's way (#5618), whichever is higher (both are `0px` when unset).
 */
const TOAST_OFFSET = {
  top: TOAST_EDGE,
  right: TOAST_EDGE,
  left: TOAST_EDGE,
  bottom: `calc(max(var(--app-bottom-banner-inset, 0px), var(${TOAST_AVOID_INSET_VAR}, 0px)) + ${TOAST_EDGE}px)`,
};

/** Offsets while docked at the top edge over a tall dialog (#5715). */
const DOCKED_OFFSET = { ...TOAST_OFFSET, top: DOCKED_TOP };

/** The bottom-right offsets with the "+N more" row under the stack (#8553). */
const WITH_MORE_OFFSET = {
  ...TOAST_OFFSET,
  bottom: `calc(${TOAST_OFFSET.bottom} + ${MORE_ROW_SPACE}px)`,
};

/** Where the "+N more" row sits: the stack's own bottom-right spot. */
const MORE_ROW_STYLE = { right: TOAST_EDGE, bottom: TOAST_OFFSET.bottom };

export function ToastProvider() {
  const { docked, pinnedTop, dockedSpan, room } = useToastAvoidInset(
    TOAST_WIDTH,
    TOAST_EDGE,
    DOCKED_TOP
  );
  useDismissOnModalOpen();
  const focusPause = useToastFocusPause();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  useToastKeyboard(wrapperRef);
  const pinned = pinnedTop !== null;
  const compact = docked || pinned;
  const { hidden, expanded, dismissable } = useStackOverflow();
  const capacity = stackCapacityFor({ room, compact, expanded });
  // Short and not expanded yet (#8766): "+N more" shows the rest here.
  const collapsed = !compact && !expanded && capacity < VISIBLE_TOASTS;
  // The row under the stack: "+N more", "Dismiss all" (#9499), or both.
  const withMore = !compact && (hidden > 0 || dismissable >= DISMISS_ALL_MIN);
  useEffect(() => setToastStackCapacity(capacity), [capacity]);
  const expand = useCallback(() => {
    setStackExpanded(true);
    // The row may go once all fit: keep focus in the stack, on the newest toast.
    requestAnimationFrame(() => {
      const wrapper = wrapperRef.current;
      if (!wrapper || wrapper.contains(document.activeElement)) return;
      wrapper.querySelector<HTMLElement>("[data-sonner-toast]")?.focus();
    });
  }, []);
  // Docked, the toast moves off a dialog's head text and buttons (#6797):
  // anchored top-left at the gap `dockedSpan` found, its width from
  // `--app-toast-docked-width` (toast.css).
  const offset =
    docked && dockedSpan
      ? { ...TOAST_OFFSET, top: dockedSpan.top, left: dockedSpan.left }
      : docked
        ? DOCKED_OFFSET
        : pinned
          ? { ...TOAST_OFFSET, top: pinnedTop }
          : withMore
            ? WITH_MORE_OFFSET
            : TOAST_OFFSET;
  const position =
    docked && dockedSpan
      ? "top-left"
      : docked
        ? "top-center"
        : pinned
          ? "top-right"
          : "bottom-right";
  return (
    // `toast-region` lets the product run measure the stack (#5618).
    <div className="th-toast-region" data-testid="toast-region" ref={wrapperRef} {...focusPause}>
      <Toaster
        position={position}
        expand
        visibleToasts={capacity}
        gap={8}
        offset={offset}
        mobileOffset={offset}
        closeButton
        hotkey={toastHotkey()}
        containerAriaLabel={toastRegionLabel()}
        toastOptions={{ className: "th-toast", unstyled: true, closeButtonAriaLabel: "Close" }}
        icons={{
          success: <CheckCircle2 className="th-toast__icon-svg" aria-hidden />,
          // A failure and a warning draw the app-wide meaning glyphs (#8221),
          // the same crossed octagon / triangle as every other surface.
          error: <FailureIcon className="th-toast__icon-svg" aria-hidden />,
          warning: <WarningIcon className="th-toast__icon-svg" aria-hidden />,
          info: <Info className="th-toast__icon-svg" aria-hidden />,
          loading: (
            <Loader2
              className="th-toast__icon-svg th-toast__icon-svg--spin motion-essential-spinner"
              aria-hidden
            />
          ),
          close: <X className="th-toast__close-icon" aria-hidden />,
        }}
      />
      {withMore && (
        <ToastMoreRow style={MORE_ROW_STYLE} onExpand={collapsed ? expand : undefined} />
      )}
    </div>
  );
}
