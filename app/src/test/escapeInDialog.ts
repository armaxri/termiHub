import { act } from "react";

/**
 * Press Escape inside an open dialog the way a keyboard user does (#9721).
 *
 * The keydown goes to the element focused inside the dialog (or the dialog
 * itself when focus has not moved in yet) and bubbles, so Radix's dismiss
 * listener closes the dialog and any listener further up still sees the event.
 * A list behind the dialog must keep its selection.
 *
 * @param dialog - The open dialog's content element.
 */
export function pressEscapeInDialog(dialog: HTMLElement): void {
  act(() => {
    const focused = document.activeElement;
    const target = focused instanceof HTMLElement && dialog.contains(focused) ? focused : dialog;
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    );
  });
}
