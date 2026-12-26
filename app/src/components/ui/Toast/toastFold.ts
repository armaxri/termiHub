import { createElement, Fragment, type ReactNode } from "react";
import type { ToastAction } from "./toast";

/**
 * Repeats on the toast stack (#9228): a notification raised again while the
 * same one (kind, message, description and details, `sameNotification`) is
 * still up folds into that toast instead of stacking a copy. The toast keeps
 * its id, takes the newest buttons and timer, and shows "×N" after its title,
 * the way its Recent notifications row does (#9109).
 *
 * The count is drawn `aria-hidden`: the toast stays the same toast, so a
 * screen reader heard it once, and neither sonner's live region nor the
 * "how to reach it" sentence (keyed by toast id) speaks again for a fold.
 */

/** The buttons a toast may carry, to tell an offer bound to its moment. */
interface FoldButtons {
  action?: ToastAction;
  cancel?: ToastAction;
}

/**
 * Whether a toast with these buttons is an offer bound to its moment (an Undo
 * or a Reopen, `ToastAction.expires`). Such offers never fold: each undoes its
 * own action, so folding would drop the older one.
 */
export function boundOffer(buttons: FoldButtons): boolean {
  return Boolean(buttons.action?.expires || buttons.cancel?.expires);
}

/** The toast's title: `message`, followed by "×N" once it was raised `count` times. */
export function countedTitle(message: string, count: number | undefined): ReactNode {
  if (!count || count < 2) return message;
  return createElement(
    Fragment,
    null,
    message,
    " ",
    createElement(
      "span",
      { className: "th-toast__count", "data-testid": "toast-count", "aria-hidden": true },
      `×${count}`
    )
  );
}
