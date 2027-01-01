import { act } from "react";

/**
 * Activate a button from the keyboard the way a browser does (#10019): focus
 * it, then Enter goes down, the browser fires a `click` with `detail: 0` (no
 * pointer), and Enter comes up. jsdom does not turn Enter into a click itself.
 *
 * @param button - The button to press.
 */
export function pressEnterOn(button: HTMLElement): void {
  act(() => {
    button.focus();
    button.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
    );
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    button.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  });
}
